import { Injectable } from "@nestjs/common";
import {
  AgentPaymentAttempt,
  AgentPaymentEvent,
  AgentPaymentIntent,
  AgentPaymentStatus,
  Prisma,
} from "@prisma/client";
import { PrismaService } from "../../../../shared/db/prisma.service";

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
  signedOperationRef: string;
  chainTxHash: string;
  now: Date;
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

  /** Atomic approved → submitting claim + attempt + event. Only one caller can win. */
  async claimDispatch(args: ClaimDispatchArgs): Promise<{
    intent: AgentPaymentIntentRow;
    attempt: AgentPaymentAttemptRow;
  } | null> {
    return this.db.$transaction(async (tx) => {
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
          signedOperationRef: args.signedOperationRef,
          chainTxHash: args.chainTxHash,
          updatedAt: args.now,
        },
      });
      if (claimed.count === 0) return null;
      const intent = await tx.agentPaymentIntent.findUniqueOrThrow({ where: { id: args.id } });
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
          status: "submitted",
          chainTxHash: args.chainTxHash,
          signedOperationRef: args.signedOperationRef,
          providerRef: intent.providerRef,
          data: {
            sourceChain: intent.sourceChain,
            sourceAsset: intent.sourceAsset,
            sourceAddress: intent.sourceAddress,
            destinationChain: intent.destinationChain,
            destinationAsset: intent.destinationAsset,
            recipient: intent.recipient,
            sourceAmount: intent.sourceAmount?.toString() ?? null,
            approvalDigest: intent.approvalDigest,
            fundingPlan: intent.fundingPlan ?? Prisma.JsonNull,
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
            chainTxHash: args.chainTxHash,
            dispatchClaimId: args.dispatchClaimId,
            attemptNo: attempt.attemptNo,
          },
        },
      });
      return { intent, attempt };
    });
  }

  async recordReconciliationAttempt(args: RecordReconciliationArgs): Promise<AgentPaymentAttemptRow> {
    return this.db.$transaction(async (tx) => {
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
