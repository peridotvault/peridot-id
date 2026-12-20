// H2 idempotency (ANT-575 FR-H.2, R-NFR-8, R-NFR-11) — at-most-once broadcast
// ledger per (pid, nonce, chain) + resolve-then-act on ambiguous RPC outcome.
//
// Rules enforced here:
//  - Same-signed-intent retries never re-sign: identical bytes reuse the slot.
//  - ONE identical-bytes rebroadcast ONLY on provable pre-confirmation failure.
//  - Post-confirmation failures alert, never rebroadcast.
//  - DIFFERENT bytes under SAME nonce are FORBIDDEN in all cases.
//  - Ambiguous RPC outcome → resolve chain state first (bounded: ≤5 reads,
//    backoff+jitter, ≤30s total); rebroadcast identical bytes ONLY on proven
//    non-landing; park + alert when unreadable.
// Outcome labels: resolved-landed | resolved-not-landed-rebroadcast | parked-unreadable.

import { ConflictException, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../../../../shared/db/prisma.service";
import { isP2002 } from "../../../../shared/db/prisma-error";
import { SecurityEventService } from "../../../../shared/security/security-event.service";
import { RelayerH1Events, ResolveOutcome, SponsoredEntryPoint, backoffWithJitter } from "../../../../shared/relayer-events";
// ANT-598: canonical H2 vocabulary. Draft names (broadcast.*, relayer.parked)
// have no monitoring home per the ops revert 56c0adf and are not emitted:
// dedup/conflicting-bytes/rebroadcast paths keep their behavior, the canonical
// relay.* rows carry the paging signal.

export const BROADCAST_CHAIN_SOLANA = "solana";
export const BROADCAST_CHAIN_EIP155 = "eip155";

export type BroadcastStatus =
  | "claimed"
  | "submitted"
  | "confirmed"
  | "failed"
  | "expired"
  | "rebroadcast"
  | "resolved-landed"
  | "resolved-not-landed-rebroadcast"
  | "parked-unreadable"
  | "parked-unreconciled";

export interface ClaimResult {
  /** "proceed" = first claim, caller must broadcast. "duplicate" = identical bytes already broadcast. */
  decision: "proceed" | "duplicate";
  signature: string | null;
}

export type ChainStateResolution =
  | { landed: true; signature: string | null }
  | { landed: false }
  | { unreadable: true };

/** Deterministic broadcast failures (revert/simulation/validation): resolve would be pointless. */
export function isDeterministicBroadcastError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /revert|simulation failed|invalid|bad signature|blockhash not found|already been processed|duplicate/i.test(
    msg,
  );
}

/** R-NFR-11: chain-state resolve bound: at most 5 resolve attempts. Each attempt may do up to ~2 RPC reads (e.g. nonce + history), so ~10 reads worst-case. Every attempt is raced against the remaining budget so a hung RPC cannot exceed 30s total. */
export const RESOLVE_MAX_ATTEMPTS = 5;
export const RESOLVE_BUDGET_MS = 30_000;

/** F1: a rotation slot older than this can never confirm a live ceremony (authorizations expire <=600s). */
export const ROTATION_SLOT_TTL_MS = 15 * 60 * 1000;

/** N8: exclusive in-flight send lease TTL; recovery after expiry is evidence-based. */
export const SEND_LEASE_TTL_MS = 60_000;

/**
 * N11: slot creation protocol. Only new code stamps this at atomic slot
 * creation; pre-upgrade rows keep NULL and are legacy-ambiguous (never fresh).
 */
export const CURRENT_SEND_PROTOCOL = 2;

export interface SendLeaseResult {
  acquired: boolean;
  signature: string | null;
  status: string | null;
}

export interface SlotSnapshot {
  txBytesHash: string;
  signature: string | null;
  status: string;
}

/** N8-A: full persisted slot snapshot used for post-acquisition decisions. */
export interface SlotState extends SlotSnapshot {
  preparedSignature: string | null;
  preparedRaw: string | null;
  broadcastStartedAt: Date | null;
  sendLeaseToken: string | null;
  sendLeaseUntil: Date | null;
  /** N11: NULL = pre-upgrade legacy-ambiguous slot. */
  sendProtocol: number | null;
  /** N10: Solana first-action fallback activation leg (distinct from spend). */
  activationStartedAt: Date | null;
  activationPreparedSignature: string | null;
  activationPreparedRaw: string | null;
}

/** N8-A: signed envelope identity captured locally before any network send. */
export interface PreparedTx {
  signature: string;
  raw: string;
}

export type SlotSendPlan =
  | { kind: "recorded"; signature: string; status: string }
  | { kind: "refuse"; status: string; reason: "parked" | "in-flight" | "terminal" }
  | { kind: "recover-prepared"; preparedSignature: string; preparedRaw: string | null }
  | { kind: "recover-activation"; activationSignature: string; activationRaw: string | null }
  | { kind: "fresh" };

/** Slot statuses that may be resumed after an expired/absent lease with chain evidence. */
export function isRecoverableDuplicateStatus(status: string | null): boolean {
  return status === "claimed" || status === "rebroadcast";
}

/**
 * N8-A/B + N10/N11: decide exclusively from the CURRENT slot row read after
 * acquiring the send lease. A recorded signature always wins; terminal/parked
 * or already-started-without-identity slots never broadcast; a persisted spend
 * envelope is recovered by identical identity; a persisted activation envelope
 * is recovered (never re-signed) by identical identity; a legacy/pre-upgrade
 * row (NULL/unknown sendProtocol) is never fresh — it parks unless an exact
 * persisted identity exists; only a clean new-protocol never-sent slot may
 * create a new envelope.
 */
export function planSlotSend(slot: SlotState): SlotSendPlan {
  if (slot.signature) return { kind: "recorded", signature: slot.signature, status: slot.status };
  if (slot.status === "parked-unreadable" || slot.status === "parked-unreconciled") {
    return { kind: "refuse", status: slot.status, reason: "parked" };
  }
  if (!isRecoverableDuplicateStatus(slot.status)) {
    return { kind: "refuse", status: slot.status, reason: "terminal" };
  }
  if (slot.preparedSignature) {
    return { kind: "recover-prepared", preparedSignature: slot.preparedSignature, preparedRaw: slot.preparedRaw };
  }
  if (slot.broadcastStartedAt) {
    return { kind: "refuse", status: slot.status, reason: "parked" };
  }
  if (slot.activationPreparedSignature) {
    return {
      kind: "recover-activation",
      activationSignature: slot.activationPreparedSignature,
      activationRaw: slot.activationPreparedRaw,
    };
  }
  if (slot.activationStartedAt) {
    // Activation leg began with no persisted identity: nothing can be resent
    // and a new activation envelope is forbidden.
    return { kind: "refuse", status: slot.status, reason: "parked" };
  }
  if (slot.sendProtocol !== CURRENT_SEND_PROTOCOL) {
    // N11: pre-upgrade ambiguous slot (or a protocol newer than this code).
    return { kind: "refuse", status: slot.status, reason: "parked" };
  }
  return { kind: "fresh" };
}

@Injectable()
export class RelayerIdempotencyService {
  private readonly logger = new Logger(RelayerIdempotencyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly security: SecurityEventService,
  ) {}

  /**
   * Claim the (pid, nonce, chain) slot before broadcast. EVM entry points use
   * the authorization deadline in `nonce` (EVM has no nonce; column holds the
   * replay-protection scalar either way).
   *
   * `txBytesHash` is the sha256 of the canonical signed intent (params +
   * assertion signature), NOT the wire bytes: blockhash/fee metadata may vary
   * per attempt while the signed authorization is identical. Replay safety
   * rests on the on-chain nonce — identical intents can never execute twice.
   */
  async claimSlot(
    pid: string,
    nonce: string,
    chain: string,
    txBytesHash: string,
    entryPoint: SponsoredEntryPoint,
  ): Promise<ClaimResult> {
    const existing = await this.prisma.relayerBroadcast.findUnique({
      where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
    });
    if (!existing) {
      try {
        await this.prisma.relayerBroadcast.create({
          data: {
            pid,
            nonce,
            chain,
            entryPoint,
            txBytesHash,
            status: "claimed",
            // N11: new atomic slot creation stamps the protocol; only rows
            // created here are ever considered fresh by planSlotSend.
            sendProtocol: CURRENT_SEND_PROTOCOL,
          },
        });
      } catch (err) {
        // Concurrent identical claims both passed the check: the unique index
        // arbitrates. Re-read the winner and proceed as duplicate/forbidden
        // instead of surfacing a 500.
        if (!isP2002(err)) throw err;
        return this.claimSlot(pid, nonce, chain, txBytesHash, entryPoint);
      }
      return { decision: "proceed", signature: null };
    }
    if (existing.txBytesHash === txBytesHash) {
      // Same signed intent retried while nonce unconsumed + unexpired: no new
      // broadcast. The earlier submission (if any) IS the execution.
      // Benign dedup (no new broadcast): no canonical H2 row covers it, so no
      // emission — the caller's duplicate fast-path is the observable outcome.
      return { decision: "duplicate", signature: existing.signature };
    }
    // DIFFERENT bytes under the SAME nonce: FORBIDDEN in all cases — never a
    // conflicting submission; a superseding intent needs a fresh nonce. No
    // canonical H2 row covers this path (closed contract): the 409 + Nest
    // error log are the trail.
    throw new ConflictException(
      "A different transaction under the same authorization is forbidden — re-quote for a fresh nonce",
    );
  }

  /** N8: read the persisted slot without creating it (replay ordering). */
  async lookupSlot(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
  ): Promise<SlotSnapshot | null> {
    const row = await this.prisma.relayerBroadcast.findUnique({
      where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
    });
    if (!row) return null;
    return { txBytesHash: row.txBytesHash, signature: row.signature, status: row.status };
  }

  /** N8-A/B: full slot snapshot (prepared identity + lease state included). */
  async readSlot(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
  ): Promise<SlotState | null> {
    const row = await this.prisma.relayerBroadcast.findUnique({
      where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
    });
    if (!row) return null;
    return {
      txBytesHash: row.txBytesHash,
      signature: row.signature,
      status: row.status,
      preparedSignature: row.preparedSignature ?? null,
      preparedRaw: row.preparedRaw ?? null,
      broadcastStartedAt: row.broadcastStartedAt ?? null,
      sendLeaseToken: row.sendLeaseToken ?? null,
      sendLeaseUntil: row.sendLeaseUntil ?? null,
      sendProtocol: row.sendProtocol ?? null,
      activationStartedAt: row.activationStartedAt ?? null,
      activationPreparedSignature: row.activationPreparedSignature ?? null,
      activationPreparedRaw: row.activationPreparedRaw ?? null,
    };
  }

  /**
   * N8: take the exclusive send lease for one slot. CAS on the row: only a
   * free or expired lease can be acquired. A concurrent caller gets
   * `acquired: false` (plus any newly recorded signature) and must not broadcast.
   */
  async acquireSendLease(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    now: Date = new Date(),
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): Promise<SendLeaseResult> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        OR: [
          { sendLeaseToken: null },
          { sendLeaseUntil: null },
          { sendLeaseUntil: { lt: now } },
        ],
      },
      data: {
        sendLeaseToken: ownerToken,
        sendLeaseUntil: new Date(now.getTime() + leaseMs),
      },
    });
    if (updated.count > 0) {
      const row = await this.prisma.relayerBroadcast.findUnique({
        where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
      });
      return { acquired: true, signature: row?.signature ?? null, status: row?.status ?? null };
    }
    const row = await this.prisma.relayerBroadcast.findUnique({
      where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
    });
    return { acquired: false, signature: row?.signature ?? null, status: row?.status ?? null };
  }

  /** N8-A: renew only while this token still owns the lease (CAS fence). */
  async renewSendLease(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    now: Date = new Date(),
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): Promise<boolean> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: { pid, nonce, chain, entryPoint, sendLeaseToken: ownerToken },
      data: { sendLeaseUntil: new Date(now.getTime() + leaseMs) },
    });
    return updated.count > 0;
  }

  /**
   * N8-A: keep the lease alive for a live sender's complete in-flight send.
   * Returns a stop function; renewed only while the token still owns the row.
   */
  startSendLeaseHeartbeat(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): () => void {
    const intervalMs = Math.max(250, Math.floor(leaseMs / 3));
    const timer = setInterval(() => {
      void this.renewSendLease(pid, nonce, chain, entryPoint, ownerToken).catch(() => undefined);
    }, intervalMs);
    (timer as { unref?: () => void }).unref?.();
    return () => clearInterval(timer);
  }

  /**
   * N8-A: fenced pre-broadcast transition. Fails when this owner no longer
   * holds the lease, or the slot already has a recorded/prepared outcome.
   */
  async markBroadcastStarted(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    now: Date = new Date(),
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): Promise<boolean> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        sendLeaseToken: ownerToken,
        signature: null,
        status: { in: ["claimed", "rebroadcast"] },
      },
      data: {
        broadcastStartedAt: now,
        sendLeaseUntil: new Date(now.getTime() + leaseMs),
      },
    });
    return updated.count > 0;
  }

  /**
   * N8-A: persist the exact signed envelope identity BEFORE any network send.
   * Fenced by the current owner token; never overwrites an existing identity.
   */
  async recordPrepared(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    preparedSignature: string,
    preparedRaw: string | null,
    now: Date = new Date(),
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): Promise<boolean> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        sendLeaseToken: ownerToken,
        signature: null,
        preparedSignature: null,
      },
      data: {
        preparedSignature,
        preparedRaw,
        sendLeaseUntil: new Date(now.getTime() + leaseMs),
      },
    });
    return updated.count > 0;
  }

  /**
   * N10: enter the Solana first-action fallback activation leg. Owner-fenced
   * CAS before signing/broadcast; the marker is never cleared, so a takeover
   * cannot see the slot as fresh while the activation leg is in flight.
   */
  async markActivationStarted(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    now: Date = new Date(),
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): Promise<boolean> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        sendLeaseToken: ownerToken,
        sendProtocol: CURRENT_SEND_PROTOCOL,
        signature: null,
        status: { in: ["claimed", "rebroadcast"] },
        preparedSignature: null,
        broadcastStartedAt: null,
        activationStartedAt: null,
        activationPreparedSignature: null,
      },
      data: {
        activationStartedAt: now,
        sendLeaseUntil: new Date(now.getTime() + leaseMs),
      },
    });
    return updated.count > 0;
  }

  /**
   * N10: persist the exact signed activation envelope identity BEFORE its
   * first network send. Owner-token fenced, write-once, distinct from the
   * spend identity (`prepared*`) so it is never treated as funding provenance.
   */
  async recordActivationPrepared(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
    activationSignature: string,
    activationRaw: string | null,
    now: Date = new Date(),
    leaseMs: number = SEND_LEASE_TTL_MS,
  ): Promise<boolean> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        sendLeaseToken: ownerToken,
        sendProtocol: CURRENT_SEND_PROTOCOL,
        signature: null,
        status: { in: ["claimed", "rebroadcast"] },
        preparedSignature: null,
        broadcastStartedAt: null,
        activationStartedAt: { not: null },
        activationPreparedSignature: null,
      },
      data: {
        activationPreparedSignature: activationSignature,
        activationPreparedRaw: activationRaw,
        sendLeaseUntil: new Date(now.getTime() + leaseMs),
      },
    });
    return updated.count > 0;
  }

  /** N8-A: clear a pre-send marker only after a proven pre-broadcast failure. */
  private async clearUnpreparedStart(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
  ): Promise<void> {
    await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        sendLeaseToken: ownerToken,
        signature: null,
        preparedSignature: null,
        status: { in: ["claimed", "rebroadcast"] },
      },
      data: { broadcastStartedAt: null },
    });
  }

  /** N8: release only a lease still owned by this token (never clobbers a takeover). */
  async releaseSendLease(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    ownerToken: string,
  ): Promise<void> {
    await this.prisma.relayerBroadcast.updateMany({
      where: { pid, nonce, chain, entryPoint, sendLeaseToken: ownerToken },
      data: { sendLeaseToken: null, sendLeaseUntil: null },
    });
  }

  async recordSubmission(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    signature: string,
    ownerToken?: string,
  ): Promise<void> {
    if (ownerToken) {
      const updated = await this.prisma.relayerBroadcast.updateMany({
        where: { pid, nonce, chain, entryPoint, sendLeaseToken: ownerToken },
        data: { signature, status: "submitted" },
      });
      if (updated.count === 0) throw this.leaseLostError();
      return;
    }
    await this.prisma.relayerBroadcast.update({
      where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
      data: { signature, status: "submitted" },
    });
  }

  async recordOutcome(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    status: BroadcastStatus,
    signature?: string,
    ownerToken?: string,
  ): Promise<void> {
    if (ownerToken) {
      const updated = await this.prisma.relayerBroadcast.updateMany({
        where: { pid, nonce, chain, entryPoint, sendLeaseToken: ownerToken },
        data: { status, ...(signature ? { signature } : {}) },
      });
      if (updated.count === 0) throw this.leaseLostError();
      return;
    }
    await this.prisma.relayerBroadcast.update({
      where: { pid_nonce_chain_entryPoint: { pid, nonce, chain, entryPoint } },
      data: { status, ...(signature ? { signature } : {}) },
    });
  }

  /**
   * N9: CAS-record a signature only when it is the exact persisted prepared
   * identity on an unrecorded slot. Cannot overwrite a successor's signature.
   */
  async recordExactLanded(
    pid: string,
    nonce: string,
    chain: string,
    entryPoint: SponsoredEntryPoint,
    preparedSignature: string,
  ): Promise<boolean> {
    const updated = await this.prisma.relayerBroadcast.updateMany({
      where: {
        pid,
        nonce,
        chain,
        entryPoint,
        signature: null,
        preparedSignature,
      },
      data: { signature: preparedSignature, status: "resolved-landed" },
    });
    return updated.count > 0;
  }

  /** N8-A: the current lease owner lost its slot to a takeover/release. */
  leaseLostError(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      "Send ownership was taken over — the transaction is under reconciliation; check the wallet status before retrying",
    );
  }

  /**
   * Rotation double-guard (H2.iv): a second rotation MUST NOT be submitted
   * while a previous one may still confirm. Self-healing (F1): a slot whose
   * nonce no longer matches the chain can never land (stale authorization),
   * and a slot older than the rotation TTL can never confirm a live ceremony
   * -- both are released as `expired` instead of bricking rotation forever.
   * Only a fresh slot on the CURRENT nonce blocks. Resolved by polling
   * ceremony state, not by a new nonce.
   */
  async assertNoInflightRotation(pid: string, chain: string, currentNonce: bigint): Promise<void> {
    const inflight = await this.prisma.relayerBroadcast.findFirst({
      where: { pid, chain, entryPoint: "rotate", status: { in: ["claimed", "submitted", "rebroadcast"] } },
    });
    if (!inflight) return;
    const ageMs = Date.now() - new Date(inflight.updatedAt).getTime();
    if (BigInt(inflight.nonce) !== currentNonce || ageMs > ROTATION_SLOT_TTL_MS) {
      await this.recordOutcome(pid, inflight.nonce, chain, "rotate", "expired");
      await this.security.log(pid, RelayerH1Events.rotationUnconfirmed, {
        chain,
        nonce: inflight.nonce,
        signature: inflight.signature,
        guard: "stale-slot-released",
      });
      return;
    }
    await this.security.log(pid, RelayerH1Events.rotationUnconfirmed, {
      chain,
      nonce: inflight.nonce,
      signature: inflight.signature,
      guard: "double-rotation",
    });
    throw new ServiceUnavailableException(
      "A rotation may still be confirming — check ceremony state before retrying (double-rotation guard)",
    );
  }

  /**
   * Broadcast with resolve-then-act. `broadcast` performs the single allowed
   * submission; `resolveState` reads chain state (account nonce + tx status).
   * Returns the canonical signature and outcome; throws 503-parked when the
   * chain state is unreadable after the bound, and rethrows deterministic
   * failures untouched.
   */
  async broadcastWithResolveThenAct<TBroadcast>(
    opts: {
      pid: string;
      nonce: string;
      chain: string;
      entryPoint: SponsoredEntryPoint;
      ownerToken?: string;
      broadcast: () => Promise<{ signature: string; result: TBroadcast }>;
      resolveState: () => Promise<ChainStateResolution>;
    },
  ): Promise<{ signature: string | null; result: TBroadcast | null; outcome: ResolveOutcome | "broadcast-ok" }> {
    const { pid, nonce, chain, entryPoint, ownerToken } = opts;
    let signature: string;
    let result: TBroadcast;
    try {
      // N8-A: fenced ownership check + pre-broadcast marker immediately before send.
      if (ownerToken) {
        const owned = await this.markBroadcastStarted(pid, nonce, chain, entryPoint, ownerToken);
        if (!owned) throw this.leaseLostError();
      }
      try {
        const out = await opts.broadcast();
        signature = out.signature;
        result = out.result;
      } catch (err) {
        if (isDeterministicBroadcastError(err)) throw err;
        return await this.resolveThenAct(opts);
      }
      await this.recordSubmission(pid, nonce, chain, entryPoint, signature, ownerToken);
      return { signature, result, outcome: "broadcast-ok" };
    } catch (err) {
      if (ownerToken) {
        await this.clearUnpreparedStart(pid, nonce, chain, entryPoint, ownerToken).catch(() => undefined);
      }
      throw err;
    }
  }

  private async resolveThenAct<TBroadcast>(opts: {
    pid: string;
    nonce: string;
    chain: string;
    entryPoint: SponsoredEntryPoint;
    ownerToken?: string;
    broadcast: () => Promise<{ signature: string; result: TBroadcast }>;
    resolveState: () => Promise<ChainStateResolution>;
  }): Promise<{ signature: string | null; result: TBroadcast | null; outcome: ResolveOutcome }> {
    const { pid, nonce, chain, entryPoint, ownerToken } = opts;
    const resolution = await this.resolveWithBound(opts.resolveState);
    if ("unreadable" in resolution) {
      // Chain state UNREADABLE after the bound: park + alert, never blind-broadcast.
      await this.recordOutcome(pid, nonce, chain, entryPoint, "parked-unreadable", undefined, ownerToken);
      await this.security.log(pid, RelayerH1Events.parkedUnreadable, {
        entryPoint,
        chain,
        nonce,
        reason: "ambiguous-rpc-unreadable-after-bound",
      });
      this.logger.error(`relayer parked (unreadable chain state): pid=${pid} nonce=${nonce} chain=${chain}`);
      throw new ServiceUnavailableException(
        "The network outcome is unclear and the request was parked for operator review — no funds moved twice",
      );
    }
    if (resolution.landed) {
      // Chain state proves landing: treat as success (reconcile, no rebroadcast).
      // A null signature means proven-landed but unattributed (nonce consumed,
      // no exact persisted identity matched) — reconcile what can be reconciled,
      // alert the rest; never attach a guessed hash.
      await this.recordOutcome(
        pid,
        nonce,
        chain,
        entryPoint,
        "resolved-landed",
        resolution.signature ?? undefined,
        ownerToken,
      );
      await this.security.log(pid, RelayerH1Events.resolveLanded, {
        entryPoint,
        chain,
        nonce,
        signature: resolution.signature,
      });
      return { signature: resolution.signature, result: null, outcome: "resolved-landed" };
    }
    // Proven non-landing: the ONE allowed identical-bytes rebroadcast.
    if (ownerToken) {
      const stillOwned = await this.renewSendLease(pid, nonce, chain, entryPoint, ownerToken);
      if (!stillOwned) throw this.leaseLostError();
    }
    const out = await opts.broadcast();
    await this.recordOutcome(
      pid,
      nonce,
      chain,
      entryPoint,
      "resolved-not-landed-rebroadcast",
      out.signature,
      ownerToken,
    );
    await this.security.log(pid, RelayerH1Events.resolveNotLandedRebroadcast, {
      entryPoint,
      chain,
      nonce,
      signature: out.signature,
    });
    return { signature: out.signature, result: out.result, outcome: "resolved-not-landed-rebroadcast" };
  }

  /** Up to 5 resolve attempts (~10 RPC reads worst-case), backoff+jitter between attempts, enforced 30s total budget. */
  private async resolveWithBound(
    resolveState: () => Promise<ChainStateResolution>,
  ): Promise<ChainStateResolution> {
    const started = Date.now();
    for (let attempt = 0; attempt < RESOLVE_MAX_ATTEMPTS; attempt++) {
      const remaining = RESOLVE_BUDGET_MS - (Date.now() - started);
      if (remaining <= 0) break;
      try {
        return await withTimeout(resolveState(), remaining);
      } catch (err) {
        this.logger.warn(`resolve attempt ${attempt + 1} failed: ${(err as Error).message}`);
      }
      if (attempt < RESOLVE_MAX_ATTEMPTS - 1) {
        const delay = backoffWithJitter(attempt);
        if (Date.now() - started + delay > RESOLVE_BUDGET_MS) break;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    return { unreadable: true };
  }
}

/** Race a promise against a hard deadline; the timer is always cleared. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`resolve attempt timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
