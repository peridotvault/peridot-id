// Crypto payment provider contract (PRD §3). Quotes never move funds; an
// adapter holds provider credentials, never the user's signing authority.
// Phase 1 ships only the local mock adapter — no live provider is wired.
import type {
  AgentPaymentAmountMode,
  AgentPaymentPrivacyBasis,
  AgentPaymentPrivacyDisclosure,
  PaymentProviderPreview,
} from "@peridotvault/pid-types";

/** DI token for the active payment provider adapter. */
export const PAYMENT_PROVIDER = Symbol("PAYMENT_PROVIDER");

export type PaymentProviderState =
  | "unknown"
  | "pending"
  | "funded"
  | "settling"
  | "completed"
  | "refunded"
  | "failed"
  | "partial"
  | "late";

export interface PaymentProviderCapabilities {
  name: string;
  version: string;
  /** True when the adapter only simulates funding and must never authorize real value. */
  simulated: boolean;
  /**
   * Authoritative declaration that the adapter implements read-only
   * `dryQuote`. Kept separate from `simulated` (which means mock/simulated
   * funding): preflight is about read-only provider quoting, not funding.
   */
  supportsDryQuote: boolean;
  /** Supported CAIP-2 chains. */
  chains: string[];
  /** Supported canonical `<chain>/<asset>` identifiers. */
  assets: string[];
  /** Supported privacy modes: public | basic | advanced. */
  privacyModes: string[];
  /** Inclusive base-unit bounds for the requested amount. */
  minAmount: string;
  maxAmount: string;
  quoteTtlMs: number;
}

export interface PaymentQuoteRequest {
  sourceChain: string;
  sourceAsset: string;
  sourceAddress: string;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  /** Requested amount in base units. */
  amount: string;
  amountMode: AgentPaymentAmountMode;
  privacyMode: string;
  /** Server-bound owned refund destination (never caller-supplied). */
  refundAddress: string;
}

export interface PaymentProviderQuote {
  providerRef: string;
  quoteId: string;
  quoteVersion: string;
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
  privacyMode: string;
  expiresAt: Date;
  /** Provider-owned privacy disclosure for this quote; validated before return. */
  privacyDisclosure: AgentPaymentPrivacyDisclosure;
}

export interface PaymentFundingPlan {
  providerRef: string;
  quoteId: string;
  fundingKind: string;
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
  expiresAt: Date;
}

export interface PaymentStatusRequest {
  providerRef: string | null;
  quoteId: string | null;
  depositAddress: string | null;
  /** Deposit-side memo when the quote required one (1Click `depositMemo`). */
  depositMemo?: string | null;
  chainTxHash: string | null;
  sourceChain: string;
  sourceAsset: string;
  destinationChain: string;
  destinationAsset: string;
}

export interface PaymentProviderStatus {
  state: PaymentProviderState;
  /** True only when the adapter corroborated the state from provider evidence. */
  corroborated: boolean;
  providerRef?: string | null;
  chainTxHash?: string | null;
  deliveredAmount?: string | null;
  refundedAmount?: string | null;
  txRefs?: string[];
  reason?: string | null;
  observedAt: Date;
}

export interface PaymentProvider {
  readonly name: string;
  readonly version: string;
  /** Provider never signs/broadcasts real transfers (see `simulated` capabilities). */
  capabilities(): Promise<PaymentProviderCapabilities> | PaymentProviderCapabilities;
  /** Read-only price/route quote. Never moves funds. */
  quote(request: PaymentQuoteRequest): Promise<PaymentProviderQuote>;
  /**
   * Optional read-only preview quote for preflight. Must never allocate a
   * deposit address, persist state, or call deposit submit/status. Callers
   * gate on `capabilities().supportsDryQuote` (authoritative declaration).
   */
  dryQuote?(request: PaymentQuoteRequest): Promise<PaymentProviderPreview>;
  /** Build the funding payload bound to an approved quote. Never moves funds. */
  prepareFunding(quote: PaymentProviderQuote, recipient: string): Promise<PaymentFundingPlan>;
  /** Corroborated provider state for persisted references only. */
  getStatus(request: PaymentStatusRequest): Promise<PaymentProviderStatus>;
  /** Optional deposit notification hook (not wired to a route in Phase 1). */
  notifyDeposit?(request: PaymentStatusRequest): Promise<PaymentProviderStatus>;
}

/** Provider failure. `retryable` errors must not be treated as a definitive rejection. */
export class PaymentProviderError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "PaymentProviderError";
  }
}

// ---- privacy disclosure validation ---------------------------------------

const DISCLOSURE_ITEMS_MIN = 1;
const DISCLOSURE_ITEMS_MAX = 8;
const DISCLOSURE_ITEM_MAX = 240;
const DISCLOSURE_NOTES_MAX = 400;
const DISCLOSURE_KEYS = new Set(["hides", "leaks", "trust", "notes", "basis"]);
const DISCLOSURE_BASES: ReadonlySet<string> = new Set<AgentPaymentPrivacyBasis>(["documented", "validated"]);
// Control characters and HTML tags never belong in plain-text disclosure copy.
const DISCLOSURE_UNSAFE_RE = /[\u0000-\u001f\u007f]|<\/?[A-Za-z][^>]*>/;

function validDisclosureList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < DISCLOSURE_ITEMS_MIN || value.length > DISCLOSURE_ITEMS_MAX) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed.length > DISCLOSURE_ITEM_MAX) return null;
    if (DISCLOSURE_UNSAFE_RE.test(trimmed)) return null;
    out.push(trimmed);
  }
  return out;
}

/**
 * Validate and normalize a provider privacy disclosure. Returns null on any
 * invalid shape so callers fail closed (invalid_response / quote_rejected).
 */
export function validatePrivacyDisclosure(value: unknown): AgentPaymentPrivacyDisclosure | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!DISCLOSURE_KEYS.has(key)) return null;
  }
  if (typeof record.basis !== "string" || !DISCLOSURE_BASES.has(record.basis)) return null;
  const hides = validDisclosureList(record.hides);
  const leaks = validDisclosureList(record.leaks);
  const trust = validDisclosureList(record.trust);
  if (!hides || !leaks || !trust) return null;
  let notes: string | undefined;
  if (record.notes !== undefined) {
    if (typeof record.notes !== "string") return null;
    const trimmed = record.notes.trim();
    if (trimmed.length === 0 || trimmed.length > DISCLOSURE_NOTES_MAX) return null;
    if (DISCLOSURE_UNSAFE_RE.test(trimmed)) return null;
    notes = trimmed;
  }
  return {
    hides,
    leaks,
    trust,
    ...(notes !== undefined ? { notes } : {}),
    basis: record.basis as AgentPaymentPrivacyBasis,
  };
}
