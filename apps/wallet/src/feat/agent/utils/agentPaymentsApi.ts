// First-party session client for the agent payment review endpoints (PRD §5).
// Uses the wallet's PeridotClient transport: API origin, session cookies,
// 401 refresh replay and the JSON content type. CSRF on the API is Origin
// allowlist based, which the browser attaches on these same-origin writes.
import type {
  AbandonAgentPaymentDispatchRequest,
  AdmitAgentPaymentDispatchRequest,
  AdmitAgentPaymentDispatchResponse,
  AgentPaymentDetailView,
  AgentPaymentErrorCode,
  AgentPaymentPage,
  AgentPaymentPreflightResponse,
  AgentPaymentReceipt,
  AgentPaymentView,
  ApproveAgentPaymentRequest,
  ApproveAgentPaymentResponse,
  CheckAgentPaymentDispatchRequest,
  CheckAgentPaymentDispatchResponse,
  ClaimAgentPaymentDispatchRequest,
  ClaimAgentPaymentDispatchResponse,
  RejectAgentPaymentRequest,
  SubmitAgentPaymentRequest,
} from "@peridotvault/pid-types";

/** Structural subset of PeridotClient used here (easy to mock in tests). */
export interface AgentPaymentsTransport {
  get<T>(path: string): Promise<{ ok: boolean; data: T | unknown }>;
  post<T>(path: string, body?: unknown): Promise<{ ok: boolean; data: T | unknown }>;
}

export type AgentPaymentFailureCode = AgentPaymentErrorCode | "network";

export interface AgentPaymentFailure {
  code: AgentPaymentFailureCode;
  reason?: string;
  message: string;
}

export class AgentPaymentsApiError extends Error {
  readonly code: AgentPaymentFailureCode;
  readonly reason?: string;

  constructor(code: AgentPaymentFailureCode, message: string, reason?: string) {
    super(message);
    this.name = "AgentPaymentsApiError";
    this.code = code;
    this.reason = reason;
  }
}

export function toAgentPaymentFailure(error: unknown): AgentPaymentFailure {
  if (error instanceof AgentPaymentsApiError) {
    return { code: error.code, reason: error.reason, message: error.message };
  }
  return { code: "network", message: error instanceof Error ? error.message : String(error) };
}

const ERROR_CODES: ReadonlySet<string> = new Set([
  "not_found",
  "conflict",
  "capability_error",
  "throttled",
  "feature_disabled",
  "validation",
]);

function codeOf(value: unknown): AgentPaymentErrorCode | null {
  return typeof value === "string" && ERROR_CODES.has(value) ? (value as AgentPaymentErrorCode) : null;
}

function failureFromRecord(value: object): AgentPaymentFailure | null {
  const e = value as { code?: unknown; message?: unknown; reason?: unknown };
  const code = codeOf(e.code);
  if (!code) return null;
  const rawMessage = e.message;
  const message = Array.isArray(rawMessage)
    ? rawMessage.join(" ")
    : typeof rawMessage === "string" && rawMessage
      ? rawMessage
      : "Payment request failed";
  return {
    code,
    message,
    ...(typeof e.reason === "string" && e.reason ? { reason: e.reason } : {}),
  };
}

/**
 * REST errors are flat: `{ statusCode, code, message, reason? }` from the
 * controller or `{ code, reason?, message }` from the dispatch gate (no
 * statusCode). The `{ error: { code, message, reason } }` envelope is only the
 * MCP tool shape, kept as a fallback for older mocks/responses.
 */
function structuredError(data: unknown): AgentPaymentFailure | null {
  if (typeof data !== "object" || data === null) return null;
  const flat = failureFromRecord(data);
  if (flat) return flat;
  const inner = (data as { error?: unknown }).error;
  if (typeof inner !== "object" || inner === null) return null;
  return failureFromRecord(inner);
}

/** Map a bare ApiError-shaped body (legacy statusCode, no known code) to a failure. */
function legacyError(data: unknown): AgentPaymentFailure {
  if (typeof data === "object" && data !== null && "statusCode" in data) {
    const status = (data as { statusCode?: unknown }).statusCode;
    const rawMessage = (data as { message?: unknown }).message;
    const message = Array.isArray(rawMessage)
      ? rawMessage.join(" ")
      : typeof rawMessage === "string" && rawMessage
        ? rawMessage
        : "Payment request failed";
    if (status === 400 || status === 422) return { code: "validation", message };
    if (status === 403) return { code: "capability_error", message };
    if (status === 404) return { code: "not_found", message };
    if (status === 409) return { code: "conflict", message };
    if (status === 429) return { code: "throttled", message };
    if (status === 503) return { code: "feature_disabled", message };
    return { code: "network", message };
  }
  return { code: "network", message: "Couldn't reach PeridotID. Check your connection and try again." };
}

function failureFromBody(data: unknown): AgentPaymentFailure {
  const structured = structuredError(data);
  if (structured) return structured;
  return legacyError(data);
}

async function run<T>(fn: () => Promise<{ ok: boolean; data: unknown }>): Promise<T> {
  let res: { ok: boolean; data: unknown };
  try {
    res = await fn();
  } catch (e) {
    throw new AgentPaymentsApiError(
      "network",
      e instanceof Error && e.message ? e.message : "Couldn't reach PeridotID. Check your connection and try again.",
    );
  }
  if (!res.ok) {
    const failure = failureFromBody(res.data);
    throw new AgentPaymentsApiError(failure.code, failure.message, failure.reason);
  }
  if (res.data === null || typeof res.data !== "object") {
    throw new AgentPaymentsApiError("network", "PeridotID returned an unexpected response.");
  }
  return res.data as T;
}

const BASE = "/v1/agent/payments";
const one = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export function listAgentPayments(api: AgentPaymentsTransport, cursor?: string | null): Promise<AgentPaymentPage> {
  const path = cursor ? `${BASE}?cursor=${encodeURIComponent(cursor)}` : BASE;
  return run<AgentPaymentPage>(() => api.get(path));
}

export function getAgentPayment(api: AgentPaymentsTransport, id: string): Promise<AgentPaymentDetailView> {
  return run<AgentPaymentDetailView>(() => api.get(one(id)));
}

export function approveAgentPayment(
  api: AgentPaymentsTransport,
  id: string,
  request: ApproveAgentPaymentRequest,
): Promise<ApproveAgentPaymentResponse> {
  return run<ApproveAgentPaymentResponse>(() => api.post(`${one(id)}/approve`, request));
}

export function rejectAgentPayment(
  api: AgentPaymentsTransport,
  id: string,
  request: RejectAgentPaymentRequest,
): Promise<AgentPaymentView> {
  return run<AgentPaymentView>(() => api.post(`${one(id)}/reject`, request));
}

/** Read-only preflight (no caller terms): the API uses the frozen quote. */
export function preflightAgentPayment(
  api: AgentPaymentsTransport,
  id: string,
): Promise<AgentPaymentPreflightResponse> {
  return run<AgentPaymentPreflightResponse>(() => api.post(`${one(id)}/preflight`, {}));
}

export function claimAgentPaymentDispatch(
  api: AgentPaymentsTransport,
  id: string,
  request: ClaimAgentPaymentDispatchRequest,
): Promise<ClaimAgentPaymentDispatchResponse> {
  return run<ClaimAgentPaymentDispatchResponse>(() => api.post(`${one(id)}/dispatch`, request));
}

/** Live claim-bound dispatch policy check immediately before any signer runs. */
export function checkAgentPaymentDispatch(
  api: AgentPaymentsTransport,
  id: string,
  request: CheckAgentPaymentDispatchRequest,
): Promise<CheckAgentPaymentDispatchResponse> {
  return run<CheckAgentPaymentDispatchResponse>(() => api.post(`${one(id)}/dispatch/check`, request));
}

/** External-wallet pre-signer admission (immediately before the wallet signer). */
export function admitAgentPaymentDispatch(
  api: AgentPaymentsTransport,
  id: string,
  request: AdmitAgentPaymentDispatchRequest,
): Promise<AdmitAgentPaymentDispatchResponse> {
  return run<AdmitAgentPaymentDispatchResponse>(() => api.post(`${one(id)}/dispatch/admit`, request));
}

/** Pre-admission signed rejection after a claim (terminal failed only pre-admission). */
export function abandonAgentPaymentDispatch(
  api: AgentPaymentsTransport,
  id: string,
  request: AbandonAgentPaymentDispatchRequest,
): Promise<AgentPaymentView> {
  return run<AgentPaymentView>(() => api.post(`${one(id)}/abandon`, request));
}

export function submitAgentPayment(
  api: AgentPaymentsTransport,
  id: string,
  request: SubmitAgentPaymentRequest,
): Promise<AgentPaymentView> {
  return run<AgentPaymentView>(() => api.post(`${one(id)}/submission`, request));
}

export function getAgentPaymentReceipt(api: AgentPaymentsTransport, id: string): Promise<AgentPaymentReceipt> {
  return run<AgentPaymentReceipt>(() => api.get(`${one(id)}/receipt`));
}
