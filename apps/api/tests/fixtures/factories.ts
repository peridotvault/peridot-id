import { Prisma } from "@prisma/client";

// Shared Jest doubles for API specs. Only hosts fixtures that are byte-identical
// across files — tailored mocks (stateful route-test Maps, session/device stores,
// per-file row factories with file-specific ids/addresses) stay per-file;
// merging those costs more than it saves.
export const TEST_PID = "pid_01HASH";

/** No-op security-event logger double (9 spec files, verbatim). */
export function mockSecurity() {
  return { log: jest.fn(async () => undefined) };
}

/**
 * Relayer H2 idempotency double: pass-through slot claim (first-claim
 * proceeds) + direct broadcast (no resolve path). Specs covering
 * resolve-then-act override `broadcastWithResolveThenAct` per test.
 */
export function mockIdempotency() {
  return {
    claimSlot: jest.fn(
    async (): Promise<{ decision: "proceed" | "duplicate"; signature: string | null }> => ({
      decision: "proceed",
      signature: null,
    }),
  ),
    recordSubmission: jest.fn(async () => undefined),
    recordOutcome: jest.fn(async () => undefined),
    assertNoInflightRotation: jest.fn(async () => undefined),
    lookupSlot: jest.fn(async () => null),
    readSlot: jest.fn(async () => ({
      txBytesHash: "",
      signature: null,
      status: "claimed",
      preparedSignature: null,
      preparedRaw: null,
      broadcastStartedAt: null,
      sendLeaseToken: null,
      sendLeaseUntil: null,
      sendProtocol: 2,
      activationStartedAt: null,
      activationPreparedSignature: null,
      activationPreparedRaw: null,
    })),
    acquireSendLease: jest.fn(async () => ({ acquired: true, signature: null, status: "claimed" })),
    renewSendLease: jest.fn(async () => true),
    startSendLeaseHeartbeat: jest.fn(() => () => undefined),
    markBroadcastStarted: jest.fn(async () => true),
    recordPrepared: jest.fn(async () => true),
    markActivationStarted: jest.fn(async () => true),
    recordActivationPrepared: jest.fn(async () => true),
    recordExactLanded: jest.fn(async () => true),
    releaseSendLease: jest.fn(async () => undefined),
    leaseLostError: jest.fn(() => new Error("lease lost")),
    broadcastWithResolveThenAct: jest.fn(
      async (opts: { broadcast: () => Promise<{ signature: string; result: null }> }) => {
        const out = await opts.broadcast();
        return { signature: out.signature, result: out.result, outcome: "broadcast-ok" as const };
      },
    ),
  };
}

/** Relayer H1.i revocation-spike double: records without ever paging. */
export function mockRevocations() {
  return { recordRevocation: jest.fn(async () => ({ spike: false })) };
}

/** Relayer H3 breaker double: closed breaker, recording absorbed without opening. */
export function mockBreaker() {
  return {
    requireClosed: jest.fn(async () => undefined),
    recordAbsorbed: jest.fn(
      async (): Promise<{ chain: string; open: boolean; absorbedSum: string; cap: string }> => ({
        chain: "",
        open: false,
        absorbedSum: "0",
        cap: "0",
      }),
    ),
    isOpen: jest.fn(() => false),
    closeBreaker: jest.fn(
      async (): Promise<{ chain: string; open: boolean; absorbedSum: string; cap: string }> => ({
        chain: "",
        open: false,
        absorbedSum: "0",
        cap: "0",
      }),
    ),
    snapshot: jest.fn((chain: string) => ({ chain, open: false, absorbedSum: "0", cap: "0" })),
    withBoundedRetries: jest.fn(
      async (
        _pid: string,
        _chain: string,
        _entry: string,
        _op: string,
        fn: () => Promise<unknown>,
      ) => fn(),
    ),
  };
}

/**
 * Solana relayer config stub (activation + sponsored withdraw). Per-file extras
 * (e.g. confirm attempts) pass via `extra`; unknown keys throw like the real one.
 */
export function solanaRelayerConfig(extra: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    PID_SOLANA_RPC_URL: "https://api.devnet.solana.com",
    PID_ACTIVATION_MARGIN_RATE: "0.5",
    ...extra,
  };
  return {
    get: jest.fn((key: string, def?: unknown) => values[key] ?? def),
    getOrThrow: jest.fn((key: string) => {
      // ANT-927: RELAYER_SVM_SECRET_KEY is the only Solana relayer secret
      // (deprecated PID_RELAYER_SECRET fallback removed).
      if (key === "RELAYER_SVM_SECRET_KEY") return "11".repeat(64);
      throw new Error(`Missing config: ${key}`);
    }),
  };
}

export const RELAYER = "3KKrsVy9Xc5QdnxnekmZpLM5wqCarrraBm1zGFTeDL5W";

// Valid ES256 COSE_Key (map(5), matches real simplewebauthn output). Shared by
// specs that use the key opaquely (verification is mocked); specs asserting on
// exact key bytes keep their own fixture.
export const COSE_HEX =
  "a5010203262001215820c728cac553ac9c7e6741694959adfbc1b5466df7071c8ea40fa05782c9628b8422582074d2fa89ce2b706497759bb98da015280bb379675f3476a378a6ce8a220ba639";

export function coseKey(): Buffer {
  return Buffer.from(COSE_HEX, "hex");
}

/** Minimal ChainRegistryService stub (unit specs; the rich EVM double stays local). */
export function minimalChainsStub() {
  return {
    activeChains: jest.fn(async () => []),
    deployableEvmChains: jest.fn(async () => []),
    deploymentFor: jest.fn(async () => null),
    chainByReference: jest.fn(async () => undefined),
    rpcUrlForReference: jest.fn(async () => "http://localhost:8545"),
    solanaChainIdOrThrow: jest.fn(async () => "chain-sol"),
    solanaChains: jest.fn(async () => []),
    solanaChain: jest.fn(async () => undefined),
    solanaRpcUrl: jest.fn(async () => "https://api.devnet.solana.com"),
    solanaProgramId: jest.fn(async () => "CiwLJ1hMNjSRdZj2yMVt9BseRTjVd4pjz7Mxr9yXf6NT"),
    networkLabel: jest.fn(async () => "devnet"),
    networkLabelFor: jest.fn(() => "devnet"),
    invalidate: jest.fn(),
  };
}

/** N8: in-memory relayer_broadcasts table for real RelayerIdempotencyService tests. */
export function inMemoryRelayerPrisma() {
  type Row = {
    id: string;
    pid: string;
    nonce: string;
    chain: string;
    entryPoint: string;
    txBytesHash: string;
    signature: string | null;
    status: string;
    sendLeaseToken: string | null;
    sendLeaseUntil: Date | null;
    preparedSignature: string | null;
    preparedRaw: string | null;
    broadcastStartedAt: Date | null;
    sendProtocol: number | null;
    activationStartedAt: Date | null;
    activationPreparedSignature: string | null;
    activationPreparedRaw: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
  const rows = new Map<string, Row>();
  const key = (w: { pid: string; nonce: string; chain: string; entryPoint: string }) =>
    `${w.pid}|${w.nonce}|${w.chain}|${w.entryPoint}`;
  const matchesValue = (actual: unknown, expected: unknown): boolean => {
    if (expected === undefined) return true;
    if (expected === null) return actual === null || actual === undefined;
    if (expected instanceof Date) {
      return actual instanceof Date && actual.getTime() === expected.getTime();
    }
    if (typeof expected === "object" && expected !== null) {
      const e = expected as { in?: unknown[]; not?: unknown };
      if (e.in && !e.in.includes(actual)) return false;
      if ("not" in e) {
        if (e.not === null && (actual === null || actual === undefined)) return false;
        if (e.not !== null && actual === e.not) return false;
      }
      return true;
    }
    return actual === expected;
  };
  const matches = (row: Row, where: Record<string, unknown>): boolean => {
    for (const field of ["pid", "nonce", "chain", "entryPoint"] as const) {
      if (where[field] !== undefined && row[field] !== where[field]) return false;
    }
    for (const field of [
      "sendLeaseToken",
      "signature",
      "preparedSignature",
      "broadcastStartedAt",
      "sendProtocol",
      "activationStartedAt",
      "activationPreparedSignature",
    ] as const) {
      if (field in where && !matchesValue(row[field], where[field])) return false;
    }
    if (where.status !== undefined) {
      const st = where.status as string | { in?: string[] };
      if (typeof st === "string") {
        if (row.status !== st) return false;
      } else if (st.in && !st.in.includes(row.status)) return false;
    }
    if (Array.isArray(where.OR)) {
      const ok = (where.OR as Record<string, unknown>[]).some((branch) => {
        if (branch.sendLeaseToken === null) return row.sendLeaseToken === null;
        if (branch.sendLeaseUntil === null) return row.sendLeaseUntil === null;
        const lt = branch.sendLeaseUntil as { lt?: Date } | undefined;
        if (lt?.lt) return row.sendLeaseUntil != null && row.sendLeaseUntil.getTime() < new Date(lt.lt).getTime();
        return false;
      });
      if (!ok) return false;
    }
    return true;
  };
  const relayerBroadcast = {
    findUnique: jest.fn(async ({ where }: { where: { pid_nonce_chain_entryPoint: { pid: string; nonce: string; chain: string; entryPoint: string } } }) => {
      const row = rows.get(key(where.pid_nonce_chain_entryPoint));
      return row ? { ...row } : null;
    }),
    findFirst: jest.fn(async ({ where }: { where: { pid?: string; chain?: string; entryPoint?: string; status?: { in: string[] } } }) => {
      for (const row of rows.values()) {
        if (where.pid && row.pid !== where.pid) continue;
        if (where.chain && row.chain !== where.chain) continue;
        if (where.entryPoint && row.entryPoint !== where.entryPoint) continue;
        if (where.status?.in && !where.status.in.includes(row.status)) continue;
        return { ...row };
      }
      return null;
    }),
    create: jest.fn(async ({ data }: { data: Partial<Row> & { pid: string; nonce: string; chain: string; entryPoint: string; txBytesHash: string } }) => {
      const k = key(data);
      if (rows.has(k)) {
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        });
      }
      const row: Row = {
        id: data.id ?? `rb-${rows.size + 1}`,
        pid: data.pid,
        nonce: data.nonce,
        chain: data.chain,
        entryPoint: data.entryPoint,
        txBytesHash: data.txBytesHash,
        signature: data.signature ?? null,
        status: data.status ?? "claimed",
        sendLeaseToken: data.sendLeaseToken ?? null,
        sendLeaseUntil: data.sendLeaseUntil ?? null,
        preparedSignature: data.preparedSignature ?? null,
        preparedRaw: data.preparedRaw ?? null,
        broadcastStartedAt: data.broadcastStartedAt ?? null,
        sendProtocol: data.sendProtocol ?? null,
        activationStartedAt: data.activationStartedAt ?? null,
        activationPreparedSignature: data.activationPreparedSignature ?? null,
        activationPreparedRaw: data.activationPreparedRaw ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.set(k, row);
      return { ...row };
    }),
    update: jest.fn(async ({ where, data }: { where: { pid_nonce_chain_entryPoint: { pid: string; nonce: string; chain: string; entryPoint: string } }; data: Partial<Row> }) => {
      const k = key(where.pid_nonce_chain_entryPoint);
      const row = rows.get(k);
      if (!row) throw new Error("row not found");
      Object.assign(row, data, { updatedAt: new Date() });
      return { ...row };
    }),
    updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) => {
      let count = 0;
      for (const row of rows.values()) {
        if (!matches(row, where)) continue;
        Object.assign(row, data, { updatedAt: new Date() });
        count += 1;
      }
      return { count };
    }),
  };
  return { rows, relayerBroadcast };
}
