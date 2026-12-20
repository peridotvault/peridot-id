// Local mock payment provider (Phase 1). Deterministic, in-memory, never moves
// funds: tests record corroborated provider outcomes by transaction hash or
// deposit address and the coordinator reconciles against them.
import { randomUUID, createHash } from "node:crypto";
import {
  PaymentProviderError,
  type PaymentFundingPlan,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type PaymentProviderQuote,
  type PaymentProviderState,
  type PaymentProviderStatus,
  type PaymentQuoteRequest,
  type PaymentStatusRequest,
} from "./payment-provider";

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
  private readonly quotes = new Map<
    string,
    { quote: PaymentProviderQuote; destinationAmount: bigint; sourceAmount: bigint; recipient: string }
  >();
  private readonly quotesByProviderRef = new Map<string, string>();
  private readonly txOutcomes = new Map<string, MockOutcome>();
  private readonly depositOutcomes = new Map<string, MockOutcome>();

  constructor(options: MockPaymentProviderOptions = {}) {
    this.config = { ...DEFAULTS, ...options };
    this.name = this.config.name;
    this.version = this.config.version;
  }

  capabilities(): PaymentProviderCapabilities {
    return {
      name: this.config.name,
      version: this.config.version,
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
    const quoteId = randomUUID();
    const providerRef = `mockq_${quoteId}`;
    const depositAddress = `0x${createHash("sha256").update(quoteId).digest("hex").slice(0, 40)}`;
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
    };
    this.quotes.set(quoteId, { quote, destinationAmount, sourceAmount, recipient: request.recipient });
    this.quotesByProviderRef.set(providerRef, quoteId);
    return { ...quote, expiresAt: new Date(quote.expiresAt) };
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
    const quoteId = request.quoteId ?? (request.providerRef ? this.quotesByProviderRef.get(request.providerRef) : undefined);
    const stored = quoteId ? this.quotes.get(quoteId) : undefined;
    let deliveredAmount = outcome.deliveredAmount ?? null;
    let refundedAmount = outcome.refundedAmount ?? null;
    if (outcome.state === "completed" && deliveredAmount === null && stored) {
      deliveredAmount = stored.destinationAmount.toString();
    }
    if (outcome.state === "refunded" && refundedAmount === null && stored) {
      refundedAmount = stored.sourceAmount.toString();
    }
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
    this.quotesByProviderRef.clear();
    this.txOutcomes.clear();
    this.depositOutcomes.clear();
  }

  private validAddress(chain: string, address: string): boolean {
    if (chain.startsWith("eip155:")) return ASSET_EIP155.test(address);
    if (chain.startsWith("solana:")) return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
    return false;
  }
}
