// Local mock payment provider (Phase 1). Deterministic, in-memory, never moves
// funds: tests record corroborated provider outcomes by transaction hash or
// deposit address and the coordinator reconciles against them.
import { randomUUID, createHash } from "node:crypto";
import {
  PaymentProviderError,
  validatePrivacyDisclosure,
  type PaymentFundingPlan,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type PaymentProviderQuote,
  type PaymentProviderState,
  type PaymentProviderStatus,
  type PaymentQuoteRequest,
  type PaymentStatusRequest,
} from "./payment-provider";

import type { AgentPaymentPrivacyDisclosure, PaymentProviderPreview } from "@peridotvault/pid-types";

const MOCK_PRIVACY_DISCLOSURE: AgentPaymentPrivacyDisclosure = {
  hides: ["Nothing. The mock provider does not hide any payment details."],
  leaks: [
    "Mock payments are simulated in API memory and never broadcast on-chain.",
    "No real funds move and no on-chain privacy is provided in any mode.",
  ],
  trust: ["No provider trust is required; the mock provider runs inside this API."],
  notes: "Local mock provider for testing only. Simulated payments, not a real payment or privacy service.",
  basis: "documented",
};

const BPS = 10_000n;
const MOCK_FEE_BPS = 25n; // 0.25% (ceil)
const ASSET_EIP155 = /^0x[0-9a-fA-F]{40}$/;

export interface MockPaymentProviderOptions {
  name?: string;
  version?: string;
  chains?: string[];
  assets?: string[];
  privacyModes?: string[];
  minAmount?: string;
  maxAmount?: string;
  quoteTtlMs?: number;
  now?: () => Date;
}

export interface MockOutcome {
  state: Exclude<PaymentProviderState, "unknown">;
  deliveredAmount?: string;
  refundedAmount?: string;
  txRefs?: string[];
  reason?: string;
}

export interface MockPaymentProviderConfig {
  name: string;
  version: string;
  chains: string[];
  assets: string[];
  privacyModes: string[];
  minAmount: string;
  maxAmount: string;
  quoteTtlMs: number;
}

const DEFAULTS: MockPaymentProviderConfig = {
  name: "mock",
  version: "1.0.0",
  chains: ["eip155:56"],
  assets: [
    "eip155:56/slip44:60",
    "eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955",
  ],
  privacyModes: ["public", "basic", "advanced"],
  minAmount: "1",
  maxAmount: "1000000000000000000000000000",
  quoteTtlMs: 5 * 60_000,
};

function baseUnits(value: string, field: string): bigint {
  if (!/^[0-9]{1,30}$/.test(value)) throw new PaymentProviderError(`${field} is invalid`, "invalid_request");
  return BigInt(value);
}

export class MockPaymentProvider implements PaymentProvider {
  readonly name: string;
  readonly version: string;
  private readonly config: MockPaymentProviderConfig;
  private readonly now: () => Date;
  private readonly quotes = new Map<
    string,
    { quote: PaymentProviderQuote; destinationAmount: bigint; sourceAmount: bigint; recipient: string }
  >();
  private readonly txOutcomes = new Map<string, MockOutcome>();
  private readonly depositOutcomes = new Map<string, MockOutcome>();

  constructor(options: MockPaymentProviderOptions = {}) {
    const { now, ...configOverrides } = options;
    this.config = { ...DEFAULTS, ...configOverrides };
    this.name = this.config.name;
    this.version = this.config.version;
    this.now = now ?? (() => new Date());
  }

  capabilities(): PaymentProviderCapabilities {
    return {
      name: this.config.name,
      version: this.config.version,
      simulated: true,
      supportsDryQuote: true,
      chains: [...this.config.chains],
      assets: [...this.config.assets],
      privacyModes: [...this.config.privacyModes],
      minAmount: this.config.minAmount,
      maxAmount: this.config.maxAmount,
      quoteTtlMs: this.config.quoteTtlMs,
    };
  }

  async quote(request: PaymentQuoteRequest): Promise<PaymentProviderQuote> {
    const cfg = this.config;
    const { sourceAmount, destinationAmount, destinationMinAmount, fee } = this.quoteAmounts(request);
    const quoteId = randomUUID();
    const providerRef = `mockq_${quoteId}`;
    const depositAddress = `0x${createHash("sha256").update(quoteId).digest("hex").slice(0, 40)}`;
    const disclosure = validatePrivacyDisclosure(MOCK_PRIVACY_DISCLOSURE);
    if (!disclosure) {
      throw new PaymentProviderError("Mock privacy disclosure is invalid", "invalid_response");
    }
    const quote: PaymentProviderQuote = {
      providerRef,
      quoteId,
      quoteVersion: "1",
      sourceChain: request.sourceChain,
      sourceAsset: request.sourceAsset,
      sourceAmount: sourceAmount.toString(),
      destinationChain: request.destinationChain,
      destinationAsset: request.destinationAsset,
      destinationAmount: destinationAmount.toString(),
      destinationMinAmount: destinationMinAmount.toString(),
      feeAsset: request.sourceAsset,
      feeAmount: fee.toString(),
      maxFeeAmount: fee.toString(),
      depositAddress,
      refundAddress: request.refundAddress,
      privacyMode: request.privacyMode,
      expiresAt: new Date(Date.now() + cfg.quoteTtlMs),
      privacyDisclosure: disclosure,
    };
    // Evict expired quotes on insert so the map stays bounded by live quotes.
    const now = Date.now();
    for (const [id, stored] of this.quotes) {
      if (stored.quote.expiresAt.getTime() <= now) this.quotes.delete(id);
    }
    this.quotes.set(quoteId, { quote, destinationAmount, sourceAmount, recipient: request.recipient });
    return { ...quote, expiresAt: new Date(quote.expiresAt) };
  }

  /**
   * Deterministic read-only preview: same validation and fee math as `quote`,
   * but no random ids, no deposit address and no state mutation.
   */
  async dryQuote(request: PaymentQuoteRequest): Promise<PaymentProviderPreview> {
    const { sourceAmount, destinationAmount, destinationMinAmount, fee } = this.quoteAmounts(request);
    const disclosure = validatePrivacyDisclosure(MOCK_PRIVACY_DISCLOSURE);
    if (!disclosure) {
      throw new PaymentProviderError("Mock privacy disclosure is invalid", "invalid_response");
    }
    return {
      sourceChain: request.sourceChain,
      sourceAsset: request.sourceAsset,
      sourceAmount: sourceAmount.toString(),
      destinationChain: request.destinationChain,
      destinationAsset: request.destinationAsset,
      destinationAmount: destinationAmount.toString(),
      destinationMinAmount: destinationMinAmount.toString(),
      feeAsset: request.sourceAsset,
      feeAmount: fee.toString(),
      maxFeeAmount: fee.toString(),
      privacyMode: request.privacyMode,
      privacyDisclosure: disclosure,
      expiresAt: new Date(this.now().getTime() + this.config.quoteTtlMs).toISOString(),
      routeAvailable: true,
    };
  }

  private quoteAmounts(request: PaymentQuoteRequest): {
    sourceAmount: bigint;
    destinationAmount: bigint;
    destinationMinAmount: bigint;
    fee: bigint;
  } {
    const cfg = this.config;
    if (!cfg.chains.includes(request.sourceChain)) {
      throw new PaymentProviderError("Source chain is not supported", "unsupported_chain");
    }
    if (!cfg.chains.includes(request.destinationChain)) {
      throw new PaymentProviderError("Destination chain is not supported", "unsupported_chain");
    }
    if (!cfg.assets.includes(request.sourceAsset) || !cfg.assets.includes(request.destinationAsset)) {
      throw new PaymentProviderError("Asset is not supported", "unsupported_asset");
    }
    if (!cfg.privacyModes.includes(request.privacyMode)) {
      throw new PaymentProviderError("Privacy mode is not supported", "unsupported_privacy");
    }
    if (!request.refundAddress || !this.validAddress(request.sourceChain, request.refundAddress)) {
      throw new PaymentProviderError("Refund address is invalid", "invalid_request");
    }
    if (!this.validAddress(request.destinationChain, request.recipient)) {
      throw new PaymentProviderError("Recipient address is invalid", "invalid_request");
    }
    const amount = baseUnits(request.amount, "amount");
    const min = BigInt(cfg.minAmount);
    const max = BigInt(cfg.maxAmount);
    if (amount < min || amount > max) {
      throw new PaymentProviderError("Amount is outside provider bounds", "amount_out_of_bounds");
    }
    const fee = (amount * MOCK_FEE_BPS + BPS - 1n) / BPS;
    let sourceAmount: bigint;
    let destinationAmount: bigint;
    let destinationMinAmount: bigint;
    if (request.amountMode === "exact_in") {
      sourceAmount = amount;
      destinationAmount = amount - fee;
      if (destinationAmount <= 0n) throw new PaymentProviderError("Amount is too small for fees", "amount_out_of_bounds");
      destinationMinAmount = destinationAmount;
    } else {
      destinationAmount = amount;
      destinationMinAmount = amount;
      sourceAmount = amount + fee;
    }
    return { sourceAmount, destinationAmount, destinationMinAmount, fee };
  }

  async prepareFunding(quote: PaymentProviderQuote, recipient: string): Promise<PaymentFundingPlan> {
    const stored = this.quotes.get(quote.quoteId);
    if (!stored || stored.quote.providerRef !== quote.providerRef) {
      throw new PaymentProviderError("Unknown quote", "quote_not_found");
    }
    if (quote.expiresAt.getTime() <= Date.now()) {
      throw new PaymentProviderError("Quote expired", "quote_expired", true);
    }
    if (stored.recipient !== recipient) {
      throw new PaymentProviderError("Recipient does not match quote", "quote_mismatch");
    }
    return {
      providerRef: quote.providerRef,
      quoteId: quote.quoteId,
      fundingKind: "mock_deposit",
      sourceChain: quote.sourceChain,
      sourceAsset: quote.sourceAsset,
      sourceAmount: quote.sourceAmount,
      destinationChain: quote.destinationChain,
      destinationAsset: quote.destinationAsset,
      destinationAmount: quote.destinationAmount,
      destinationMinAmount: quote.destinationMinAmount,
      feeAsset: quote.feeAsset,
      feeAmount: quote.feeAmount,
      maxFeeAmount: quote.maxFeeAmount,
      depositAddress: quote.depositAddress,
      refundAddress: quote.refundAddress,
      expiresAt: new Date(quote.expiresAt),
    };
  }

  async getStatus(request: PaymentStatusRequest): Promise<PaymentProviderStatus> {
    const outcome =
      (request.chainTxHash ? this.txOutcomes.get(request.chainTxHash) : undefined) ??
      (request.depositAddress ? this.depositOutcomes.get(request.depositAddress) : undefined);
    if (!outcome) {
      return {
        state: "unknown",
        corroborated: false,
        providerRef: request.providerRef,
        chainTxHash: request.chainTxHash,
        observedAt: new Date(),
      };
    }
    // Settlement amounts come only from explicit recorded evidence — never
    // synthesized from the quote (underpayment/unspecified refunds must stay
    // distinguishable and auditable).
    const deliveredAmount = outcome.deliveredAmount ?? null;
    const refundedAmount = outcome.refundedAmount ?? null;
    const txRefs = outcome.txRefs ?? (request.chainTxHash ? [request.chainTxHash] : []);
    return {
      state: outcome.state,
      corroborated: true,
      providerRef: request.providerRef,
      chainTxHash: request.chainTxHash ?? txRefs[0] ?? null,
      deliveredAmount,
      refundedAmount,
      txRefs,
      reason: outcome.reason ?? null,
      observedAt: new Date(),
    };
  }

  async notifyDeposit(request: PaymentStatusRequest): Promise<PaymentProviderStatus> {
    return this.getStatus(request);
  }

  // ---- test hooks: corroborated provider evidence -----------------------

  recordTransaction(chainTxHash: string, outcome: MockOutcome): void {
    this.txOutcomes.set(chainTxHash, outcome);
  }

  recordDepositToAddress(depositAddress: string, outcome: MockOutcome): void {
    this.depositOutcomes.set(depositAddress, outcome);
  }

  reset(): void {
    this.quotes.clear();
    this.txOutcomes.clear();
    this.depositOutcomes.clear();
  }

  private validAddress(chain: string, address: string): boolean {
    if (chain.startsWith("eip155:")) return ASSET_EIP155.test(address);
    if (chain.startsWith("solana:")) return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
    return false;
  }
}
