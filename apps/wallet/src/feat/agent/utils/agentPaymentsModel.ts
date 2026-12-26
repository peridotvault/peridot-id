// Pure review/signing model for Agent Payments (PRD §4 "Review and native
// smart-account payment"). No React, no network — views and node:test both use it.
import type {
  AbandonAgentPaymentDispatchRequest,
  AdmitAgentPaymentDispatchRequest,
  AgentPaymentDetailView,
  AgentPaymentFundingPlan,
  AgentPaymentPrivacyDisclosure,
  AgentPaymentPrivacyMode,
  AgentPaymentPreflightCheck,
  AgentPaymentPreflightCheckStatus,
  AgentPaymentPreflightResponse,
  AgentPaymentSigningPlan,
  AgentPaymentStatus,
  AgentPaymentSummary,
  AgentPaymentView,
  AgentPaymentReceipt,
  CheckAgentPaymentDispatchRequest,
  ClaimAgentPaymentDispatchRequest,
  Chain,
  ChainAccount,
  LinkedWallet,
  RegistryToken,
  SubmitAgentPaymentRequest,
} from "@peridotvault/pid-types";
import { FeeApprovalDeniedError, buildErc20TransferData, classifyFeeFailure, formatFeeAmount } from "@peridotvault/pid-sdk-js";
import { walletBrandLabel } from "../../../shared/data/walletBrand.ts";
import type { AgentPaymentFailure } from "./agentPaymentsApi.ts";

// ---- Asset parsing + metadata (never assume 18 decimals) ------------------

export interface ParsedAgentAsset {
  chain: string;
  namespace: "eip155" | "solana";
  reference: string;
  native: boolean;
  /** Token contract (EVM, lowercase) or mint (Solana); null for native assets. */
  token: string | null;
}

const NATIVE_TICKERS = new Set(["native", "sol", "eth", "bnb", "matic", "pol", "avax", "xtz"]);

export function parseAgentAsset(asset: string): ParsedAgentAsset | null {
  if (typeof asset !== "string") return null;
  const slash = asset.indexOf("/");
  if (slash <= 0 || slash === asset.length - 1) return null;
  const chain = asset.slice(0, slash);
  const part = asset.slice(slash + 1);
  const m = /^(eip155|solana):([A-Za-z0-9._-]+)$/.exec(chain);
  if (!m) return null;
  const namespace = m[1] as "eip155" | "solana";
  const lower = part.toLowerCase();
  const native =
    lower.startsWith("slip44:") ||
    NATIVE_TICKERS.has(lower) ||
    (namespace === "eip155" && /^(native|gas)$/.test(lower));
  let token: string | null = null;
  if (!native) {
    if (lower.startsWith("erc20:")) token = part.slice(6).toLowerCase();
    else if (lower.startsWith("spl:")) token = part.slice(4);
    else if (lower.startsWith("token:")) token = namespace === "eip155" ? part.slice(6).toLowerCase() : part.slice(6);
    else token = namespace === "eip155" ? part.toLowerCase() : part;
  }
  return { chain, namespace, reference: m[2], native, token };
}

export interface AssetMetadata {
  chains: Chain[];
  tokens: RegistryToken[];
}

export interface AssetDisplay {
  asset: string;
  namespace: "eip155" | "solana" | null;
  chain: string | null;
  chainLabel: string;
  symbol: string;
  decimals: number | null;
  native: boolean;
  token: string | null;
}

const CHAIN_NAMES: Record<string, string> = {
  "eip155:1": "Ethereum",
  "eip155:56": "BNB Chain",
  "eip155:8453": "Base",
  "eip155:42161": "Arbitrum",
  "eip155:10": "Optimism",
  "eip155:137": "Polygon",
  "eip155:43114": "Avalanche",
};

const REF_NAMES: Record<string, string> = {
  "1": "Ethereum",
  "56": "BNB Chain",
  "8453": "Base",
  "42161": "Arbitrum",
  "10": "Optimism",
  "137": "Polygon",
  "43114": "Avalanche",
};

export function chainDisplayName(chain: string, chains: Chain[]): string {
  const row = chains.find((c) => `${c.namespace}:${c.reference}` === chain);
  if (row) return row.isTestnet ? `${row.name} (testnet)` : row.name;
  if (CHAIN_NAMES[chain]) return CHAIN_NAMES[chain];
  const parsed = /^(eip155|solana):(.+)$/.exec(chain);
  if (!parsed) return chain;
  if (parsed[1] === "solana") return parsed[2] === "mainnet-beta" ? "Solana" : `Solana (${parsed[2]})`;
  return REF_NAMES[parsed[2]] ?? `Chain ${parsed[2]}`;
}

function tokenMatches(row: RegistryToken, asset: ParsedAgentAsset): boolean {
  if (row.chainNamespace !== asset.namespace || row.chainReference !== asset.reference) return false;
  if (!asset.token) return false;
  const rowMint = row.mint.toLowerCase();
  const wanted = asset.token.toLowerCase();
  if (rowMint === wanted) return true;
  if (asset.namespace === "eip155") {
    const rowContract = rowMint.includes(":") ? rowMint.slice(rowMint.lastIndexOf(":") + 1) : rowMint;
    return rowContract === wanted;
  }
  return rowMint.endsWith(`:${wanted}`);
}

function assetLabelFallback(part: string): string {
  if (/^0x[0-9a-fA-F]{40}$/.test(part)) return `${part.slice(0, 6)}…${part.slice(-4)}`;
  if (part.length > 14) return `${part.slice(0, 6)}…${part.slice(-4)}`;
  return part;
}

/**
 * Resolve display metadata for a canonical asset id from the chain + token
 * registries. Decimals come only from registry rows — an unknown token shows
 * raw base units instead of a guessed scale.
 */
export function describeAsset(asset: string, meta: AssetMetadata): AssetDisplay {
  const parsed = parseAgentAsset(asset);
  if (!parsed) {
    return {
      asset,
      namespace: null,
      chain: null,
      chainLabel: "Unknown network",
      symbol: asset || "asset",
      decimals: null,
      native: false,
      token: null,
    };
  }
  const chainRow = meta.chains.find((c) => `${c.namespace}:${c.reference}` === parsed.chain);
  const chainLabel = chainDisplayName(parsed.chain, meta.chains);
  if (parsed.native) {
    const part = asset.slice(asset.indexOf("/") + 1);
    const knownSymbol = part.startsWith("slip44:") ? null : part.toUpperCase();
    return {
      asset,
      namespace: parsed.namespace,
      chain: parsed.chain,
      chainLabel,
      symbol: chainRow?.nativeSymbol ?? knownSymbol ?? "native",
      decimals: chainRow?.decimals ?? null,
      native: true,
      token: null,
    };
  }
  const tokenRow = meta.tokens.find((t) => tokenMatches(t, parsed));
  const part = asset.slice(asset.indexOf("/") + 1);
  const basePart = part.includes(":") ? part.slice(part.indexOf(":") + 1) : part;
  return {
    asset,
    namespace: parsed.namespace,
    chain: parsed.chain,
    chainLabel,
    symbol: tokenRow?.symbol ?? assetLabelFallback(basePart),
    decimals: tokenRow?.decimals ?? null,
    native: false,
    token: parsed.token,
  };
}

/** Integer base units → display string; unknown decimals stay explicit base units. */
export function formatAssetAmount(baseUnits: string, desc: AssetDisplay): string {
  if (typeof baseUnits !== "string" || !/^\d+$/.test(baseUnits)) return "—";
  if (desc.decimals === null) return `${baseUnits} base units (${desc.symbol})`;
  try {
    return formatFeeAmount(baseUnits, desc.decimals, desc.symbol);
  } catch {
    return `${baseUnits} base units (${desc.symbol})`;
  }
}

// ---- Status + copy tables ------------------------------------------------

const STATUS_LABELS: Record<AgentPaymentStatus, string> = {
  preparing: "Preparing",
  pending_approval: "Awaiting your review",
  approved: "Approved — awaiting signature",
  rejected: "Rejected",
  expired: "Expired",
  cancelled: "Cancelled",
  submitting: "Submitting",
  submitted: "Submitted",
  settling: "Settling",
  completed: "Completed",
  refunded: "Refunded",
  reconciliation_required: "Reconciliation required",
  failed: "Failed",
};

export type StatusTone = "pending" | "active" | "done" | "danger" | "muted";

const STATUS_TONES: Record<AgentPaymentStatus, StatusTone> = {
  preparing: "active",
  pending_approval: "pending",
  approved: "active",
  rejected: "muted",
  expired: "muted",
  cancelled: "muted",
  submitting: "active",
  submitted: "active",
  settling: "active",
  completed: "done",
  refunded: "muted",
  reconciliation_required: "danger",
  failed: "danger",
};

export function statusLabel(status: AgentPaymentStatus): string {
  return STATUS_LABELS[status] ?? status;
}

export function statusTone(status: AgentPaymentStatus): StatusTone {
  return STATUS_TONES[status] ?? "muted";
}

const PRIVACY_COPY: Record<AgentPaymentPrivacyMode, { label: string; detail: string }> = {
  public: {
    label: "Public",
    detail:
      "This payment uses a public route. The funding transfer to the provider deposit address and the payout to the recipient are visible on-chain and may be linked by address, amount and timing.",
  },
  basic: {
    label: "Confidential (basic)",
    detail:
      "Confidential execution is requested at the basic mode. Public origin and destination transfers remain visible on-chain and may be linkable by address, amount and timing. This is not payer/payee anonymity, and provider infrastructure can access transaction data.",
  },
  advanced: {
    label: "Confidential (advanced)",
    detail:
      "Confidential execution is requested at the advanced mode. Public origin and destination transfers remain visible on-chain and may be linkable by address, amount and timing. Confidential execution is not payer/payee anonymity; provider validators and infrastructure can access transaction data.",
  },
};

export function privacyModeInfo(mode: AgentPaymentPrivacyMode): { label: string; detail: string } {
  return PRIVACY_COPY[mode] ?? PRIVACY_COPY.public;
}

/** Human-readable provider name for review/receipt UI. */
export function agentProviderLabel(provider: string): string {
  const raw = (provider ?? "").trim();
  const key = raw.toLowerCase();
  if (key === "near_intents") return "NEAR Intents";
  if (key === "mock") return "Mock (simulated)";
  return raw || "Unknown provider";
}

// Mirrors the API's stored-disclosure bounds; anything outside them falls back
// to the conservative mode copy instead of rendering untrusted text.
const DISCLOSURE_ITEMS_MAX = 8;
const DISCLOSURE_ITEM_MAX = 240;
const DISCLOSURE_NOTES_MAX = 400;
const DISCLOSURE_CONTROL_RE = /[\u0000-\u001f\u007f]/g;
const DISCLOSURE_TAG_RE = /<\/?[A-Za-z][^>]*>/g;
const DISCLOSURE_BASIS_LABELS: Record<string, string> = {
  documented: "Provider documentation",
  validated: "Validated",
};

function cleanDisclosureText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(DISCLOSURE_TAG_RE, "").replace(DISCLOSURE_CONTROL_RE, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length === 0 || cleaned.length > max) return null;
  return cleaned;
}

function cleanDisclosureList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > DISCLOSURE_ITEMS_MAX) return null;
  const out: string[] = [];
  for (const item of value) {
    const clean = cleanDisclosureText(item, DISCLOSURE_ITEM_MAX);
    if (clean === null) return null;
    out.push(clean);
  }
  return out;
}

function sanitizeDisclosure(value: unknown): AgentPaymentPrivacyDisclosure | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const basisLabel = typeof row.basis === "string" ? DISCLOSURE_BASIS_LABELS[row.basis] : undefined;
  if (!basisLabel) return null;
  const hides = cleanDisclosureList(row.hides);
  const leaks = cleanDisclosureList(row.leaks);
  const trust = cleanDisclosureList(row.trust);
  if (!hides || !leaks || !trust) return null;
  let notes: string | undefined;
  if (row.notes !== undefined) {
    const clean = cleanDisclosureText(row.notes, DISCLOSURE_NOTES_MAX);
    if (clean === null) return null;
    notes = clean;
  }
  return {
    hides,
    leaks,
    trust,
    ...(notes !== undefined ? { notes } : {}),
    basis: row.basis as AgentPaymentPrivacyDisclosure["basis"],
  };
}

export interface PrivacyDisclosureView {
  modeLabel: string;
  hides: string[];
  leaks: string[];
  trust: string[];
  notes: string | null;
  basisLabel: string | null;
  /** True when no valid stored disclosure exists and `detail` is the mode fallback copy. */
  legacy: boolean;
  detail: string | null;
}

/** Resolve the provider disclosure frozen with the quote/receipt, else mode copy. */
export function privacyDisclosureView(
  disclosure: AgentPaymentPrivacyDisclosure | null | undefined,
  mode: AgentPaymentPrivacyMode,
): PrivacyDisclosureView {
  const info = privacyModeInfo(mode);
  const clean = sanitizeDisclosure(disclosure);
  if (!clean) {
    return {
      modeLabel: info.label,
      hides: [],
      leaks: [],
      trust: [],
      notes: null,
      basisLabel: null,
      legacy: true,
      detail: info.detail,
    };
  }
  return {
    modeLabel: info.label,
    hides: clean.hides,
    leaks: clean.leaks,
    trust: clean.trust,
    notes: clean.notes ?? null,
    basisLabel: DISCLOSURE_BASIS_LABELS[clean.basis],
    legacy: false,
    detail: null,
  };
}

// ---- Read-only preflight display (PRD §5.6) ------------------------------

const PREFLIGHT_CHECKS_MAX = 32;
const PREFLIGHT_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const PREFLIGHT_LABEL_MAX = 160;
const PREFLIGHT_DETAIL_MAX = 400;

const PREFLIGHT_STATUS_VIEW: Record<AgentPaymentPreflightCheckStatus, { label: string; tone: StatusTone }> = {
  pass: { label: "Passed", tone: "done" },
  warn: { label: "Warning", tone: "pending" },
  fail: { label: "Failed", tone: "danger" },
  skipped: { label: "Skipped", tone: "muted" },
};

export function preflightStatusView(status: unknown): { label: string; tone: StatusTone } {
  return PREFLIGHT_STATUS_VIEW[status as AgentPaymentPreflightCheckStatus] ?? { label: "Unknown", tone: "pending" };
}

export interface PreflightCheckView {
  id: string;
  label: string;
  status: AgentPaymentPreflightCheckStatus;
  statusLabel: string;
  tone: StatusTone;
  detail: string | null;
}

export interface PreflightView {
  ok: boolean;
  checks: PreflightCheckView[];
}

/** Bounded plain-text view of the API preflight response — never renders raw provider text. */
export function preflightView(response: AgentPaymentPreflightResponse | null | undefined): PreflightView {
  const rawChecks = Array.isArray(response?.checks) ? response.checks : [];
  const checks: PreflightCheckView[] = [];
  const usedIds = new Set<string>();
  for (let i = 0; i < rawChecks.length && checks.length < PREFLIGHT_CHECKS_MAX; i++) {
    const raw = rawChecks[i] as Partial<AgentPaymentPreflightCheck> | null | undefined;
    if (!raw || typeof raw !== "object") continue;
    const label = cleanDisclosureText(raw.label, PREFLIGHT_LABEL_MAX) ?? "Preflight check";
    const known = typeof raw.status === "string" && Object.prototype.hasOwnProperty.call(PREFLIGHT_STATUS_VIEW, raw.status);
    const status: AgentPaymentPreflightCheckStatus = known ? (raw.status as AgentPaymentPreflightCheckStatus) : "warn";
    const view = known ? PREFLIGHT_STATUS_VIEW[status] : { label: "Unknown", tone: "pending" as StatusTone };
    let id = typeof raw.id === "string" && PREFLIGHT_ID_RE.test(raw.id) ? raw.id : `check_${i}`;
    if (usedIds.has(id)) id = `${id}_${i}`;
    usedIds.add(id);
    const detail =
      raw.detail === undefined || raw.detail === null ? null : cleanDisclosureText(raw.detail, PREFLIGHT_DETAIL_MAX);
    checks.push({ id, label, status, statusLabel: view.label, tone: view.tone, detail });
  }
  return { ok: response?.ok === true, checks };
}

export function isPreflightUnavailable(failure: AgentPaymentFailure): boolean {
  return failure.code === "feature_disabled" && failure.reason === "preflight_disabled";
}

/** Preflight error copy: distinguishes the server preflight flag from the payment kill switch. */
export function preflightErrorMessage(failure: AgentPaymentFailure): string {
  if (isPreflightUnavailable(failure)) return "Preflight isn't available on this server right now.";
  if (failure.code === "conflict") {
    if (failure.reason === "expired") {
      return "This payment request expired — preflight can't run. Nothing was signed or sent.";
    }
    if (failure.reason === "already_dispatched") {
      return "Preflight only runs before dispatch — this payment was already submitted.";
    }
    if (failure.reason === "quote_unavailable") {
      return "The frozen quote isn't available, so preflight can't run.";
    }
    return "Preflight only runs while this payment awaits review — nothing was signed or sent.";
  }
  return agentPaymentErrorMessage(failure);
}

export function purposeSummary(purpose: string, max = 120): string {
  const clean = (purpose ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

export function inboxOrder(items: AgentPaymentSummary[]): AgentPaymentSummary[] {
  const rank = (s: AgentPaymentStatus) => (s === "pending_approval" ? 0 : 1);
  return [...items].sort((a, b) => {
    const r = rank(a.status) - rank(b.status);
    if (r !== 0) return r;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

// ---- Expiry + action rules ------------------------------------------------

function parseIso(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function isAgentPaymentExpired(
  view: {
    status: AgentPaymentStatus;
    expiresAt: string;
    quoteExpiresAt?: string;
    fundingPlan?: AgentPaymentFundingPlan | null;
  },
  nowMs: number,
): boolean {
  if (view.status !== "pending_approval" && view.status !== "approved" && view.status !== "preparing") return false;
  const times = [parseIso(view.expiresAt), parseIso(view.quoteExpiresAt), parseIso(view.fundingPlan?.expiresAt)].filter(
    (t): t is number => t !== null,
  );
  return times.some((t) => t <= nowMs);
}

export function canApprove(view: AgentPaymentView, nowMs: number): boolean {
  return (
    view.status === "pending_approval" &&
    typeof view.approvalDigest === "string" &&
    view.approvalDigest.length > 0 &&
    !isAgentPaymentExpired(view, nowMs)
  );
}

export function canReject(view: AgentPaymentView, nowMs: number): boolean {
  return (
    (view.status === "pending_approval" || view.status === "approved") &&
    !view.dispatchClaimId &&
    !isAgentPaymentExpired(view, nowMs)
  );
}

/** Pre-dispatch claim request: only while approved, unclaimed and unexpired. */
export function buildDispatchRequest(
  view: AgentPaymentView,
  nowMs: number,
): ClaimAgentPaymentDispatchRequest | null {
  if (view.status !== "approved" || view.dispatchClaimId) return null;
  if (!view.approvalDigest || !/^[0-9a-f]{64}$/.test(view.approvalDigest)) return null;
  if (isAgentPaymentExpired(view, nowMs)) return null;
  return { expectedVersion: view.version, expectedDigest: view.approvalDigest };
}

export function isTrackingStatus(status: AgentPaymentStatus): boolean {
  return (
    status === "submitting" ||
    status === "submitted" ||
    status === "settling" ||
    status === "reconciliation_required"
  );
}

export function shouldFetchReceipt(status: AgentPaymentStatus): boolean {
  return status === "completed" || status === "refunded";
}

const CLAIM_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

const ADMIT_OPERATION_RE = /^[A-Za-z0-9._:/+=-]{8,512}$/;

/**
 * N3: external-wallet pre-signer admission request (sent after
 * /dispatch/check and immediately BEFORE the wallet signer is invoked).
 */
export function buildDispatchAdmissionRequest(
  view: AgentPaymentView,
  prepared: PreparedSigning,
): AdmitAgentPaymentDispatchRequest | null {
  if (view.status !== "submitting" || !view.dispatchClaimId) return null;
  const expiry = view.fundingPlan?.expiresAt ?? view.expiresAt;
  let operation: string;
  if (prepared.ok && prepared.mode === "external_evm") {
    operation = [
      "evm",
      prepared.reference,
      prepared.from.toLowerCase(),
      prepared.to.toLowerCase(),
      prepared.amount,
      prepared.contract ? prepared.contract.toLowerCase() : "native",
      expiry,
    ].join(":");
  } else if (prepared.ok && prepared.mode === "external_solana") {
    operation = [
      "solana",
      prepared.from,
      prepared.to,
      prepared.amount,
      prepared.mint ?? "SOL",
      expiry,
    ].join(":");
  } else {
    return null;
  }
  if (!ADMIT_OPERATION_RE.test(operation)) return null;
  return { claimId: view.dispatchClaimId, expectedVersion: view.version, operation };
}

/** Claim-bound live dispatch check request (called immediately before any signer). */
export function buildDispatchCheckRequest(claimId: string | null | undefined): CheckAgentPaymentDispatchRequest | null {
  if (!claimId || !CLAIM_ID_RE.test(claimId)) return null;
  return { claimId };
}

/**
 * Abandon request for a proven pre-signature rejection. Only a claimed,
 * unbroadcast attempt qualifies; a returned hash is never abandoned.
 */
export function buildAbandonDispatchRequest(view: AgentPaymentView): AbandonAgentPaymentDispatchRequest | null {
  if (view.status !== "submitting" || !view.dispatchClaimId) return null;
  if (view.chainTxHash || view.signedOperationRef) return null;
  return { claimId: view.dispatchClaimId, expectedVersion: view.version, reason: "signer_rejected" };
}

const PRE_SIGN_REJECTION_RE =
  /user rejected|user denied|user cancelled|user canceled|rejected the request|cancelled in your wallet|canceled in your wallet|declined by (?:the )?(?:user|wallet)|approval denied|refused the (?:connection|transfer)/i;

/**
 * True ONLY when a signer prompt was definitively rejected before producing a
 * signature/transaction (e.g. EIP-1193 4001, WebAuthn NotAllowedError, user
 * cancelled the fee review). Timeouts, network errors and unknown send
 * outcomes return false and must stay `submitting` for reconciliation.
 */
export function isDefinitivePreSignRejection(error: unknown): boolean {
  if (error instanceof FeeApprovalDeniedError) return true;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 4001 || code === "dispatch_check_refused") return true;
  if (error instanceof Error && error.name === "NotAllowedError") return true;
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (/timed? ?out|still pending|unknown|unclear|timeout/i.test(msg)) return false;
  // Deterministic local refusals before any signature request.
  if (/deadline is too close to sign safely|payment deadline is required|agent payment deadline is invalid/i.test(msg)) {
    return true;
  }
  return PRE_SIGN_REJECTION_RE.test(msg);
}

export function buildApproveRequest(
  view: AgentPaymentView,
  nowMs: number,
): { expectedVersion: number; expectedDigest: string } | null {
  if (!canApprove(view, nowMs)) return null;
  return { expectedVersion: view.version, expectedDigest: view.approvalDigest as string };
}

export function buildRejectRequest(view: AgentPaymentView, nowMs: number): { expectedVersion: number } | null {
  if (!canReject(view, nowMs)) return null;
  return { expectedVersion: view.version };
}

/** Resume plan for an approved payment that already has a bound funding plan. */
export function signingPlanFor(view: AgentPaymentView, nowMs: number): AgentPaymentSigningPlan | null {
  if (view.status !== "approved" || !view.fundingPlan || !view.approvalDigest) return null;
  const plan: AgentPaymentSigningPlan = { ...view.fundingPlan, version: view.version };
  return validateSigningPlan(view, plan, nowMs).ok ? plan : null;
}

export interface PlanValidation {
  ok: boolean;
  reason?: string;
}

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function sameAddress(chain: string, a: string, b: string): boolean {
  return chain.startsWith("eip155:") ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Prove the returned signing plan is exactly the reviewed payment terms
 * (digest, source, amounts, payee, provider deposit address, fee bounds,
 * privacy mode and deadlines) before any signature starts.
 */
export function validateSigningPlan(
  view: AgentPaymentView,
  plan: AgentPaymentFundingPlan & { version?: number },
  nowMs: number,
): PlanValidation {
  if (plan.intentId !== view.id) return { ok: false, reason: "intent_mismatch" };
  if (typeof plan.version === "number" && plan.version !== view.version) return { ok: false, reason: "version_mismatch" };
  if (!view.approvalDigest || plan.digest !== view.approvalDigest) return { ok: false, reason: "digest_mismatch" };
  if (view.status !== "approved") return { ok: false, reason: "not_approved" };
  // Simulated providers can never authorize real funds (no wallet-side override).
  if (plan.simulated !== false || view.quote.simulated !== false) {
    return { ok: false, reason: "simulated_provider" };
  }
  if (view.dispatchClaimId) return { ok: false, reason: "already_dispatched" };
  const q = view.quote;
  if (plan.sourceChain !== view.source.chain || plan.sourceChain !== q.sourceChain) return { ok: false, reason: "source_chain" };
  if (plan.sourceAsset !== view.source.asset || plan.sourceAsset !== q.sourceAsset) return { ok: false, reason: "source_asset" };
  if (plan.sourceAmount !== q.sourceAmount || plan.sourceAmount !== view.amounts.sourceAmount) {
    return { ok: false, reason: "source_amount" };
  }
  if (plan.destinationChain !== view.destination.chain || plan.destinationChain !== q.destinationChain) {
    return { ok: false, reason: "destination_chain" };
  }
  if (plan.destinationAsset !== view.destination.asset || plan.destinationAsset !== q.destinationAsset) {
    return { ok: false, reason: "destination_asset" };
  }
  if (plan.destinationAmount !== q.destinationAmount) return { ok: false, reason: "destination_amount" };
  if (plan.destinationMinAmount !== q.destinationMinAmount) return { ok: false, reason: "destination_min_amount" };
  if (plan.feeAsset !== q.feeAsset) return { ok: false, reason: "fee_asset" };
  if (plan.feeAmount !== q.feeAmount) return { ok: false, reason: "fee_amount" };
  if (plan.maxFeeAmount !== q.maxFeeAmount) return { ok: false, reason: "max_fee_amount" };
  try {
    if (BigInt(plan.feeAmount) > BigInt(plan.maxFeeAmount)) return { ok: false, reason: "fee_exceeds_max" };
  } catch {
    return { ok: false, reason: "fee_amount" };
  }
  if (!sameAddress(plan.destinationChain, plan.recipient, view.destination.recipient)) {
    return { ok: false, reason: "recipient" };
  }
  if (!plan.depositAddress || plan.depositAddress === plan.recipient) {
    return { ok: false, reason: "deposit_address" };
  }
  if (view.depositAddress && plan.depositAddress !== view.depositAddress) {
    return { ok: false, reason: "deposit_address" };
  }
  if (q.depositAddress && plan.depositAddress !== q.depositAddress) return { ok: false, reason: "deposit_address" };
  const chain = plan.sourceChain;
  if (chain.startsWith("eip155:") && !EVM_ADDRESS_RE.test(plan.depositAddress)) {
    return { ok: false, reason: "deposit_address_format" };
  }
  if (chain.startsWith("solana:") && !SOLANA_ADDRESS_RE.test(plan.depositAddress)) {
    return { ok: false, reason: "deposit_address_format" };
  }
  if (plan.refundAddress !== view.refundAddress && view.refundAddress) return { ok: false, reason: "refund_address" };
  if (q.refundAddress && plan.refundAddress !== q.refundAddress) return { ok: false, reason: "refund_address" };
  if (plan.privacyMode !== view.privacyMode || plan.privacyMode !== q.privacyMode) {
    return { ok: false, reason: "privacy_mode" };
  }
  const expires = parseIso(plan.expiresAt);
  if (expires === null || expires <= nowMs) return { ok: false, reason: "expired" };
  const viewExpiry = parseIso(view.expiresAt);
  if (viewExpiry !== null && viewExpiry <= nowMs) return { ok: false, reason: "expired" };
  if (viewExpiry !== null && expires > viewExpiry + 1000) return { ok: false, reason: "expiry_bound" };
  return { ok: true };
}

// ---- Source classification + signing preparation --------------------------

export type SourceKind = "smart_solana" | "smart_evm" | "external_evm" | "external_solana" | "unknown";

export interface SourceInfo {
  kind: SourceKind;
  label: string;
  address: string;
  namespace: "solana" | "evm" | null;
  chainReference: string | null;
  providerCode: string | null;
}

function splitChain(chain: string): { namespace: "solana" | "evm"; reference: string } | null {
  const m = /^(eip155|solana):(.+)$/.exec(chain ?? "");
  if (!m) return null;
  return { namespace: m[1] === "solana" ? "solana" : "evm", reference: m[2] };
}

export function classifySource(
  source: { ref: string; chain: string; address: string },
  accounts: ChainAccount[] | null,
  wallets: LinkedWallet[] | null,
): SourceInfo {
  const chain = splitChain(source.chain);
  const rows = accounts ?? [];
  const chainMatches = (a: ChainAccount) =>
    a.chainNamespace === (chain?.namespace === "solana" ? "solana" : "eip155") &&
    a.chainReference === chain?.reference &&
    sameAddress(source.chain, a.address, source.address);
  const exact = rows.find((a) => a.id === source.ref);
  const smart = exact
    ? exact.accountType === "smart_account"
      ? exact
      : undefined
    : rows.find((a) => a.accountType === "smart_account" && chainMatches(a));
  if (smart) {
    const ns = smart.chainNamespace === "solana" ? "solana" : "evm";
    return {
      kind: ns === "solana" ? "smart_solana" : "smart_evm",
      label: "PeridotID smart account",
      address: smart.address,
      namespace: ns,
      chainReference: smart.chainReference,
      providerCode: null,
    };
  }
  const wallet = (wallets ?? []).find(
    (w) => w.namespace === chain?.namespace && sameAddress(source.chain, w.address, source.address),
  );
  const linked = exact?.accountType === "linked_address" ? exact : wallet ? undefined : rows.find((a) => a.accountType === "linked_address" && chainMatches(a));
  if (exact?.accountType === "linked_address" || wallet || linked) {
    const namespace = (wallet?.namespace ?? chain?.namespace ?? "evm") as "solana" | "evm";
    const providerCode = wallet?.providerCode ?? null;
    return {
      kind: namespace === "solana" ? "external_solana" : "external_evm",
      label: walletBrandLabel(providerCode, namespace, wallet?.providerName),
      address: wallet?.address ?? linked?.address ?? source.address,
      namespace,
      chainReference: chain?.reference ?? null,
      providerCode,
    };
  }
  return {
    kind: "unknown",
    label: "Unknown source wallet",
    address: source.address,
    namespace: null,
    chainReference: null,
    providerCode: null,
  };
}

export interface SigningCapabilityOptions {
  hasEvmProvider: boolean;
  hasSolanaProvider: boolean;
}

export type SigningSupport =
  | { ok: true; mode: "smart_solana" | "smart_evm" | "external_evm" | "external_solana"; source: SourceInfo; asset: ParsedAgentAsset }
  | {
      ok: false;
      code:
        | "unsupported_native_evm"
        | "unsupported_smart_token"
        | "missing_signer"
        | "unsupported_chain"
        | "invalid_asset"
        | "simulated_provider";
      message: string;
    };

/** Can this wallet sign the funding transfer for the payment's source at all? */
export function signingSupport(
  view: AgentPaymentView,
  accounts: ChainAccount[] | null,
  wallets: LinkedWallet[] | null,
  opts: SigningCapabilityOptions,
): SigningSupport {
  if (view.quote?.simulated !== false) {
    return {
      ok: false,
      code: "simulated_provider",
      message: "This payment uses a simulated provider and can't fund real transfers. Nothing was signed or sent.",
    };
  }
  const asset = parseAgentAsset(view.source.asset);
  const source = classifySource(view.source, accounts, wallets);
  if (!asset) return { ok: false, code: "invalid_asset", message: "This payment uses an asset id this wallet doesn't recognize." };
  if (source.kind === "smart_solana") {
    if (asset.namespace !== "solana" || asset.chain !== view.source.chain) {
      return { ok: false, code: "unsupported_chain", message: "The payment source chain doesn't match the PeridotID smart account." };
    }
    if (!asset.native && !SOLANA_ADDRESS_RE.test(asset.token ?? "")) {
      return {
        ok: false,
        code: "invalid_asset",
        message: "The token mint for this payment is invalid — nothing can be signed.",
      };
    }
    return { ok: true, mode: "smart_solana", source, asset };
  }
  if (source.kind === "smart_evm") {
    if (asset.namespace !== "eip155" || asset.chain !== view.source.chain) {
      return { ok: false, code: "unsupported_chain", message: "The payment source chain doesn't match the PeridotID smart account." };
    }
    if (!asset.native && !EVM_ADDRESS_RE.test(asset.token ?? "")) {
      return {
        ok: false,
        code: "invalid_asset",
        message: "The token contract for this payment is invalid — nothing can be signed.",
      };
    }
    return { ok: true, mode: "smart_evm", source, asset };
  }
  if (source.kind === "external_evm") {
    if (asset.namespace !== "eip155") {
      return { ok: false, code: "unsupported_chain", message: "The payment source chain doesn't match the linked EVM wallet." };
    }
    if (!opts.hasEvmProvider) {
      return {
        ok: false,
        code: "missing_signer",
        message: `${source.label} isn't available in this browser. Open this page with ${source.label} installed, then try again.`,
      };
    }
    if (!asset.native && !EVM_ADDRESS_RE.test(asset.token ?? "")) {
      return { ok: false, code: "invalid_asset", message: "The token contract for this payment is invalid — nothing can be signed." };
    }
    return { ok: true, mode: "external_evm", source, asset };
  }
  if (source.kind === "external_solana") {
    if (asset.namespace !== "solana") {
      return { ok: false, code: "unsupported_chain", message: "The payment source chain doesn't match the linked Solana wallet." };
    }
    if (!opts.hasSolanaProvider) {
      return {
        ok: false,
        code: "missing_signer",
        message: `${source.label} isn't available in this browser. Open this page with ${source.label} installed, then try again.`,
      };
    }
    if (!asset.native && !SOLANA_ADDRESS_RE.test(asset.token ?? "")) {
      return { ok: false, code: "invalid_asset", message: "The token mint for this payment is invalid — nothing can be signed." };
    }
    return { ok: true, mode: "external_solana", source, asset };
  }
  return {
    ok: false,
    code: "missing_signer",
    message: "This payment's source wallet isn't available on the signed-in PeridotID account. Switch to the owning account or reject this request.",
  };
}

export type PreparedSigning =
  | { ok: true; mode: "smart_solana"; withdrawAsset: string; from: string; to: string; amount: string }
  | {
      ok: true;
      mode: "smart_evm";
      chainReference: string;
      from: string;
      to: string;
      value: string;
      data: string;
      contract?: string;
    }
  | {
      ok: true;
      mode: "external_evm";
      reference: string;
      from: string;
      to: string;
      amount: string;
      contract?: string;
      providerCode: string | null;
    }
  | {
      ok: true;
      mode: "external_solana";
      from: string;
      to: string;
      amount: string;
      mint?: string;
      chain: string;
    }
  | { ok: false; code: string; message: string };

/** Validate the bound plan AND everything the wallet is about to sign. */
export function prepareSigning(
  view: AgentPaymentView,
  plan: AgentPaymentSigningPlan,
  accounts: ChainAccount[] | null,
  wallets: LinkedWallet[] | null,
  opts: SigningCapabilityOptions & { nowMs: number },
): PreparedSigning {
  const check = validateSigningPlan(view, plan, opts.nowMs);
  if (!check.ok) {
    return {
      ok: false,
      code: "invalid_plan",
      message: "The signing plan didn't match the reviewed payment terms — nothing was signed. Refresh and review again.",
    };
  }
  const support = signingSupport(view, accounts, wallets, opts);
  if (!support.ok) return { ok: false, code: support.code, message: support.message };
  const chain = support.asset.chain;
  const deposit = plan.depositAddress;
  if (support.mode === "smart_solana") {
    return {
      ok: true,
      mode: "smart_solana",
      withdrawAsset: support.asset.native ? "SOL" : (support.asset.token as string),
      from: support.source.address,
      to: deposit,
      amount: plan.sourceAmount,
    };
  }
  if (support.mode === "smart_evm") {
    if (support.asset.native) {
      return {
        ok: true,
        mode: "smart_evm",
        chainReference: support.asset.reference,
        from: support.source.address,
        to: deposit,
        value: plan.sourceAmount,
        data: "0x",
      };
    }
    let data: string;
    try {
      data = buildErc20TransferData(deposit, plan.sourceAmount);
    } catch {
      return { ok: false, code: "invalid_plan", message: "The payment amount or deposit address is invalid — nothing was signed." };
    }
    return {
      ok: true,
      mode: "smart_evm",
      chainReference: support.asset.reference,
      from: support.source.address,
      to: support.asset.token as string,
      value: "0",
      data,
      contract: support.asset.token as string,
    };
  }
  if (support.mode === "external_evm") {
    return {
      ok: true,
      mode: "external_evm",
      reference: support.asset.reference,
      from: support.source.address,
      to: deposit,
      amount: plan.sourceAmount,
      ...(support.asset.native ? {} : { contract: support.asset.token as string }),
      providerCode: support.source.providerCode,
    };
  }
  return {
    ok: true,
    mode: "external_solana",
    from: support.source.address,
    to: deposit,
    amount: plan.sourceAmount,
    ...(support.asset.native ? {} : { mint: support.asset.token as string }),
    chain,
  };
}

// ---- Signing outcome + submission -----------------------------------------

export type SignatureResult =
  | { outcome: "signed"; chain: "evm" | "solana"; chainReference?: string; txHash: string }
  | { outcome: "cancelled"; message: string }
  | { outcome: "rejected"; message: string }
  | { outcome: "failed"; message: string };

/** Turn a thrown signing error into a terminal outcome (never a submission). */
export function signatureResultFromError(error: unknown): Exclude<SignatureResult, { outcome: "signed" }> {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  const code = (error as { code?: unknown } | null)?.code;
  if (error instanceof FeeApprovalDeniedError || /fee approval denied|approval denied/i.test(msg)) {
    return { outcome: "cancelled", message: "Signature cancelled — nothing was signed and no payment was submitted." };
  }
  if (code === "deposit_target_unresolved" || /no verified token account for this mint|token account for a different mint/i.test(msg)) {
    return {
      outcome: "failed",
      message: "This token deposit address can't be verified for this mint — nothing was signed or sent.",
    };
  }
  if (code === 4001 || /user denied|user rejected|declined|rejected the request|cancelled in your wallet/i.test(msg)) {
    return { outcome: "rejected", message: "Request cancelled in your wallet — nothing was signed and no payment was submitted." };
  }
  const failure = classifyFeeFailure(error);
  if (failure.code !== "UNKNOWN") {
    return { outcome: "failed", message: `${failure.title}: ${failure.body}` };
  }
  return { outcome: "failed", message: msg || "Signing failed." };
}

const SIGNED_REF_RE = /^[A-Za-z0-9._:/+-]{8,256}$/;
const CHAIN_TX_HASH_RE = /^[A-Za-z0-9:_-]{8,128}$/;

export function buildSubmissionRequest(
  view: AgentPaymentView,
  signed: { chain: "evm" | "solana"; chainReference?: string; txHash: string },
): SubmitAgentPaymentRequest | null {
  const txHash = (signed.txHash ?? "").trim();
  let signedOperationRef: string;
  if (signed.chain === "evm") {
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
    if (!signed.chainReference || !/^[A-Za-z0-9._-]{1,64}$/.test(signed.chainReference)) return null;
    signedOperationRef = `evm:${signed.chainReference}:${txHash}`;
  } else {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,128}$/.test(txHash)) return null;
    signedOperationRef = `solana:${txHash}`;
  }
  if (!SIGNED_REF_RE.test(signedOperationRef) || !CHAIN_TX_HASH_RE.test(txHash)) return null;
  return {
    expectedVersion: view.version,
    signedOperationRef,
    chainTxHash: txHash,
    ...(view.dispatchClaimId ? { claimId: view.dispatchClaimId } : {}),
  };
}

export type SubmissionDecision =
  | { kind: "submit"; request: SubmitAgentPaymentRequest }
  | { kind: "none"; reason: "cancelled" | "rejected" | "failed" | "invalid"; message: string };

/** Only a signed wallet result becomes a submission; cancel/reject never do. */
export function submissionFromSignature(view: AgentPaymentView, result: SignatureResult): SubmissionDecision {
  if (result.outcome !== "signed") return { kind: "none", reason: result.outcome, message: result.message };
  const request = buildSubmissionRequest(view, result);
  if (!request) {
    return {
      kind: "none",
      reason: "invalid",
      message: "The wallet returned an invalid transaction reference, so it wasn't attached to the payment. Check the payment status before trying again.",
    };
  }
  return { kind: "submit", request };
}

// ---- Receipt display -------------------------------------------------------

export interface ReceiptDisplay {
  title: string;
  outcome: "delivered" | "refunded";
  delivered: string;
  refunded: string;
  deliveredAmount: string | null;
  refundedAmount: string | null;
  txRefs: string[];
  corroboratedAt: string;
}

export function receiptDisplay(receipt: AgentPaymentReceipt, meta: AssetMetadata): ReceiptDisplay {
  const source = describeAsset(receipt.sourceAsset, meta);
  const dest = describeAsset(receipt.destinationAsset, meta);
  return {
    title: receipt.status === "completed" ? "Payment delivered" : "Payment refunded",
    outcome: receipt.status === "completed" ? "delivered" : "refunded",
    delivered: receipt.deliveredAmount ? formatAssetAmount(receipt.deliveredAmount, dest) : "—",
    refunded: receipt.refundedAmount ? formatAssetAmount(receipt.refundedAmount, source) : "—",
    deliveredAmount: receipt.deliveredAmount,
    refundedAmount: receipt.refundedAmount,
    txRefs: Array.isArray(receipt.txRefs) ? [...receipt.txRefs] : [],
    corroboratedAt: receipt.corroboratedAt,
  };
}

// ---- Error copy ------------------------------------------------------------

const CAPABILITY_COPY: Record<string, string> = {
  grant_unavailable: "This assistant's connection no longer allows this payment. Nothing was signed or sent.",
  grant_revoked: "This assistant's connection was disconnected. Nothing was signed or sent.",
  identity_inactive: "This PeridotID identity isn't active right now. Nothing was signed or sent.",
  source_inactive: "The payment source wallet isn't active. Nothing was signed or sent.",
  source_not_granted: "The payment source isn't selected for this assistant's connection. Nothing was signed or sent.",
  source_chain_inactive: "The payment source network is inactive. Nothing was signed or sent.",
  source_chain_mismatch: "The payment source chain doesn't match the selected wallet. Nothing was signed or sent.",
  source_chain_invalid: "The payment source chain is invalid. Nothing was signed or sent.",
  quote_expired: "The quote expired before it could be approved. Nothing was signed or sent.",
  funding_plan_mismatch: "The funding plan didn't match the reviewed quote. Nothing was signed or sent.",
  unsupported_chain: "This network isn't supported for this payment. Nothing was signed or sent.",
  unsupported_asset: "This asset isn't supported for this payment. Nothing was signed or sent.",
  unsupported_privacy: "This privacy mode isn't supported for this payment. Nothing was signed or sent.",
  amount_out_of_bounds: "This amount is outside the provider's limits. Nothing was signed or sent.",
  provider_unavailable: "The payment provider is temporarily unavailable. Try again later.",
  simulated_provider: "This payment uses a simulated provider and can't fund real transfers. Nothing was signed or sent.",
  source_unavailable: "The payment source wallet isn't active or no longer matches. Nothing was signed or sent.",
  already_dispatched: "This payment was already dispatched and is being tracked. Review its status before doing anything else.",
};

export function agentPaymentErrorMessage(failure: AgentPaymentFailure): string {
  switch (failure.code) {
    case "not_found":
      return "This payment request isn't available for this PeridotID account.";
    case "throttled":
      return "Too many requests right now — wait a moment, then try again.";
    case "feature_disabled":
      return "Payment requests are turned off on this server right now. Nothing was signed or sent.";
    case "validation":
      return "This payment request couldn't be processed. Refresh and try again.";
    case "network":
      return "Couldn't reach PeridotID. Check your connection, then try again.";
    case "conflict":
      if (failure.reason === "stale_version" || failure.reason === "digest_mismatch") {
        return "This payment changed since you opened it. The latest details are shown — review them again before approving.";
      }
      if (failure.reason === "expired") return "This payment request expired. Nothing was signed or sent.";
      if (failure.reason === "already_dispatched") return "This payment was already submitted. Showing its current status.";
      if (failure.reason === "dispatch_required" || failure.reason === "dispatch_claim_mismatch") {
        return "This payment wasn't reserved for signing — refresh and review it again. Nothing was signed or sent.";
      }
      if (failure.reason === "signer_rejected") return "Signing was cancelled before anything was signed.";
      if (failure.reason === "missing_funding_plan") return "This payment has no bound funding plan, so it can't be signed.";
      if (failure.reason === "simulated_provider") {
        return "This payment uses a simulated provider and can't fund real transfers. Nothing was signed or sent.";
      }
      if (failure.reason === "fresh_review_required" || failure.reason === "deadline_exceeds_payment") {
        return "This payment is too close to its expiry to sign safely. Ask the assistant for a fresh request.";
      }
      return "This payment is no longer awaiting your review. Showing its current status.";
    case "capability_error":
      return (
        CAPABILITY_COPY[failure.reason ?? ""] ??
        "This payment can't be completed with the current account or source. Nothing was signed or sent."
      );
    default:
      return "Something went wrong with this payment request. Try again.";
  }
}

/** Conflicts/expiry mean the local snapshot is stale — fetch the fresh review. */
export function shouldRefetchPayment(failure: AgentPaymentFailure): boolean {
  return failure.code === "conflict" || failure.code === "not_found" || failure.code === "capability_error";
}

/** Details view helpers for the review screen. */
export function reviewAssets(
  view: AgentPaymentDetailView | AgentPaymentView,
  meta: AssetMetadata,
): { source: AssetDisplay; destination: AssetDisplay; fee: AssetDisplay } {
  return {
    source: describeAsset(view.source.asset, meta),
    destination: describeAsset(view.destination.asset, meta),
    fee: describeAsset(view.quote.feeAsset, meta),
  };
}
