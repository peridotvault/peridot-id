// N4/N3: durable attachment/recovery orchestration for agent-payment pending
// actions. The pending action lives in memory and is POSTed directly from that
// object regardless of localStorage availability. A returned hash is cleared
// ONLY after the server confirms the exact hash + signedOperationRef on the
// intent or attempt; conflicts/terminal views that lack it preserve the local
// evidence and surface a recovery reference.
import type {
  AgentPaymentAttemptView,
  AgentPaymentDetailView,
  AgentPaymentView,
  SubmitAgentPaymentRequest,
} from "@peridotvault/pid-types";
import {
  abandonAgentPaymentDispatch,
  submitAgentPayment,
  toAgentPaymentFailure,
  type AgentPaymentFailure,
  type AgentPaymentsTransport,
} from "./agentPaymentsApi.ts";
import {
  readPendingAgentActionResult,
  savePendingAgentAction,
  type PendingAgentAction,
  type PendingSaveResult,
} from "./agentPendingActions.ts";

export interface PendingActionMemory {
  get(id: string): PendingAgentAction | null;
  set(id: string, action: PendingAgentAction): void;
  delete(id: string): void;
}

export function createPendingActionMemory(): PendingActionMemory {
  const map = new Map<string, PendingAgentAction>();
  return {
    get: (id) => {
      const action = map.get(id);
      return action ? structuredCloneSafe(action) : null;
    },
    set: (id, action) => {
      map.set(id, structuredCloneSafe(action));
    },
    delete: (id) => {
      map.delete(id);
    },
  };
}

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Persist to durable storage and report failure explicitly (never pretend saved). */
export function persistPendingAction(
  id: string,
  action: PendingAgentAction,
  storage?: Parameters<typeof savePendingAgentAction>[2],
): PendingSaveResult {
  if (storage !== undefined) return savePendingAgentAction(id, action, storage);
  return savePendingAgentAction(id, action);
}

export interface ResolvedPendingAction {
  action: PendingAgentAction | null;
  /** Set when the durable store could not be read (memory was checked first). */
  storageError: "unavailable" | "read_failed" | null;
}

/** Memory first, then durable storage. Never silently drops a known action. */
export function resolvePendingAction(
  id: string,
  memory: PendingActionMemory,
  storage?: Parameters<typeof savePendingAgentAction>[2],
): ResolvedPendingAction {
  const remembered = memory.get(id);
  if (remembered) return { action: remembered, storageError: null };
  let result: ReturnType<typeof readPendingAgentActionResult>;
  try {
    if (storage === null) return { action: null, storageError: "unavailable" };
    result = storage !== undefined ? readPendingAgentActionResult(id, storage) : readPendingAgentActionResult(id);
  } catch {
    return { action: null, storageError: "read_failed" };
  }
  if (result.error) return { action: null, storageError: result.error };
  if (result.action) memory.set(id, result.action);
  return { action: result.action, storageError: null };
}

type EvidenceView = Pick<AgentPaymentView, "chainTxHash" | "signedOperationRef"> & {
  attempts?: Array<Pick<AgentPaymentAttemptView, "chainTxHash" | "signedOperationRef">>;
};

/** Exact server confirmation that this returned hash/ref was retained. */
export function evidenceRetained(view: EvidenceView | null | undefined, request: SubmitAgentPaymentRequest): boolean {
  if (!view) return false;
  const matches = (hash: string | null | undefined, ref: string | null | undefined) =>
    hash === request.chainTxHash && ref === request.signedOperationRef;
  if (matches(view.chainTxHash, view.signedOperationRef)) return true;
  return Array.isArray(view.attempts) && view.attempts.some((a) => matches(a.chainTxHash, a.signedOperationRef));
}

export type FlushPendingResult =
  | { outcome: "retained"; view: AgentPaymentView; message?: string }
  | { outcome: "cleared"; view: AgentPaymentView | null; message?: string }
  | {
      outcome: "keep";
      view: AgentPaymentView | null;
      failure?: AgentPaymentFailure;
      message: string;
      recoveryRef?: string;
    };

const SUBMITTED_NOTICE = "Submitted. PeridotID is tracking settlement — a pending payment is not a receipt.";
const ADMITTED_NOTICE =
  "The operation was already admitted for signing — this payment stays pending for reconciliation.";

function recoveryMessage(prefix: string, request: SubmitAgentPaymentRequest): string {
  return `${prefix} Keep this recovery reference until PeridotID confirms it: ${request.chainTxHash}`;
}

/**
 * Flush one pending action directly from the in-memory object. Storage is not
 * consulted here; clearing is confirmed by exact server evidence only.
 */
export async function flushPendingAgentAction(args: {
  id: string;
  action: PendingAgentAction;
  api: AgentPaymentsTransport;
  getView: () => Promise<AgentPaymentDetailView>;
  currentView?: AgentPaymentDetailView | null;
}): Promise<FlushPendingResult> {
  const { id, action, api, getView } = args;
  if (action.kind === "submit") {
    const request = action.request;
    if (evidenceRetained(args.currentView, request)) {
      return { outcome: "retained", view: args.currentView as AgentPaymentView };
    }
    try {
      const updated = await submitAgentPayment(api, id, request);
      if (evidenceRetained(updated, request)) {
        return { outcome: "retained", view: updated, message: SUBMITTED_NOTICE };
      }
      const fresh = await getView().catch(() => null);
      if (evidenceRetained(fresh, request)) {
        return { outcome: "retained", view: fresh as AgentPaymentView, message: SUBMITTED_NOTICE };
      }
      return {
        outcome: "keep",
        view: fresh,
        message: recoveryMessage(
          "The server did not confirm this transaction hash on the payment.",
          request,
        ),
        recoveryRef: request.chainTxHash,
      };
    } catch (err) {
      const failure = toAgentPaymentFailure(err);
      if (failure.code === "conflict" || failure.code === "not_found") {
        let fresh: AgentPaymentDetailView | null = null;
        try {
          fresh = await getView();
        } catch {
          fresh = null;
        }
        if (evidenceRetained(fresh, request)) {
          return { outcome: "retained", view: fresh as AgentPaymentView, message: SUBMITTED_NOTICE };
        }
        return {
          outcome: "keep",
          view: fresh,
          failure,
          message: recoveryMessage(
            "The payment is in a state that did not record this transaction hash.",
            request,
          ),
          recoveryRef: request.chainTxHash,
        };
      }
      return {
        outcome: "keep",
        view: args.currentView ?? null,
        failure,
        message: recoveryMessage(
          failure.message || "Couldn't confirm the transaction with PeridotID.",
          request,
        ),
        recoveryRef: request.chainTxHash,
      };
    }
  }

  // abandon: only pre-admission abandonment terminalizes; an admitted claim
  // stays submitting and the server records the report as an incident.
  try {
    const updated = await abandonAgentPaymentDispatch(api, id, action.request);
    if (updated.status !== "submitting") {
      return { outcome: "cleared", view: updated, message: "Signing was cancelled before anything was signed." };
    }
    return { outcome: "keep", view: updated, message: "PeridotID is still checking this payment's state." };
  } catch (err) {
    const failure = toAgentPaymentFailure(err);
    if (failure.code === "conflict" || failure.code === "not_found") {
      let fresh: AgentPaymentDetailView | null = null;
      try {
        fresh = await getView();
      } catch {
        fresh = null;
      }
      if (fresh && fresh.status !== "submitting") {
        return { outcome: "cleared", view: fresh };
      }
      if (failure.reason === "operation_admitted" || failure.reason === "claim_bound") {
        return { outcome: "cleared", view: fresh, message: ADMITTED_NOTICE };
      }
      return {
        outcome: "keep",
        view: fresh,
        failure,
        message: failure.message || "Couldn't cancel signing.",
      };
    }
    return { outcome: "keep", view: args.currentView ?? null, failure, message: failure.message };
  }
}
