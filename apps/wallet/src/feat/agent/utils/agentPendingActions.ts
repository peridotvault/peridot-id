// Durable retry state for a claimed agent payment after the wallet has a
// transaction hash (submission attach) or a definitive pre-signature rejection
// (abandon). One pending action per intent; never discards a returned hash.
import type {
  AbandonAgentPaymentDispatchRequest,
  SubmitAgentPaymentRequest,
} from "@peridotvault/pid-types";

export type PendingAgentAction =
  | { kind: "submit"; request: SubmitAgentPaymentRequest }
  | { kind: "abandon"; request: AbandonAgentPaymentDispatchRequest };

const PREFIX = "pid_agent_pending_";
const SUBMIT_REF_RE = /^[A-Za-z0-9._:/+-]{8,256}$/;
const TX_HASH_RE = /^[A-Za-z0-9:_-]{8,128}$/;
const CLAIM_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function isValid(value: unknown): value is PendingAgentAction {
  if (!value || typeof value !== "object") return false;
  const entry = value as { kind?: unknown; request?: Record<string, unknown> };
  if (!entry.request || typeof entry.request !== "object") return false;
  if (entry.kind === "submit") {
    const r = entry.request;
    return (
      Number.isInteger(r.expectedVersion) &&
      (r.expectedVersion as number) >= 1 &&
      typeof r.signedOperationRef === "string" &&
      SUBMIT_REF_RE.test(r.signedOperationRef) &&
      typeof r.chainTxHash === "string" &&
      TX_HASH_RE.test(r.chainTxHash)
    );
  }
  if (entry.kind === "abandon") {
    const r = entry.request;
    return (
      Number.isInteger(r.expectedVersion) &&
      (r.expectedVersion as number) >= 1 &&
      typeof r.claimId === "string" &&
      CLAIM_ID_RE.test(r.claimId) &&
      r.reason === "signer_rejected"
    );
  }
  return false;
}

export type PendingReadResult =
  | { action: PendingAgentAction | null; error: null }
  | { action: null; error: "unavailable" | "read_failed" };

export function readPendingAgentActionResult(
  id: string,
  storage: StorageLike | null = defaultStorage(),
): PendingReadResult {
  if (!CLAIM_ID_RE.test(id)) return { action: null, error: null };
  if (!storage) return { action: null, error: "unavailable" };
  let raw: string | null;
  try {
    raw = storage.getItem(PREFIX + id);
  } catch {
    return { action: null, error: "read_failed" };
  }
  if (!raw) return { action: null, error: null };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isValid(parsed)) {
      try {
        storage.removeItem(PREFIX + id);
      } catch {
        /* malformed entry is unusable either way */
      }
      return { action: null, error: null };
    }
    return { action: parsed, error: null };
  } catch {
    return { action: null, error: "read_failed" };
  }
}

export function readPendingAgentAction(id: string, storage: StorageLike | null = defaultStorage()): PendingAgentAction | null {
  return readPendingAgentActionResult(id, storage).action;
}

export type PendingSaveResult =
  | { ok: true }
  | { ok: false; reason: "invalid" | "unavailable" | "write_failed" };

export function savePendingAgentAction(
  id: string,
  action: PendingAgentAction,
  storage: StorageLike | null = defaultStorage(),
): PendingSaveResult {
  if (!storage) return { ok: false, reason: "unavailable" };
  if (!CLAIM_ID_RE.test(id) || !isValid(action)) return { ok: false, reason: "invalid" };
  try {
    storage.setItem(PREFIX + id, JSON.stringify(action));
    return { ok: true };
  } catch {
    return { ok: false, reason: "write_failed" };
  }
}

export function clearPendingAgentAction(id: string, storage: StorageLike | null = defaultStorage()): void {
  if (!storage || !CLAIM_ID_RE.test(id)) return;
  try {
    storage.removeItem(PREFIX + id);
  } catch {
    /* ignore */
  }
}
