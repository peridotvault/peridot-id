// N2/N3/N5 repository-level verification against the REAL
// AgentPaymentsRepository (only Prisma is an in-memory double matching the
// transaction/updateMany semantics the repository relies on).
import { AgentPaymentsRepository } from "../../../../../src/modules/money/repositories/agent-payments/agent-payments.repository";
import { mapDetailView } from "../../../../../src/modules/money/services/agent-payments/agent-payments.mapper";
import { AgentPaymentGateError } from "../../../../../src/shared/agent-payment-dispatch";

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    if (expected && typeof expected === "object" && !(expected instanceof Date)) {
      if ("in" in expected) {
        if (!(expected.in as unknown[]).includes(row[key])) return false;
        continue;
      }
      if ("gt" in expected) {
        if (!(row[key] instanceof Date && row[key].getTime() > (expected.gt as Date).getTime())) return false;
        continue;
      }
      if ("not" in expected) {
        if (row[key] === expected.not) return false;
        continue;
      }
    }
    if (row[key] !== expected) return false;
  }
  return true;
}

function applyData(row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && "increment" in value) {
      row[key] = (row[key] ?? 0) + (value.increment as number);
    } else {
      row[key] = value;
    }
  }
}

function makeFakePrisma() {
  const intents = new Map<string, Row>();
  const attempts: Row[] = [];
  const events: Row[] = [];
  let seq = 0;

  const intent = {
    findFirst: async (args: Row) => {
      const row = [...intents.values()].find((r) => matches(r, args?.where ?? {}));
      return row ? structuredClone(row) : null;
    },
    findUnique: async (args: Row) => {
      const row = intents.get(args?.where?.id);
      return row ? structuredClone(row) : null;
    },
    findUniqueOrThrow: async (args: Row) => {
      const row = intents.get(args?.where?.id);
      if (!row) throw new Error("intent not found");
      return structuredClone(row);
    },
    updateMany: async (args: Row) => {
      let count = 0;
      for (const row of intents.values()) {
        if (!matches(row, args?.where ?? {})) continue;
        applyData(row, args.data);
        count += 1;
      }
      return { count };
    },
  };
  const attempt = {
    findFirst: async (args: Row) => {
      let found = attempts.filter((r) => matches(r, args?.where ?? {}));
      if (args?.orderBy?.attemptNo) {
        found = found.sort((a, b) =>
          args.orderBy.attemptNo === "desc" ? b.attemptNo - a.attemptNo : a.attemptNo - b.attemptNo,
        );
      }
      const row = found[0];
      return row ? structuredClone(row) : null;
    },
    findUniqueOrThrow: async (args: Row) => {
      const row = attempts.find((r) => r.id === args?.where?.id);
      if (!row) throw new Error("attempt not found");
      return structuredClone(row);
    },
    create: async (args: Row) => {
      const row = { id: `att-${attempts.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...args.data };
      attempts.push(row);
      return structuredClone(row);
    },
    update: async (args: Row) => {
      const row = attempts.find((r) => r.id === args?.where?.id);
      if (!row) throw new Error("attempt not found");
      applyData(row, args.data);
      return structuredClone(row);
    },
    updateMany: async (args: Row) => {
      let count = 0;
      for (const row of attempts) {
        if (!matches(row, args?.where ?? {})) continue;
        applyData(row, args.data);
        count += 1;
      }
      return { count };
    },
  };
  const event = {
    create: async (args: Row) => {
      seq += 1;
      const row = { id: `evt-${seq}`, createdAt: new Date(), ...args.data };
      events.push(row);
      return structuredClone(row);
    },
  };
  const db = {
    intents,
    attempts,
    events,
    agentPaymentIntent: intent,
    agentPaymentAttempt: attempt,
    agentPaymentEvent: event,
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return db;
}

function seedIntent(db: ReturnType<typeof makeFakePrisma>, overrides: Row = {}): Row {
  const now = new Date("2026-12-20T12:00:00Z");
  const row: Row = {
    id: "intent-1",
    pid: "ifal@pid",
    clientId: "claude",
    grantId: "grant-1",
    resource: "https://api.peridot.id/mcp",
    environment: "mainnet",
    apiOrigin: "https://api.peridot.id",
    idempotencyKey: "idem-1",
    requestHash: "r".repeat(64),
    requestTerms: {},
    version: 4,
    status: "submitting",
    sourceAccountId: "src-1",
    sourceAddress: `0x${"a".repeat(40)}`,
    sourceChain: "eip155:56",
    sourceAsset: "eip155:56/slip44:60",
    amount: "1000",
    amountMode: "exact_in",
    destinationChain: "eip155:56",
    destinationAsset: "eip155:56/slip44:60",
    recipient: `0x${"b".repeat(40)}`,
    purpose: "test",
    privacyMode: "basic",
    provider: "mock",
    providerVersion: "1.0.0",
    providerQuoteId: "q-1",
    providerQuoteVersion: "1",
    providerRef: "mockq_1",
    quote: null,
    depositAddress: `0x${"c".repeat(40)}`,
    refundAddress: `0x${"a".repeat(40)}`,
    feeAsset: "eip155:56/slip44:60",
    feeAmount: "1",
    maxFeeAmount: "1",
    sourceAmount: "1000",
    destinationAmount: "999",
    destinationMinAmount: "999",
    approvalDigest: "d".repeat(64),
    fundingPlan: null,
    dispatchClaimId: "claim-1",
    signedOperationRef: null,
    chainTxHash: null,
    outcome: null,
    quoteExpiresAt: new Date(now.getTime() + 600_000),
    expiresAt: new Date(now.getTime() + 600_000),
    executionExpiresAt: new Date(now.getTime() + 600_000),
    approvedAt: null,
    rejectedAt: null,
    cancelledAt: null,
    completedAt: null,
    refundedAt: null,
    failedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  db.intents.set(row.id, row);
  const att: Row = {
    id: "att-1",
    intentId: row.id,
    attemptNo: 1,
    kind: "dispatch",
    dispatchClaimId: "claim-1",
    status: "claimed",
    chainTxHash: null,
    signedOperationRef: null,
    providerRef: row.providerRef,
    boundOperationHash: null,
    boundOperation: null,
    sendAdmittedAt: null,
    data: {},
    createdAt: now,
    updatedAt: now,
  };
  db.attempts.push(att);
  return row;
}

describe("AgentPaymentsRepository hardening round 3 (real repository)", () => {
  it("N5: attachProviderEvidence persists validated source refs on BOTH intent and attempt in one transaction and maps them into the detail view", async () => {
    const db = makeFakePrisma();
    seedIntent(db);
    let transactions = 0;
    const originalTx = db.$transaction;
    (db as unknown as { $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> }).$transaction =
      async (fn) => {
        transactions += 1;
        return originalTx(fn);
      };
    const repo = new AgentPaymentsRepository(db as never);
    const txHash = `0x${"e".repeat(64)}`;
    const ref = `evm:56:${txHash}`;
    const result = await repo.attachProviderEvidence({
      id: "intent-1",
      pid: "ifal@pid",
      dispatchClaimId: "claim-1",
      expectedVersion: 4,
      nextStatus: "submitted",
      chainTxHash: txHash,
      signedOperationRef: ref,
      data: {},
      now: new Date("2026-12-20T12:01:00Z"),
      event: { type: "provider_evidence_attached", data: { providerState: "completed" } },
    });
    expect(result).not.toBeNull();
    expect(transactions).toBe(1);
    expect(result?.intent.chainTxHash).toBe(txHash);
    expect(result?.intent.signedOperationRef).toBe(ref);
    expect(result?.attempt?.chainTxHash).toBe(txHash);
    expect(result?.attempt?.signedOperationRef).toBe(ref);
    // The mapped detail view exposes the recovered refs (the N5 bug returned null).
    const detail = mapDetailView(
      result!.intent,
      [result!.attempt!],
      db.events as never,
      { approvalUrl: (id) => `https://peridot.id/agent/payments/${id}` },
    );
    expect(detail.chainTxHash).toBe(txHash);
    expect(detail.signedOperationRef).toBe(ref);
    expect(detail.attempts[0].chainTxHash).toBe(txHash);
    expect(detail.attempts[0].signedOperationRef).toBe(ref);
  });

  it("N2/N3: admitDispatchOperation binds once (replay ok, different conflicts claim_bound) and abandon refuses admitted claims", async () => {
    const db = makeFakePrisma();
    seedIntent(db);
    const repo = new AgentPaymentsRepository(db as never);
    const now = new Date("2026-12-20T12:01:00Z");
    const admit = (hash: string) =>
      repo.admitDispatchOperation({
        id: "intent-1",
        pid: "ifal@pid",
        dispatchClaimId: "claim-1",
        expectedVersion: 4,
        operationHash: hash,
        operation: { kind: "evm_execute", hash },
        now,
      });

    const first = await admit("a".repeat(64));
    expect(first.replay).toBe(false);
    expect(first.attempt.boundOperationHash).toBe("a".repeat(64));
    expect(first.attempt.sendAdmittedAt?.getTime()).toBe(now.getTime());
    const replay = await admit("a".repeat(64));
    expect(replay.replay).toBe(true);
    await expect(admit("b".repeat(64))).rejects.toMatchObject({
      reason: "claim_bound",
    });

    // Abandon after admission: conflict result, incident event, still submitting.
    const abandoned = await repo.abandonDispatchClaim({
      id: "intent-1",
      pid: "ifal@pid",
      dispatchClaimId: "claim-1",
      expectedVersion: 4,
      now,
    });
    expect(abandoned?.status).toBe("admitted");
    const intent = db.intents.get("intent-1") as Row;
    expect(intent.status).toBe("submitting");
    expect(intent.version).toBe(4);
    expect(db.events.some((e) => e.type === "dispatch_abandonment_reported")).toBe(true);

    // A separate unadmitted claim can still be abandoned pre-admission.
    const db2 = makeFakePrisma();
    seedIntent(db2, { id: "intent-2" });
    const repo2 = new AgentPaymentsRepository(db2 as never);
    const ok = await repo2.abandonDispatchClaim({
      id: "intent-2",
      pid: "ifal@pid",
      dispatchClaimId: "claim-1",
      expectedVersion: 4,
      now,
    });
    expect(ok?.status).toBe("abandoned");
    expect(db2.intents.get("intent-2")?.status).toBe("failed");
    void AgentPaymentGateError;
  });

  it("N3: records a post-admission abandonment incident without mutating a moved lifecycle", async () => {
    const db = makeFakePrisma();
    seedIntent(db, { status: "submitted" });
    const attempt = db.attempts[0] as Row;
    attempt.boundOperationHash = "f".repeat(64);
    attempt.sendAdmittedAt = new Date("2026-12-20T12:01:00Z");
    const repo = new AgentPaymentsRepository(db as never);
    const now = new Date("2026-12-20T12:02:00Z");
    await expect(
      repo.recordDispatchAbandonmentIncident({
        id: "intent-1",
        pid: "ifal@pid",
        dispatchClaimId: "claim-1",
        now,
      }),
    ).resolves.toBe(true);
    expect(db.intents.get("intent-1")?.status).toBe("submitted");
    expect(db.events.some((e) => e.type === "dispatch_abandonment_reported")).toBe(true);

    const db2 = makeFakePrisma();
    seedIntent(db2);
    const repo2 = new AgentPaymentsRepository(db2 as never);
    await expect(
      repo2.recordDispatchAbandonmentIncident({
        id: "intent-1",
        pid: "ifal@pid",
        dispatchClaimId: "claim-1",
        now,
      }),
    ).resolves.toBe(false);
  });
});

describe("AgentPaymentsRepository bound operation lookup (N6/N7)", () => {
  it("returns the persisted bound descriptor only for the owned active claim", async () => {
    // Reuse the minimal fake Prisma shape used by this spec.
    const { AgentPaymentsRepository: Repo } = await import(
      "../../../../../src/modules/money/repositories/agent-payments/agent-payments.repository"
    );
    const intents = new Map<string, any>();
    const attempts: any[] = [];
    intents.set("intent-1", { id: "intent-1", pid: "ifal@pid", dispatchClaimId: "claim-1", status: "submitting" });
    attempts.push({
      id: "att-1",
      intentId: "intent-1",
      dispatchClaimId: "claim-1",
      boundOperationHash: "a".repeat(64),
      boundOperation: { kind: "solana_withdraw", relay: { networkFeeLamports: "1" } },
      chainTxHash: null,
      signedOperationRef: null,
    });
    const db = {
      agentPaymentIntent: {
        findFirst: async ({ where }: any) =>
          [...intents.values()].find((r) => r.id === where.id && r.pid === where.pid) ?? null,
      },
      agentPaymentAttempt: {
        findFirst: async ({ where }: any) =>
          attempts.find((r) => r.intentId === where.intentId && r.dispatchClaimId === where.dispatchClaimId) ?? null,
      },
    };
    const repo = new Repo(db as never);
    await expect(
      repo.findBoundDispatchOperation({ id: "intent-1", pid: "ifal@pid", dispatchClaimId: "claim-1" }),
    ).resolves.toEqual({
      operationHash: "a".repeat(64),
      operation: { kind: "solana_withdraw", relay: { networkFeeLamports: "1" } },
      chainTxHash: null,
      signedOperationRef: null,
    });
    await expect(
      repo.findBoundDispatchOperation({ id: "intent-1", pid: "other@pid", dispatchClaimId: "claim-1" }),
    ).resolves.toBeNull();
    await expect(
      repo.findBoundDispatchOperation({ id: "intent-1", pid: "ifal@pid", dispatchClaimId: "claim-2" }),
    ).resolves.toBeNull();
  });
});


describe("AgentPaymentsRepository M4 attempt numbering lock", () => {
  const args = {
    intentId: "intent-1",
    kind: "reconcile",
    status: "observed",
    data: {},
    event: { type: "reconciled", actor: "system", data: {} },
  };

  it("takes the intent FOR UPDATE lock before reading max(attemptNo)", async () => {
    const db = makeFakePrisma();
    seedIntent(db);
    const order: string[] = [];
    let sql = "";
    let boundValues: unknown[] = [];
    db.$queryRaw = jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      order.push("lock");
      sql = strings.join("?");
      boundValues = values;
      return [];
    }) as never;
    const originalFindFirst = db.agentPaymentAttempt.findFirst;
    db.agentPaymentAttempt.findFirst = async (q: Row) => {
      order.push("max");
      return originalFindFirst(q);
    };
    const repo = new AgentPaymentsRepository(db as never);
    const attempt = await repo.recordReconciliationAttempt(args);
    expect(attempt.attemptNo).toBe(2);
    expect(order.slice(0, 2)).toEqual(["lock", "max"]);
    expect(sql).toContain("agent_payment_intents");
    expect(sql).toContain("FOR UPDATE");
    expect(boundValues).toContain("intent-1");
  });

  it("serializes concurrent reconciles into distinct attempt numbers", async () => {
    const db = makeFakePrisma();
    seedIntent(db);
    let tail: Promise<unknown> = Promise.resolve();
    (db as unknown as { $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> }).$transaction =
      (fn) => {
        const run = tail.then(() => fn(db));
        tail = run.catch(() => {});
        return run;
      };
    const repo = new AgentPaymentsRepository(db as never);
    const [a, b] = await Promise.all([repo.recordReconciliationAttempt(args), repo.recordReconciliationAttempt(args)]);
    expect([a.attemptNo, b.attemptNo].sort()).toEqual([2, 3]);
  });
});
