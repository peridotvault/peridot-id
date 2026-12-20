// H2 idempotency vectors (ANT-575 FR-H.2): at-most-once broadcast per
// (pid, nonce, chain), identical-bytes rebroadcast bound, DIFFERENT-bytes
// rejection, and resolve-then-act outcomes (H-AC3, H-AC7).
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { RelayerIdempotencyService, planSlotSend } from "../../../../../src/modules/money/services/relayer/relayer-idempotency.service";
import { mockSecurity, inMemoryRelayerPrisma } from "../../../../fixtures/factories";

const PID = "pid_01HASH";

/** In-memory RelayerBroadcast delegate keyed by pid|nonce|chain. */
function mockPrisma() {
  const rows = new Map<string, { pid: string; nonce: string; chain: string; txBytesHash: string; signature: string | null; status: string; updatedAt: Date }>();
  const key = (pid: string, nonce: string, chain: string, entryPoint = "withdraw") =>
    `${pid}|${nonce}|${chain}|${entryPoint}`;
  return {
    rows,
    relayerBroadcast: {
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: { pid_nonce_chain_entryPoint: { pid: string; nonce: string; chain: string; entryPoint: string } };
        }) => {
          const k = where.pid_nonce_chain_entryPoint;
          return rows.get(key(k.pid, k.nonce, k.chain, k.entryPoint)) ?? null;
        },
      ),
      findFirst: jest.fn(async ({ where }: { where: { pid: string; chain: string; entryPoint: string; status: { in: string[] } } }) => {
        for (const r of rows.values()) {
          if (r.pid === where.pid && where.status.in.includes(r.status)) return r;
        }
        return null;
      }),
      create: jest.fn(async ({ data }: { data: { pid: string; nonce: string; chain: string; entryPoint: string; txBytesHash: string; status: string } }) => {
        const row = { ...data, signature: null as string | null, updatedAt: new Date() };
        rows.set(key(data.pid, data.nonce, data.chain, data.entryPoint), row);
        return row;
      }),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { pid_nonce_chain_entryPoint: { pid: string; nonce: string; chain: string; entryPoint: string } };
          data: { signature?: string; status?: string };
        }) => {
          const k = where.pid_nonce_chain_entryPoint;
          const row = rows.get(key(k.pid, k.nonce, k.chain, k.entryPoint));
          if (!row) throw new Error("row not found");
          Object.assign(row, data);
          return row;
        },
      ),
    },
  };
}

function setup() {
  const prisma = mockPrisma();
  const security = mockSecurity();
  const service = new RelayerIdempotencyService(prisma as never, security as never);
  return { service, prisma, security };
}

describe("RelayerIdempotencyService", () => {
  it("claims a fresh slot and confirms it (H-AC3: at-most-once)", async () => {
    const { service, prisma } = setup();
    const claim = await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    expect(claim).toEqual({ decision: "proceed", signature: null });
    await service.recordSubmission(PID, "7", "solana", "withdraw", "sig-1");
    await service.recordOutcome(PID, "7", "solana", "withdraw", "confirmed", "sig-1");
    const row = prisma.rows.get(`${PID}|7|solana|withdraw`);
    expect(row?.status).toBe("confirmed");
    expect(row?.signature).toBe("sig-1");
  });

  it("dedupes an identical-bytes retry without a new broadcast (H-AC3)", async () => {
    const { service, security } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    await service.recordSubmission(PID, "7", "solana", "withdraw", "sig-1");
    const retry = await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    expect(retry).toEqual({ decision: "duplicate", signature: "sig-1" });
    // No duplicate_suppressed row: benign dedup has no canonical H2 home.
    expect(security.log).not.toHaveBeenCalled();
  });

  it("serializes concurrent identical claims via the unique index (F2)", async () => {
    const { service, prisma } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    // A racing claim that passed findUnique before the row existed: create
    // hits the unique index; the service re-reads instead of 500ing.
    prisma.relayerBroadcast.findUnique.mockResolvedValueOnce(null);
    const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
    });
    prisma.relayerBroadcast.create.mockRejectedValueOnce(p2002);
    const retry = await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    expect(retry.decision).toBe("duplicate");
  });

  it("isolates slots by entry point so a failed withdraw never bricks execute (F4)", async () => {
    const { service } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-w", "withdraw");
    await service.recordSubmission(PID, "7", "solana", "withdraw", "sig-w");
    await service.recordOutcome(PID, "7", "solana", "withdraw", "failed", "sig-w");
    // Same nonce, different entry point: proceeds (the chain nonce still
    // guards on-chain execution; the ledger only serializes same-entry retries).
    const claim = await service.claimSlot(PID, "7", "solana", "hash-e", "execute");
    expect(claim).toEqual({ decision: "proceed", signature: null });
    // Same entry point, different bytes: still forbidden.
    await expect(service.claimSlot(PID, "7", "solana", "hash-w2", "withdraw")).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it("FORBIDS different bytes under the same nonce (H2.v)", async () => {
    const { service, security } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    await expect(service.claimSlot(PID, "7", "solana", "hash-B-DIFFERENT", "withdraw")).rejects.toBeInstanceOf(
      ConflictException,
    );
    // No conflicting-bytes row: closed H2 contract; the 409 is the trail.
    expect(security.log).not.toHaveBeenCalled();
  });

  it("rebroadcasts identical bytes ONLY on proven non-landing (H-AC7 not-landed)", async () => {
    const { service, security } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    const broadcast = jest
      .fn()
      .mockRejectedValueOnce(new Error("fetch failed: socket hang up"))
      .mockResolvedValueOnce({ signature: "sig-2", result: null });
    const out = await service.broadcastWithResolveThenAct({
      pid: PID,
      nonce: "7",
      chain: "solana",
      entryPoint: "withdraw",
      broadcast,
      resolveState: async () => ({ landed: false as const }),
    });
    expect(out).toEqual({ signature: "sig-2", result: null, outcome: "resolved-not-landed-rebroadcast" });
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(security.log).toHaveBeenCalledWith(
      PID,
      "relay.resolve_not_landed_rebroadcast",
      expect.objectContaining({ nonce: "7" }),
    );
  });

  it("never rebroadcasts on proven landing (H-AC7 landed)", async () => {
    const { service, security } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    const broadcast = jest.fn().mockRejectedValueOnce(new Error("timeout of 1000ms exceeded"));
    const out = await service.broadcastWithResolveThenAct({
      pid: PID,
      nonce: "7",
      chain: "solana",
      entryPoint: "withdraw",
      broadcast,
      resolveState: async () => ({ landed: true as const, signature: "sig-1" }),
    });
    expect(out).toEqual({ signature: "sig-1", result: null, outcome: "resolved-landed" });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(security.log).toHaveBeenCalledWith(
      PID,
      "relay.resolve_landed",
      expect.objectContaining({ signature: "sig-1" }),
    );
  });

  it("parks + alerts when chain state is unreadable (H-AC7 unreadable)", async () => {
    const { service, security } = setup();
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    const broadcast = jest.fn().mockRejectedValueOnce(new Error("fetch failed"));
    await expect(
      service.broadcastWithResolveThenAct({
        pid: PID,
        nonce: "7",
        chain: "solana",
        entryPoint: "withdraw",
        broadcast,
        resolveState: async () => ({ unreadable: true as const }),
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(security.log).toHaveBeenCalledWith(
      PID,
      "relay.parked_unreadable",
      expect.objectContaining({ nonce: "7" }),
    );
    // No generic relayer.parked row: parked_unreadable is the monitored signal.
    expect(security.log).toHaveBeenCalledTimes(1);
  });

  it("exhausts the resolve bound then parks (R-NFR-11)", async () => {
    jest.useFakeTimers();
    try {
      const { service } = setup();
      await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
      const broadcast = jest.fn().mockRejectedValue(new Error("socket hang up"));
      const pending = service.broadcastWithResolveThenAct({
        pid: PID,
        nonce: "7",
        chain: "solana",
        entryPoint: "withdraw",
        broadcast,
        resolveState: async (): Promise<never> => {
          throw new Error("rpc down");
        },
      });
      const assertion = expect(pending).rejects.toBeInstanceOf(ServiceUnavailableException);
      await jest.runAllTimersAsync();
      await assertion;
      expect(broadcast).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("rethrows deterministic failures without resolving", async () => {
    const { service, security } = setup();
    const resolveState = jest.fn();
    await expect(
      service.broadcastWithResolveThenAct({
        pid: PID,
        nonce: "7",
        chain: "solana",
        entryPoint: "withdraw",
        broadcast: async () => {
          throw new Error("transaction reverted: custom 0x1");
        },
        resolveState,
      }),
    ).rejects.toThrow("transaction reverted");
    expect(resolveState).not.toHaveBeenCalled();
    expect(security.log).not.toHaveBeenCalled();
  });

  it("guards double rotation while one may still confirm (H2.iv)", async () => {
    const { service, security } = setup();
    await service.claimSlot(PID, "4", "solana", "hash-r", "rotate");
    await service.recordSubmission(PID, "4", "solana", "rotate", "sig-r");
    await expect(service.assertNoInflightRotation(PID, "solana", 4n)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(security.log).toHaveBeenCalledWith(
      PID,
      "credential.rotation.unconfirmed",
      expect.objectContaining({ guard: "double-rotation" }),
    );
    // Confirmed rotations no longer block.
    await service.recordOutcome(PID, "4", "solana", "rotate", "confirmed", "sig-r");
    await expect(service.assertNoInflightRotation(PID, "solana", 4n)).resolves.toBeUndefined();
  });

  it("releases a stale-nonce slot as expired instead of bricking (F1)", async () => {
    const { service, security, prisma } = setup();
    await service.claimSlot(PID, "4", "solana", "hash-r", "rotate");
    await service.recordSubmission(PID, "4", "solana", "rotate", "sig-r");
    // Chain moved past the slot's nonce: the slot can never land.
    await expect(service.assertNoInflightRotation(PID, "solana", 5n)).resolves.toBeUndefined();
    expect(prisma.rows.get(`${PID}|4|solana|rotate`)?.status).toBe("expired");
    expect(security.log).toHaveBeenCalledWith(
      PID,
      "credential.rotation.unconfirmed",
      expect.objectContaining({ guard: "stale-slot-released" }),
    );
  });

  it("releases an aged slot as expired (F1)", async () => {
    const { service, prisma } = setup();
    await service.claimSlot(PID, "4", "solana", "hash-r", "rotate");
    await service.recordSubmission(PID, "4", "solana", "rotate", "sig-r");
    prisma.rows.get(`${PID}|4|solana|rotate`)!.updatedAt = new Date(Date.now() - 20 * 60 * 1000);
    await expect(service.assertNoInflightRotation(PID, "solana", 4n)).resolves.toBeUndefined();
    expect(prisma.rows.get(`${PID}|4|solana|rotate`)?.status).toBe("expired");
  });
});

describe("RelayerIdempotencyService N8 send lease", () => {
  it("grants one exclusive in-flight lease and exposes the slot snapshot", async () => {
    const prisma = inMemoryRelayerPrisma();
    const service = new RelayerIdempotencyService(prisma as never, mockSecurity() as never);
    const claim = await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    expect(claim.decision).toBe("proceed");
    const now = new Date("2026-12-20T12:00:00Z");
    const first = await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-a", now);
    expect(first).toMatchObject({ acquired: true, signature: null, status: "claimed" });
    const second = await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-b", now);
    expect(second.acquired).toBe(false);
    const snapshot = await service.lookupSlot(PID, "7", "solana", "withdraw");
    expect(snapshot).toEqual({ txBytesHash: "hash-a", signature: null, status: "claimed" });
    // Expired lease can be taken over; releasing the stale owner never clobbers it.
    const later = new Date(now.getTime() + 61_000);
    const takeover = await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-b", later);
    expect(takeover.acquired).toBe(true);
    await service.releaseSendLease(PID, "7", "solana", "withdraw", "owner-a");
    const stillHeld = await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-c", later);
    expect(stillHeld.acquired).toBe(false);
    await service.releaseSendLease(PID, "7", "solana", "withdraw", "owner-b");
    const freed = await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-c", later);
    expect(freed.acquired).toBe(true);
  });

  it("N8-A: fences pre-broadcast, prepared identity and outcome writes by owner token", async () => {
    const prisma = inMemoryRelayerPrisma();
    const service = new RelayerIdempotencyService(prisma as never, mockSecurity() as never);
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    const now = new Date("2026-12-20T12:00:00Z");
    expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-a", now)).acquired).toBe(true);
    expect(await service.markBroadcastStarted(PID, "7", "solana", "withdraw", "owner-a", now)).toBe(true);
    expect(
      await service.recordPrepared(PID, "7", "solana", "withdraw", "owner-a", "sig-prep", "raw-b64", now),
    ).toBe(true);
    // Expired lease takeover changes the token.
    const later = new Date(now.getTime() + 61_000);
    expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-b", later)).acquired).toBe(true);
    // Old owner can no longer renew, prepare, submit or write outcomes.
    expect(await service.renewSendLease(PID, "7", "solana", "withdraw", "owner-a", later)).toBe(false);
    expect(await service.markBroadcastStarted(PID, "7", "solana", "withdraw", "owner-a", later)).toBe(false);
    expect(
      await service.recordPrepared(PID, "7", "solana", "withdraw", "owner-a", "sig-old", "raw-old", later),
    ).toBe(false);
    await expect(
      service.recordSubmission(PID, "7", "solana", "withdraw", "sig-old", "owner-a"),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      service.recordOutcome(PID, "7", "solana", "withdraw", "confirmed", "sig-old", "owner-a"),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    const row = prisma.rows.get(`${PID}|7|solana|withdraw`);
    expect(row?.preparedSignature).toBe("sig-prep");
    expect(row?.signature).toBeNull();
    expect(row?.status).toBe("claimed");
  });

  it("N8-A: heartbeat keeps a live owner's lease from expiring; takeover only after loss", async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date("2026-12-20T12:00:00Z"));
      const prisma = inMemoryRelayerPrisma();
      const service = new RelayerIdempotencyService(prisma as never, mockSecurity() as never);
      await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
      expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-a")).acquired).toBe(true);
      const stop = service.startSendLeaseHeartbeat(PID, "7", "solana", "withdraw", "owner-a");
      await jest.advanceTimersByTimeAsync(50_000);
      // 50s elapsed: heartbeat renewed so another owner cannot acquire.
      expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-b")).acquired).toBe(false);
      stop();
      await jest.advanceTimersByTimeAsync(61_000);
      expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-b")).acquired).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it("N8-A/B: planSlotSend never re-sends a started-without-identity or terminal slot", () => {
    const base = {
      txBytesHash: "h",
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
    };
    expect(planSlotSend(base)).toEqual({ kind: "fresh" });
    expect(planSlotSend({ ...base, broadcastStartedAt: new Date() })).toMatchObject({
      kind: "refuse",
      reason: "parked",
    });
    expect(
      planSlotSend({ ...base, preparedSignature: "sig-p", preparedRaw: "raw" }),
    ).toEqual({ kind: "recover-prepared", preparedSignature: "sig-p", preparedRaw: "raw" });
    expect(planSlotSend({ ...base, signature: "sig-r", status: "submitted" })).toEqual({
      kind: "recorded",
      signature: "sig-r",
      status: "submitted",
    });
    expect(planSlotSend({ ...base, status: "parked-unreconciled" })).toMatchObject({
      kind: "refuse",
      reason: "parked",
    });
    expect(planSlotSend({ ...base, status: "submitted" })).toMatchObject({ kind: "refuse" });
  });

  it("N11: legacy NULL sendProtocol is never fresh; exact prepared identity still recovers", () => {
    const base = {
      txBytesHash: "h",
      signature: null,
      status: "claimed",
      preparedSignature: null,
      preparedRaw: null,
      broadcastStartedAt: null,
      sendLeaseToken: null,
      sendLeaseUntil: null,
      sendProtocol: 2 as number | null,
      activationStartedAt: null,
      activationPreparedSignature: null,
      activationPreparedRaw: null,
    };
    expect(planSlotSend({ ...base, sendProtocol: null })).toMatchObject({ kind: "refuse", reason: "parked" });
    expect(planSlotSend({ ...base, sendProtocol: 3 })).toMatchObject({ kind: "refuse", reason: "parked" });
    expect(
      planSlotSend({ ...base, sendProtocol: null, preparedSignature: "sig-legacy", preparedRaw: "raw-legacy" }),
    ).toEqual({ kind: "recover-prepared", preparedSignature: "sig-legacy", preparedRaw: "raw-legacy" });
  });

  it("N10: activation leg states plan safely (never fresh without a persisted identity)", () => {
    const base = {
      txBytesHash: "h",
      signature: null,
      status: "claimed",
      preparedSignature: null,
      preparedRaw: null,
      broadcastStartedAt: null,
      sendLeaseToken: null,
      sendLeaseUntil: null,
      sendProtocol: 2 as number | null,
      activationStartedAt: null as Date | null,
      activationPreparedSignature: null as string | null,
      activationPreparedRaw: null as string | null,
    };
    expect(planSlotSend({ ...base, activationStartedAt: new Date() })).toMatchObject({
      kind: "refuse",
      reason: "parked",
    });
    expect(
      planSlotSend({
        ...base,
        activationStartedAt: new Date(),
        activationPreparedSignature: "sig-act",
        activationPreparedRaw: "raw-act",
      }),
    ).toEqual({ kind: "recover-activation", activationSignature: "sig-act", activationRaw: "raw-act" });
  });

  it("N10: activation leg writes are owner-fenced and write-once; distinct from spend identity", async () => {
    const prisma = inMemoryRelayerPrisma();
    const service = new RelayerIdempotencyService(prisma as never, mockSecurity() as never);
    await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
    const now = new Date("2026-12-20T12:00:00Z");
    expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-a", now)).acquired).toBe(true);
    expect(
      await service.recordActivationPrepared(PID, "7", "solana", "withdraw", "owner-a", "sig-act", "raw-act", now),
    ).toBe(false);
    expect(await service.markActivationStarted(PID, "7", "solana", "withdraw", "owner-a", now)).toBe(true);
    expect(await service.markActivationStarted(PID, "7", "solana", "withdraw", "owner-a", now)).toBe(false);
    expect(
      await service.recordActivationPrepared(PID, "7", "solana", "withdraw", "owner-b", "sig-act", "raw-act", now),
    ).toBe(false);
    expect(
      await service.recordActivationPrepared(PID, "7", "solana", "withdraw", "owner-a", "sig-act", "raw-act", now),
    ).toBe(true);
    const row = prisma.rows.get(`${PID}|7|solana|withdraw`);
    expect(row?.activationPreparedSignature).toBe("sig-act");
    expect(row?.activationPreparedRaw).toBe("raw-act");
    expect(row?.activationStartedAt).toEqual(now);
    expect(row?.preparedSignature).toBeNull();
    expect(row?.signature).toBeNull();
    const later = new Date(now.getTime() + 61_000);
    expect((await service.acquireSendLease(PID, "7", "solana", "withdraw", "owner-b", later)).acquired).toBe(true);
    expect(
      await service.recordActivationPrepared(PID, "7", "solana", "withdraw", "owner-b", "sig-other", "other", later),
    ).toBe(false);
    expect(await service.markActivationStarted(PID, "7", "solana", "withdraw", "owner-b", later)).toBe(false);
    expect(row?.activationPreparedSignature).toBe("sig-act");
  });
});


describe("RelayerIdempotencyService H3 hanging resolve", () => {
  it("enforces the resolve budget against a never-resolving resolveState", async () => {
    jest.useFakeTimers();
    try {
      const { service, security } = setup();
      await service.claimSlot(PID, "7", "solana", "hash-a", "withdraw");
      const broadcast = jest.fn().mockRejectedValue(new Error("socket hang up"));
      const pending = service.broadcastWithResolveThenAct({
        pid: PID,
        nonce: "7",
        chain: "solana",
        entryPoint: "withdraw",
        broadcast,
        resolveState: () => new Promise(() => {}),
      });
      const assertion = expect(pending).rejects.toBeInstanceOf(ServiceUnavailableException);
      await jest.runAllTimersAsync();
      await assertion;
      expect(broadcast).toHaveBeenCalledTimes(1);
      expect(security.log).toHaveBeenCalledWith(
        PID,
        "relay.parked_unreadable",
        expect.objectContaining({ nonce: "7" }),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
