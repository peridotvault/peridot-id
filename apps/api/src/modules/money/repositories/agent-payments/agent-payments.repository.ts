import { Injectable } from "@nestjs/common";
import {
  AgentPaymentAttempt,
  AgentPaymentEvent,
  AgentPaymentIntent,
  AgentPaymentStatus,
  Prisma,
} from "@prisma/client";
import { PrismaService } from "../../../../shared/db/prisma.service";
import {
  AgentPaymentGateError,
  baseUnitsString,
  evaluateAgentPaymentDispatch,
  type DispatchGrantSnapshot,
  type DispatchIntentSnapshot,
  type DispatchPolicyInput,
  type DispatchSourceSnapshot,
} from "../../../../shared/agent-payment-dispatch";

export type AgentPaymentIntentRow = AgentPaymentIntent;
export type AgentPaymentAttemptRow = AgentPaymentAttempt;
export type AgentPaymentEventRow = AgentPaymentEvent;

export interface AgentPaymentGrantRow {
  id: string;
  pid: string;
  clientId: string;
  resource: string;
  scopes: string[];
  accountIds: string[];
  status: string;
}

export interface AgentPaymentSourceRow {
  id: string;
  pid: string;
  chainId: string;
  address: string;
  accountType: string;
  status: string;
  chain: { namespace: string; reference: string; isActive: boolean };
}

export interface AgentPaymentIdentityRow {
  status: string;
}

export interface CreateIntentEvent {
  type: string;
  actor: string;
  data: Prisma.InputJsonValue;
}

export interface TransitionIntentArgs {
  id: string;
  pid?: string;
  from: AgentPaymentStatus[];
  expectedVersion: number;
  data: Prisma.AgentPaymentIntentUpdateManyMutationInput;
  event: { type: string; actor: string; data: Prisma.InputJsonValue; attemptId?: string | null };
  extraWhere?: {
    expiresAtGt?: Date;
    executionExpiresAtGt?: Date;
    dispatchClaimIdNull?: boolean;
  };
}

export interface ClaimDispatchArgs {
  id: string;
  pid: string;
  expectedVersion: number;
  dispatchClaimId: string;
  now: Date;
  expectedDigest?: string;
  expectedSourceAccountId?: string;
  expectedChain?: string;
  killSwitchEnabled: boolean;
  mockExecutionEnabled: boolean;
  providerSimulated: boolean;
  providerCaps: { chains: string[]; assets: string[] } | null;
}

export interface CompleteDispatchClaimArgs {
  id: string;
  pid: string;
  dispatchClaimId: string;
  expectedVersion: number;
  signedOperationRef: string;
  chainTxHash: string;
  now: Date;
}

export interface AbandonDispatchClaimArgs {
  id: string;
  pid: string;
  dispatchClaimId: string;
  expectedVersion: number;
  now: Date;
}

export type AbandonDispatchClaimResult =
  | { status: "abandoned"; intent: AgentPaymentIntentRow; attempt: AgentPaymentAttemptRow | null }
  | { status: "admitted"; intent: AgentPaymentIntentRow; attempt: AgentPaymentAttemptRow | null };

export interface AdmitDispatchOperationArgs {
  id: string;
  pid: string;
  dispatchClaimId: string;
  expectedVersion: number;
  operationHash: string;
  operation: Prisma.InputJsonValue;
  now: Date;
}

export interface AdmitDispatchOperationResult {
  intent: AgentPaymentIntentRow;
  attempt: AgentPaymentAttemptRow;
  replay: boolean;
}

export interface BoundDispatchOperation {
  operationHash: string;
  operation: unknown;
  chainTxHash: string | null;
  signedOperationRef: string | null;
}

export interface AttachProviderEvidenceArgs {
  id: string;
  pid: string;
  dispatchClaimId: string;
  expectedVersion: number;
  nextStatus: "submitted" | "failed";
  chainTxHash?: string | null;
  signedOperationRef?: string | null;
  data: Prisma.AgentPaymentIntentUpdateManyMutationInput;
  now: Date;
  event: { type: string; data: Prisma.InputJsonValue };
}

export interface DispatchContext {
  intent: AgentPaymentIntentRow;
  policy: Omit<DispatchPolicyInput, "expected" | "now">;
}

export interface CreateIntentQuotaArgs {
  pid: string;
  clientId: string;
  statuses: AgentPaymentStatus[];
  maxOpen: number;
  now: Date;
}

export interface ElapsedOpenScope {
  pid: string;
  clientId?: string;
  grantId?: string;
  now: Date;
  limit?: number;
}

export interface RecordReconciliationArgs {
  intentId: string;
  kind: string;
  status: string;
  chainTxHash?: string | null;
  providerRef?: string | null;
  data: Prisma.InputJsonValue;
  event: { type: string; actor: string; data: Prisma.InputJsonValue };
}

export interface PhaseListResult<Row> {
  rows: Row[];
  nextCursor: string | null;
}

@Injectable()
export class AgentPaymentsRepository {
  constructor(private readonly db: PrismaService) {}

  async findByIdempotency(scope: {
    pid: string;
    clientId: string;
    grantId: string;
    environment: string;
    idempotencyKey: string;
  }): Promise<AgentPaymentIntentRow | null> {
    return this.db.agentPaymentIntent.findUnique({
      where: {
        pid_clientId_grantId_environment_idempotencyKey: {
          pid: scope.pid,
          clientId: scope.clientId,
          grantId: scope.grantId,
          environment: scope.environment,
          idempotencyKey: scope.idempotencyKey,
        },
      },
    });
  }

  async createIntentWithEvent(
    data: Prisma.AgentPaymentIntentUncheckedCreateInput,
    event: CreateIntentEvent,
  ): Promise<AgentPaymentIntentRow> {
    return this.db.$transaction(async (tx) => {
      const intent = await tx.agentPaymentIntent.create({ data });
      await tx.agentPaymentEvent.create({
        data: { intentId: intent.id, type: event.type, actor: event.actor, data: event.data },
      });
      return intent;
    });
  }

  async findById(id: string): Promise<AgentPaymentIntentRow | null> {
    return this.db.agentPaymentIntent.findUnique({ where: { id } });
  }

  async findUserIntent(pid: string, id: string): Promise<AgentPaymentIntentRow | null> {
    return this.db.agentPaymentIntent.findFirst({ where: { id, pid } });
  }

  async findAgentIntent(
    pid: string,
    clientId: string,
    grantId: string,
    id: string,
  ): Promise<AgentPaymentIntentRow | null> {
    return this.db.agentPaymentIntent.findFirst({ where: { id, pid, clientId, grantId } });
  }

  async transitionIntent(args: TransitionIntentArgs): Promise<AgentPaymentIntentRow | null> {
    const where: Prisma.AgentPaymentIntentWhereInput = {
      id: args.id,
      ...(args.pid ? { pid: args.pid } : {}),
      version: args.expectedVersion,
      status: { in: args.from },
      ...(args.extraWhere?.dispatchClaimIdNull ? { dispatchClaimId: null } : {}),
      ...(args.extraWhere?.expiresAtGt ? { expiresAt: { gt: args.extraWhere.expiresAtGt } } : {}),
      ...(args.extraWhere?.executionExpiresAtGt
        ? {
            OR: [
              { executionExpiresAt: null },
              { executionExpiresAt: { gt: args.extraWhere.executionExpiresAtGt } },
            ],
          }
        : {}),
    };
    return this.db.$transaction(async (tx) => {
      const updated = await tx.agentPaymentIntent.updateMany({
        where,
        data: { ...args.data, version: { increment: 1 }, updatedAt: new Date() },
      });
      if (updated.count === 0) return null;
      const intent = await tx.agentPaymentIntent.findUnique({ where: { id: args.id } });
      if (!intent) return null;
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          ...(args.event.attemptId ? { attemptId: args.event.attemptId } : {}),
          type: args.event.type,
          actor: args.event.actor,
          data: args.event.data,
        },
      });
      return intent;
    });
  }

  /** Live rows needed by the shared pre-dispatch policy (no writes). */
  async loadDispatchContext(intentId: string, pid?: string): Promise<DispatchContext | null> {
    const intent = await this.db.agentPaymentIntent.findFirst({
      where: { id: intentId, ...(pid ? { pid } : {}) },
    });
    if (!intent) return null;
    const [identity, grant, source] = await Promise.all([
      this.db.identity.findUnique({ where: { pid: intent.pid }, select: { status: true } }),
      this.db.mcpOAuthGrant.findUnique({
        where: { id: intent.grantId },
        select: { id: true, pid: true, clientId: true, resource: true, scopes: true, accountIds: true, status: true },
      }),
      this.db.chainAccount.findFirst({
        where: { id: intent.sourceAccountId, pid: intent.pid },
        select: {
          id: true,
          pid: true,
          status: true,
          address: true,
          accountType: true,
          chain: { select: { namespace: true, reference: true, isActive: true } },
        },
      }),
    ]);
    const intentSnapshot: DispatchIntentSnapshot = {
      id: intent.id,
      pid: intent.pid,
      clientId: intent.clientId,
      grantId: intent.grantId,
      resource: intent.resource,
      status: intent.status,
      version: intent.version,
      approvalDigest: intent.approvalDigest,
      fundingPlan: intent.fundingPlan,
      sourceAccountId: intent.sourceAccountId,
      sourceAddress: intent.sourceAddress,
      sourceChain: intent.sourceChain,
      sourceAsset: intent.sourceAsset,
      destinationChain: intent.destinationChain,
      destinationAsset: intent.destinationAsset,
      provider: intent.provider,
      providerVersion: intent.providerVersion,
      quoteExpiresAt: intent.quoteExpiresAt,
      expiresAt: intent.expiresAt,
      executionExpiresAt: intent.executionExpiresAt,
      dispatchClaimId: intent.dispatchClaimId,
      depositAddress: intent.depositAddress,
    };
    return {
      intent,
      policy: {
        intent: intentSnapshot,
        identityStatus: identity?.status ?? null,
        grant: (grant as DispatchGrantSnapshot | null) ?? null,
        source: (source as DispatchSourceSnapshot | null) ?? null,
        killSwitchEnabled: false,
        mockExecutionEnabled: false,
        providerSimulated: false,
        providerCaps: null,
      },
    };
  }

  /**
   * Atomic approved → submitting dispatch claim + attempt + event, with the
   * shared live pre-dispatch policy evaluated inside the same transaction.
   */
  async claimDispatchWithPolicy(args: ClaimDispatchArgs): Promise<{
    intent: AgentPaymentIntentRow;
    attempt: AgentPaymentAttemptRow;
  }> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM agent_payment_intents WHERE id = ${args.id} AND pid = ${args.pid} FOR UPDATE`;
      const intent = await tx.agentPaymentIntent.findFirst({ where: { id: args.id, pid: args.pid } });
      if (!intent) {
        throw new AgentPaymentGateError("not_found", "payment_not_found", "Payment not found");
      }
      const [identity, grant, source] = await Promise.all([
        tx.identity.findUnique({ where: { pid: intent.pid }, select: { status: true } }),
        tx.mcpOAuthGrant.findUnique({
          where: { id: intent.grantId },
          select: { id: true, pid: true, clientId: true, resource: true, scopes: true, accountIds: true, status: true },
        }),
        tx.chainAccount.findFirst({
          where: { id: intent.sourceAccountId, pid: intent.pid },
          select: {
            id: true,
            pid: true,
            status: true,
            address: true,
            accountType: true,
            chain: { select: { namespace: true, reference: true, isActive: true } },
          },
        }),
      ]);
      const evaluation = evaluateAgentPaymentDispatch({
        intent: {
          id: intent.id,
          pid: intent.pid,
          clientId: intent.clientId,
          grantId: intent.grantId,
          resource: intent.resource,
          status: intent.status,
          version: intent.version,
          approvalDigest: intent.approvalDigest,
          fundingPlan: intent.fundingPlan,
          sourceAccountId: intent.sourceAccountId,
          sourceAddress: intent.sourceAddress,
          sourceChain: intent.sourceChain,
          sourceAsset: intent.sourceAsset,
          destinationChain: intent.destinationChain,
          destinationAsset: intent.destinationAsset,
          provider: intent.provider,
          providerVersion: intent.providerVersion,
          quoteExpiresAt: intent.quoteExpiresAt,
          expiresAt: intent.expiresAt,
          executionExpiresAt: intent.executionExpiresAt,
          dispatchClaimId: intent.dispatchClaimId,
          depositAddress: intent.depositAddress,
        },
        identityStatus: identity?.status ?? null,
        grant: (grant as DispatchGrantSnapshot | null) ?? null,
        source: (source as DispatchSourceSnapshot | null) ?? null,
        now: args.now,
        killSwitchEnabled: args.killSwitchEnabled,
        mockExecutionEnabled: args.mockExecutionEnabled,
        providerSimulated: args.providerSimulated,
        providerCaps: args.providerCaps,
        expected: {
          mode: "claim",
          version: args.expectedVersion,
          digest: args.expectedDigest,
          sourceAccountId: args.expectedSourceAccountId,
          chain: args.expectedChain,
        },
      });
      if (!evaluation.ok) {
        const e = evaluation.error as AgentPaymentGateError;
        throw e;
      }
      const claimed = await tx.agentPaymentIntent.updateMany({
        where: {
          id: args.id,
          pid: args.pid,
          status: "approved",
          version: args.expectedVersion,
          dispatchClaimId: null,
          expiresAt: { gt: args.now },
          OR: [{ executionExpiresAt: null }, { executionExpiresAt: { gt: args.now } }],
        },
        data: {
          status: "submitting",
          version: { increment: 1 },
          dispatchClaimId: args.dispatchClaimId,
          updatedAt: args.now,
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.agentPaymentIntent.findUniqueOrThrow({ where: { id: args.id } });
        if (latest.dispatchClaimId) {
          throw new AgentPaymentGateError("conflict", "already_dispatched", "Payment was already dispatched");
        }
        if (latest.version !== args.expectedVersion) {
          throw new AgentPaymentGateError("conflict", "stale_version", "Payment version is stale — refresh and review again");
        }
        if (
          latest.expiresAt.getTime() <= args.now.getTime() ||
          (latest.executionExpiresAt && latest.executionExpiresAt.getTime() <= args.now.getTime())
        ) {
          throw new AgentPaymentGateError("conflict", "expired", "Payment request has expired");
        }
        throw new AgentPaymentGateError("conflict", `status_${latest.status}`, "Payment is not approved for funding");
      }
      const updated = await tx.agentPaymentIntent.findUniqueOrThrow({ where: { id: args.id } });
      const last = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.id },
        orderBy: { attemptNo: "desc" },
        select: { attemptNo: true },
      });
      const attempt = await tx.agentPaymentAttempt.create({
        data: {
          intentId: args.id,
          attemptNo: (last?.attemptNo ?? 0) + 1,
          kind: "dispatch",
          dispatchClaimId: args.dispatchClaimId,
          status: "claimed",
          providerRef: updated.providerRef,
          boundOperationHash: null,
          boundOperation: Prisma.JsonNull,
          sendAdmittedAt: null,
          data: {
            sourceChain: updated.sourceChain,
            sourceAsset: updated.sourceAsset,
            sourceAddress: updated.sourceAddress,
            destinationChain: updated.destinationChain,
            destinationAsset: updated.destinationAsset,
            recipient: updated.recipient,
            sourceAmount: updated.sourceAmount != null ? baseUnitsString(updated.sourceAmount) : null,
            approvalDigest: updated.approvalDigest,
            fundingPlan: updated.fundingPlan ?? Prisma.JsonNull,
          } as Prisma.InputJsonValue,
        },
      });
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          attemptId: attempt.id,
          type: "dispatch_claimed",
          actor: "user",
          data: {
            dispatchClaimId: args.dispatchClaimId,
            attemptNo: attempt.attemptNo,
          },
        },
      });
      return { intent: updated, attempt };
    });
  }

  /** Attach the broadcast reference to an existing claim and mark submitted. */
  async completeDispatchClaim(args: CompleteDispatchClaimArgs): Promise<{
    intent: AgentPaymentIntentRow;
    attempt: AgentPaymentAttemptRow | null;
  } | null> {
    return this.db.$transaction(async (tx) => {
      const updated = await tx.agentPaymentIntent.updateMany({
        where: {
          id: args.id,
          pid: args.pid,
          status: "submitting",
          version: args.expectedVersion,
          dispatchClaimId: args.dispatchClaimId,
        },
        data: {
          status: "submitted",
          version: { increment: 1 },
          signedOperationRef: args.signedOperationRef,
          chainTxHash: args.chainTxHash,
          updatedAt: args.now,
        },
      });
      if (updated.count === 0) return null;
      const attempt = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.id, dispatchClaimId: args.dispatchClaimId },
      });
      if (attempt) {
        await tx.agentPaymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status: "submitted",
            signedOperationRef: args.signedOperationRef,
            chainTxHash: args.chainTxHash,
            updatedAt: args.now,
          },
        });
      }
      const intent = await tx.agentPaymentIntent.findUniqueOrThrow({ where: { id: args.id } });
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          ...(attempt ? { attemptId: attempt.id } : {}),
          type: "submitted",
          actor: "user",
          data: {
            chainTxHash: args.chainTxHash,
            signedOperationRef: args.signedOperationRef,
          },
        },
      });
      return { intent, attempt };
    });
  }

  /**
   * N2: atomically bind the claim to one immutable signed-operation identity
   * and record send admission (row lock on the intent). First bind wins; the
   * same operation replays idempotently; a different operation is refused
   * before any broadcast/signer acceptance. Admission survives timeout/lost
   * attachments: the claim stays bound to the original operation.
   */
  async admitDispatchOperation(args: AdmitDispatchOperationArgs): Promise<AdmitDispatchOperationResult> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM agent_payment_intents WHERE id = ${args.id} AND pid = ${args.pid} FOR UPDATE`;
      const intent = await tx.agentPaymentIntent.findFirst({ where: { id: args.id, pid: args.pid } });
      if (!intent) {
        throw new AgentPaymentGateError("not_found", "payment_not_found", "Payment not found");
      }
      if (intent.status !== "submitting" || intent.dispatchClaimId !== args.dispatchClaimId) {
        throw new AgentPaymentGateError("conflict", "already_dispatched", "Payment dispatch claim is not active");
      }
      if (intent.version !== args.expectedVersion) {
        throw new AgentPaymentGateError("conflict", "stale_version", "Payment version is stale — refresh and review again");
      }
      if (
        intent.expiresAt.getTime() <= args.now.getTime() ||
        (intent.executionExpiresAt && intent.executionExpiresAt.getTime() <= args.now.getTime()) ||
        (intent.quoteExpiresAt && intent.quoteExpiresAt.getTime() <= args.now.getTime())
      ) {
        throw new AgentPaymentGateError("conflict", "expired", "Payment request has expired");
      }
      const attempt = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.id, dispatchClaimId: args.dispatchClaimId },
      });
      if (!attempt) {
        throw new AgentPaymentGateError("conflict", "already_dispatched", "Payment dispatch claim is not active");
      }
      if (attempt.boundOperationHash) {
        if (attempt.boundOperationHash !== args.operationHash) {
          throw new AgentPaymentGateError(
            "conflict",
            "claim_bound",
            "Payment dispatch claim is already bound to a different signed operation — recover the original operation",
          );
        }
        return { intent, attempt, replay: true };
      }
      if (
        intent.chainTxHash ||
        intent.signedOperationRef ||
        attempt.chainTxHash ||
        attempt.signedOperationRef ||
        attempt.sendAdmittedAt
      ) {
        throw new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound");
      }
      const bound = await tx.agentPaymentAttempt.updateMany({
        where: { id: attempt.id, boundOperationHash: null, sendAdmittedAt: null },
        data: {
          boundOperationHash: args.operationHash,
          boundOperation: args.operation,
          sendAdmittedAt: args.now,
          updatedAt: args.now,
        },
      });
      if (bound.count === 0) {
        const latestAttempt = await tx.agentPaymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
        if (latestAttempt.boundOperationHash !== args.operationHash) {
          throw new AgentPaymentGateError(
            "conflict",
            "claim_bound",
            "Payment dispatch claim is already bound to a different signed operation — recover the original operation",
          );
        }
        return { intent, attempt: latestAttempt, replay: true };
      }
      const updatedAttempt = await tx.agentPaymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          attemptId: attempt.id,
          type: "dispatch_operation_admitted",
          actor: "user",
          data: {
            dispatchClaimId: args.dispatchClaimId,
            operationHash: args.operationHash,
          },
        },
      });
      return { intent, attempt: updatedAttempt, replay: false };
    });
  }

  /**
   * N3: record a post-admission cancellation report as an audit incident
   * without changing lifecycle state (used when the claim already moved on).
   */
  async recordDispatchAbandonmentIncident(args: {
    id: string;
    pid: string;
    dispatchClaimId: string;
    now: Date;
  }): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const intent = await tx.agentPaymentIntent.findFirst({ where: { id: args.id, pid: args.pid } });
      if (!intent || intent.dispatchClaimId !== args.dispatchClaimId) return false;
      const attempt = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.id, dispatchClaimId: args.dispatchClaimId },
      });
      const admitted =
        Boolean(intent.chainTxHash || intent.signedOperationRef) ||
        Boolean(
          attempt &&
            (attempt.boundOperationHash ||
              attempt.sendAdmittedAt ||
              attempt.chainTxHash ||
              attempt.signedOperationRef),
        );
      if (!admitted) return false;
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          ...(attempt ? { attemptId: attempt.id } : {}),
          type: "dispatch_abandonment_reported",
          actor: "user",
          data: {
            reason: "signer_rejected",
            dispatchClaimId: args.dispatchClaimId,
            disposition: "admitted_incident",
          },
        },
      });
      return true;
    });
  }

  async findDispatchAttemptByClaim(claimId: string): Promise<AgentPaymentAttemptRow | null> {
    return this.db.agentPaymentAttempt.findFirst({ where: { dispatchClaimId: claimId } });
  }

  /** N6/N7: read the immutable bound operation descriptor for an owned claim. */
  async findBoundDispatchOperation(args: {
    id: string;
    pid: string;
    dispatchClaimId: string;
  }): Promise<BoundDispatchOperation | null> {
    const intent = await this.db.agentPaymentIntent.findFirst({
      where: { id: args.id, pid: args.pid },
      select: { id: true, dispatchClaimId: true },
    });
    if (!intent || intent.dispatchClaimId !== args.dispatchClaimId) return null;
    const attempt = await this.db.agentPaymentAttempt.findFirst({
      where: { intentId: args.id, dispatchClaimId: args.dispatchClaimId },
    });
    if (!attempt?.boundOperationHash) return null;
    return {
      operationHash: attempt.boundOperationHash,
      operation: attempt.boundOperation,
      chainTxHash: attempt.chainTxHash,
      signedOperationRef: attempt.signedOperationRef,
    };
  }

  /**
   * N3: close a claimed attempt for a proven pre-signature rejection ONLY while
   * no signed operation has been admitted. An admitted claim (bound operation,
   * sendAdmittedAt, or any attached broadcast ref) records a cancellation
   * incident event and stays submitting for reconciliation — never failed.
   * CAS under a row lock so admission/abandon races serialize.
   */
  async abandonDispatchClaim(args: AbandonDispatchClaimArgs): Promise<AbandonDispatchClaimResult | null> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM agent_payment_intents WHERE id = ${args.id} AND pid = ${args.pid} FOR UPDATE`;
      const intent = await tx.agentPaymentIntent.findFirst({
        where: {
          id: args.id,
          pid: args.pid,
          status: "submitting",
          version: args.expectedVersion,
          dispatchClaimId: args.dispatchClaimId,
        },
      });
      if (!intent) return null;
      const attempt = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.id, dispatchClaimId: args.dispatchClaimId },
      });
      const admitted =
        Boolean(intent.chainTxHash || intent.signedOperationRef) ||
        Boolean(
          attempt &&
            (attempt.boundOperationHash ||
              attempt.sendAdmittedAt ||
              attempt.chainTxHash ||
              attempt.signedOperationRef),
        );
      if (admitted) {
        await tx.agentPaymentEvent.create({
          data: {
            intentId: args.id,
            ...(attempt ? { attemptId: attempt.id } : {}),
            type: "dispatch_abandonment_reported",
            actor: "user",
            data: {
              reason: "signer_rejected",
              dispatchClaimId: args.dispatchClaimId,
              disposition: "admitted_incident",
            },
          },
        });
        return { status: "admitted", intent, attempt };
      }
      const updated = await tx.agentPaymentIntent.updateMany({
        where: {
          id: args.id,
          pid: args.pid,
          status: "submitting",
          version: args.expectedVersion,
          dispatchClaimId: args.dispatchClaimId,
        },
        data: {
          status: "failed",
          version: { increment: 1 },
          failedAt: args.now,
          outcome: {
            state: "failed",
            corroborated: false,
            reason: "signer_rejected",
            observedAt: args.now.toISOString(),
          } as Prisma.InputJsonValue,
          updatedAt: args.now,
        },
      });
      if (updated.count === 0) return null;
      if (attempt) {
        await tx.agentPaymentAttempt.update({
          where: { id: attempt.id },
          data: { status: "failed", updatedAt: args.now },
        });
      }
      const latest = await tx.agentPaymentIntent.findUniqueOrThrow({ where: { id: args.id } });
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          ...(attempt ? { attemptId: attempt.id } : {}),
          type: "dispatch_abandoned",
          actor: "user",
          data: { reason: "signer_rejected", dispatchClaimId: args.dispatchClaimId },
        },
      });
      const updatedAttempt = attempt
        ? await tx.agentPaymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
        : null;
      return { status: "abandoned", intent: latest, attempt: updatedAttempt };
    });
  }

  /**
   * H2.1 / N5: attach corroborated provider evidence to an existing dispatch
   * claim (lost response / failed broadcast attach). Never creates a claim or a
   * new attempt; CAS on submitting + version + claim. Validated source refs
   * are persisted on BOTH the intent and the claimed attempt in one transaction.
   */
  async attachProviderEvidence(args: AttachProviderEvidenceArgs): Promise<{
    intent: AgentPaymentIntentRow;
    attempt: AgentPaymentAttemptRow | null;
  } | null> {
    return this.db.$transaction(async (tx) => {
      const updated = await tx.agentPaymentIntent.updateMany({
        where: {
          id: args.id,
          pid: args.pid,
          status: "submitting",
          version: args.expectedVersion,
          dispatchClaimId: args.dispatchClaimId,
        },
        data: {
          ...args.data,
          ...(args.chainTxHash ? { chainTxHash: args.chainTxHash } : {}),
          ...(args.signedOperationRef ? { signedOperationRef: args.signedOperationRef } : {}),
          status: args.nextStatus,
          version: { increment: 1 },
          updatedAt: args.now,
        },
      });
      if (updated.count === 0) return null;
      const attempt = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.id, dispatchClaimId: args.dispatchClaimId },
      });
      if (attempt) {
        await tx.agentPaymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status: args.nextStatus,
            ...(args.chainTxHash ? { chainTxHash: args.chainTxHash } : {}),
            ...(args.signedOperationRef ? { signedOperationRef: args.signedOperationRef } : {}),
            updatedAt: args.now,
          },
        });
      }
      const intent = await tx.agentPaymentIntent.findUniqueOrThrow({ where: { id: args.id } });
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.id,
          ...(attempt ? { attemptId: attempt.id } : {}),
          type: args.event.type,
          actor: "provider",
          data: args.event.data,
        },
      });
      const updatedAttempt = attempt
        ? await tx.agentPaymentAttempt.findFirst({ where: { id: attempt.id } })
        : null;
      return { intent, attempt: updatedAttempt };
    });
  }

  async findLatestDispatchAttempt(intentId: string): Promise<AgentPaymentAttemptRow | null> {
    return this.db.agentPaymentAttempt.findFirst({
      where: { intentId, kind: "dispatch" },
      orderBy: { attemptNo: "desc" },
    });
  }

  async recordReconciliationAttempt(args: RecordReconciliationArgs): Promise<AgentPaymentAttemptRow> {
    return this.db.$transaction(async (tx) => {
      // M4: serialize attempt numbering per intent (same FOR UPDATE pattern as
      // claimDispatchWithPolicy) so concurrent GET-path reconciles cannot both
      // read max(attemptNo) and collide on @@unique([intentId, attemptNo]).
      await tx.$queryRaw`SELECT id FROM agent_payment_intents WHERE id = ${args.intentId} FOR UPDATE`;
      const last = await tx.agentPaymentAttempt.findFirst({
        where: { intentId: args.intentId },
        orderBy: { attemptNo: "desc" },
        select: { attemptNo: true },
      });
      const attempt = await tx.agentPaymentAttempt.create({
        data: {
          intentId: args.intentId,
          attemptNo: (last?.attemptNo ?? 0) + 1,
          kind: args.kind,
          status: args.status,
          chainTxHash: args.chainTxHash ?? null,
          providerRef: args.providerRef ?? null,
          data: args.data,
        },
      });
      await tx.agentPaymentEvent.create({
        data: {
          intentId: args.intentId,
          attemptId: attempt.id,
          type: args.event.type,
          actor: args.event.actor,
          data: args.event.data,
        },
      });
      return attempt;
    });
  }

  async updateLatestDispatchAttempt(intentId: string, status: string): Promise<void> {
    const latest = await this.db.agentPaymentAttempt.findFirst({
      where: { intentId, kind: "dispatch" },
      orderBy: { attemptNo: "desc" },
      select: { id: true },
    });
    if (!latest) return;
    await this.db.agentPaymentAttempt.update({
      where: { id: latest.id },
      data: { status, updatedAt: new Date() },
    });
  }

  async findAttempts(intentId: string): Promise<AgentPaymentAttemptRow[]> {
    return this.db.agentPaymentAttempt.findMany({ where: { intentId }, orderBy: { attemptNo: "asc" } });
  }

  async latestEventByType(intentId: string, type: string): Promise<AgentPaymentEventRow | null> {
    return this.db.agentPaymentEvent.findFirst({
      where: { intentId, type },
      orderBy: [{ createdAt: "desc" }],
    });
  }

  async listEvents(intentId: string, take = 200): Promise<AgentPaymentEventRow[]> {
    return this.db.agentPaymentEvent.findMany({
      where: { intentId },
      orderBy: [{ createdAt: "asc" }],
      take,
    });
  }

  async findIdentityStatus(pid: string): Promise<string | null> {
    const identity = await this.db.identity.findUnique({ where: { pid }, select: { status: true } });
    return identity?.status ?? null;
  }

  async findGrant(grantId: string): Promise<AgentPaymentGrantRow | null> {
    return this.db.mcpOAuthGrant.findUnique({
      where: { id: grantId },
      select: { id: true, pid: true, clientId: true, resource: true, scopes: true, accountIds: true, status: true },
    });
  }

  async findSourceAccount(pid: string, id: string): Promise<AgentPaymentSourceRow | null> {
    return this.db.chainAccount.findFirst({
      where: { id, pid },
      select: {
        id: true,
        pid: true,
        chainId: true,
        address: true,
        accountType: true,
        status: true,
        chain: { select: { namespace: true, reference: true, isActive: true } },
      },
    });
  }

  async countOpenIntents(pid: string, clientId: string, statuses: AgentPaymentStatus[]): Promise<number> {
    return this.db.agentPaymentIntent.count({ where: { pid, clientId, status: { in: statuses } } });
  }

  /** Atomically count unexpired open intents + create (serialized per PID + client). */
  async createIntentWithQuota(
    data: Prisma.AgentPaymentIntentUncheckedCreateInput,
    event: CreateIntentEvent,
    args: CreateIntentQuotaArgs,
  ): Promise<AgentPaymentIntentRow | null> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${args.pid}:${args.clientId}`}, 0))`;
      const or: Prisma.AgentPaymentIntentWhereInput[] = [];
      for (const status of args.statuses) {
        if (status === "submitting") or.push({ status });
        else if (status === "approved") {
          or.push({
            status,
            expiresAt: { gt: args.now },
            OR: [{ executionExpiresAt: null }, { executionExpiresAt: { gt: args.now } }],
          });
        } else if (status === "preparing" || status === "pending_approval") {
          or.push({ status, expiresAt: { gt: args.now } });
        } else {
          or.push({ status });
        }
      }
      const open = await tx.agentPaymentIntent.count({
        where: { pid: args.pid, clientId: args.clientId, OR: or },
      });
      if (open >= args.maxOpen) return null;
      const intent = await tx.agentPaymentIntent.create({ data });
      await tx.agentPaymentEvent.create({
        data: { intentId: intent.id, type: event.type, actor: event.actor, data: event.data },
      });
      return intent;
    });
  }

  /** Open rows whose review/preparing deadline elapsed (never funded attempts). */
  async findElapsedOpenIntents(scope: ElapsedOpenScope): Promise<AgentPaymentIntentRow[]> {
    return this.db.agentPaymentIntent.findMany({
      where: {
        pid: scope.pid,
        ...(scope.clientId ? { clientId: scope.clientId } : {}),
        ...(scope.grantId ? { grantId: scope.grantId } : {}),
        status: { in: ["preparing", "pending_approval", "approved"] },
        OR: [
          { expiresAt: { lte: scope.now } },
          { status: "approved", executionExpiresAt: { lte: scope.now } },
        ],
      },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
      take: scope.limit ?? 100,
    });
  }

  async listUserIntents(
    pid: string,
    cursor: string | undefined,
    take: number,
  ): Promise<PhaseListResult<AgentPaymentIntentRow>> {
    return this.listScopedIntents({ pid }, cursor, take);
  }

  async listAgentIntents(
    pid: string,
    clientId: string,
    grantId: string,
    cursor: string | undefined,
    take: number,
  ): Promise<PhaseListResult<AgentPaymentIntentRow>> {
    return this.listScopedIntents({ pid, clientId, grantId }, cursor, take);
  }

  private async listScopedIntents(
    scope: { pid: string; clientId?: string; grantId?: string },
    cursor: string | undefined,
    take: number,
  ): Promise<PhaseListResult<AgentPaymentIntentRow>> {
    let anchor: { id: string; createdAt: Date } | null = null;
    if (cursor) {
      anchor = await this.db.agentPaymentIntent.findFirst({
        where: { id: cursor, ...scope },
        select: { id: true, createdAt: true },
      });
      if (!anchor) return { rows: [], nextCursor: null };
    }
    const rows = await this.db.agentPaymentIntent.findMany({
      where: {
        ...scope,
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: anchor.createdAt } },
                { createdAt: anchor.createdAt, id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: take + 1,
    });
    return {
      rows: rows.slice(0, take),
      nextCursor: rows.length > take ? rows[take - 1].id : null,
    };
  }
}
