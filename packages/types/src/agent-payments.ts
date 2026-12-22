/**
 * Agent Payments contract (docs/prds/AGENT_PAYMENTS.md §5/§6).
 *
 * Shared by the API, MCP tool clients and the wallet review UI. Amounts are
 * integer base-unit decimal strings (never floats); identifiers are CAIP-2
 * chains and canonical `<chain>/<asset>` asset ids. Nothing here is a signing
 * authority or bearer credential.
 */

export type AgentPaymentStatus =
  | "preparing"
  | "pending_approval"
  | "approved"
  | "rejected"
  | "expired"
  | "cancelled"
  | "submitting"
  | "submitted"
  | "settling"
  | "completed"
  | "refunded"
  | "reconciliation_required"
  | "failed";

export const AGENT_PAYMENT_STATUSES: readonly AgentPaymentStatus[] = [
  "preparing",
  "pending_approval",
  "approved",
  "rejected",
  "expired",
  "cancelled",
  "submitting",
  "submitted",
  "settling",
  "completed",
  "refunded",
  "reconciliation_required",
  "failed",
];

/** Evidence level behind a provider privacy disclosure. */
export type AgentPaymentPrivacyBasis = "documented" | "validated";

/** Provider-owned, versioned privacy disclosure frozen with the quote. */
export interface AgentPaymentPrivacyDisclosure {
  /** What the provider claims is not visible to public observers. */
  hides: string[];
  /** What remains visible or linkable on public chains / to third parties. */
  leaks: string[];
  /** Who the user must trust for the privacy claim to hold. */
  trust: string[];
  /** Optional provider-specific caveat (bounded, plain text). */
  notes?: string;
  /** Evidence level behind the strings. */
  basis: AgentPaymentPrivacyBasis;
}

export type AgentPaymentPrivacyMode = "public" | "basic" | "advanced";
export type AgentPaymentAmountMode = "exact_in" | "exact_out";

/** MCP scopes that gate the agent payment tools (explicit consent only). */
export type AgentPaymentScope = "payments:request" | "payments:read";

/** Structured error codes returned by agent payment REST routes and MCP tools. */
export type AgentPaymentErrorCode =
  | "not_found"
  | "conflict"
  | "capability_error"
  | "throttled"
  | "feature_disabled"
  | "validation";

export interface AgentPaymentErrorBody {
  error: {
    code: AgentPaymentErrorCode;
    message: string;
    /** Optional machine-readable detail (e.g. "stale_version", "grant_revoked"). */
    reason?: string;
  };
}

/** Immutable normalized request terms (bound into the approval digest). */
export interface AgentPaymentTerms {
  /** Owned payment source reference (grant-selected ChainAccount id). */
  sourceRef: string;
  sourceChain: string;
  sourceAsset: string;
  sourceAddress: string;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  /** Requested amount in base units (source debit for exact_in, recipient amount for exact_out). */
  amount: string;
  amountMode: AgentPaymentAmountMode;
  purpose: string;
  privacyMode: AgentPaymentPrivacyMode;
  /** Bound by the server to an owned source destination — never client-supplied. */
  refundAddress: string;
  requestedExpirySeconds: number;
}

/** Safety margin subtracted from the payment deadline for chain authorizations (seconds). */
export const AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS = 30;

/** Provider quote snapshot frozen into the intent (quote never moves funds). */
export interface AgentPaymentQuoteView {
  provider: string;
  providerVersion: string;
  /** True when the provider only simulates funding (never signs/broadcasts real funds). */
  simulated: boolean;
  providerQuoteId: string;
  providerRef: string;
  quoteVersion: string;
  sourceChain: string;
  sourceAsset: string;
  /** Exact source debit cap in base units. */
  sourceAmount: string;
  destinationChain: string;
  destinationAsset: string;
  destinationAmount: string;
  destinationMinAmount: string;
  feeAsset: string;
  feeAmount: string;
  maxFeeAmount: string;
  depositAddress: string;
  refundAddress: string;
  privacyMode: AgentPaymentPrivacyMode;
  quoteExpiresAt: string;
  /** Absent/null on legacy rows — wallet falls back to conservative mode copy. */
  privacyDisclosure?: AgentPaymentPrivacyDisclosure | null;
}

/** Bound funding plan frozen at approval — the exact terms the wallet signs. */
export interface AgentPaymentFundingPlan {
  intentId: string;
  digest: string;
  provider: string;
  providerVersion: string;
  /** True when the provider only simulates funding; the wallet must refuse to sign. */
  simulated: boolean;
  sourceChain: string;
  sourceAsset: string;
  sourceAmount: string;
  destinationChain: string;
  destinationAsset: string;
  destinationAmount: string;
  destinationMinAmount: string;
  feeAsset: string;
  feeAmount: string;
  maxFeeAmount: string;
  depositAddress: string;
  refundAddress: string;
  recipient: string;
  privacyMode: AgentPaymentPrivacyMode;
  /** Earliest execution deadline (intent, quote, provider and chain-signature bound). */
  expiresAt: string;
}

/** Returned by approve: bound plan for the existing signing ceremony, never authority. */
export interface AgentPaymentSigningPlan extends AgentPaymentFundingPlan {
  version: number;
}

/** Minimal payment view for MCP reads and list rows. */
export interface AgentPaymentSummary {
  id: string;
  /** Registered requester client id. */
  clientId: string;
  status: AgentPaymentStatus;
  version: number;
  provider: string;
  providerVersion: string;
  privacyMode: AgentPaymentPrivacyMode;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  approvalUrl: string;
  source: { ref: string; chain: string; asset: string; address: string };
  destination: { chain: string; asset: string; recipient: string };
  amounts: {
    amountMode: AgentPaymentAmountMode;
    sourceAmount: string;
    destinationAmount: string;
    destinationMinAmount: string;
    feeAsset: string;
    feeAmount: string;
    maxFeeAmount: string;
  };
  purpose: string;
}

/** Full first-party review snapshot (`GET /v1/agent/payments/:id`). */
export interface AgentPaymentView extends AgentPaymentSummary {
  grantId: string;
  environment: string;
  resource: string;
  idempotencyKey: string;
  quote: AgentPaymentQuoteView;
  approvalDigest: string | null;
  fundingPlan: AgentPaymentFundingPlan | null;
  depositAddress: string;
  refundAddress: string;
  quoteExpiresAt: string;
  approvedAt: string | null;
  rejectedAt: string | null;
  cancelledAt: string | null;
  completedAt: string | null;
  refundedAt: string | null;
  failedAt: string | null;
  signedOperationRef: string | null;
  chainTxHash: string | null;
  /** Set once dispatch is claimed (at most once); blocks fresh signing/rejection. */
  dispatchClaimId: string | null;
  reconciliationRequired: boolean;
}

/** What `peridot.request_payment` returns — never a signature or credential. */
export interface AgentPaymentRequestResult {
  id: string;
  status: AgentPaymentStatus;
  version: number;
  expiresAt: string;
  approvalUrl: string;
  provider: string;
  providerVersion: string;
  privacyMode: AgentPaymentPrivacyMode;
}

export interface AgentPaymentPage {
  items: AgentPaymentSummary[];
  nextCursor: string | null;
}

/** Corroborated provider outcome; pending or unknown is never a receipt. */
export interface AgentPaymentReceipt {
  id: string;
  status: "completed" | "refunded";
  provider: string;
  providerVersion: string;
  privacyMode: AgentPaymentPrivacyMode;
  sourceChain: string;
  sourceAsset: string;
  sourceAddress: string;
  sourceAmount: string;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  deliveredAmount: string | null;
  refundedAmount: string | null;
  feeAsset: string;
  feeAmount: string;
  maxFeeAmount: string;
  depositAddress: string;
  refundAddress: string;
  txRefs: string[];
  approvalDigest: string;
  corroboratedAt: string;
  createdAt: string;
  /** Disclosure copied from the frozen quote snapshot; null on legacy intents. */
  privacyDisclosure: AgentPaymentPrivacyDisclosure | null;
}

/**
 * Bounded provider preview from a read-only dry quote (PRD §5.4). Never
 * contains a deposit address or raw provider body.
 */
export interface PaymentProviderPreview {
  sourceChain: string;
  sourceAsset: string;
  sourceAmount: string;
  destinationChain: string;
  destinationAsset: string;
  destinationAmount: string;
  destinationMinAmount: string;
  feeAsset: string;
  feeAmount: string;
  maxFeeAmount: string;
  privacyMode: string;
  privacyDisclosure: AgentPaymentPrivacyDisclosure;
  /** ISO-8601 expiry (providers map their Date deadline to ISO). */
  expiresAt: string;
  routeAvailable: boolean;
  reason?: string;
}

export type AgentPaymentPreflightCheckStatus = "pass" | "warn" | "fail" | "skipped";

export interface AgentPaymentPreflightCheck {
  id: string;
  label: string;
  status: AgentPaymentPreflightCheckStatus;
  detail?: string;
}

/** `POST /v1/agent/payments/:id/preflight` — advisory, read-only. */
export interface AgentPaymentPreflightResponse {
  ok: boolean;
  readOnly: true;
  checks: AgentPaymentPreflightCheck[];
  preview?: PaymentProviderPreview;
}

// ---- REST request/response shapes ---------------------------------------

/** `POST /v1/agent/payments/:id/approve` — freezes the displayed version + digest. */
export interface ApproveAgentPaymentRequest {
  expectedVersion: number;
  expectedDigest: string;
}

export interface ApproveAgentPaymentResponse {
  payment: AgentPaymentView;
  signingPlan: AgentPaymentSigningPlan;
}

/** `POST /v1/agent/payments/:id/reject`. */
export interface RejectAgentPaymentRequest {
  expectedVersion: number;
}

/** `POST /v1/agent/payments/:id/submission` — attaches the signed operation + tx reference. */
export interface SubmitAgentPaymentRequest {
  /** Current intent version (after the dispatch claim incremented it). */
  expectedVersion: number;
  signedOperationRef: string;
  chainTxHash: string;
  /** Optional binding to the claimed dispatch attempt (must match when sent). */
  claimId?: string;
}

export type AgentPaymentSubmitResponse = AgentPaymentView;

/** `POST /v1/agent/payments/:id/dispatch` — claim dispatch before an external wallet signs. */
export interface ClaimAgentPaymentDispatchRequest {
  expectedVersion: number;
  expectedDigest: string;
}

export interface ClaimAgentPaymentDispatchResponse {
  payment: AgentPaymentView;
  attempt: AgentPaymentAttemptView;
}

/**
 * `POST /v1/agent/payments/:id/dispatch/check` — claim-bound live dispatch
 * policy validation immediately before ANY signer is invoked. Never mutates
 * claim state; a refusal means nothing was signed.
 */
export interface CheckAgentPaymentDispatchRequest {
  claimId: string;
}

export interface CheckAgentPaymentDispatchResponse {
  ok: true;
}

/**
 * `POST /v1/agent/payments/:id/dispatch/admit` — external-wallet pre-signer
 * admission. Called after `/dispatch/check` and immediately BEFORE invoking the
 * wallet signer. Atomically binds the claim to this operation descriptor and
 * records send admission so a later /abandon conflicts.
 */
export interface AdmitAgentPaymentDispatchRequest {
  claimId: string;
  expectedVersion: number;
  /** Canonical operation descriptor (chain, source, destination, amount, asset). */
  operation: string;
}

export interface AdmitAgentPaymentDispatchResponse {
  ok: true;
}

/**
 * `POST /v1/agent/payments/:id/abandon` — definitive pre-signature rejection
 * after a dispatch claim. Accepted ONLY before any signed operation was
 * admitted (and only the `signer_rejected` reason); after admission the server
 * records a cancellation incident and the claim stays `submitting` for
 * reconciliation. Unknown outcomes stay `submitting`.
 */
export interface AbandonAgentPaymentDispatchRequest {
  claimId: string;
  expectedVersion: number;
  reason: "signer_rejected";
}

/** `GET /v1/agent/payments` query/page. */
export interface AgentPaymentListQuery {
  cursor?: string;
}

// ---- MCP tool argument/result shapes (string fields — MCP tool schema is string-only) ----

export interface RequestPaymentToolArgs {
  idempotencyKey: string;
  sourceRef: string;
  sourceChain: string;
  sourceAsset: string;
  amount: string;
  amountMode: AgentPaymentAmountMode;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  purpose: string;
  privacyMode: AgentPaymentPrivacyMode;
  expiresInSeconds?: string;
}

export interface GetPaymentToolArgs {
  id: string;
}

export interface ListPaymentsToolArgs {
  cursor?: string;
  limit?: string;
}

export interface GetPaymentReceiptToolArgs {
  id: string;
}

/** Input accepted by the shared coordinator seam (identity → money). */
export interface AgentPaymentCaller {
  pid: string;
  clientId: string;
  grantId: string;
  /** Token-carried scopes; when present they are intersected with the live grant scopes. */
  scopes?: string[];
}

export interface AgentPaymentRequestInput {
  idempotencyKey: string;
  sourceRef: string;
  sourceChain: string;
  sourceAsset: string;
  amount: string;
  amountMode: AgentPaymentAmountMode;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  purpose: string;
  privacyMode: AgentPaymentPrivacyMode;
  expiresInSeconds?: number;
}

export interface AgentPaymentAttemptView {
  id: string;
  intentId: string;
  attemptNo: number;
  kind: string;
  status: string;
  chainTxHash: string | null;
  signedOperationRef: string | null;
  createdAt: string;
}

export interface AgentPaymentAuditEventView {
  id: string;
  type: string;
  actor: string;
  data: Record<string, unknown>;
  createdAt: string;
}

/** Review payload carrying the frozen audit trail (user GET detail). */
export interface AgentPaymentDetailView extends AgentPaymentView {
  attempts: AgentPaymentAttemptView[];
  events: AgentPaymentAuditEventView[];
}
