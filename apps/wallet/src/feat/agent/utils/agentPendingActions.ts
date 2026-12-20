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

export function readPendingAgentAction(id: string, storage: StorageLike | null = defaultStorage()): PendingAgentAction | null {
  if (!storage || !CLAIM_ID_RE.test(id)) return null;
  try {
    const raw = storage.getItem(PREFIX + id);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isValid(parsed)) {
      storage.removeItem(PREFIX + id);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function savePendingAgentAction(
  id: string,
  action: PendingAgentAction,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage || !CLAIM_ID_RE.test(id) || !isValid(action)) return;
  try {
    storage.setItem(PREFIX + id, JSON.stringify(action));
  } catch {
    /* storage unavailable — the caller still surfaces the failure */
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
