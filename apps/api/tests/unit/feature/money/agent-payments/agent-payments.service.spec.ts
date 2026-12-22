import { Prisma } from "@prisma/client";
import type {
  AgentPaymentCaller,
  AgentPaymentRequestInput,
} from "@peridotvault/pid-types";
import { AgentPaymentsService } from "../../../../../src/modules/money/services/agent-payments/agent-payments.service";
import { AgentPaymentDispatchGate } from "../../../../../src/modules/money/services/agent-payments/agent-payment-dispatch.gate";
import {
  AgentPaymentGateError,
  baseUnitsString,
  evaluateAgentPaymentDispatch,
} from "../../../../../src/shared/agent-payment-dispatch";
import { AgentPaymentError } from "../../../../../src/shared/agent-payments";
import { MockPaymentProvider } from "../../../../../src/integrations/payments/mock-payment-provider";
import { PaymentProviderError } from "../../../../../src/integrations/payments/payment-provider";
import { readNearIntentsConfig } from "../../../../../src/integrations/payments/near-intents-config";
import { NearIntentsPaymentProvider } from "../../../../../src/integrations/payments/near-intents-provider";
import type {
  AgentPaymentGrantRow,
  AgentPaymentSourceRow,
} from "../../../../../src/modules/money/repositories/agent-payments/agent-payments.repository";

const PID = "ifal@pid";
const OTHER_PID = "other@pid";
const CLIENT = "claude";
const GRANT = "11111111-1111-4111-8111-111111111111";
const OTHER_GRANT = "33333333-3333-4333-8333-333333333333";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const UNGRANTED_SOURCE_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_SOURCE_ID = "55555555-5555-4555-8555-555555555555";
const SOURCE_ADDRESS = `0x${"a".repeat(40)}`;
const UNGRANTED_ADDRESS = `0x${"d".repeat(40)}`;
const OTHER_ADDRESS = `0x${"e".repeat(40)}`;
const RECIPIENT = `0x${"b".repeat(40)}`;
const CHAIN = "eip155:56";
const ASSET = "eip155:56/slip44:60";
const RESOURCE = "https://api.peridot.id/mcp";

type IntentRow = Record<string, any>;

class P2002 extends Prisma.PrismaClientKnownRequestError {
  constructor() {
    super("Unique constraint failed", { code: "P2002", clientVersion: "test" });
  }
}

class FakeRepo {
  intents = new Map<string, IntentRow>();
  attempts: Array<Record<string, any>> = [];
  events: Array<Record<string, any>> = [];
  identities = new Map<string, string>([[PID, "active"], [OTHER_PID, "active"]]);
  grants = new Map<string, AgentPaymentGrantRow>();
  sources = new Map<string, AgentPaymentSourceRow>();
  private counter = 0;

  nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${String(this.counter).padStart(4, "0")}`;
  }

  async findByIdempotency(scope: {
    pid: string;
    clientId: string;
    grantId: string;
    environment: string;
    idempotencyKey: string;
  }) {
    for (const row of this.intents.values()) {
      if (
        row.pid === scope.pid &&
        row.clientId === scope.clientId &&
        row.grantId === scope.grantId &&
        row.environment === scope.environment &&
        row.idempotencyKey === scope.idempotencyKey
      ) {
        return structuredClone(row);
      }
    }
    return null;
  }

  async createIntentWithEvent(data: Record<string, any>, event: Record<string, any>) {
    for (const row of this.intents.values()) {
      if (
        row.pid === data.pid &&
        row.clientId === data.clientId &&
        row.grantId === data.grantId &&
        row.environment === data.environment &&
        row.idempotencyKey === data.idempotencyKey
      ) {
        throw new P2002();
      }
    }
    const now = new Date();
    const id = data.id ?? this.nextId("intent");
    const row: IntentRow = {
      providerQuoteId: null,
      providerQuoteVersion: null,
      providerRef: null,
      quote: null,
      depositAddress: null,
      refundAddress: null,
      feeAsset: null,
      feeAmount: null,
      maxFeeAmount: null,
      sourceAmount: null,
      destinationAmount: null,
      destinationMinAmount: null,
      approvalDigest: null,
      fundingPlan: null,
      dispatchClaimId: null,
      signedOperationRef: null,
      chainTxHash: null,
      outcome: null,
      quoteExpiresAt: null,
      executionExpiresAt: null,
      approvedAt: null,
      rejectedAt: null,
      cancelledAt: null,
      completedAt: null,
      refundedAt: null,
      failedAt: null,
      version: 1,
      status: "preparing",
      ...data,
      id,
      createdAt: now,
      updatedAt: now,
    };
    this.intents.set(id, row);
    this.events.push({
      id: this.nextId("evt"),
      intentId: id,
      attemptId: null,
      type: event.type,
      actor: event.actor,
      data: event.data,
      createdAt: now,
    });
    return structuredClone(row);
  }

  async findById(id: string) {
    const row = this.intents.get(id);
    return row ? structuredClone(row) : null;
  }

  async findUserIntent(pid: string, id: string) {
    const row = this.intents.get(id);
    return row && row.pid === pid ? structuredClone(row) : null;
  }

  async findAgentIntent(pid: string, clientId: string, grantId: string, id: string) {
    const row = this.intents.get(id);
    return row && row.pid === pid && row.clientId === clientId && row.grantId === grantId
      ? structuredClone(row)
      : null;
  }

  async transitionIntent(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row) return null;
    if (args.pid !== undefined && row.pid !== args.pid) return null;
    if (row.version !== args.expectedVersion) return null;
    if (!args.from.includes(row.status)) return null;
    const extra = args.extraWhere ?? {};
    if (extra.dispatchClaimIdNull && row.dispatchClaimId !== null) return null;
    if (extra.expiresAtGt && !(row.expiresAt.getTime() > extra.expiresAtGt.getTime())) return null;
    if (
      extra.executionExpiresAtGt &&
      row.executionExpiresAt &&
      !(row.executionExpiresAt.getTime() > extra.executionExpiresAtGt.getTime())
    ) {
      return null;
    }
    Object.assign(row, args.data);
    row.version = row.version + 1;
    row.updatedAt = new Date();
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: args.event.attemptId ?? null,
      type: args.event.type,
      actor: args.event.actor,
      data: args.event.data,
      createdAt: new Date(),
    });
    return structuredClone(row);
  }

  async claimDispatch(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row) return null;
    if (row.pid !== args.pid || row.status !== "approved" || row.version !== args.expectedVersion) return null;
    if (row.dispatchClaimId !== null) return null;
    if (!(row.expiresAt.getTime() > args.now.getTime())) return null;
    if (row.executionExpiresAt && !(row.executionExpiresAt.getTime() > args.now.getTime())) return null;
    row.status = "submitting";
    row.version += 1;
    row.dispatchClaimId = args.dispatchClaimId;
    row.signedOperationRef = args.signedOperationRef;
    row.chainTxHash = args.chainTxHash;
    row.updatedAt = args.now;
    const attemptNo =
      Math.max(0, ...this.attempts.filter((a) => a.intentId === row.id).map((a) => a.attemptNo)) + 1;
    const attempt = {
      id: this.nextId("att"),
      intentId: row.id,
      attemptNo,
      kind: "dispatch",
      dispatchClaimId: args.dispatchClaimId,
      status: "submitted",
      chainTxHash: args.chainTxHash,
      signedOperationRef: args.signedOperationRef,
      providerRef: row.providerRef,
      data: {},
      createdAt: args.now,
      updatedAt: args.now,
    };
    this.attempts.push(attempt);
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt.id,
      type: "dispatch_claimed",
      actor: "user",
      data: {},
      createdAt: args.now,
    });
    return { intent: structuredClone(row), attempt: structuredClone(attempt) };
  }

  private policyFor(row: IntentRow) {
    const grant = this.grants.get(row.grantId) ?? null;
    const source = this.sources.get(row.sourceAccountId) ?? null;
    return {
      intent: {
        id: row.id,
        pid: row.pid,
        clientId: row.clientId,
        grantId: row.grantId,
        resource: row.resource,
        status: row.status,
        version: row.version,
        approvalDigest: row.approvalDigest ?? null,
        fundingPlan: row.fundingPlan ?? null,
        sourceAccountId: row.sourceAccountId,
        sourceAddress: row.sourceAddress,
        sourceChain: row.sourceChain,
        sourceAsset: row.sourceAsset,
        destinationChain: row.destinationChain,
        destinationAsset: row.destinationAsset,
        provider: row.provider,
        providerVersion: row.providerVersion,
        quoteExpiresAt: row.quoteExpiresAt ?? null,
        expiresAt: row.expiresAt,
        executionExpiresAt: row.executionExpiresAt ?? null,
        dispatchClaimId: row.dispatchClaimId ?? null,
        depositAddress: row.depositAddress ?? null,
      },
      identityStatus: this.identities.get(row.pid) ?? null,
      grant: grant ? structuredClone(grant) : null,
      source: source
        ? { ...structuredClone(source), chain: { ...source.chain } }
        : null,
      killSwitchEnabled: false,
      mockExecutionEnabled: false,
      providerSimulated: false,
      providerCaps: null,
    };
  }

  async loadDispatchContext(intentId: string, pid?: string) {
    const row = this.intents.get(intentId);
    if (!row || (pid && row.pid !== pid)) return null;
    return { intent: structuredClone(row), policy: this.policyFor(row) };
  }

  async claimDispatchWithPolicy(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row || row.pid !== args.pid) {
      throw new AgentPaymentGateError("not_found", "payment_not_found", "Payment not found");
    }
    const policy = this.policyFor(row);
    const evaluation = evaluateAgentPaymentDispatch({
      ...(policy as any),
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
    if (!evaluation.ok) throw evaluation.error as AgentPaymentGateError;
    row.status = "submitting";
    row.version += 1;
    row.dispatchClaimId = args.dispatchClaimId;
    row.updatedAt = args.now;
    const attemptNo =
      Math.max(0, ...this.attempts.filter((a) => a.intentId === row.id).map((a) => a.attemptNo)) + 1;
    const attempt = {
      id: this.nextId("att"),
      intentId: row.id,
      attemptNo,
      kind: "dispatch",
      dispatchClaimId: args.dispatchClaimId,
      status: "claimed",
      chainTxHash: null,
      signedOperationRef: null,
      boundOperationHash: null,
      boundOperation: null,
      sendAdmittedAt: null,
      providerRef: row.providerRef ?? null,
      data: {},
      createdAt: args.now,
      updatedAt: args.now,
    };
    this.attempts.push(attempt);
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt.id,
      type: "dispatch_claimed",
      actor: "user",
      data: { dispatchClaimId: args.dispatchClaimId, attemptNo },
      createdAt: args.now,
    });
    return { intent: structuredClone(row), attempt: structuredClone(attempt) };
  }

  async findDispatchAttemptByClaim(claimId: string) {
    const attempt = this.attempts.find((a) => a.dispatchClaimId === claimId) ?? null;
    return attempt ? structuredClone(attempt) : null;
  }

  async findBoundDispatchOperation(args: { id: string; pid: string; dispatchClaimId: string }) {
    const row = this.intents.get(args.id);
    if (!row || row.pid !== args.pid || row.dispatchClaimId !== args.dispatchClaimId) return null;
    const attempt = this.attempts.find(
      (a) => a.intentId === args.id && a.dispatchClaimId === args.dispatchClaimId,
    );
    if (!attempt?.boundOperationHash) return null;
    return {
      operationHash: attempt.boundOperationHash,
      operation: attempt.boundOperation,
      chainTxHash: attempt.chainTxHash,
      signedOperationRef: attempt.signedOperationRef,
    };
  }

  async recordDispatchAbandonmentIncident(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row || row.pid !== args.pid || row.dispatchClaimId !== args.dispatchClaimId) return false;
    const attempt = this.attempts.find(
      (a) => a.intentId === row.id && a.dispatchClaimId === args.dispatchClaimId,
    );
    const admitted =
      Boolean(row.chainTxHash || row.signedOperationRef) ||
      Boolean(
        attempt &&
          (attempt.boundOperationHash ||
            attempt.sendAdmittedAt ||
            attempt.chainTxHash ||
            attempt.signedOperationRef),
      );
    if (!admitted) return false;
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt?.id ?? null,
      type: "dispatch_abandonment_reported",
      actor: "user",
      data: {
        reason: "signer_rejected",
        dispatchClaimId: args.dispatchClaimId,
        disposition: "admitted_incident",
      },
      createdAt: args.now,
    });
    return true;
  }

  async admitDispatchOperation(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row || row.pid !== args.pid) {
      throw new AgentPaymentGateError("not_found", "payment_not_found", "Payment not found");
    }
    if (row.status !== "submitting" || row.dispatchClaimId !== args.dispatchClaimId) {
      throw new AgentPaymentGateError("conflict", "already_dispatched", "Payment dispatch claim is not active");
    }
    if (row.version !== args.expectedVersion) {
      throw new AgentPaymentGateError("conflict", "stale_version", "Payment version is stale — refresh and review again");
    }
    if (
      row.expiresAt.getTime() <= args.now.getTime() ||
      (row.executionExpiresAt && row.executionExpiresAt.getTime() <= args.now.getTime()) ||
      (row.quoteExpiresAt && row.quoteExpiresAt.getTime() <= args.now.getTime())
    ) {
      throw new AgentPaymentGateError("conflict", "expired", "Payment request has expired");
    }
    const attempt = this.attempts.find(
      (a) => a.intentId === row.id && a.dispatchClaimId === args.dispatchClaimId,
    );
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
      return { intent: structuredClone(row), attempt: structuredClone(attempt), replay: true };
    }
    if (
      row.chainTxHash ||
      row.signedOperationRef ||
      attempt.chainTxHash ||
      attempt.signedOperationRef ||
      attempt.sendAdmittedAt
    ) {
      throw new AgentPaymentGateError("conflict", "claim_bound", "Payment dispatch claim is already bound");
    }
    attempt.boundOperationHash = args.operationHash;
    attempt.boundOperation = args.operation;
    attempt.sendAdmittedAt = args.now;
    attempt.updatedAt = args.now;
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt.id,
      type: "dispatch_operation_admitted",
      actor: "user",
      data: { dispatchClaimId: args.dispatchClaimId, operationHash: args.operationHash },
      createdAt: args.now,
    });
    return { intent: structuredClone(row), attempt: structuredClone(attempt), replay: false };
  }

  async abandonDispatchClaim(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row) return null;
    if (
      row.pid !== args.pid ||
      row.status !== "submitting" ||
      row.version !== args.expectedVersion ||
      row.dispatchClaimId !== args.dispatchClaimId
    ) {
      return null;
    }
    const attempt =
      this.attempts.find((a) => a.intentId === row.id && a.dispatchClaimId === args.dispatchClaimId) ?? null;
    const admitted =
      Boolean(row.chainTxHash || row.signedOperationRef) ||
      Boolean(
        attempt &&
          (attempt.boundOperationHash ||
            attempt.sendAdmittedAt ||
            attempt.chainTxHash ||
            attempt.signedOperationRef),
      );
    if (admitted) {
      this.events.push({
        id: this.nextId("evt"),
        intentId: row.id,
        attemptId: attempt?.id ?? null,
        type: "dispatch_abandonment_reported",
        actor: "user",
        data: {
          reason: "signer_rejected",
          dispatchClaimId: args.dispatchClaimId,
          disposition: "admitted_incident",
        },
        createdAt: args.now,
      });
      return { status: "admitted", intent: structuredClone(row), attempt: attempt ? structuredClone(attempt) : null };
    }
    row.status = "failed";
    row.version += 1;
    row.failedAt = args.now;
    row.outcome = {
      state: "failed",
      corroborated: false,
      reason: "signer_rejected",
      observedAt: args.now.toISOString(),
    };
    row.updatedAt = args.now;
    if (attempt) {
      attempt.status = "failed";
      attempt.updatedAt = args.now;
    }
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt?.id ?? null,
      type: "dispatch_abandoned",
      actor: "user",
      data: { reason: "signer_rejected", dispatchClaimId: args.dispatchClaimId },
      createdAt: args.now,
    });
    return { status: "abandoned", intent: structuredClone(row), attempt: attempt ? structuredClone(attempt) : null };
  }

  async attachProviderEvidence(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row) return null;
    if (
      row.pid !== args.pid ||
      row.status !== "submitting" ||
      row.version !== args.expectedVersion ||
      row.dispatchClaimId !== args.dispatchClaimId
    ) {
      return null;
    }
    Object.assign(row, args.data);
    row.status = args.nextStatus;
    row.version += 1;
    if (args.chainTxHash) row.chainTxHash = args.chainTxHash;
    if (args.signedOperationRef) row.signedOperationRef = args.signedOperationRef;
    row.updatedAt = args.now;
    const attempt =
      this.attempts.find((a) => a.intentId === row.id && a.dispatchClaimId === args.dispatchClaimId) ?? null;
    if (attempt) {
      attempt.status = args.nextStatus;
      if (args.chainTxHash) attempt.chainTxHash = args.chainTxHash;
      if (args.signedOperationRef) attempt.signedOperationRef = args.signedOperationRef;
      attempt.updatedAt = args.now;
    }
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt?.id ?? null,
      type: args.event.type,
      actor: "provider",
      data: args.event.data,
      createdAt: args.now,
    });
    return { intent: structuredClone(row), attempt: attempt ? structuredClone(attempt) : null };
  }

  async findLatestDispatchAttempt(intentId: string) {
    const matching = this.attempts
      .filter((a) => a.intentId === intentId && a.kind === "dispatch")
      .sort((a, b) => b.attemptNo - a.attemptNo);
    return matching[0] ? structuredClone(matching[0]) : null;
  }

  async completeDispatchClaim(args: Record<string, any>) {
    const row = this.intents.get(args.id);
    if (!row || row.pid !== args.pid) return null;
    if (
      row.status !== "submitting" ||
      row.version !== args.expectedVersion ||
      row.dispatchClaimId !== args.dispatchClaimId
    ) {
      return null;
    }
    row.status = "submitted";
    row.version += 1;
    row.signedOperationRef = args.signedOperationRef;
    row.chainTxHash = args.chainTxHash;
    row.updatedAt = args.now;
    const attempt =
      this.attempts.find((a) => a.intentId === row.id && a.dispatchClaimId === args.dispatchClaimId) ?? null;
    if (attempt) {
      attempt.status = "submitted";
      attempt.signedOperationRef = args.signedOperationRef;
      attempt.chainTxHash = args.chainTxHash;
      attempt.updatedAt = args.now;
    }
    this.events.push({
      id: this.nextId("evt"),
      intentId: row.id,
      attemptId: attempt?.id ?? null,
      type: "submitted",
      actor: "user",
      data: { chainTxHash: args.chainTxHash },
      createdAt: args.now,
    });
    return { intent: structuredClone(row), attempt: attempt ? structuredClone(attempt) : null };
  }

  async createIntentWithQuota(data: Record<string, any>, event: Record<string, any>, args: Record<string, any>) {
    const isOpen = (row: IntentRow): boolean => {
      if (!args.statuses.includes(row.status)) return false;
      if (row.status === "submitting") return true;
      if (row.status === "preparing" || row.status === "pending_approval") {
        return row.expiresAt.getTime() > args.now.getTime();
      }
      if (row.status === "approved") {
        return (
          row.expiresAt.getTime() > args.now.getTime() &&
          (!row.executionExpiresAt || row.executionExpiresAt.getTime() > args.now.getTime())
        );
      }
      return true;
    };
    const open = [...this.intents.values()].filter(
      (row) => row.pid === args.pid && row.clientId === args.clientId && isOpen(row),
    ).length;
    if (open >= args.maxOpen) return null;
    return this.createIntentWithEvent(data, event);
  }

  async findElapsedOpenIntents(scope: Record<string, any>) {
    const limit = scope.limit ?? 100;
    return [...this.intents.values()]
      .filter(
        (row) =>
          row.pid === scope.pid &&
          (!scope.clientId || row.clientId === scope.clientId) &&
          (!scope.grantId || row.grantId === scope.grantId) &&
          ["preparing", "pending_approval", "approved"].includes(row.status) &&
          (row.expiresAt.getTime() <= scope.now.getTime() ||
            (row.status === "approved" &&
              row.executionExpiresAt &&
              row.executionExpiresAt.getTime() <= scope.now.getTime())),
      )
      .slice(0, limit)
      .map((row) => structuredClone(row));
  }

  async recordReconciliationAttempt(args: Record<string, any>) {
    const attemptNo =
      Math.max(0, ...this.attempts.filter((a) => a.intentId === args.intentId).map((a) => a.attemptNo)) + 1;
    const attempt = {
      id: this.nextId("att"),
      intentId: args.intentId,
      attemptNo,
      kind: args.kind,
      dispatchClaimId: null,
      status: args.status,
      chainTxHash: args.chainTxHash ?? null,
      signedOperationRef: null,
      providerRef: args.providerRef ?? null,
      data: args.data,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.attempts.push(attempt);
    this.events.push({
      id: this.nextId("evt"),
      intentId: args.intentId,
      attemptId: attempt.id,
      type: args.event.type,
      actor: args.event.actor,
      data: args.event.data,
      createdAt: new Date(),
    });
    return structuredClone(attempt);
  }

  async updateLatestDispatchAttempt(intentId: string, status: string) {
    const matching = this.attempts
      .filter((a) => a.intentId === intentId && a.kind === "dispatch")
      .sort((a, b) => b.attemptNo - a.attemptNo);
    if (matching[0]) matching[0].status = status;
  }

  async findAttempts(intentId: string) {
    return this.attempts
      .filter((a) => a.intentId === intentId)
      .sort((a, b) => a.attemptNo - b.attemptNo)
      .map((a) => structuredClone(a));
  }

  async latestEventByType(intentId: string, type: string) {
    const matching = this.events.filter((e) => e.intentId === intentId && e.type === type);
    return matching.length ? structuredClone(matching[matching.length - 1]) : null;
  }

  async listEvents(intentId: string, take = 200) {
    return this.events
      .filter((e) => e.intentId === intentId)
      .slice(0, take)
      .map((e) => structuredClone(e));
  }

  async findIdentityStatus(pid: string) {
    return this.identities.get(pid) ?? null;
  }

  async findGrant(grantId: string) {
    const grant = this.grants.get(grantId);
    return grant ? structuredClone(grant) : null;
  }

  async findSourceAccount(pid: string, id: string) {
    const source = this.sources.get(id);
    return source && source.pid === pid ? structuredClone(source) : null;
  }

  async countOpenIntents(pid: string, clientId: string, statuses: string[]) {
    return [...this.intents.values()].filter(
      (r) => r.pid === pid && r.clientId === clientId && statuses.includes(r.status),
    ).length;
  }

  async listUserIntents(pid: string, cursor: string | undefined, take: number) {
    return this.listScoped({ pid }, cursor, take);
  }

  async listAgentIntents(pid: string, clientId: string, grantId: string, cursor: string | undefined, take: number) {
    return this.listScoped({ pid, clientId, grantId }, cursor, take);
  }

  private async listScoped(
    scope: { pid: string; clientId?: string; grantId?: string },
    cursor: string | undefined,
    take: number,
  ) {
    let rows = [...this.intents.values()].filter(
      (r) =>
        r.pid === scope.pid &&
        (scope.clientId === undefined || r.clientId === scope.clientId) &&
        (scope.grantId === undefined || r.grantId === scope.grantId),
    );
    rows.sort((a, b) => {
      const diff = b.createdAt.getTime() - a.createdAt.getTime();
      return diff !== 0 ? diff : b.id.localeCompare(a.id);
    });
    if (cursor) {
      const anchor = rows.find((r) => r.id === cursor);
      if (!anchor) return { rows: [], nextCursor: null };
      const index = rows.indexOf(anchor);
      rows = rows.slice(index + 1);
    }
    const page = rows.slice(0, take);
    return {
      rows: page.map((r) => structuredClone(r)),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
    };
  }
}

function makeGrant(overrides: Partial<AgentPaymentGrantRow> = {}): AgentPaymentGrantRow {
  return {
    id: GRANT,
    pid: PID,
    clientId: CLIENT,
    resource: RESOURCE,
    scopes: ["wallet:read", "payments:read", "payments:request"],
    accountIds: [SOURCE_ID],
    status: "active",
    ...overrides,
  };
}

function makeSource(overrides: Partial<AgentPaymentSourceRow> = {}): AgentPaymentSourceRow {
  return {
    id: SOURCE_ID,
    pid: PID,
    chainId: "chain-bsc",
    address: SOURCE_ADDRESS,
    accountType: "smart_account",
    status: "active",
    chain: { namespace: "eip155", reference: "56", isActive: true },
    ...overrides,
  };
}

function setup(overrides: { provider?: MockPaymentProvider; config?: Record<string, string | undefined> } = {}) {
  const repo = new FakeRepo();
  repo.grants.set(GRANT, makeGrant());
  repo.sources.set(SOURCE_ID, makeSource());
  repo.sources.set(
    UNGRANTED_SOURCE_ID,
    makeSource({ id: UNGRANTED_SOURCE_ID, address: UNGRANTED_ADDRESS }),
  );
  repo.sources.set(
    OTHER_SOURCE_ID,
    makeSource({ id: OTHER_SOURCE_ID, pid: OTHER_PID, address: OTHER_ADDRESS }),
  );
  const provider = overrides.provider ?? new MockPaymentProvider();
  const values: Record<string, string | undefined> = {
    API_URL: "https://api.peridot.id",
    WALLET_URL: "https://peridot.id",
    PID_NETWORK: "mainnet",
    PID_AGENT_PAYMENTS_ENABLED: "true",
    PID_AGENT_PAYMENTS_MOCK_EXECUTION: "true",
    ...overrides.config,
  };
  const config = {
    get: jest.fn((key: string, def?: string) => (key in values ? values[key] : def)),
  };
  const security = { log: jest.fn(async () => undefined) };
  const gate = new AgentPaymentDispatchGate(repo as any, provider, config as any);
  const service = new AgentPaymentsService(
    repo as any,
    provider,
    config as any,
    security as any,
    gate,
  );
  return { repo, provider, config, security, service, values, gate };
}

const CALLER: AgentPaymentCaller = { pid: PID, clientId: CLIENT, grantId: GRANT };

function requestInput(overrides: Partial<AgentPaymentRequestInput> = {}): AgentPaymentRequestInput {
  return {
    idempotencyKey: "idem-key-0001",
    sourceRef: SOURCE_ID,
    sourceChain: CHAIN,
    sourceAsset: ASSET,
    amount: "1000000000000000000",
    amountMode: "exact_in",
    destinationChain: CHAIN,
    destinationAsset: ASSET,
    recipient: RECIPIENT,
    purpose: "Pay for RPC credits",
    privacyMode: "basic",
    expiresInSeconds: 600,
    ...overrides,
  };
}

async function pending(service: AgentPaymentsService, overrides: Partial<AgentPaymentRequestInput> = {}) {
  return service.requestPayment(CALLER, requestInput(overrides));
}

async function approved(service: AgentPaymentsService, overrides: Partial<AgentPaymentRequestInput> = {}) {
  const created = await pending(service, overrides);
  const view = await service.getUserPayment(PID, created.id);
  const approval = await service.approvePayment(PID, created.id, {
    expectedVersion: view.version,
    expectedDigest: view.approvalDigest as string,
  });
  return { id: created.id, view, approval, txHash: `0x${"c".repeat(64)}` };
}

async function claimDispatch(service: AgentPaymentsService, id: string, approval: Awaited<ReturnType<typeof approved>>["approval"]) {
  return service.claimInjectedDispatch(PID, id, {
    expectedVersion: approval.signingPlan.version,
    expectedDigest: approval.signingPlan.digest,
  });
}

async function claimAndSubmit(
  service: AgentPaymentsService,
  id: string,
  approval: Awaited<ReturnType<typeof approved>>["approval"],
  txHash: string,
) {
  const claim = await claimDispatch(service, id, approval);
  return service.submitExecution(PID, id, {
    expectedVersion: claim.payment.version,
    signedOperationRef: `evm:56:${txHash}`,
    chainTxHash: txHash,
  });
}

async function expectPaymentError(
  promise: Promise<unknown>,
  code: string,
  reason?: string,
): Promise<AgentPaymentError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AgentPaymentError);
  const error = caught as AgentPaymentError;
  expect(error.code).toBe(code);
  if (reason !== undefined) expect(error.reason).toBe(reason);
  return error;
}

describe("AgentPaymentsService lifecycle", () => {
  it("quotes, approves, dispatches and returns a corroborated receipt only after provider settlement", async () => {
    const { service, repo, provider } = setup();
    const result = await pending(service);
    expect(result.status).toBe("pending_approval");
    expect(result.version).toBe(2);
    expect(result.provider).toBe("mock");
    expect(result.approvalUrl).toBe(`https://peridot.id/agent/payments/${result.id}?env=mainnet`);

    const view = await service.getUserPayment(PID, result.id);
    expect(view.status).toBe("pending_approval");
    expect(view.approvalDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(view.quote.depositAddress).toMatch(/^0x[0-9a-f]{40}$/);
    expect(view.refundAddress).toBe(SOURCE_ADDRESS);
    expect(view.fundingPlan).toBeNull();
    expect(view.dispatchClaimId).toBeNull();
    expect(view.quote.simulated).toBe(true);
    expect(view.quote.destinationMinAmount).toBe("997500000000000000");

    // Wrong digest and stale version never approve.
    await expectPaymentError(
      service.approvePayment(PID, result.id, { expectedVersion: view.version, expectedDigest: "0".repeat(64) }),
      "conflict",
      "digest_mismatch",
    );
    await expectPaymentError(
      service.approvePayment(PID, result.id, {
        expectedVersion: view.version - 1,
        expectedDigest: view.approvalDigest as string,
      }),
      "conflict",
      "stale_version",
    );

    const approval = await service.approvePayment(PID, result.id, {
      expectedVersion: view.version,
      expectedDigest: view.approvalDigest as string,
    });
    expect(approval.payment.status).toBe("approved");
    expect(approval.signingPlan.version).toBe(3);
    expect(approval.signingPlan.digest).toBe(view.approvalDigest);
    expect(approval.signingPlan.simulated).toBe(true);
    expect(approval.signingPlan.depositAddress).toBe(view.quote.depositAddress);
    expect(approval.signingPlan.sourceAmount).toBe("1000000000000000000");
    expect(JSON.stringify(approval)).not.toMatch(/privateKey|secret|refresh_token|access_token/i);

    const txHash = `0x${"c".repeat(64)}`;
    provider.recordTransaction(txHash, { state: "settling" });
    const claim = await claimDispatch(service, result.id, approval);
    expect(claim.payment.status).toBe("submitting");
    expect(claim.payment.dispatchClaimId).toBeTruthy();
    expect(claim.attempt.status).toBe("claimed");
    // Submission attaches to the existing claim and reconciles the plan.
    await expectPaymentError(
      service.submitExecution(PID, result.id, {
        expectedVersion: claim.payment.version,
        signedOperationRef: "signed-op-ref-0001",
        chainTxHash: txHash,
      }),
      "capability_error",
      "funding_plan_mismatch",
    );
    const submitted = await service.submitExecution(PID, result.id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
    });
    expect(submitted.status).toBe("settling");
    expect(submitted.chainTxHash).toBe(txHash);
    expect(repo.attempts.filter((a) => a.intentId === result.id)).toHaveLength(1);
    expect(repo.attempts[0].kind).toBe("dispatch");

    // Duplicate submission with the same reference is idempotent, not a second debit.
    const duplicate = await service.submitExecution(PID, result.id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
    });
    expect(duplicate.status).toBe("settling");
    expect(repo.attempts.filter((a) => a.kind === "dispatch")).toHaveLength(1);

    // Pending settlement is not a receipt.
    await expectPaymentError(service.getUserReceipt(PID, result.id), "conflict", "receipt_pending");

    provider.recordTransaction(txHash, {
      state: "completed",
      deliveredAmount: "1000000000000000000",
      txRefs: [txHash],
    });
    const receipt = await service.getUserReceipt(PID, result.id);
    expect(receipt.status).toBe("completed");
    expect(receipt.deliveredAmount).toBe("1000000000000000000");
    expect(receipt.txRefs).toEqual([txHash]);
    expect(receipt.approvalDigest).toBe(view.approvalDigest);
    expect(receipt.recipient).toBe(RECIPIENT);

    const mcpReceipt = await service.getPaymentReceipt(CALLER, result.id);
    expect(mcpReceipt.status).toBe("completed");
    const finalView = await service.getUserPayment(PID, result.id);
    expect(finalView.status).toBe("completed");
    expect(finalView.completedAt).not.toBeNull();
  });

  it("integrates a live-capable NEAR Intents provider through the coordinator with mocked HTTP", async () => {
    const depositAddress = `0x${"44".repeat(20)}`;
    const correlationId = "corr-integration-1";
    const txHash = `0x${"c".repeat(64)}`;
    const delivered = "990000000000000000";
    const minOut = "985000000000000000";
    const responseJson = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const nearConfig = readNearIntentsConfig((key) =>
      key === "NEAR_INTENTS_API_KEY"
        ? "test-key-integration"
        : key === "NEAR_INTENTS_ASSETS"
          ? "eip155:56/slip44:60"
          : undefined,
    );
    const nearProvider = new NearIntentsPaymentProvider(nearConfig, {
      fetchImpl: async (url) => {
        if (url.endsWith("/v0/quote")) {
          return responseJson({
            correlationId,
            timestamp: new Date().toISOString(),
            signature: "sig",
            quoteRequest: {
              dry: false,
              swapType: "EXACT_INPUT",
              originAsset: "nep141:bnb.omdep.near",
              depositType: "ORIGIN_CHAIN",
              destinationAsset: "nep141:bnb.omdep.near",
              amount: "1000000000000000000",
              refundTo: SOURCE_ADDRESS,
              refundType: "ORIGIN_CHAIN",
              recipient: RECIPIENT,
              recipientType: "DESTINATION_CHAIN",
              deadline: new Date(Date.now() + 300_000).toISOString(),
              confidentiality: "basic",
            },
            quote: {
              depositAddress,
              amountIn: "1000000000000000000",
              minAmountIn: "1000000000000000000",
              amountOut: delivered,
              minAmountOut: minOut,
              deadline: new Date(Date.now() + 240_000).toISOString(),
              withdrawFee: "1000",
            },
          });
        }
        if (url.includes("/v0/status")) {
          return responseJson({
            correlationId,
            updatedAt: new Date().toISOString(),
            status: "SUCCESS",
            quoteResponse: {
              correlationId,
              timestamp: new Date().toISOString(),
              signature: "sig",
              quoteRequest: {},
              quote: { depositAddress },
            },
            swapDetails: {
              intentHashes: [],
              nearTxHashes: [],
              originChainTxHashes: [{ hash: txHash }],
              destinationChainTxHashes: [{ hash: `0x${"d".repeat(64)}` }],
              amountOut: delivered,
            },
          });
        }
        throw new Error(`unexpected URL ${url}`);
      },
    });

    const { service, repo } = setup({
      provider: nearProvider as unknown as MockPaymentProvider,
      // Live-capable provider: no mock-execution opt-in is needed.
      config: { PID_AGENT_PAYMENTS_MOCK_EXECUTION: "false" },
    });
    const created = await pending(service);
    expect(created.provider).toBe("near_intents");
    expect(created.status).toBe("pending_approval");
    const view = await service.getUserPayment(PID, created.id);
    expect(view.quote.simulated).toBe(false);
    expect(view.quote.sourceAmount).toBe("1000000000000000000");
    expect(view.quote.destinationAmount).toBe(delivered);
    expect(view.quote.destinationMinAmount).toBe(minOut);
    expect(view.quote.depositAddress).toBe(depositAddress);
    expect(view.quote.privacyDisclosure?.basis).toBe("documented");
    expect(view.quote.privacyDisclosure?.hides.join(" ")).toMatch(/requested/i);

    const approval = await service.approvePayment(PID, created.id, {
      expectedVersion: view.version,
      expectedDigest: view.approvalDigest as string,
    });
    expect(approval.signingPlan.simulated).toBe(false);
    expect(approval.signingPlan.depositAddress).toBe(depositAddress);

    const claim = await claimDispatch(service, created.id, approval);
    const submitted = await service.submitExecution(PID, created.id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
    });
    expect(submitted.status).toBe("completed");
    const receipt = await service.getUserReceipt(PID, created.id);
    expect(receipt.status).toBe("completed");
    expect(receipt.deliveredAmount).toBe(delivered);
    expect(receipt.provider).toBe("near_intents");
    expect(receipt.privacyDisclosure).toEqual(view.quote.privacyDisclosure);
    expect(repo.attempts.filter((a) => a.intentId === created.id)).toHaveLength(1);
  });

  it("produces a separate refund receipt", async () => {
    const { service, provider } = setup();
    const { id, approval } = await approved(service);
    const txHash = `0x${"d".repeat(64)}`;
    provider.recordTransaction(txHash, { state: "refunded", refundedAmount: "1000000000000000000" });
    const submitted = await claimAndSubmit(service, id, approval, txHash);
    expect(submitted.status).toBe("refunded");
    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.status).toBe("refunded");
    expect(receipt.refundedAmount).toBe("1000000000000000000");
    expect(receipt.deliveredAmount).toBeNull();
  });

  it("persists the provider privacy disclosure in the quote snapshot and repeats it on the receipt", async () => {
    const { service, provider } = setup();
    const { id, approval } = await approved(service);
    const view = await service.getUserPayment(PID, id);
    expect(view.quote.privacyDisclosure).not.toBeNull();
    expect(view.quote.privacyDisclosure?.basis).toBe("documented");
    expect(view.quote.privacyDisclosure?.hides.length).toBeGreaterThan(0);
    const txHash = `0x${"e".repeat(64)}`;
    provider.recordTransaction(txHash, { state: "completed", deliveredAmount: "997500000000000000" });
    await claimAndSubmit(service, id, approval, txHash);
    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.privacyDisclosure).toEqual(view.quote.privacyDisclosure);
    expect(receipt.privacyDisclosure).toEqual(approval.payment.quote.privacyDisclosure);
  });

  it("maps legacy quote snapshots without a disclosure to null and still issues receipts", async () => {
    const { service, repo, provider } = setup();
    const { id, approval } = await approved(service);
    const row = repo.intents.get(id) as IntentRow;
    const legacyQuote = { ...row.quote };
    delete legacyQuote.privacyDisclosure;
    row.quote = legacyQuote;
    const view = await service.getUserPayment(PID, id);
    expect(view.quote.privacyDisclosure).toBeNull();
    const txHash = `0x${"f".repeat(64)}`;
    provider.recordTransaction(txHash, { state: "completed", deliveredAmount: "997500000000000000" });
    await claimAndSubmit(service, id, approval, txHash);
    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.status).toBe("completed");
    expect(receipt.privacyDisclosure).toBeNull();

    const fallback = await pending(service, { idempotencyKey: "idem-legacy-fallback" });
    (repo.intents.get(fallback.id) as IntentRow).quote = null;
    const fallbackView = await service.getUserPayment(PID, fallback.id);
    expect(fallbackView.quote.privacyDisclosure).toBeNull();
  });

  it("rejects a quote with a missing or invalid privacy disclosure", async () => {
    class MissingDisclosureProvider extends MockPaymentProvider {
      override async quote(request: any) {
        const { privacyDisclosure: _omitted, ...rest } = await super.quote(request);
        return rest as any;
      }
    }
    const missing = setup({ provider: new MissingDisclosureProvider() });
    await expectPaymentError(pending(missing.service), "capability_error", "quote_rejected");
    expect([...missing.repo.intents.values()][0].status).toBe("failed");

    class InvalidDisclosureProvider extends MockPaymentProvider {
      override async quote(request: any) {
        const quote = await super.quote(request);
        return { ...quote, privacyDisclosure: { ...quote.privacyDisclosure, hides: ["<b>tag</b>"] } };
      }
    }
    const invalid = setup({ provider: new InvalidDisclosureProvider() });
    await expectPaymentError(pending(invalid.service), "capability_error", "quote_rejected");
  });

  it("is idempotent on retry, conflicts on changed terms and dedupes concurrent retries", async () => {
    const { service, repo } = setup();
    const first = await pending(service);
    const second = await pending(service);
    expect(second.id).toBe(first.id);
    expect(repo.intents.size).toBe(1);

    await expectPaymentError(
      pending(service, { amount: "5000000000000000000" }),
      "conflict",
      "idempotency_mismatch",
    );
    expect(repo.intents.size).toBe(1);

    const concurrentKey = { idempotencyKey: "idem-key-0002" };
    const [a, b] = await Promise.all([
      pending(service, concurrentKey),
      pending(service, concurrentKey),
    ]);
    expect(a.id).toBe(b.id);
    expect(repo.intents.size).toBe(2);
  });

  it("serializes concurrent approve/reject and duplicate approve on the version CAS", async () => {
    const { service, repo } = setup();
    const created = await pending(service);
    const view = await service.getUserPayment(PID, created.id);

    const settled = await Promise.allSettled([
      service.approvePayment(PID, created.id, {
        expectedVersion: view.version,
        expectedDigest: view.approvalDigest as string,
      }),
      service.rejectPayment(PID, created.id, { expectedVersion: view.version }),
    ]);
    const fulfilled = settled.filter((s) => s.status === "fulfilled");
    const rejected = settled.filter((s) => s.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AgentPaymentError);
    const finalRow = repo.intents.get(created.id) as IntentRow;
    expect(["approved", "rejected"]).toContain(finalRow.status);
    expect(repo.events.filter((e) => e.intentId === created.id && (e.type === "approved" || e.type === "rejected"))).toHaveLength(1);

    const second = await pending(service, { idempotencyKey: "idem-key-concurrent-approve" });
    const secondView = await service.getUserPayment(PID, second.id);
    const attempts = await Promise.allSettled([
      service.approvePayment(PID, second.id, {
        expectedVersion: secondView.version,
        expectedDigest: secondView.approvalDigest as string,
      }),
      service.approvePayment(PID, second.id, {
        expectedVersion: secondView.version,
        expectedDigest: secondView.approvalDigest as string,
      }),
    ]);
    expect(attempts.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const failure = attempts.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect((failure.reason as AgentPaymentError).code).toBe("conflict");
  });

  it("rejects stale versions on approve, reject and submission", async () => {
    const { service } = setup();
    const created = await pending(service);
    const view = await service.getUserPayment(PID, created.id);
    await expectPaymentError(
      service.rejectPayment(PID, created.id, { expectedVersion: view.version - 1 }),
      "conflict",
      "stale_version",
    );
    const { id, approval } = await approved(service, { idempotencyKey: "idem-key-stale-submit" });
    const txHash = `0x${"e".repeat(64)}`;
    // No claim yet: submission must not create the first attempt.
    await expectPaymentError(
      service.submitExecution(PID, id, {
        expectedVersion: approval.signingPlan.version,
        signedOperationRef: `evm:56:${txHash}`,
        chainTxHash: txHash,
      }),
      "conflict",
      "dispatch_not_claimed",
    );
    const claim = await claimDispatch(service, id, approval);
    await expectPaymentError(
      service.submitExecution(PID, id, {
        expectedVersion: claim.payment.version - 1,
        signedOperationRef: `evm:56:${txHash}`,
        chainTxHash: txHash,
      }),
      "conflict",
      "stale_version",
    );
  });

  it("hides another PID's or another connection's payment as a non-disclosing not-found", async () => {
    const { service, repo } = setup();
    const created = await pending(service);
    const otherCaller = { pid: OTHER_PID, clientId: CLIENT, grantId: GRANT };
    const otherGrantCaller = { pid: PID, clientId: CLIENT, grantId: OTHER_GRANT };
    repo.grants.set(OTHER_GRANT, makeGrant({ id: OTHER_GRANT }));

    await expectPaymentError(service.getPayment(otherCaller, created.id), "not_found");
    await expectPaymentError(service.getPayment(otherGrantCaller, created.id), "not_found");
    await expectPaymentError(service.getUserPayment(OTHER_PID, created.id), "not_found");
    await expectPaymentError(service.getUserReceipt(OTHER_PID, created.id), "not_found");
    await expectPaymentError(
      service.approvePayment(OTHER_PID, created.id, {
        expectedVersion: 2,
        expectedDigest: "0".repeat(64),
      }),
      "not_found",
    );

    // Another identity's source is non-disclosing; an ungranted owned source is an explicit capability error.
    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-other-source", sourceRef: OTHER_SOURCE_ID }),
      "not_found",
    );
    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-ungranted", sourceRef: UNGRANTED_SOURCE_ID }),
      "capability_error",
      "source_not_granted",
    );

    // Bound to the connection: a different active grant sees none of this grant's intents.
    const otherConnectionPage = await service.listPayments(otherGrantCaller);
    expect(otherConnectionPage.items).toEqual([]);
    const ownPage = await service.listPayments(CALLER);
    expect(ownPage.items.map((i) => i.id)).toEqual([created.id]);
  });

  it("blocks requests/dispatch when the grant is revoked or narrowed", async () => {
    const { service, repo } = setup();
    const grant = repo.grants.get(GRANT) as AgentPaymentGrantRow;
    grant.status = "revoked";
    await expectPaymentError(pending(service), "capability_error", "grant_unavailable");
    expect(repo.intents.size).toBe(0);
    grant.status = "active";
    grant.scopes = ["wallet:read", "payments:read"];
    await expectPaymentError(pending(service), "capability_error", "grant_unavailable");
    expect(repo.intents.size).toBe(0);

    // Missing payments:read on a live grant also blocks agent reads.
    grant.scopes = ["wallet:read", "payments:read", "payments:request"];
    const created = await pending(service, { idempotencyKey: "idem-read-scope" });
    grant.scopes = ["wallet:read", "payments:request"];
    await expectPaymentError(service.getPayment(CALLER, created.id), "not_found");
    grant.scopes = ["wallet:read", "payments:read", "payments:request"];

    // Revoked after approval: dispatch is refused before any claim/attempt.
    const { id, approval } = await approved(service, { idempotencyKey: "idem-revoke-dispatch" });
    grant.status = "revoked";
    await expectPaymentError(
      claimDispatch(service, id, approval),
      "capability_error",
      "grant_unavailable",
    );
    const row = repo.intents.get(id) as IntentRow;
    expect(row.status).toBe("approved");
    expect(row.dispatchClaimId).toBeNull();
    expect(repo.attempts.filter((a) => a.intentId === id)).toHaveLength(0);

    // Narrowed grant (source removed) cancels a pending approval as well.
    grant.status = "active";
    const pending2 = await pending(service, { idempotencyKey: "idem-narrow-approve" });
    const view2 = await service.getUserPayment(PID, pending2.id);
    grant.accountIds = [];
    await expectPaymentError(
      service.approvePayment(PID, pending2.id, {
        expectedVersion: view2.version,
        expectedDigest: view2.approvalDigest as string,
      }),
      "capability_error",
      "grant_unavailable",
    );
    expect((repo.intents.get(pending2.id) as IntentRow).status).toBe("cancelled");
  });

  it("expires pending approval and approved intents past their deadlines", async () => {
    const { service, repo } = setup();
    const created = await pending(service);
    const view = await service.getUserPayment(PID, created.id);
    (repo.intents.get(created.id) as IntentRow).expiresAt = new Date(Date.now() - 1000);
    await expectPaymentError(
      service.approvePayment(PID, created.id, {
        expectedVersion: view.version,
        expectedDigest: view.approvalDigest as string,
      }),
      "conflict",
      "expired",
    );
    expect((repo.intents.get(created.id) as IntentRow).status).toBe("expired");

    const { id, approval } = await approved(service, { idempotencyKey: "idem-expire-approved" });
    (repo.intents.get(id) as IntentRow).executionExpiresAt = new Date(Date.now() - 1000);
    await expectPaymentError(claimDispatch(service, id, approval), "conflict", "expired");
    expect((repo.intents.get(id) as IntentRow).status).toBe("expired");
    expect(repo.attempts.filter((a) => a.intentId === id)).toHaveLength(0);
  });

  it("never turns an unknown/fake transaction hash into a receipt", async () => {
    const { service, repo, provider } = setup();
    const { id, approval } = await approved(service);
    const fakeHash = `0x${"9".repeat(64)}`;
    const submitted = await claimAndSubmit(service, id, approval, fakeHash);
    expect(submitted.status).toBe("submitted");
    expect((repo.intents.get(id) as IntentRow).outcome).toBeNull();
    await expectPaymentError(service.getUserReceipt(PID, id), "conflict", "receipt_pending");

    // Corroborated provider evidence for that hash is the only path to completed.
    provider.recordTransaction(fakeHash, { state: "completed", deliveredAmount: "997500000000000000" });
    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.status).toBe("completed");
  });

  it("routes partial and late deposits into reconciliation without reviving approval", async () => {
    const { service, repo, provider } = setup();
    const { id, approval } = await approved(service);
    const txHash = `0x${"2".repeat(64)}`;
    provider.recordTransaction(txHash, { state: "partial", deliveredAmount: "500000000000000000" });
    const partial = await claimAndSubmit(service, id, approval, txHash);
    expect(partial.status).toBe("reconciliation_required");
    const detail = await service.getUserPayment(PID, id);
    expect(detail.reconciliationRequired).toBe(true);
    expect(detail.attempts.some((a) => a.kind === "reconciliation")).toBe(true);
    await expectPaymentError(service.getUserReceipt(PID, id), "conflict", "receipt_pending");

    // Late deposit against an expired record creates a reconciliation attempt/event only.
    const expired = await pending(service, { idempotencyKey: "idem-late-expired" });
    const expiredView = await service.getUserPayment(PID, expired.id);
    (repo.intents.get(expired.id) as IntentRow).expiresAt = new Date(Date.now() - 1000);
    provider.recordDepositToAddress(expiredView.quote.depositAddress, {
      state: "late",
      deliveredAmount: "1000000000000000000",
    });
    const expiredDetail = await service.getUserPayment(PID, expired.id);
    expect(expiredDetail.status).toBe("expired");
    expect(expiredDetail.reconciliationRequired).toBe(true);
    expect(expiredDetail.attempts.some((a) => a.kind === "reconciliation")).toBe(true);
    expect(expiredDetail.events.some((e) => e.type === "late_deposit_reconciliation")).toBe(true);
    const versionAfterReconcile = (repo.intents.get(expired.id) as IntentRow).version;
    // Repeated reads dedupe the same evidence.
    await service.getUserPayment(PID, expired.id);
    expect((repo.intents.get(expired.id) as IntentRow).version).toBe(versionAfterReconcile);
    expect((repo.intents.get(expired.id) as IntentRow).status).toBe("expired");
    await expectPaymentError(
      service.approvePayment(PID, expired.id, {
        expectedVersion: expiredView.version,
        expectedDigest: expiredView.approvalDigest as string,
      }),
      "conflict",
      "expired",
    );
    expect((repo.intents.get(expired.id) as IntentRow).status).toBe("expired");

    // Late deposit against a terminal rejected record likewise never revives it.
    const terminal = await approved(service, { idempotencyKey: "idem-late-rejected" });
    const terminalDetail = await service.getUserPayment(PID, terminal.id);
    await service.rejectPayment(PID, terminal.id, { expectedVersion: terminalDetail.version });
    expect((repo.intents.get(terminal.id) as IntentRow).status).toBe("rejected");
    provider.recordDepositToAddress(terminalDetail.quote.depositAddress, {
      state: "funded",
      deliveredAmount: "1000000000000000000",
    });
    const rejectedAfter = await service.getUserPayment(PID, terminal.id);
    expect(rejectedAfter.status).toBe("rejected");
    expect(rejectedAfter.attempts.some((a) => a.kind === "reconciliation")).toBe(true);
    expect((repo.intents.get(terminal.id) as IntentRow).status).toBe("rejected");
  });

  it("kill switch blocks new requests and dispatch while reads keep working", async () => {
    const { service, repo, values } = setup();
    const { id, approval } = await approved(service);
    values.PID_AGENT_PAYMENTS_ENABLED = "false";

    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-kill-new" }),
      "feature_disabled",
      "kill_switch",
    );
    expect(repo.intents.size).toBe(1);
    const read = await service.getUserPayment(PID, id);
    expect(read.status).toBe("approved");
    const agentRead = await service.getPayment(CALLER, id);
    expect(agentRead.id).toBe(id);
    expect((await service.listUserPayments(PID)).items).toHaveLength(1);
    expect((await service.listPayments(CALLER)).items).toHaveLength(1);

    await expectPaymentError(claimDispatch(service, id, approval), "feature_disabled", "kill_switch");
    expect((repo.intents.get(id) as IntentRow).status).toBe("approved");
    expect(repo.attempts.filter((a) => a.intentId === id)).toHaveLength(0);
  });

  it("supports exact_out quotes and rejects unsupported routes, bounds and malformed inputs", async () => {
    const { service } = setup();
    const exactOut = await pending(service, {
      idempotencyKey: "idem-exact-out",
      amountMode: "exact_out",
      amount: "1000000000000000000",
    });
    const view = await service.getUserPayment(PID, exactOut.id);
    expect(view.amounts.sourceAmount).toBe("1002500000000000000");
    expect(view.amounts.destinationMinAmount).toBe("1000000000000000000");

    const smallProvider = new MockPaymentProvider({ privacyModes: ["public"] });
    const strict = setup({ provider: smallProvider }).service;
    await expectPaymentError(
      pending(strict, { idempotencyKey: "idem-privacy" }),
      "capability_error",
      "unsupported_privacy",
    );
    await expectPaymentError(
      pending(strict, {
        idempotencyKey: "idem-asset",
        sourceAsset: `eip155:56/erc20:0x${"7".repeat(40)}`,
      }),
      "capability_error",
      "unsupported_asset",
    );
    await expectPaymentError(
      pending(strict, {
        idempotencyKey: "idem-chain",
        destinationChain: "eip155:1",
        destinationAsset: "eip155:1/slip44:60",
      }),
      "capability_error",
      "unsupported_chain",
    );
    await expectPaymentError(
      pending(strict, {
        idempotencyKey: "idem-source-chain",
        sourceChain: "eip155:1",
        sourceAsset: "eip155:1/slip44:60",
      }),
      "capability_error",
      "source_chain_mismatch",
    );
    const tight = setup({ provider: new MockPaymentProvider({ minAmount: "100", maxAmount: "1000" }) }).service;
    await expectPaymentError(
      pending(tight, { idempotencyKey: "idem-too-large", amount: "1001" }),
      "capability_error",
      "amount_out_of_bounds",
    );
    await expectPaymentError(
      pending(tight, { idempotencyKey: "idem-too-small", amount: "99" }),
      "capability_error",
      "amount_out_of_bounds",
    );
    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-purpose", purpose: "x".repeat(281) }),
      "validation",
    );
    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-zero", amount: "0" }),
      "validation",
    );
    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-recipient", recipient: "not-an-address" }),
      "validation",
    );
    await expectPaymentError(
      pending(service, { idempotencyKey: "short" }),
      "validation",
    );
  });

  it("keeps a transient quote failure recoverable from preparing on identical retry", async () => {
    const { service, repo, provider } = setup();
    const spy = jest
      .spyOn(provider, "quote")
      .mockRejectedValueOnce(new PaymentProviderError("timeout", "timeout", true));
    await expectPaymentError(pending(service), "capability_error", "provider_unavailable");
    expect(repo.intents.size).toBe(1);
    const preparing = [...repo.intents.values()][0];
    expect(preparing.status).toBe("preparing");
    expect(preparing.version).toBe(1);
    spy.mockRestore();
    const result = await pending(service);
    expect(result.id).toBe(preparing.id);
    expect(result.status).toBe("pending_approval");
    expect(repo.intents.size).toBe(1);
  });

  it("throttles excessive pending requests per PID + client with a retryable code", async () => {
    const { service, repo } = setup();
    for (let i = 0; i < 25; i += 1) {
      await repo.createIntentWithEvent(
        {
          pid: PID,
          clientId: CLIENT,
          grantId: GRANT,
          resource: RESOURCE,
          environment: "mainnet",
          apiOrigin: "https://api.peridot.id",
          idempotencyKey: `idem-seed-${i}`,
          requestHash: "x",
          requestTerms: {},
          status: "pending_approval",
          sourceAccountId: SOURCE_ID,
          sourceAddress: SOURCE_ADDRESS,
          sourceChain: CHAIN,
          sourceAsset: ASSET,
          amount: 1n,
          amountMode: "exact_in",
          destinationChain: CHAIN,
          destinationAsset: ASSET,
          recipient: RECIPIENT,
          purpose: "seed",
          privacyMode: "public",
          provider: "mock",
          providerVersion: "1.0.0",
          expiresAt: new Date(Date.now() + 60_000),
        },
        { type: "seed", actor: "test", data: {} },
      );
    }
    await expectPaymentError(pending(service, { idempotencyKey: "idem-throttled" }), "throttled", "pending_limit");
  });

  it("includes each persisted requester client in user and agent summaries", async () => {
    const otherClient = "pidapp_other_assistant";
    const { service, repo } = setup({
      config: {
        MCP_OAUTH_CLIENTS: JSON.stringify([
          { clientId: "claude", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] },
          { clientId: otherClient, name: "Other", redirectUris: ["https://example.com/cb"] },
        ]),
      },
    });
    const first = await pending(service);
    const otherCaller = { pid: PID, clientId: otherClient, grantId: OTHER_GRANT };
    repo.grants.set(OTHER_GRANT, makeGrant({ id: OTHER_GRANT, clientId: otherClient }));
    const second = await service.requestPayment(otherCaller, requestInput({ idempotencyKey: "idem-other-client" }));

    const page = await service.listUserPayments(PID);
    expect(page.items).toHaveLength(2);
    expect(page.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.id, clientId: CLIENT }),
      expect.objectContaining({ id: second.id, clientId: otherClient }),
    ]));
    for (const [caller, id] of [[CALLER, first.id], [otherCaller, second.id]] as const) {
      const agentPage = await service.listPayments(caller);
      expect(agentPage.items).toHaveLength(1);
      expect(agentPage.items[0]).toMatchObject({ id, clientId: caller.clientId });
      expect(await service.getPayment(caller, id)).toMatchObject({ id, clientId: caller.clientId });
      expect(await service.getUserPayment(PID, id)).toMatchObject({ id, clientId: caller.clientId });
    }
  });

  it("paginates lists with opaque cursors", async () => {
    const { service } = setup();
    const keys = ["idem-page-0001", "idem-page-0002", "idem-page-0003"];
    const ids: string[] = [];
    for (const key of keys) {
      const result = await pending(service, { idempotencyKey: key });
      ids.push(result.id);
    }
    const page1 = await service.listUserPayments(PID, undefined, 2);
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBe(page1.items[1].id);
    const page2 = await service.listUserPayments(PID, page1.nextCursor ?? undefined, 2);
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    const seen = new Set([...page1.items, ...page2.items].map((i) => i.id));
    expect(seen.size).toBe(3);
    for (const id of ids) expect(seen.has(id)).toBe(true);
    await expectPaymentError(service.listUserPayments(PID, undefined, 0), "validation");
    await expectPaymentError(service.listPayments(CALLER, "bad cursor!"), "validation");
  });

  it("H1: defaults the feature on and refuses simulated providers only when mock execution is explicitly disabled", async () => {
    const defaults = setup({ config: {} });
    const created = await pending(defaults.service);
    expect(created.id).toBeTruthy();

    const off = setup({ config: { PID_AGENT_PAYMENTS_ENABLED: "false" } });
    await expectPaymentError(pending(off.service), "feature_disabled", "kill_switch");
    expect(off.repo.intents.size).toBe(0);

    const defaultMock = setup({ config: {} });
    const mockCreated = await pending(defaultMock.service);
    const view = await defaultMock.service.getUserPayment(PID, mockCreated.id);
    const approval = await defaultMock.service.approvePayment(PID, mockCreated.id, {
      expectedVersion: view.version,
      expectedDigest: view.approvalDigest as string,
    });
    expect(approval.signingPlan.simulated).toBe(true);
    // Already-approved mock plan is refused at funding once mock execution is off.
    defaultMock.values.PID_AGENT_PAYMENTS_MOCK_EXECUTION = "false";
    await expectPaymentError(
      claimDispatch(defaultMock.service, mockCreated.id, approval),
      "capability_error",
      "simulated_provider",
    );
    expect(defaultMock.repo.attempts.filter((a) => a.intentId === mockCreated.id)).toHaveLength(0);

    // No mock quote/approval path exists when mock execution is off.
    const mockOffRequest = setup({ config: { PID_AGENT_PAYMENTS_MOCK_EXECUTION: "false" } });
    await expectPaymentError(pending(mockOffRequest.service), "capability_error", "simulated_provider");
    expect(mockOffRequest.repo.intents.size).toBe(0);
  });

  it("H2: concurrent dispatch claims for one intent produce exactly one claim/attempt", async () => {
    const { service, repo } = setup();
    const { id, approval } = await approved(service);
    const results = await Promise.allSettled([
      claimDispatch(service, id, approval),
      claimDispatch(service, id, approval),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as AgentPaymentError).reason).toBe("already_dispatched");
    expect(repo.attempts.filter((a) => a.intentId === id && a.kind === "dispatch")).toHaveLength(1);
    const row = repo.intents.get(id) as IntentRow;
    expect(row.status).toBe("submitting");
    expect(row.dispatchClaimId).toBeTruthy();
  });

  it("H2: a lost dispatch response leaves a claimed attempt that blocks re-signing/rejection and surfaces tracking", async () => {
    const { service, repo } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    // Retry after a lost response: conflict, no second attempt, no fresh signing.
    await expectPaymentError(claimDispatch(service, id, approval), "conflict", "already_dispatched");
    expect(repo.attempts.filter((a) => a.intentId === id && a.kind === "dispatch")).toHaveLength(1);
    const detail = await service.getUserPayment(PID, id);
    expect(detail.status).toBe("submitting");
    expect(detail.dispatchClaimId).toBe(claim.payment.dispatchClaimId);
    expect(claim.attempt.status).toBe("claimed");
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0].status).toBe("claimed");
    await expectPaymentError(
      service.rejectPayment(PID, id, { expectedVersion: detail.version }),
      "conflict",
      "already_dispatched",
    );
    const approveRetry = await service.approvePayment(PID, id, {
      expectedVersion: approval.signingPlan.version,
      expectedDigest: approval.signingPlan.digest,
    }).catch((e: unknown) => e);
    expect(approveRetry).toBeInstanceOf(AgentPaymentError);
    expect((approveRetry as AgentPaymentError).code).toBe("conflict");
    // The claimed attempt can only be reconciled via submission/evidence.
    const txHash = `0x${"5".repeat(64)}`;
    await expectPaymentError(
      service.submitExecution(PID, id, {
        expectedVersion: claim.payment.version,
        signedOperationRef: `evm:56:${txHash}`,
        chainTxHash: txHash,
        claimId: "wrong-claim",
      }),
      "conflict",
      "dispatch_claim_mismatch",
    );
    const submitted = await service.submitExecution(PID, id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
      claimId: claim.payment.dispatchClaimId as string,
    });
    expect(submitted.status).toBe("submitted");
    expect(service.submitExecution(PID, id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
    })).resolves.toMatchObject({ status: "submitted" });
  });

  it("H3: live grant narrowing, source removal/inactivation, inactive identity and kill switch refuse dispatch before claim", async () => {
    const cases: Array<{
      name: string;
      mutate: (repo: FakeRepo, grant: AgentPaymentGrantRow) => void;
      reason: string;
      code?: string;
    }> = [
      { name: "grant revoked", mutate: (_r, g) => { g.status = "revoked"; }, reason: "grant_unavailable" },
      { name: "scope removed", mutate: (_r, g) => { g.scopes = ["wallet:read", "payments:read"]; }, reason: "grant_unavailable" },
      { name: "source removed from grant", mutate: (_r, g) => { g.accountIds = []; }, reason: "grant_unavailable" },
      { name: "source inactive", mutate: (r) => { r.sources.get(SOURCE_ID)!.status = "inactive"; }, reason: "source_unavailable" },
      { name: "source chain inactive", mutate: (r) => { r.sources.get(SOURCE_ID)!.chain.isActive = false; }, reason: "source_chain_inactive" },
      { name: "identity inactive", mutate: (r) => { r.identities.set(PID, "inactive"); }, reason: "identity_inactive" },
      { name: "kill switch", mutate: (_r) => {}, reason: "kill_switch", code: "feature_disabled" },
    ];
    for (const c of cases) {
      const { service, repo, values } = setup();
      const { id, approval } = await approved(service);
      const grant = repo.grants.get(GRANT) as AgentPaymentGrantRow;
      c.mutate(repo, grant);
      if (c.reason === "kill_switch") values.PID_AGENT_PAYMENTS_ENABLED = "false";
      const err = await expectPaymentError(
        claimDispatch(service, id, approval),
        c.code ?? "capability_error",
        c.reason,
      );
      expect(err.message.length).toBeGreaterThan(0);
      expect(repo.attempts.filter((a) => a.intentId === id)).toHaveLength(0);
      expect((repo.intents.get(id) as IntentRow).status).toBe("approved");
    }
  });

  it("H3: already-broadcast intents keep tracking/reconciliation after revocation or kill switch", async () => {
    const { service, repo, provider, values } = setup();
    const { id, approval } = await approved(service);
    const txHash = `0x${"6".repeat(64)}`;
    await claimAndSubmit(service, id, approval, txHash);
    (repo.grants.get(GRANT) as AgentPaymentGrantRow).status = "revoked";
    values.PID_AGENT_PAYMENTS_ENABLED = "false";
    provider.recordTransaction(txHash, { state: "completed", deliveredAmount: "997500000000000000" });
    const read = await service.getUserPayment(PID, id);
    expect(read.status).toBe("completed");
    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.status).toBe("completed");
    // Duplicate submission still reconciles idempotently (never re-broadcasts).
    const duplicate = await service.submitExecution(PID, id, {
      expectedVersion: approval.signingPlan.version + 1,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
    });
    expect(duplicate.status).toBe("completed");
    expect(repo.attempts.filter((a) => a.intentId === id && a.kind === "dispatch")).toHaveLength(1);
  });

  it("M2: completed requires corroborated delivery meeting the frozen minimum; refunds require an explicit amount", async () => {
    const { service, repo, provider } = setup();
    // Underpayment stays reconciliation_required with an incident, never completed.
    const under = await approved(service, { idempotencyKey: "idem-m2-under" });
    const underHash = `0x${"7".repeat(64)}`;
    provider.recordTransaction(underHash, { state: "completed", deliveredAmount: "1" });
    const underRes = await claimAndSubmit(service, under.id, under.approval, underHash);
    expect(underRes.status).toBe("reconciliation_required");
    expect((repo.intents.get(under.id) as IntentRow).status).toBe("reconciliation_required");
    expect(repo.attempts.some((a) => a.intentId === under.id && a.kind === "reconciliation")).toBe(true);
    await expectPaymentError(service.getUserReceipt(PID, under.id), "conflict", "receipt_pending");

    // Completed without an explicit delivered amount also stays unresolved.
    const missing = await approved(service, { idempotencyKey: "idem-m2-missing" });
    const missingHash = `0x${"8".repeat(64)}`;
    provider.recordTransaction(missingHash, { state: "completed" });
    const missingRes = await claimAndSubmit(service, missing.id, missing.approval, missingHash);
    expect(missingRes.status).toBe("reconciliation_required");
    expect((repo.intents.get(missing.id) as IntentRow).status).toBe("reconciliation_required");

    // Delivered exactly at the minimum passes.
    const exact = await approved(service, { idempotencyKey: "idem-m2-exact" });
    const exactHash = `0x${"9".repeat(64)}`;
    provider.recordTransaction(exactHash, {
      state: "completed",
      deliveredAmount: "997500000000000000",
    });
    const exactRes = await claimAndSubmit(service, exact.id, exact.approval, exactHash);
    expect(exactRes.status).toBe("completed");
    expect((await service.getUserReceipt(PID, exact.id)).deliveredAmount).toBe("997500000000000000");

    // Refund with no amount is never substituted with the source amount.
    const noAmount = await approved(service, { idempotencyKey: "idem-m2-refund-missing" });
    const noAmountHash = `0x${"a".repeat(64)}`;
    provider.recordTransaction(noAmountHash, { state: "refunded" });
    const noAmountRes = await claimAndSubmit(service, noAmount.id, noAmount.approval, noAmountHash);
    expect(noAmountRes.status).toBe("reconciliation_required");
    expect(repo.attempts.some((a) => a.intentId === noAmount.id && a.kind === "reconciliation")).toBe(true);
    await expectPaymentError(service.getUserReceipt(PID, noAmount.id), "conflict", "receipt_pending");

    // Partial explicit refund remains distinguishable/auditable by its amount.
    const partial = await approved(service, { idempotencyKey: "idem-m2-refund-partial" });
    const partialHash = `0x${"b".repeat(64)}`;
    provider.recordTransaction(partialHash, {
      state: "refunded",
      refundedAmount: "400000000000000000",
    });
    const partialRes = await claimAndSubmit(service, partial.id, partial.approval, partialHash);
    expect(partialRes.status).toBe("refunded");
    const partialReceipt = await service.getUserReceipt(PID, partial.id);
    expect(partialReceipt.refundedAmount).toBe("400000000000000000");
    expect(partialReceipt.sourceAmount).toBe("1000000000000000000");
  });

  it("M4: elapsed unread requests free the pending limit and concurrent creation respects the cap", async () => {
    const { service, repo } = setup();
    for (let i = 0; i < 25; i += 1) {
      await repo.createIntentWithEvent(
        {
          pid: PID,
          clientId: CLIENT,
          grantId: GRANT,
          resource: RESOURCE,
          environment: "mainnet",
          apiOrigin: "https://api.peridot.id",
          idempotencyKey: `idem-expired-seed-${i}`,
          requestHash: "x",
          requestTerms: {},
          status: "pending_approval",
          sourceAccountId: SOURCE_ID,
          sourceAddress: SOURCE_ADDRESS,
          sourceChain: CHAIN,
          sourceAsset: ASSET,
          amount: "1",
          amountMode: "exact_in",
          destinationChain: CHAIN,
          destinationAsset: ASSET,
          recipient: RECIPIENT,
          purpose: "seed",
          privacyMode: "public",
          provider: "mock",
          providerVersion: "1.0.0",
          expiresAt: new Date(Date.now() - 1000),
        },
        { type: "seed", actor: "test", data: {} },
      );
    }
    const fresh = await pending(service, { idempotencyKey: "idem-after-expired" });
    expect(fresh.status).toBe("pending_approval");
    const seeded = [...repo.intents.values()].filter((r) => r.idempotencyKey.startsWith("idem-expired-seed-"));
    expect(seeded.every((r) => r.status === "expired")).toBe(true);

    // Concurrent creation from a nearly-full cap only admits the remaining slot.
    const { service: s2, repo: r2 } = setup();
    for (let i = 0; i < 24; i += 1) {
      await r2.createIntentWithEvent(
        {
          pid: PID,
          clientId: CLIENT,
          grantId: GRANT,
          resource: RESOURCE,
          environment: "mainnet",
          apiOrigin: "https://api.peridot.id",
          idempotencyKey: `idem-cap-seed-${i}`,
          requestHash: "x",
          requestTerms: {},
          status: "pending_approval",
          sourceAccountId: SOURCE_ID,
          sourceAddress: SOURCE_ADDRESS,
          sourceChain: CHAIN,
          sourceAsset: ASSET,
          amount: "1",
          amountMode: "exact_in",
          destinationChain: CHAIN,
          destinationAsset: ASSET,
          recipient: RECIPIENT,
          purpose: "seed",
          privacyMode: "public",
          provider: "mock",
          providerVersion: "1.0.0",
          expiresAt: new Date(Date.now() + 60_000),
        },
        { type: "seed", actor: "test", data: {} },
      );
    }
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        s2.requestPayment(CALLER, requestInput({ idempotencyKey: `idem-race-${i}-0000` })),
      ),
    );
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.filter((o) => o.status === "rejected") as PromiseRejectedResult[];
    expect(rejected).toHaveLength(4);
    for (const r of rejected) {
      expect((r.reason as AgentPaymentError).code).toBe("throttled");
      expect((r.reason as AgentPaymentError).reason).toBe("pending_limit");
    }
    expect([...r2.intents.values()].filter((r) => r.idempotencyKey.startsWith("idem-race-"))).toHaveLength(1);
    expect(r2.intents.size).toBe(25);

    // Uncertain funded attempts are never expired/released to free quota.
    const { service: s3, repo: r3 } = setup();
    const { id, approval } = await approved(s3);
    await claimDispatch(s3, id, approval);
    const submitting = r3.intents.get(id) as IntentRow;
    submitting.expiresAt = new Date(Date.now() - 1000);
    submitting.executionExpiresAt = new Date(Date.now() - 1000);
    await s3.listUserPayments(PID);
    expect((r3.intents.get(id) as IntentRow).status).toBe("submitting");
    expect((r3.intents.get(id) as IntentRow).dispatchClaimId).toBeTruthy();
  });

  it("M5: stores and maps amounts above 2^63-1 exactly as base-unit decimal strings", async () => {
    expect(baseUnitsString(new Prisma.Decimal("10000000000000000000000000"))).toBe(
      "10000000000000000000000000",
    );
    expect(baseUnitsString(new Prisma.Decimal("10000000000000000000").toFixed(0))).toBe(
      "10000000000000000000",
    );
    const { service, repo } = setup();
    const huge = "10000000000000000000000000";
    const exactOut = await pending(service, {
      idempotencyKey: "idem-m5-large-out",
      amountMode: "exact_out",
      amount: huge,
    });
    const view = await service.getUserPayment(PID, exactOut.id);
    // fee = ceil(huge * 0.0025) = 25000000000000000000000
    expect(view.quote.destinationMinAmount).toBe(huge);
    expect(view.quote.sourceAmount).toBe("10025000000000000000000000");
    expect(view.quote.feeAmount).toBe("25000000000000000000000");
    expect(view.quote.maxFeeAmount).toBe("25000000000000000000000");
    expect(BigInt(view.quote.sourceAmount)).toBe(
      BigInt(view.quote.destinationMinAmount) + BigInt(view.quote.maxFeeAmount),
    );
    expect(view.fundingPlan).toBeNull();
    const approval = await service.approvePayment(PID, exactOut.id, {
      expectedVersion: view.version,
      expectedDigest: view.approvalDigest as string,
    });
    expect(approval.signingPlan.sourceAmount).toBe("10025000000000000000000000");
    expect(approval.signingPlan.destinationAmount).toBe(huge);
    expect(approval.signingPlan.simulated).toBe(true);
    const row = repo.intents.get(exactOut.id) as IntentRow;
    expect(typeof row.amount).toBe("string");
    expect(row.amount).toBe(huge);
  });

  it("L1: idempotency replay enforces live grant scope and token-scope intersection", async () => {
    const { service, repo } = setup();
    const created = await pending(service);
    const grant = repo.grants.get(GRANT) as AgentPaymentGrantRow;
    grant.scopes = ["wallet:read", "payments:read"];
    await expectPaymentError(pending(service), "capability_error", "grant_unavailable");
    // New requests are rejected too.
    await expectPaymentError(
      pending(service, { idempotencyKey: "idem-new-after-scope" }),
      "capability_error",
      "grant_unavailable",
    );
    expect(repo.intents.size).toBe(1);

    grant.scopes = ["wallet:read", "payments:read", "payments:request"];
    const narrowCaller: AgentPaymentCaller = { ...CALLER, scopes: ["wallet:read", "payments:read"] };
    await expectPaymentError(
      service.requestPayment(narrowCaller, requestInput()),
      "capability_error",
      "grant_unavailable",
    );
    const scopedCaller: AgentPaymentCaller = {
      ...CALLER,
      scopes: ["wallet:read", "payments:read", "payments:request"],
    };
    const replay = await service.requestPayment(scopedCaller, requestInput());
    expect(replay.id).toBe(created.id);
  });
});

describe("AgentPaymentsService hardening round 2 (H2 recovery, claim check, abandon)", () => {
  it("H2.1: reconciles a lost-response claim to completed from corroborated provider evidence (no new funding)", async () => {
    const { service, repo, provider } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const deposit = (await service.getUserPayment(PID, id)).quote.depositAddress;
    const txHash = `0x${"a".repeat(64)}`;
    provider.recordDepositToAddress(deposit, {
      state: "completed",
      deliveredAmount: claim.payment.fundingPlan?.destinationMinAmount ?? "997500000000000000",
      txRefs: [txHash],
    });

    const detail = await service.getUserPayment(PID, id);
    expect(detail.status).toBe("completed");
    expect(detail.chainTxHash).toBe(txHash);
    expect(detail.signedOperationRef).toBe(`evm:56:${txHash}`);
    const dispatchAttempts = detail.attempts.filter((a) => a.kind === "dispatch");
    expect(dispatchAttempts).toHaveLength(1);
    expect(dispatchAttempts[0].status).toBe("completed");
    expect(dispatchAttempts[0].chainTxHash).toBe(txHash);
    expect(dispatchAttempts[0].signedOperationRef).toBe(`evm:56:${txHash}`);

    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.status).toBe("completed");
    expect(receipt.deliveredAmount).toBe(claim.payment.fundingPlan?.destinationMinAmount);
    expect(receipt.txRefs).toEqual([txHash]);

    // No fresh funding/claim is possible for the same intent.
    await expectPaymentError(claimDispatch(service, id, approval), "conflict", "already_dispatched");
    expect(repo.attempts.filter((a) => a.intentId === id && a.kind === "dispatch")).toHaveLength(1);
  });

  it("H2.1: reconciles a lost-response claim to refunded from an explicit corroborated refund amount", async () => {
    const { service, provider } = setup();
    const { id, approval } = await approved(service);
    await claimDispatch(service, id, approval);
    const deposit = (await service.getUserPayment(PID, id)).quote.depositAddress;
    const txHash = `0x${"b".repeat(64)}`;
    provider.recordDepositToAddress(deposit, {
      state: "refunded",
      refundedAmount: "500000000000000000",
      txRefs: [txHash],
    });

    const detail = await service.getUserPayment(PID, id);
    expect(detail.status).toBe("refunded");
    expect(detail.chainTxHash).toBe(txHash);
    expect(detail.signedOperationRef).toBe(`evm:56:${txHash}`);
    expect(detail.attempts.filter((a) => a.kind === "dispatch")).toHaveLength(1);
    expect(detail.attempts[0].status).toBe("refunded");
    expect(detail.attempts[0].chainTxHash).toBe(txHash);
    const receipt = await service.getUserReceipt(PID, id);
    expect(receipt.status).toBe("refunded");
    expect(receipt.refundedAmount).toBe("500000000000000000");
  });

  it("H2.1: a determined corroborated provider failure closes the claimed attempt as failed and never revives it", async () => {
    const { service, provider } = setup();
    const { id, approval } = await approved(service);
    await claimDispatch(service, id, approval);
    const deposit = (await service.getUserPayment(PID, id)).quote.depositAddress;
    provider.recordDepositToAddress(deposit, { state: "failed", reason: "provider_cannot_fund" });

    const failed = await service.getUserPayment(PID, id);
    expect(failed.status).toBe("failed");
    expect(failed.failedAt).not.toBeNull();
    expect(failed.attempts.filter((a) => a.kind === "dispatch")).toHaveLength(1);
    expect(failed.attempts[0].status).toBe("failed");

    // Late completed evidence on a terminal record is recorded, never revives approval/completion.
    provider.recordDepositToAddress(deposit, {
      state: "completed",
      deliveredAmount: "997500000000000000",
      txRefs: [`0x${"c".repeat(64)}`],
    });
    const after = await service.getUserPayment(PID, id);
    expect(after.status).toBe("failed");
    expect(after.attempts.filter((a) => a.kind === "reconciliation").length).toBeGreaterThanOrEqual(1);
    await expectPaymentError(
      service.getUserReceipt(PID, id),
      "conflict",
      "receipt_pending",
    );
  });

  it("H2.1: non-decisive evidence (pending) leaves the claim submitting for reconciliation", async () => {
    const { service, provider } = setup();
    const { id, approval } = await approved(service);
    await claimDispatch(service, id, approval);
    const deposit = (await service.getUserPayment(PID, id)).quote.depositAddress;
    provider.recordDepositToAddress(deposit, { state: "pending" });
    const detail = await service.getUserPayment(PID, id);
    expect(detail.status).toBe("submitting");
    expect(detail.attempts.filter((a) => a.kind === "dispatch")[0].status).toBe("claimed");
  });

  it("H2.2: /submission rejects the stale pre-claim version and accepts the current claimed version; a server markBroadcast race replays idempotently", async () => {
    const { service, gate } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const txHash = `0x${"d".repeat(64)}`;
    // Pre-claim version (stale) is rejected; nothing is attached.
    await expectPaymentError(
      service.submitExecution(PID, id, {
        expectedVersion: approval.signingPlan.version,
        signedOperationRef: `evm:56:${txHash}`,
        chainTxHash: txHash,
      }),
      "conflict",
      "stale_version",
    );
    // Retry with the post-claim version succeeds (durable wallet retry after a failed markBroadcast).
    await expectPaymentError(
      service.submitExecution(PID, id, {
        expectedVersion: claim.payment.version,
        signedOperationRef: `evm:56:${txHash}`,
        chainTxHash: txHash,
        claimId: "wrong-claim",
      }),
      "conflict",
      "dispatch_claim_mismatch",
    );
    const submitted = await service.submitExecution(PID, id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
      claimId: claim.payment.dispatchClaimId as string,
    });
    expect(submitted.status).toBe("submitted");

    // Second path: the server attached the broadcast itself before the wallet's retry.
    const second = setup();
    const b = await approved(second.service);
    const bClaim = await claimDispatch(second.service, b.id, b.approval);
    const hash2 = `0x${"e".repeat(64)}`;
    await second.gate.markBroadcast({
      pid: PID,
      intentId: b.id,
      claimId: bClaim.payment.dispatchClaimId as string,
      expectedVersion: bClaim.payment.version,
      chainTxHash: hash2,
      signedOperationRef: `evm:56:${hash2}`,
      now: new Date(),
    });
    const replayed = await second.service.submitExecution(PID, b.id, {
      expectedVersion: bClaim.payment.version,
      signedOperationRef: `evm:56:${hash2}`,
      chainTxHash: hash2,
    });
    expect(replayed.status).toBe("submitted");
    expect(replayed.chainTxHash).toBe(hash2);
    expect(second.repo.attempts.filter((a) => a.intentId === b.id && a.kind === "dispatch")).toHaveLength(1);
    void gate;
  });

  it("H3: claim-bound /dispatch/check validates live policy without changing claim state", async () => {
    const { service, repo, values } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    const before = await service.getUserPayment(PID, id);

    await expect(service.checkInjectedDispatch(PID, id, { claimId })).resolves.toEqual({ ok: true });

    // Wrong claim id is refused and never mutates state.
    await expectPaymentError(
      service.checkInjectedDispatch(PID, id, { claimId: "another-claim" }),
      "conflict",
      "already_dispatched",
    );

    const assertUnchanged = async () => {
      const row = await service.getUserPayment(PID, id);
      expect(row.status).toBe(before.status);
      expect(row.version).toBe(before.version);
      expect(row.dispatchClaimId).toBe(claimId);
      expect(row.attempts.filter((a) => a.kind === "dispatch")).toHaveLength(1);
    };

    const grant = repo.grants.get(GRANT) as AgentPaymentGrantRow;
    grant.status = "revoked";
    await expectPaymentError(service.checkInjectedDispatch(PID, id, { claimId }), "capability_error", "grant_unavailable");
    await assertUnchanged();
    grant.status = "active";

    grant.scopes = ["wallet:read", "payments:read"];
    await expectPaymentError(service.checkInjectedDispatch(PID, id, { claimId }), "capability_error", "grant_unavailable");
    await assertUnchanged();
    grant.scopes = ["wallet:read", "payments:read", "payments:request"];

    (repo.sources.get(SOURCE_ID) as AgentPaymentSourceRow).status = "inactive";
    await expectPaymentError(service.checkInjectedDispatch(PID, id, { claimId }), "capability_error", "source_unavailable");
    await assertUnchanged();
    (repo.sources.get(SOURCE_ID) as AgentPaymentSourceRow).status = "active";

    values.PID_AGENT_PAYMENTS_ENABLED = "false";
    await expectPaymentError(service.checkInjectedDispatch(PID, id, { claimId }), "feature_disabled", "kill_switch");
    await assertUnchanged();
    values.PID_AGENT_PAYMENTS_ENABLED = "true";

    // Deadline margin: connection waits completing inside the safety margin must refuse.
    const row = repo.intents.get(id) as IntentRow;
    const savedExecutionExpiry = row.executionExpiresAt;
    row.executionExpiresAt = new Date(Date.now() + 10_000);
    await expectPaymentError(service.checkInjectedDispatch(PID, id, { claimId }), "conflict", "fresh_review_required");
    await assertUnchanged();
    row.executionExpiresAt = savedExecutionExpiry;
    await expect(service.checkInjectedDispatch(PID, id, { claimId })).resolves.toEqual({ ok: true });
  });

  it("H2.4: /abandon closes ONLY a proven pre-signature rejection of the current claim; unknown outcomes are not accepted", async () => {
    const { service, repo } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;

    // Closed reason: a bare/uncertain cancellation is not accepted.
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, {
        claimId,
        expectedVersion: claim.payment.version,
        reason: "cancelled",
      }),
      "validation",
      "validation",
    );
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, {
        claimId,
        expectedVersion: approval.signingPlan.version,
        reason: "signer_rejected",
      }),
      "conflict",
      "stale_version",
    );
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, {
        claimId: "other-claim",
        expectedVersion: claim.payment.version,
        reason: "signer_rejected",
      }),
      "conflict",
      "dispatch_claim_mismatch",
    );
    expect((repo.intents.get(id) as IntentRow).status).toBe("submitting");

    const abandoned = await service.abandonInjectedDispatch(PID, id, {
      claimId,
      expectedVersion: claim.payment.version,
      reason: "signer_rejected",
    });
    expect(abandoned.status).toBe("failed");
    expect(abandoned.version).toBe(claim.payment.version + 1);
    expect(abandoned.failedAt).not.toBeNull();
    const attempts = repo.attempts.filter((a) => a.intentId === id && a.kind === "dispatch");
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe("failed");
    // No fresh debit or claim on the same intent; quota no longer counts it as open.
    await expectPaymentError(claimDispatch(service, id, approval), "conflict", "already_dispatched");
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, {
        claimId,
        expectedVersion: abandoned.version,
        reason: "signer_rejected",
      }),
      "conflict",
      "status_failed",
    );
  });
});

describe("AgentPaymentsService hardening round 3 (N2 binding, N3 admission) via real gate/repo", () => {
  it("N2: binds one immutable operation per claim; identical replay idempotent; different operation conflicts claim_bound before anything else", async () => {
    const { service, repo, gate } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    const version = claim.payment.version;
    const opA = { operationHash: "a".repeat(64), operation: { kind: "evm_execute", deadline: 1 } };
    const opB = { operationHash: "b".repeat(64), operation: { kind: "evm_execute", deadline: 2 } };

    const first = await gate.admitOperation({ pid: PID, intentId: id, claimId, expectedVersion: version, ...opA });
    expect(first.replay).toBe(false);
    const replay = await gate.admitOperation({ pid: PID, intentId: id, claimId, expectedVersion: version, ...opA });
    expect(replay.replay).toBe(true);
    await expect(
      gate.admitOperation({ pid: PID, intentId: id, claimId, expectedVersion: version, ...opB }),
    ).rejects.toMatchObject({ reason: "claim_bound" });

    // A bound claim cannot be re-blessed by a quote/precheck unless the path
    // verifies operation identity at admission (Solana relayer path).
    await expect(gate.precheck({ pid: PID, intentId: id, version, claimId })).rejects.toMatchObject({
      reason: "claim_bound",
    });
    await expect(
      gate.precheck({ pid: PID, intentId: id, version, claimId, allowBound: true }),
    ).resolves.toBeTruthy();

    expect((repo.intents.get(id) as IntentRow).status).toBe("submitting");
    expect(repo.attempts.filter((a) => a.intentId === id && a.kind === "dispatch")).toHaveLength(1);
  });

  it("N2: concurrent different operations on one claim bind exactly once", async () => {
    const { service, repo, gate } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    const version = claim.payment.version;
    const results = await Promise.allSettled([
      gate.admitOperation({
        pid: PID,
        intentId: id,
        claimId,
        expectedVersion: version,
        operationHash: "1".repeat(64),
        operation: { kind: "evm_execute", deadline: 1 },
      }),
      gate.admitOperation({
        pid: PID,
        intentId: id,
        claimId,
        expectedVersion: version,
        operationHash: "2".repeat(64),
        operation: { kind: "evm_execute", deadline: 2 },
      }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as AgentPaymentGateError).reason).toBe("claim_bound");
    const attempt = repo.attempts.find((a) => a.intentId === id && a.kind === "dispatch") as Record<string, any>;
    expect([("1".repeat(64)), ("2".repeat(64))]).toContain(attempt.boundOperationHash);
    expect(attempt.sendAdmittedAt).toBeInstanceOf(Date);
  });

  it("N3: /abandon conflicts after admission or after broadcast-before-attachment; incident recorded, submitting kept, no quota release as failed", async () => {
    const { service, repo, gate } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    const version = claim.payment.version;
    await gate.admitOperation({
      pid: PID,
      intentId: id,
      claimId,
      expectedVersion: version,
      operationHash: "c".repeat(64),
      operation: { kind: "evm_execute", deadline: 1 },
    });

    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, { claimId, expectedVersion: version, reason: "signer_rejected" }),
      "conflict",
      "operation_admitted",
    );
    const row = repo.intents.get(id) as IntentRow;
    expect(row.status).toBe("submitting");
    expect(row.version).toBe(version);
    expect(row.failedAt).toBeNull();
    const attempt = repo.attempts.find((a) => a.intentId === id && a.kind === "dispatch") as Record<string, any>;
    expect(attempt.status).toBe("claimed");
    expect(repo.events.some((e) => e.intentId === id && e.type === "dispatch_abandonment_reported")).toBe(true);

    // Broadcast landed but attach failed: still submitting with attempt refs;
    // abandon must still conflict, never terminalize.
    attempt.chainTxHash = "0x" + "f".repeat(64);
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, { claimId, expectedVersion: version, reason: "signer_rejected" }),
      "conflict",
      "operation_admitted",
    );
    expect((repo.intents.get(id) as IntentRow).status).toBe("submitting");
  });

  it("N3: external admission binds the operation, identical replay is ok, different conflicts; abandon only wins pre-admission", async () => {
    const { service, repo } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    const version = claim.payment.version;
    const operation = "evm:56:0x1111111111111111111111111111111111111111:0x2222222222222222222222222222222222222222:1000:native";

    await expect(
      service.admitInjectedDispatch(PID, id, { claimId, expectedVersion: version, operation }),
    ).resolves.toEqual({ ok: true });
    await expect(
      service.admitInjectedDispatch(PID, id, { claimId, expectedVersion: version, operation }),
    ).resolves.toEqual({ ok: true });
    await expectPaymentError(
      service.admitInjectedDispatch(PID, id, {
        claimId,
        expectedVersion: version,
        operation: operation.replace("1000", "2000"),
      }),
      "conflict",
      "claim_bound",
    );
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, { claimId, expectedVersion: version, reason: "signer_rejected" }),
      "conflict",
      "operation_admitted",
    );
    expect((repo.intents.get(id) as IntentRow).status).toBe("submitting");
  });

  it("N3: simultaneous admission vs abandon is atomic and never yields failed + admitted", async () => {
    const { service, gate } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    const version = claim.payment.version;
    const results = await Promise.allSettled([
      service.admitInjectedDispatch(PID, id, {
        claimId,
        expectedVersion: version,
        operation: "solana:11111111111111111111111111111111:22222222222222222222222222222222:1000:SOL",
      }),
      service.abandonInjectedDispatch(PID, id, { claimId, expectedVersion: version, reason: "signer_rejected" }),
    ]);
    const [admitResult, abandonResult] = results;
    const latest = await service.getUserPayment(PID, id);
    if (abandonResult.status === "fulfilled") {
      expect(latest.status).toBe("failed");
      expect(admitResult.status).toBe("rejected");
    } else {
      expect(latest.status).toBe("submitting");
      expect(admitResult.status).toBe("fulfilled");
      expect((abandonResult.reason as { reason?: string }).reason).toBe("operation_admitted");
    }
    expect(
      results.filter((r) => r.status === "fulfilled").length +
        results.filter((r) => r.status === "rejected").length,
    ).toBe(2);
    // exactly one of the two mutually exclusive outcomes happened
    expect(latest.status === "failed" && admitResult.status === "fulfilled").toBe(false);
    void gate;
  });

  it("N3: abandon after the broadcast was attached records an admitted incident and conflicts (never failed)", async () => {
    const { service, repo, gate } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const claimId = claim.payment.dispatchClaimId as string;
    await gate.admitOperation({
      pid: PID,
      intentId: id,
      claimId,
      expectedVersion: claim.payment.version,
      operationHash: "e".repeat(64),
      operation: { kind: "evm_execute", deadline: 1 },
    });
    const txHash = `0x${"5".repeat(64)}`;
    await gate.markBroadcast({
      pid: PID,
      intentId: id,
      claimId,
      expectedVersion: claim.payment.version,
      chainTxHash: txHash,
      signedOperationRef: `evm:56:${txHash}`,
      now: new Date(),
    });
    await expectPaymentError(
      service.abandonInjectedDispatch(PID, id, {
        claimId,
        expectedVersion: claim.payment.version,
        reason: "signer_rejected",
      }),
      "conflict",
      "operation_admitted",
    );
    const latest = await service.getUserPayment(PID, id);
    expect(["submitted", "settling", "completed"]).toContain(latest.status);
    expect(repo.events.some((e) => e.intentId === id && e.type === "dispatch_abandonment_reported")).toBe(true);
  });

  it("N5: identical /submission replay after provider recovery is idempotent, not already_dispatched", async () => {
    const { service, provider } = setup();
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const deposit = (await service.getUserPayment(PID, id)).quote.depositAddress;
    const txHash = `0x${"9".repeat(64)}`;
    provider.recordDepositToAddress(deposit, {
      state: "completed",
      deliveredAmount: claim.payment.fundingPlan?.destinationMinAmount ?? "997500000000000000",
      txRefs: [txHash],
    });
    const recovered = await service.getUserPayment(PID, id);
    expect(recovered.status).toBe("completed");
    expect(recovered.chainTxHash).toBe(txHash);
    expect(recovered.signedOperationRef).toBe(`evm:56:${txHash}`);

    const replay = await service.submitExecution(PID, id, {
      expectedVersion: claim.payment.version,
      signedOperationRef: `evm:56:${txHash}`,
      chainTxHash: txHash,
      claimId: claim.payment.dispatchClaimId as string,
    });
    expect(replay.status).toBe("completed");
    expect(replay.chainTxHash).toBe(txHash);
    // A different hash on the terminal record is still a conflict.
    await expectPaymentError(
      service.submitExecution(PID, id, {
        expectedVersion: claim.payment.version,
        signedOperationRef: `evm:56:0x${"8".repeat(64)}`,
        chainTxHash: `0x${"8".repeat(64)}`,
        claimId: claim.payment.dispatchClaimId as string,
      }),
      "conflict",
      "already_dispatched",
    );
  });
});

describe("AgentPaymentsService hardening round 3 N5 provenance", () => {
  it("does not persist destination txRefs as proven source chainTxHash/signedOperationRef during recovery", async () => {
    const provider = new MockPaymentProvider();
    const { service } = setup({ provider });
    const { id, approval } = await approved(service);
    const claim = await claimDispatch(service, id, approval);
    const destinationTx = `0x${"7".repeat(64)}`;
    jest.spyOn(provider, "getStatus").mockResolvedValue({
      state: "completed",
      corroborated: true,
      chainTxHash: null,
      deliveredAmount: claim.payment.fundingPlan?.destinationMinAmount ?? "997500000000000000",
      txRefs: [destinationTx],
      observedAt: new Date(),
    });
    const detail = await service.getUserPayment(PID, id);
    expect(detail.chainTxHash).toBeNull();
    expect(detail.signedOperationRef).toBeNull();
    const attempt = detail.attempts.find((a) => a.kind === "dispatch");
    expect(attempt?.chainTxHash).toBeNull();
    expect(attempt?.signedOperationRef).toBeNull();
  });
});

describe("AgentPaymentsService MCP client deregistration and link environment (M3/L4)", () => {
  it("M3: rejects MCP payment requests and reads once the client is no longer registered", async () => {
    const { service } = setup({ config: { MCP_OAUTH_CLIENTS: "[]" } });
    await expectPaymentError(service.requestPayment(CALLER, requestInput()), "capability_error", "grant_unavailable");
    await expectPaymentError(service.getPayment(CALLER, PAYMENT_ID_FOR_DEREG), "not_found");
    await expectPaymentError(service.listPayments(CALLER), "not_found");
    await expectPaymentError(service.getPaymentReceipt(CALLER, PAYMENT_ID_FOR_DEREG), "not_found");
  });

  it("M3: an explicitly registered client still works for payment requests", async () => {
    const clients = JSON.stringify([
      { clientId: "claude", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] },
    ]);
    const { service } = setup({ config: { MCP_OAUTH_CLIENTS: clients } });
    const result = await service.requestPayment(CALLER, requestInput());
    expect(result.status).toBe("pending_approval");
  });

  it("L4: approval links carry the issuing stack environment", async () => {
    const mainnet = setup({ config: { PID_NETWORK: "mainnet" } });
    const mainResult = await mainnet.service.requestPayment(CALLER, requestInput());
    expect(mainResult.approvalUrl).toBe(`https://peridot.id/agent/payments/${mainResult.id}?env=mainnet`);

    const testnet = setup({ config: { PID_NETWORK: "testnet" } });
    const testResult = await testnet.service.requestPayment(CALLER, requestInput());
    expect(testResult.approvalUrl).toBe(`https://peridot.id/agent/payments/${testResult.id}?env=testnet`);
  });
});

const PAYMENT_ID_FOR_DEREG = "99999999-9999-4999-8999-999999999999";

describe("AgentPaymentsService preflight (read-only, PID_AGENT_PAYMENT_PREFLIGHT_ENABLED)", () => {
  const PREFLIGHT_ON = { PID_AGENT_PAYMENT_PREFLIGHT_ENABLED: "true" };

  function preflightSetup(provider?: any) {
    return setup({ provider, config: PREFLIGHT_ON });
  }

  function snapshot(repo: FakeRepo) {
    return {
      intents: JSON.stringify([...repo.intents.entries()]),
      events: JSON.stringify(repo.events),
      attempts: JSON.stringify(repo.attempts),
    };
  }

  it("is ON by default and an explicit false disables it with no provider I/O", async () => {
    const enabled = setup({ config: {} });
    const createdEnabled = await pending(enabled.service);
    await expect(enabled.service.preflightUserPayment(PID, createdEnabled.id)).resolves.toMatchObject({
      readOnly: true,
    });

    const disabled = setup({ config: { PID_AGENT_PAYMENT_PREFLIGHT_ENABLED: "false" } });
    const created = await pending(disabled.service);
    const capsSpy = jest.spyOn(disabled.provider, "capabilities");
    const drySpy = jest.spyOn(disabled.provider, "dryQuote");
    const before = snapshot(disabled.repo);

    await expectPaymentError(
      disabled.service.preflightUserPayment(PID, created.id),
      "feature_disabled",
      "preflight_disabled",
    );
    expect(capsSpy).not.toHaveBeenCalled();
    expect(drySpy).not.toHaveBeenCalled();
    expect(snapshot(disabled.repo)).toEqual(before);
  });

  it("hides another PID's payment behind the non-disclosing not-found", async () => {
    const { service, provider } = preflightSetup();
    const created = await pending(service);
    const drySpy = jest.spyOn(provider, "dryQuote");

    await expectPaymentError(service.preflightUserPayment(OTHER_PID, created.id), "not_found");
    await expectPaymentError(service.preflightUserPayment(PID, "99999999-9999-4999-8999-999999999999"), "not_found");
    expect(drySpy).not.toHaveBeenCalled();
  });

  it("returns bounded read-only checks for pending_approval and approved intents", async () => {
    const { service, repo, provider } = preflightSetup();
    const created = await pending(service);
    const row = repo.intents.get(created.id)!;
    const drySpy = jest.spyOn(provider, "dryQuote");

    for (const status of ["pending_approval", "approved"]) {
      row.status = status;
      const result = await service.preflightUserPayment(PID, created.id);
      expect(result.ok).toBe(true);
      expect(result.readOnly).toBe(true);
      expect(result.checks.find((c) => c.id === "provider_dry_quote")?.status).toBe("pass");
      expect(result.checks.find((c) => c.id === "preview_matches_quote")?.status).toBe("pass");
      expect(result.checks.find((c) => c.id === "route_available")?.status).toBe("pass");
      expect(result.checks.find((c) => c.id === "quote_not_expired")?.status).toBe("pass");
      expect(result.checks.find((c) => c.id === "privacy_disclosure")?.status).toBe("pass");
      expect(result.preview).toBeDefined();
      expect(result.preview).not.toHaveProperty("depositAddress");
      expect(result.preview).not.toHaveProperty("providerRef");
    }
    expect(drySpy).toHaveBeenCalledTimes(2);
    // Status was only mutated by the test, never by preflight.
    expect(row.status).toBe("approved");
  });

  it("refuses terminal, expired and dispatched intents without provider I/O", async () => {
    const { service, repo, provider } = preflightSetup();
    const drySpy = jest.spyOn(provider, "dryQuote");
    const cases: Array<[string, string, boolean?]> = [
      ["expired", "expired"],
      ["rejected", "status_rejected"],
      ["cancelled", "status_cancelled"],
      ["completed", "status_completed"],
      ["refunded", "status_refunded"],
      ["failed", "status_failed"],
      ["preparing", "status_preparing"],
      ["submitting", "already_dispatched"],
      ["submitted", "already_dispatched"],
      ["settling", "already_dispatched"],
      ["reconciliation_required", "already_dispatched"],
    ];
    for (const [status, reason] of cases) {
      const id = `00000000-0000-4000-8000-${String(cases.findIndex((c) => c[0] === status)).padStart(12, "0")}`;
      const now = new Date();
      repo.intents.set(id, {
        id,
        pid: PID,
        status,
        version: 1,
        expiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
        updatedAt: now,
        quote: null,
        dispatchClaimId: null,
      });
      await expectPaymentError(service.preflightUserPayment(PID, id), "conflict", reason);
    }
    expect(drySpy).not.toHaveBeenCalled();
  });

  it("checks local expiry without writing status, version or events", async () => {
    const { service, repo, provider } = preflightSetup();
    const created = await pending(service);
    const row = repo.intents.get(created.id)!;
    row.expiresAt = new Date(Date.now() - 1_000);
    const versionBefore = row.version;
    const drySpy = jest.spyOn(provider, "dryQuote");
    const transitionSpy = jest.spyOn(repo, "transitionIntent");
    const before = snapshot(repo);

    await expectPaymentError(service.preflightUserPayment(PID, created.id), "conflict", "expired");
    expect(drySpy).not.toHaveBeenCalled();
    expect(transitionSpy).not.toHaveBeenCalled();
    expect(snapshot(repo)).toEqual(before);
    expect(row.status).toBe("pending_approval");
    expect(row.version).toBe(versionBefore);
  });

  it("never writes intent, event, version, quote, digest, dispatch or deposit state", async () => {
    const { service, repo, provider } = preflightSetup();
    const created = await pending(service);
    const row = repo.intents.get(created.id)!;
    const before = snapshot(repo);
    const rowBefore = structuredClone(row);
    const quotes = (provider as unknown as { quotes: Map<string, unknown> }).quotes;
    const quoteCount = quotes.size;
    const transitionSpy = jest.spyOn(repo, "transitionIntent");
    const claimSpy = jest.spyOn(repo, "claimDispatch");
    const notifySpy = jest.spyOn(provider, "notifyDeposit");
    const statusSpy = jest.spyOn(provider, "getStatus");
    const quoteSpy = jest.spyOn(provider, "quote");

    const result = await service.preflightUserPayment(PID, created.id);

    expect(result.ok).toBe(true);
    expect(transitionSpy).not.toHaveBeenCalled();
    expect(claimSpy).not.toHaveBeenCalled();
    expect(notifySpy).not.toHaveBeenCalled();
    expect(statusSpy).not.toHaveBeenCalled();
    expect(quoteSpy).not.toHaveBeenCalled();
    expect(quotes.size).toBe(quoteCount);
    expect(snapshot(repo)).toEqual(before);
    expect(row).toEqual(rowBefore);
  });

  it("fails local checks for an expired frozen quote or missing/invalid disclosure", async () => {
    const { service, repo } = preflightSetup();
    const created = await pending(service);
    const row = repo.intents.get(created.id)!;
    const quote = row.quote as Record<string, any>;

    row.quote = { ...quote, quoteExpiresAt: new Date(Date.now() - 1_000).toISOString() };
    const expired = await service.preflightUserPayment(PID, created.id);
    expect(expired.ok).toBe(false);
    expect(expired.checks.find((c) => c.id === "quote_not_expired")?.status).toBe("fail");

    row.quote = { ...quote, privacyDisclosure: null };
    const missing = await service.preflightUserPayment(PID, created.id);
    expect(missing.ok).toBe(false);
    expect(missing.checks.find((c) => c.id === "privacy_disclosure")?.status).toBe("fail");

    row.quote = { ...quote, privacyDisclosure: { ...quote.privacyDisclosure, hides: ["<script>x</script>"] } };
    const invalid = await service.preflightUserPayment(PID, created.id);
    expect(invalid.ok).toBe(false);
    expect(invalid.checks.find((c) => c.id === "privacy_disclosure")?.status).toBe("fail");
  });

  it("fails capability checks when the provider no longer supports chain, bounds or privacy mode", async () => {
    let narrowed = false;
    class ToggleCapsProvider extends MockPaymentProvider {
      override capabilities() {
        const caps = super.capabilities();
        if (!narrowed) return caps;
        return { ...caps, chains: ["eip155:1"], privacyModes: ["public"], minAmount: "999999999999999999999999" };
      }
    }
    const { service, repo } = preflightSetup(new ToggleCapsProvider());
    const created = await pending(service);
    narrowed = true;

    const result = await service.preflightUserPayment(PID, repo.intents.get(created.id)!.id);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.id === "provider_route")?.status).toBe("fail");
    expect(result.checks.find((c) => c.id === "provider_amount")?.status).toBe("fail");
    expect(result.checks.find((c) => c.id === "provider_privacy_mode")?.status).toBe("fail");
  });

  it("fails closed when capabilities throw", async () => {
    let throwCaps = false;
    class ThrowingCapsProvider extends MockPaymentProvider {
      override capabilities() {
        if (throwCaps) throw new Error("caps failed with SECRET");
        return super.capabilities();
      }
    }
    const { service } = preflightSetup(new ThrowingCapsProvider());
    const created = await pending(service);
    throwCaps = true;
    const result = await service.preflightUserPayment(PID, created.id);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.id === "provider_capabilities")?.status).toBe("fail");
    expect(JSON.stringify(result)).not.toContain("SECRET");
  });

  it("fails preview mismatch checks and route-unavailable checks", async () => {
    class MismatchProvider extends MockPaymentProvider {
      override async dryQuote(request: any) {
        const preview = await super.dryQuote(request);
        return { ...preview, destinationAmount: "1" };
      }
    }
    const mismatch = preflightSetup(new MismatchProvider());
    const createdMismatch = await pending(mismatch.service);
    const mismatchResult = await mismatch.service.preflightUserPayment(PID, createdMismatch.id);
    expect(mismatchResult.ok).toBe(false);
    expect(mismatchResult.checks.find((c) => c.id === "preview_matches_quote")?.status).toBe("fail");
    expect(mismatchResult.checks.find((c) => c.id === "provider_dry_quote")?.status).toBe("pass");

    for (const override of [
      { feeAsset: "eip155:1/erc20:0x0000000000000000000000000000000000000001" },
      { feeAmount: "1" },
      { maxFeeAmount: "99999999999999999999999999999" },
    ]) {
      class FeeMismatchProvider extends MockPaymentProvider {
        override async dryQuote(request: any) {
          const preview = await super.dryQuote(request);
          return { ...preview, ...override };
        }
      }
      const feeMismatch = preflightSetup(new FeeMismatchProvider());
      const createdFee = await pending(feeMismatch.service);
      const feeResult = await feeMismatch.service.preflightUserPayment(PID, createdFee.id);
      expect(feeResult.ok).toBe(false);
      const check = feeResult.checks.find((c) => c.id === "preview_matches_quote");
      expect(check?.status).toBe("fail");
      expect(check?.detail).toMatch(/fees do not match/i);
    }

    class UnavailableProvider extends MockPaymentProvider {
      override async dryQuote(request: any) {
        const preview = await super.dryQuote(request);
        return { ...preview, routeAvailable: false, reason: "no_liquidity" };
      }
    }
    const unavailable = preflightSetup(new UnavailableProvider());
    const createdUnavailable = await pending(unavailable.service);
    const unavailableResult = await unavailable.service.preflightUserPayment(PID, createdUnavailable.id);
    expect(unavailableResult.ok).toBe(false);
    expect(unavailableResult.checks.find((c) => c.id === "route_available")?.status).toBe("fail");
    expect(unavailableResult.checks.find((c) => c.id === "route_available")?.detail).toContain("no_liquidity");
  });

  it("maps provider dry-quote failures to bounded fail checks without raw messages or preview", async () => {
    class FailingProvider extends MockPaymentProvider {
      override async dryQuote(): Promise<any> {
        throw new PaymentProviderError(
          "Authorization: Bearer SECRET-TOKEN raw provider body",
          "provider_timeout",
          true,
        );
      }
    }
    const failing = preflightSetup(new FailingProvider());
    const created = await pending(failing.service);
    const result = await failing.service.preflightUserPayment(PID, created.id);
    expect(result.ok).toBe(false);
    expect(result.preview).toBeUndefined();
    const check = result.checks.find((c) => c.id === "provider_dry_quote");
    expect(check?.status).toBe("fail");
    expect(check?.detail).toContain("timed out");
    expect(check?.detail).toContain("provider_timeout");
    expect(JSON.stringify(result)).not.toContain("SECRET-TOKEN");
    expect(JSON.stringify(result)).not.toContain("raw provider body");

    class MalformedPreviewProvider extends MockPaymentProvider {
      override async dryQuote(): Promise<any> {
        return { sourceChain: "eip155:56" };
      }
    }
    const malformed = preflightSetup(new MalformedPreviewProvider());
    const createdMalformed = await pending(malformed.service);
    const malformedResult = await malformed.service.preflightUserPayment(PID, createdMalformed.id);
    expect(malformedResult.ok).toBe(false);
    expect(malformedResult.preview).toBeUndefined();
    expect(malformedResult.checks.find((c) => c.id === "provider_dry_quote")?.status).toBe("fail");

    class UnexpectedErrorProvider extends MockPaymentProvider {
      override async dryQuote(): Promise<any> {
        throw new Error("unexpected SECRET");
      }
    }
    const unexpected = preflightSetup(new UnexpectedErrorProvider());
    const createdUnexpected = await pending(unexpected.service);
    const unexpectedResult = await unexpected.service.preflightUserPayment(PID, createdUnexpected.id);
    expect(unexpectedResult.ok).toBe(false);
    expect(JSON.stringify(unexpectedResult)).not.toContain("SECRET");
  });

  it("marks provider_dry_quote skipped (not failed) when the provider does not support dry quotes", async () => {
    class NoDryQuoteProvider extends MockPaymentProvider {
      override capabilities() {
        return { ...super.capabilities(), supportsDryQuote: false };
      }
      override async dryQuote(request: any) {
        return super.dryQuote(request);
      }
    }
    const unsupported = preflightSetup(new NoDryQuoteProvider());
    const created = await pending(unsupported.service);
    const drySpy = jest.spyOn(unsupported.provider as any, "dryQuote");
    const result = await unsupported.service.preflightUserPayment(PID, created.id);
    expect(result.ok).toBe(true);
    expect(result.readOnly).toBe(true);
    expect(result.preview).toBeUndefined();
    expect(result.checks.find((c) => c.id === "provider_dry_quote")?.status).toBe("skipped");
    expect(drySpy).not.toHaveBeenCalled();
  });

  it("keeps the existing kill switch effective while preflight stays read-only", async () => {
    const { service, values, provider } = preflightSetup();
    const created = await pending(service);
    values.PID_AGENT_PAYMENTS_ENABLED = "false";
    const drySpy = jest.spyOn(provider, "dryQuote");

    await expectPaymentError(
      service.requestPayment(CALLER, requestInput({ idempotencyKey: "idem-key-0002" })),
      "feature_disabled",
      "kill_switch",
    );
    const result = await service.preflightUserPayment(PID, created.id);
    expect(result.readOnly).toBe(true);
    expect(drySpy).toHaveBeenCalledTimes(1);
    await expectPaymentError(
      service.approvePayment(PID, created.id, {
        expectedVersion: 1,
        expectedDigest: "0".repeat(64),
      }),
      "conflict",
    );
  });
});
