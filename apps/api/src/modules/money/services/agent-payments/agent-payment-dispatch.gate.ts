// Money-domain pre-dispatch gate shared by every agent-payment funding path
// (EVM execute, Solana withdraw, injected-wallet dispatch). Loads live state,
// runs the shared policy and performs the atomic dispatch claim / broadcast
// recheck / broadcast attachment.
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import { AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS, type AgentPaymentFundingPlan } from "@peridotvault/pid-types";
import { randomUUID } from "node:crypto";
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from "../../../../integrations/payments/payment-provider";
import {
  AgentPaymentGateError,
  evaluateAgentPaymentDispatch,
} from "../../../../shared/agent-payment-dispatch";
import {
  AgentPaymentsRepository,
  type AbandonDispatchClaimResult,
  type AdmitDispatchOperationResult,
  type AgentPaymentAttemptRow,
  type AgentPaymentIntentRow,
  type BoundDispatchOperation,
} from "../../repositories/agent-payments/agent-payments.repository";
import {
  AGENT_PAYMENTS_ENABLED_KEY,
  AGENT_PAYMENTS_MOCK_EXECUTION_KEY,
} from "./agent-payments.helpers";

export interface GatePrecheckInput {
  pid: string;
  intentId: string;
  version?: number;
  digest?: string;
  sourceAccountId?: string;
  chain?: string;
  /** When set, validates a CLAIMED intent (submitting + matching claim) instead of an approved one. */
  claimId?: string;
  /** N2: when true, a claim already bound to a signed operation is allowed (relayer paths verify identity at admission). */
  allowBound?: boolean;
}

export interface GateClaimInput extends GatePrecheckInput {
  expectedVersion: number;
  expectedDigest: string;
  now?: Date;
}

export interface GateClaimResult {
  intent: AgentPaymentIntentRow;
  attempt: AgentPaymentAttemptRow;
  claimId: string;
  plan: AgentPaymentFundingPlan;
  deadlineMs: number;
}

function planDeadlineMs(intent: AgentPaymentIntentRow, plan: AgentPaymentFundingPlan): number {
  const planExpiry = Date.parse(plan.expiresAt);
  const times = [
    intent.expiresAt.getTime(),
    planExpiry,
    ...(intent.executionExpiresAt ? [intent.executionExpiresAt.getTime()] : []),
    ...(intent.quoteExpiresAt ? [intent.quoteExpiresAt.getTime()] : []),
  ];
  return Math.min(...times);
}

@Injectable()
export class AgentPaymentDispatchGate {
  constructor(
    private readonly repo: AgentPaymentsRepository,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly config: ConfigService,
  ) {}

  private killSwitchEnabled(): boolean {
    return this.config.get<string>(AGENT_PAYMENTS_ENABLED_KEY, "false") === "true";
  }

  private mockExecutionEnabled(): boolean {
    return this.config.get<string>(AGENT_PAYMENTS_MOCK_EXECUTION_KEY, "false") === "true";
  }

  private async providerInfo(): Promise<{
    simulated: boolean;
    caps: { chains: string[]; assets: string[] };
  }> {
    const caps = await this.provider.capabilities();
    return {
      simulated: caps.simulated === true,
      caps: { chains: [...caps.chains], assets: [...caps.assets] },
    };
  }

  async precheck(input: GatePrecheckInput): Promise<{
    intent: AgentPaymentIntentRow;
    plan: AgentPaymentFundingPlan;
    deadlineMs: number;
  }> {
    const ctx = await this.repo.loadDispatchContext(input.intentId, input.pid);
    if (!ctx) throw new AgentPaymentGateError("not_found", "payment_not_found", "Payment not found");
    if (input.claimId && !input.allowBound) {
      const attempt = await this.repo.findDispatchAttemptByClaim(input.claimId);
      if (attempt && (attempt.boundOperationHash || attempt.sendAdmittedAt)) {
        throw new AgentPaymentGateError(
          "conflict",
          "claim_bound",
          "Payment dispatch claim is already bound to a signed operation — recover the original operation",
        );
      }
    }
    const provider = await this.providerInfo();
    const evaluation = evaluateAgentPaymentDispatch({
      ...ctx.policy,
      identityStatus: ctx.policy.identityStatus,
      now: new Date(),
      killSwitchEnabled: this.killSwitchEnabled(),
      mockExecutionEnabled: this.mockExecutionEnabled(),
      providerSimulated: provider.simulated,
      providerCaps: provider.caps,
      expected: input.claimId
        ? {
            mode: "recheck",
            claimId: input.claimId,
            version: input.version,
            digest: input.digest,
            sourceAccountId: input.sourceAccountId,
            chain: input.chain,
          }
        : {
            mode: "precheck",
            version: input.version,
            digest: input.digest,
            sourceAccountId: input.sourceAccountId,
            chain: input.chain,
          },
    });
    if (!evaluation.ok) throw evaluation.error;
    return {
      intent: ctx.intent,
      plan: evaluation.plan as AgentPaymentFundingPlan,
      deadlineMs: evaluation.deadlineMs as number,
    };
  }

  async claim(input: GateClaimInput): Promise<GateClaimResult> {
    const provider = await this.providerInfo();
    const claimId = randomUUID();
    const result = await this.repo.claimDispatchWithPolicy({
      id: input.intentId,
      pid: input.pid,
      expectedVersion: input.expectedVersion,
      dispatchClaimId: claimId,
      now: input.now ?? new Date(),
      expectedDigest: input.expectedDigest,
      expectedSourceAccountId: input.sourceAccountId,
      expectedChain: input.chain,
      killSwitchEnabled: this.killSwitchEnabled(),
      mockExecutionEnabled: this.mockExecutionEnabled(),
      providerSimulated: provider.simulated,
      providerCaps: provider.caps,
    });
    const plan = result.intent.fundingPlan as unknown as AgentPaymentFundingPlan;
    return {
      intent: result.intent,
      attempt: result.attempt,
      claimId,
      plan,
      deadlineMs: planDeadlineMs(result.intent, plan),
    };
  }

  async recheck(input: {
    pid: string;
    intentId: string;
    claimId: string;
    now?: Date;
  }): Promise<{ intent: AgentPaymentIntentRow; plan: AgentPaymentFundingPlan; deadlineMs: number }> {
    const ctx = await this.repo.loadDispatchContext(input.intentId, input.pid);
    if (!ctx) throw new AgentPaymentGateError("not_found", "payment_not_found", "Payment not found");
    const provider = await this.providerInfo();
    const evaluation = evaluateAgentPaymentDispatch({
      ...ctx.policy,
      now: input.now ?? new Date(),
      killSwitchEnabled: this.killSwitchEnabled(),
      mockExecutionEnabled: this.mockExecutionEnabled(),
      providerSimulated: provider.simulated,
      providerCaps: provider.caps,
      expected: { mode: "recheck", claimId: input.claimId },
    });
    if (!evaluation.ok) throw evaluation.error;
    return {
      intent: ctx.intent,
      plan: evaluation.plan as AgentPaymentFundingPlan,
      deadlineMs: evaluation.deadlineMs as number,
    };
  }

  /**
   * Claim-bound live validation without any state change (H3 `POST /dispatch/check`).
   * Runs the full dispatch policy immediately before a signer is invoked.
   */
  async checkClaim(input: {
    pid: string;
    intentId: string;
    claimId: string;
    now?: Date;
  }): Promise<{ intent: AgentPaymentIntentRow; plan: AgentPaymentFundingPlan; deadlineMs: number }> {
    return this.recheck(input);
  }

  /**
   * N2/N3: atomically bind the claim to one immutable signed-operation identity
   * and record send admission before any broadcast. Same operation replays;
   * a different operation conflicts `claim_bound`.
   */
  async admitOperation(input: {
    pid: string;
    intentId: string;
    claimId: string;
    expectedVersion: number;
    operationHash: string;
    operation: Prisma.InputJsonValue;
    now?: Date;
  }): Promise<AdmitDispatchOperationResult> {
    return this.repo.admitDispatchOperation({
      id: input.intentId,
      pid: input.pid,
      dispatchClaimId: input.claimId,
      expectedVersion: input.expectedVersion,
      operationHash: input.operationHash,
      operation: input.operation,
      now: input.now ?? new Date(),
    });
  }

  /**
   * N6/N7: resolve the persisted bound operation descriptor for a claim before
   * re-deriving any operation identity (replay/restart routing).
   */
  async findBoundOperation(input: {
    pid: string;
    intentId: string;
    claimId: string;
  }): Promise<BoundDispatchOperation | null> {
    return this.repo.findBoundDispatchOperation({
      id: input.intentId,
      pid: input.pid,
      dispatchClaimId: input.claimId,
    });
  }

  /** H2.4/N3: close a claimed attempt only for a proven pre-signature rejection before any admission. */
  async abandon(input: {
    pid: string;
    intentId: string;
    claimId: string;
    expectedVersion: number;
    now?: Date;
  }): Promise<AbandonDispatchClaimResult | null> {
    return this.repo.abandonDispatchClaim({
      id: input.intentId,
      pid: input.pid,
      dispatchClaimId: input.claimId,
      expectedVersion: input.expectedVersion,
      now: input.now ?? new Date(),
    });
  }

  async markBroadcast(input: {
    pid: string;
    intentId: string;
    claimId: string;
    expectedVersion: number;
    chainTxHash: string;
    signedOperationRef: string;
    now?: Date;
  }): Promise<{ intent: AgentPaymentIntentRow; attempt: AgentPaymentAttemptRow | null }> {
    const result = await this.repo.completeDispatchClaim({
      id: input.intentId,
      pid: input.pid,
      dispatchClaimId: input.claimId,
      expectedVersion: input.expectedVersion,
      signedOperationRef: input.signedOperationRef,
      chainTxHash: input.chainTxHash,
      now: input.now ?? new Date(),
    });
    if (!result) {
      throw new AgentPaymentGateError("conflict", "already_dispatched", "Payment dispatch claim is no longer active");
    }
    return result;
  }

  /** Deadline-bounded chain authorization expiry (seconds), or explicit errors. */
  chainExpiryBound(deadlineMs: number): number {
    return Math.floor(deadlineMs / 1000) - AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS;
  }
}

export function toNestAgentPaymentError(err: unknown): never {
  if (err instanceof AgentPaymentGateError) {
    const body = { code: err.code, reason: err.reason, message: err.message };
    if (err.code === "not_found") throw new NotFoundException(body);
    if (err.code === "feature_disabled") throw new ServiceUnavailableException(body);
    if (err.code === "capability_error") throw new UnprocessableEntityException(body);
    if (err.code === "conflict") throw new ConflictException(body);
    throw new BadRequestException(body);
  }
  if (err instanceof HttpException) throw err;
  throw err;
}
