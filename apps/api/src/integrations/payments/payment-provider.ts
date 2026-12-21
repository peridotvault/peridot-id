// Crypto payment provider contract (PRD §3). Quotes never move funds; an
// adapter holds provider credentials, never the user's signing authority.
// Phase 1 ships only the local mock adapter — no live provider is wired.
import type { AgentPaymentAmountMode } from "@peridotvault/pid-types";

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
