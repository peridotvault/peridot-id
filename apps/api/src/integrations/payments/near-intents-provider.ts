// NEAR Intents (1Click Swap API) payment-provider adapter — PRD Phase 3.
// Implements the ORIGIN_CHAIN funding flow: a quote allocates a deposit
// address on the source chain, the user's wallet funds that address, and
// settlement/refund state is corroborated from GET /v0/status.
//
// Docs: https://docs.near-intents.org/api-reference/oneclick
//   POST /v0/quote          — request a swap quote (dry:false allocates deposit)
//   GET  /v0/status         — check swap execution status (depositAddress required)
//   POST /v0/deposit/submit — optional deposit tx hash notification
// The adapter never signs or broadcasts and never holds user signing authority.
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
import {
  NEAR_INTENTS_PROVIDER_NAME,
  NEAR_INTENTS_PROVIDER_VERSION,
  type NearIntentsConfig,
} from "./near-intents-config";
import type { AgentPaymentPrivacyDisclosure, PaymentProviderPreview } from "@peridotvault/pid-types";
import { NearIntentsClient, type NearIntentsFetch } from "./near-intents-client";

export interface NearIntentsProviderOptions {
  fetchImpl?: NearIntentsFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const EIP155_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DIGITS_RE = /^\d{1,30}$/;
const TX_REF_RE = /^[A-Za-z0-9:_-]{8,128}$/;
const IDENTIFIER_MAX = 128;
const MAX_TX_REFS = 16;

/** 1Click status values (GET /v0/status schema). */
const STATUS_MAP: Record<string, PaymentProviderState> = {
  PENDING_DEPOSIT: "pending",
  KNOWN_DEPOSIT_TX: "funded",
  INCOMPLETE_DEPOSIT: "partial",
  PROCESSING: "settling",
  SUCCESS: "completed",
  REFUNDED: "refunded",
  FAILED: "failed",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isValidAddress(chain: string, address: unknown): address is string {
  if (typeof address !== "string") return false;
  if (chain.startsWith("eip155:")) return EIP155_ADDRESS_RE.test(address);
  if (chain.startsWith("solana:")) return SOLANA_ADDRESS_RE.test(address);
  return false;
}

function sameAddress(chain: string, a: string, b: string): boolean {
  if (chain.startsWith("eip155:")) return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function chainOfAsset(asset: string): string {
  const idx = asset.indexOf("/");
  return idx === -1 ? "" : asset.slice(0, idx);
}

/** Base-unit integer string, rejecting floats, negatives and overlong values. */
function parseDigits(value: unknown): string | null {
  if (typeof value !== "string" || !DIGITS_RE.test(value)) return null;
  return BigInt(value).toString();
}

function sanitizeReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, IDENTIFIER_MAX);
  return cleaned.length > 0 ? cleaned : null;
}

function extractTxHashes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    let hash: unknown = item;
    if (isRecord(item)) hash = item.hash;
    if (typeof hash === "string" && TX_REF_RE.test(hash) && !out.includes(hash)) {
      out.push(hash);
      if (out.length >= MAX_TX_REFS) break;
    }
  }
  return out;
}

function extractStringHashes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && TX_REF_RE.test(item) && !out.includes(item)) {
      out.push(item);
      if (out.length >= MAX_TX_REFS) break;
    }
  }
  return out;
}

const PUBLIC_LEAKS = [
  "Your source-chain deposit to the provider deposit address is public, including amount and timing.",
  "The provider payout to the recipient on the destination chain is public, including amount and timing.",
  "Deposit and payout transactions may be linked by address, amount and timing.",
];

/**
 * Conservative provider-owned disclosure for the requested privacy mode.
 * Wording follows PRD §3.3: requested mode / provider documentation, never a
 * guarantee that the payment or its parties cannot be observed or linked.
 */
function nearIntentsDisclosure(privacyMode: string): AgentPaymentPrivacyDisclosure {
  if (privacyMode === "public") {
    return {
      hides: ["Nothing. Public mode does not hide payment details from public observers."],
      leaks: [...PUBLIC_LEAKS],
      trust: [
        "The provider's swap execution and settlement infrastructure.",
        "The provider's handling and retention of quote and deposit data.",
      ],
      notes: "Requested public mode, based on provider documentation. Not independently verified by PeridotID.",
      basis: "documented",
    };
  }
  const mode = privacyMode === "advanced" ? "advanced" : "basic";
  return {
    hides: [
      `Requested confidential mode (${mode}): swap execution details on the provider's private shard, only when the provider grants confidential execution.`,
    ],
    leaks: [
      ...PUBLIC_LEAKS,
      "This does not hide who pays or who is paid; public entry and exit remain visible to observers.",
      "Swap route and fee details remain visible to the provider and its infrastructure.",
    ],
    trust: [
      "The provider's private shard and solver infrastructure for confidential execution.",
      "The provider's retention, access and disclosure controls for transaction data.",
    ],
    notes: `Requested ${mode} mode, based on provider documentation and subject to provider entitlement. Not independently verified by PeridotID.`,
    basis: "documented",
  };
}

export class NearIntentsPaymentProvider implements PaymentProvider {
  readonly name = NEAR_INTENTS_PROVIDER_NAME;
  readonly version = NEAR_INTENTS_PROVIDER_VERSION;
  private readonly config: NearIntentsConfig;
  private readonly client: NearIntentsClient;
  private readonly now: () => Date;

  constructor(config: NearIntentsConfig, options: NearIntentsProviderOptions = {}) {
    this.config = {
      ...config,
      assetMap: { ...config.assetMap },
      assets: [...config.assets],
      chains: [...config.chains],
      privacyModes: [...config.privacyModes],
    };
    this.now = options.now ?? (() => new Date());
    this.client = new NearIntentsClient({
      apiBase: config.apiBase,
      apiKey: config.apiKey,
      jwt: config.jwt,
      timeoutMs: config.timeoutMs,
      maxRetries: config.maxRetries,
      retryBackoffMs: config.retryBackoffMs,
      maxResponseBytes: config.maxResponseBytes,
      fetchImpl: options.fetchImpl,
      sleep: options.sleep,
    });
  }

  capabilities(): PaymentProviderCapabilities {
    return {
      name: this.name,
      version: this.version,
      // Live-capable adapter (not simulated). Dispatch remains gated by
      // PID_AGENT_PAYMENTS_ENABLED and PID_PAYMENT_PROVIDER selection.
      simulated: false,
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
    const sourceProviderAsset = this.assertQuoteRequest(request);
    const destinationProviderAsset = this.config.assetMap[request.destinationAsset];
    const now = this.now();
    const requestDeadline = new Date(now.getTime() + this.config.quoteTtlMs);
    const swapType = request.amountMode === "exact_in" ? "EXACT_INPUT" : "EXACT_OUTPUT";

    // dry:false allocates a real deposit address for the reviewed quote; the
    // quote call itself never moves funds (funding happens only after approval
    // and the user's wallet signature).
    const body = this.buildQuoteBody(
      request,
      sourceProviderAsset,
      destinationProviderAsset,
      swapType,
      requestDeadline,
      false,
    );

    const raw = await this.client.quote(body);
    return this.mapQuoteResponse(raw, request, sourceProviderAsset, destinationProviderAsset, swapType, now);
  }

  /**
   * Read-only dry quote (preflight). Same validated request mapping as
   * `quote`, but `dry: true`: the provider must not allocate a deposit
   * address, and this adapter never persists state or calls submit/status.
   */
  async dryQuote(request: PaymentQuoteRequest): Promise<PaymentProviderPreview> {
    const sourceProviderAsset = this.assertQuoteRequest(request);
    const destinationProviderAsset = this.config.assetMap[request.destinationAsset];
    const now = this.now();
    const requestDeadline = new Date(now.getTime() + this.config.quoteTtlMs);
    const swapType = request.amountMode === "exact_in" ? "EXACT_INPUT" : "EXACT_OUTPUT";
    const body = this.buildQuoteBody(
      request,
      sourceProviderAsset,
      destinationProviderAsset,
      swapType,
      requestDeadline,
      true,
    );
    const raw = await this.client.quote(body);
    return this.mapDryQuoteResponse(raw, request, sourceProviderAsset, destinationProviderAsset, swapType, now);
  }

  private buildQuoteBody(
    request: PaymentQuoteRequest,
    sourceProviderAsset: string,
    destinationProviderAsset: string,
    swapType: "EXACT_INPUT" | "EXACT_OUTPUT",
    deadline: Date,
    dry: boolean,
  ): Record<string, unknown> {
    return {
      dry,
      swapType,
      slippageTolerance: this.config.slippageBps,
      originAsset: sourceProviderAsset,
      depositType: "ORIGIN_CHAIN",
      destinationAsset: destinationProviderAsset,
      amount: BigInt(request.amount).toString(),
      refundTo: request.refundAddress,
      refundType: "ORIGIN_CHAIN",
      recipient: request.recipient,
      recipientType: "DESTINATION_CHAIN",
      deadline: deadline.toISOString(),
      // Explicitly bind confidentiality; public is the API default.
      confidentiality: request.privacyMode,
    };
  }

  async prepareFunding(quote: PaymentProviderQuote, recipient: string): Promise<PaymentFundingPlan> {
    if (!quote || typeof quote !== "object") {
      throw new PaymentProviderError("Quote is invalid", "invalid_quote", false);
    }
    const cfg = this.config;
    const sourceAsset = cfg.assets.includes(quote.sourceAsset) ? quote.sourceAsset : null;
    const destinationAsset = cfg.assets.includes(quote.destinationAsset) ? quote.destinationAsset : null;
    if (
      !sourceAsset ||
      !destinationAsset ||
      !cfg.chains.includes(quote.sourceChain) ||
      !cfg.chains.includes(quote.destinationChain) ||
      chainOfAsset(sourceAsset) !== quote.sourceChain ||
      chainOfAsset(destinationAsset) !== quote.destinationChain ||
      !cfg.privacyModes.includes(quote.privacyMode)
    ) {
      throw new PaymentProviderError("Quote route is not supported by this provider", "unsupported_route", false);
    }
    if (
      typeof quote.providerRef !== "string" ||
      quote.providerRef.length === 0 ||
      quote.providerRef.length > IDENTIFIER_MAX ||
      typeof quote.quoteId !== "string" ||
      quote.quoteId.length === 0 ||
      quote.quoteId.length > IDENTIFIER_MAX ||
      typeof quote.quoteVersion !== "string" ||
      quote.quoteVersion.length === 0 ||
      quote.quoteVersion.length > IDENTIFIER_MAX
    ) {
      throw new PaymentProviderError("Quote is invalid", "invalid_quote", false);
    }
    const sourceAmount = parseDigits(quote.sourceAmount);
    const destinationAmount = parseDigits(quote.destinationAmount);
    const destinationMinAmount = parseDigits(quote.destinationMinAmount);
    const feeAmount = parseDigits(quote.feeAmount);
    const maxFeeAmount = parseDigits(quote.maxFeeAmount);
    if (
      sourceAmount === null ||
      BigInt(sourceAmount) <= 0n ||
      destinationAmount === null ||
      BigInt(destinationAmount) <= 0n ||
      destinationMinAmount === null ||
      BigInt(destinationMinAmount) <= 0n ||
      BigInt(destinationMinAmount) > BigInt(destinationAmount) ||
      feeAmount === null ||
      maxFeeAmount === null ||
      typeof quote.feeAsset !== "string" ||
      quote.feeAsset.length === 0
    ) {
      throw new PaymentProviderError("Quote amounts are invalid", "invalid_quote", false);
    }
    if (
      !isValidAddress(quote.sourceChain, quote.depositAddress) ||
      !isValidAddress(quote.sourceChain, quote.refundAddress)
    ) {
      throw new PaymentProviderError("Quote addresses are invalid", "invalid_quote", false);
    }
    if (!isValidAddress(quote.destinationChain, recipient)) {
      throw new PaymentProviderError("Recipient address is invalid", "invalid_request", false);
    }
    if (!(quote.expiresAt instanceof Date) || !Number.isFinite(quote.expiresAt.getTime())) {
      throw new PaymentProviderError("Quote has no valid deadline", "invalid_quote", false);
    }
    const now = this.now();
    // Never extend a quote deadline beyond the server TTL.
    const expiresAtMs = Math.min(quote.expiresAt.getTime(), now.getTime() + cfg.quoteTtlMs);
    if (expiresAtMs <= now.getTime()) {
      throw new PaymentProviderError("Quote expired", "quote_expired", true);
    }
    const fundingPlan: PaymentFundingPlan = {
      providerRef: quote.providerRef,
      quoteId: quote.quoteId,
      fundingKind: "origin_chain_deposit",
      sourceChain: quote.sourceChain,
      sourceAsset: quote.sourceAsset,
      sourceAmount,
      destinationChain: quote.destinationChain,
      destinationAsset: quote.destinationAsset,
      destinationAmount,
      destinationMinAmount,
      feeAsset: quote.feeAsset,
      feeAmount,
      maxFeeAmount,
      depositAddress: quote.depositAddress,
      refundAddress: quote.refundAddress,
      expiresAt: new Date(expiresAtMs),
    };
    return fundingPlan;
  }

  async getStatus(request: PaymentStatusRequest): Promise<PaymentProviderStatus> {
    const now = this.now();
    const depositAddress = this.validDepositAddress(request.depositAddress);
    if (!depositAddress) {
      return this.unverifiedStatus(request, now, "missing_deposit_address");
    }
    const memo = this.validMemo(request.depositMemo);
    let raw: unknown;
    try {
      raw = await this.client.status(depositAddress, memo);
    } catch (err) {
      if (err instanceof PaymentProviderError && err.code === "provider_rejected") {
        // Unknown/unprocessable reference is never corroborated evidence.
        return this.unverifiedStatus(request, now, "provider_rejected");
      }
      throw err;
    }
    if (isRecord(raw) && raw.notFound === true) {
      return this.unverifiedStatus(request, now, "deposit_not_found");
    }
    return this.mapStatusResponse(raw, request, depositAddress, now);
  }

  async notifyDeposit(request: PaymentStatusRequest): Promise<PaymentProviderStatus> {
    const now = this.now();
    const depositAddress = this.validDepositAddress(request.depositAddress);
    if (!depositAddress) {
      throw new PaymentProviderError("Deposit address is required", "invalid_request", false);
    }
    if (typeof request.chainTxHash !== "string" || !TX_REF_RE.test(request.chainTxHash)) {
      throw new PaymentProviderError("Deposit transaction hash is invalid", "invalid_request", false);
    }
    const memo = this.validMemo(request.depositMemo);
    if (memo === null) {
      throw new PaymentProviderError("Deposit memo is invalid", "invalid_request", false);
    }
    const body: Record<string, unknown> = {
      txHash: request.chainTxHash,
      depositAddress,
      ...(memo ? { memo } : {}),
    };
    const raw = await this.client.submitDeposit(body);
    return this.mapStatusResponse(raw, request, depositAddress, now);
  }

  // ---- internals: quote validation + mapping -----------------------------

  private assertQuoteRequest(request: PaymentQuoteRequest): string {
    const cfg = this.config;
    if (!request || typeof request !== "object") {
      throw new PaymentProviderError("Quote request is invalid", "invalid_request", false);
    }
    if (!cfg.chains.includes(request.sourceChain) || !cfg.chains.includes(request.destinationChain)) {
      throw new PaymentProviderError("Chain is not supported", "unsupported_chain", false);
    }
    if (
      !cfg.assets.includes(request.sourceAsset) ||
      !cfg.assets.includes(request.destinationAsset) ||
      chainOfAsset(request.sourceAsset) !== request.sourceChain ||
      chainOfAsset(request.destinationAsset) !== request.destinationChain
    ) {
      throw new PaymentProviderError("Asset is not supported", "unsupported_asset", false);
    }
    const sourceProviderAsset = cfg.assetMap[request.sourceAsset];
    if (!sourceProviderAsset || !cfg.assetMap[request.destinationAsset]) {
      throw new PaymentProviderError("Asset is not supported", "unsupported_asset", false);
    }
    if (!cfg.privacyModes.includes(request.privacyMode)) {
      throw new PaymentProviderError("Privacy mode is not supported", "unsupported_privacy", false);
    }
    if (!isValidAddress(request.sourceChain, request.refundAddress)) {
      throw new PaymentProviderError("Refund address is invalid", "invalid_request", false);
    }
    if (!isValidAddress(request.destinationChain, request.recipient)) {
      throw new PaymentProviderError("Recipient address is invalid", "invalid_request", false);
    }
    if (request.amountMode !== "exact_in" && request.amountMode !== "exact_out") {
      throw new PaymentProviderError("Amount mode is invalid", "invalid_request", false);
    }
    if (typeof request.amount !== "string" || !DIGITS_RE.test(request.amount)) {
      throw new PaymentProviderError("Amount is invalid", "invalid_request", false);
    }
    const amount = BigInt(request.amount);
    if (amount <= 0n) {
      throw new PaymentProviderError("Amount is invalid", "invalid_request", false);
    }
    if (amount < BigInt(cfg.minAmount) || amount > BigInt(cfg.maxAmount)) {
      throw new PaymentProviderError("Amount is outside provider bounds", "amount_out_of_bounds", false);
    }
    return sourceProviderAsset;
  }

  private mapQuoteResponse(
    raw: unknown,
    request: PaymentQuoteRequest,
    sourceProviderAsset: string,
    destinationProviderAsset: string,
    swapType: "EXACT_INPUT" | "EXACT_OUTPUT",
    now: Date,
  ): PaymentProviderQuote {
    const parsed = this.parseQuoteResponse(raw, request, sourceProviderAsset, destinationProviderAsset, swapType, now);
    const quote = parsed.quote;

    if (typeof quote.depositAddress !== "string" || !isValidAddress(request.sourceChain, quote.depositAddress)) {
      throw this.invalidResponse("NEAR Intents quote has an invalid deposit address");
    }
    // The provider quote contract has no memo field; fail closed instead of
    // silently dropping a required memo.
    if (quote.depositMemo !== undefined && quote.depositMemo !== null) {
      if (typeof quote.depositMemo !== "string") {
        throw this.invalidResponse("NEAR Intents quote depositMemo is invalid");
      }
      if (quote.depositMemo.trim() !== "") {
        throw new PaymentProviderError(
          "Quote requires a deposit memo, which this adapter does not support",
          "unsupported_deposit_memo",
          false,
        );
      }
    }

    return {
      providerRef: parsed.correlationId,
      quoteId: parsed.quoteId,
      quoteVersion: parsed.quoteVersion,
      sourceChain: request.sourceChain,
      sourceAsset: request.sourceAsset,
      sourceAmount: parsed.sourceAmount,
      destinationChain: request.destinationChain,
      destinationAsset: request.destinationAsset,
      destinationAmount: parsed.destinationAmount,
      destinationMinAmount: parsed.destinationMinAmount,
      feeAsset: parsed.feeAsset,
      feeAmount: parsed.feeAmount,
      maxFeeAmount: parsed.maxFeeAmount,
      depositAddress: quote.depositAddress,
      // Echo the server-bound refund address (already matched above).
      refundAddress: request.refundAddress,
      privacyMode: request.privacyMode,
      expiresAt: parsed.expiresAt,
      privacyDisclosure: parsed.privacyDisclosure,
    };
  }

  private mapDryQuoteResponse(
    raw: unknown,
    request: PaymentQuoteRequest,
    sourceProviderAsset: string,
    destinationProviderAsset: string,
    swapType: "EXACT_INPUT" | "EXACT_OUTPUT",
    now: Date,
  ): PaymentProviderPreview {
    const parsed = this.parseQuoteResponse(raw, request, sourceProviderAsset, destinationProviderAsset, swapType, now);
    // Dry quotes never allocate a deposit address: tolerate a missing
    // depositAddress/depositMemo and never surface one in the preview.
    const quote = parsed.quote;
    const routeAvailable = raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>).routeAvailable !== false && quote.routeAvailable !== false
      : true;
    const reason = routeAvailable
      ? undefined
      : sanitizeReason((raw as Record<string, unknown>).reason ?? quote.reason) ?? "route_unavailable";
    return {
      sourceChain: request.sourceChain,
      sourceAsset: request.sourceAsset,
      sourceAmount: parsed.sourceAmount,
      destinationChain: request.destinationChain,
      destinationAsset: request.destinationAsset,
      destinationAmount: parsed.destinationAmount,
      destinationMinAmount: parsed.destinationMinAmount,
      feeAsset: parsed.feeAsset,
      feeAmount: parsed.feeAmount,
      maxFeeAmount: parsed.maxFeeAmount,
      privacyMode: request.privacyMode,
      privacyDisclosure: parsed.privacyDisclosure,
      expiresAt: parsed.expiresAt.toISOString(),
      routeAvailable,
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  /** Validates the quote envelope, echoed request, amounts, fees, deadline and disclosure. */
  private parseQuoteResponse(
    raw: unknown,
    request: PaymentQuoteRequest,
    sourceProviderAsset: string,
    destinationProviderAsset: string,
    swapType: "EXACT_INPUT" | "EXACT_OUTPUT",
    now: Date,
  ): {
    correlationId: string;
    quoteId: string;
    quoteVersion: string;
    quote: Record<string, unknown>;
    sourceAmount: string;
    destinationAmount: string;
    destinationMinAmount: string;
    feeAsset: string;
    feeAmount: string;
    maxFeeAmount: string;
    expiresAt: Date;
    privacyDisclosure: AgentPaymentPrivacyDisclosure;
  } {
    if (!isRecord(raw)) {
      throw this.invalidResponse("NEAR Intents quote response is invalid");
    }
    const correlationId = raw.correlationId;
    if (typeof correlationId !== "string" || correlationId.length === 0 || correlationId.length > IDENTIFIER_MAX) {
      throw this.invalidResponse("NEAR Intents quote is missing correlationId");
    }
    const quoteRequest = raw.quoteRequest;
    const quote = raw.quote;
    if (!isRecord(quoteRequest) || !isRecord(quote)) {
      throw this.invalidResponse("NEAR Intents quote response is incomplete");
    }

    // Bind the echoed request to what we asked for (mode, route, addresses, amount).
    this.expectEcho(quoteRequest.depositType, "ORIGIN_CHAIN", "depositType");
    this.expectEcho(quoteRequest.refundType, "ORIGIN_CHAIN", "refundType");
    this.expectEcho(quoteRequest.recipientType, "DESTINATION_CHAIN", "recipientType");
    this.expectEcho(quoteRequest.swapType, swapType, "swapType");
    this.expectEcho(quoteRequest.originAsset, sourceProviderAsset, "originAsset");
    this.expectEcho(quoteRequest.destinationAsset, destinationProviderAsset, "destinationAsset");
    const echoedAmount = parseDigits(quoteRequest.amount);
    if (echoedAmount === null || BigInt(echoedAmount) !== BigInt(request.amount)) {
      throw new PaymentProviderError("Quote amount does not match the request", "quote_mismatch", false);
    }
    if (
      typeof quoteRequest.refundTo !== "string" ||
      !isValidAddress(request.sourceChain, quoteRequest.refundTo) ||
      !sameAddress(request.sourceChain, quoteRequest.refundTo, request.refundAddress)
    ) {
      throw new PaymentProviderError("Quote refund address does not match the request", "quote_mismatch", false);
    }
    if (
      typeof quoteRequest.recipient !== "string" ||
      !isValidAddress(request.destinationChain, quoteRequest.recipient) ||
      !sameAddress(request.destinationChain, quoteRequest.recipient, request.recipient)
    ) {
      throw new PaymentProviderError("Quote recipient does not match the request", "quote_mismatch", false);
    }
    const echoedPrivacy =
      typeof quoteRequest.confidentiality === "string"
        ? quoteRequest.confidentiality.toLowerCase()
        : "public";
    if (echoedPrivacy !== request.privacyMode) {
      throw new PaymentProviderError("Quote privacy mode does not match the request", "quote_mismatch", false);
    }

    const amountIn = parseDigits(quote.amountIn);
    const minAmountIn = parseDigits(quote.minAmountIn);
    const amountOut = parseDigits(quote.amountOut);
    const minAmountOut = parseDigits(quote.minAmountOut);
    if (amountIn === null || minAmountIn === null || amountOut === null || minAmountOut === null) {
      throw this.invalidResponse("NEAR Intents quote amounts are invalid");
    }
    if (BigInt(amountIn) <= 0n || BigInt(amountOut) <= 0n || BigInt(minAmountOut) <= 0n) {
      throw this.invalidResponse("NEAR Intents quote amounts must be positive");
    }
    if (BigInt(minAmountIn) > BigInt(amountIn) || BigInt(minAmountOut) > BigInt(amountOut)) {
      throw this.invalidResponse("NEAR Intents quote minimums exceed quoted amounts");
    }
    if (request.amountMode === "exact_in") {
      if (BigInt(amountIn) !== BigInt(request.amount)) {
        throw new PaymentProviderError("Quote source amount does not match the request", "quote_mismatch", false);
      }
    } else {
      // EXACT_OUTPUT fixes the output; the displayed recipient minimum must
      // still guarantee the requested amount.
      if (BigInt(minAmountOut) < BigInt(request.amount)) {
        throw new PaymentProviderError(
          "Quote cannot guarantee the requested recipient amount",
          "quote_minimum_not_guaranteed",
          false,
        );
      }
    }

    const withdrawFee = this.optionalFee(quote.withdrawFee, "withdrawFee");
    const refundFee = this.optionalFee(quote.refundFee, "refundFee");
    let feeAsset: string;
    let feeAmount: string;
    let maxFeeAmount: string;
    if (withdrawFee !== undefined) {
      // withdrawFee is the destination-asset fee already accounted for in amountOut.
      feeAsset = request.destinationAsset;
      feeAmount = withdrawFee;
      maxFeeAmount = withdrawFee;
    } else if (refundFee !== undefined) {
      feeAsset = request.sourceAsset;
      feeAmount = refundFee;
      maxFeeAmount = refundFee;
    } else {
      feeAsset = request.sourceAsset;
      feeAmount = "0";
      maxFeeAmount = "0";
    }

    if (typeof quote.deadline !== "string") {
      throw this.invalidResponse("NEAR Intents quote is missing deadline");
    }
    const providerDeadlineMs = Date.parse(quote.deadline);
    if (!Number.isFinite(providerDeadlineMs)) {
      throw this.invalidResponse("NEAR Intents quote deadline is invalid");
    }
    const nowMs = now.getTime();
    // Never trust a past provider deadline; never extend beyond server TTL.
    const expiresAtMs = Math.min(providerDeadlineMs, nowMs + this.config.quoteTtlMs);
    if (expiresAtMs <= nowMs) {
      throw new PaymentProviderError("Quote is already expired", "quote_expired", false);
    }

    const quoteId =
      typeof quote.quoteId === "string" && quote.quoteId.length > 0 && quote.quoteId.length <= IDENTIFIER_MAX
        ? quote.quoteId
        : correlationId;
    const quoteVersion =
      typeof quote.quoteVersion === "string" &&
      quote.quoteVersion.length > 0 &&
      quote.quoteVersion.length <= IDENTIFIER_MAX
        ? quote.quoteVersion
        : "1";

    const disclosure = validatePrivacyDisclosure(nearIntentsDisclosure(request.privacyMode));
    if (!disclosure) {
      throw this.invalidResponse("NEAR Intents privacy disclosure is invalid");
    }
    return {
      correlationId,
      quoteId,
      quoteVersion,
      quote,
      sourceAmount: amountIn,
      destinationAmount: amountOut,
      destinationMinAmount: minAmountOut,
      feeAsset,
      feeAmount,
      maxFeeAmount,
      expiresAt: new Date(expiresAtMs),
      privacyDisclosure: disclosure,
    };
  }

  private expectEcho(actual: unknown, expected: string, field: string): void {
    if (actual !== expected) {
      throw new PaymentProviderError(`Quote ${field} does not match the request`, "quote_mismatch", false);
    }
  }

  private optionalFee(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    const parsed = parseDigits(value);
    if (parsed === null) {
      throw this.invalidResponse(`NEAR Intents quote ${field} is invalid`);
    }
    return parsed;
  }

  // ---- internals: status mapping -----------------------------------------

  private mapStatusResponse(
    raw: unknown,
    request: PaymentStatusRequest,
    depositAddress: string,
    now: Date,
  ): PaymentProviderStatus {
    if (!isRecord(raw)) throw this.invalidResponse("NEAR Intents status response is invalid");
    const status = raw.status;
    if (typeof status !== "string") throw this.invalidResponse("NEAR Intents status response is missing status");
    const correlationId = raw.correlationId;
    if (typeof correlationId !== "string" || correlationId.length === 0 || correlationId.length > IDENTIFIER_MAX) {
      throw this.invalidResponse("NEAR Intents status response is missing correlationId");
    }
    if (typeof raw.updatedAt !== "string" || !Number.isFinite(Date.parse(raw.updatedAt))) {
      throw this.invalidResponse("NEAR Intents status response has an invalid updatedAt");
    }
    const quoteResponse = raw.quoteResponse;
    const swapDetails = raw.swapDetails;
    if (!isRecord(quoteResponse) || !isRecord(swapDetails)) {
      throw this.invalidResponse("NEAR Intents status response is incomplete");
    }
    const quote = quoteResponse.quote;
    if (!isRecord(quote) || typeof quote.depositAddress !== "string") {
      throw this.invalidResponse("NEAR Intents status response is missing the quote");
    }
    const quoteCorrelationId = quoteResponse.correlationId;
    if (
      typeof quoteCorrelationId !== "string" ||
      quoteCorrelationId.length === 0 ||
      quoteCorrelationId.length > IDENTIFIER_MAX
    ) {
      throw this.invalidResponse("NEAR Intents status quote is missing correlationId");
    }

    // Corroboration: the response must describe the persisted deposit/quote.
    if (quote.depositAddress !== depositAddress) {
      return this.unverifiedStatus(request, now, "deposit_address_mismatch");
    }
    if (
      request.providerRef &&
      (correlationId !== request.providerRef || quoteCorrelationId !== request.providerRef)
    ) {
      return this.unverifiedStatus(request, now, "provider_reference_mismatch");
    }
    if (
      request.quoteId &&
      typeof quote.quoteId === "string" &&
      quote.quoteId !== request.quoteId
    ) {
      return this.unverifiedStatus(request, now, "provider_reference_mismatch");
    }

    const state = STATUS_MAP[status];
    if (!state) {
      // Unfamiliar provider state stays unverified so it cannot advance a payment.
      return this.unverifiedStatus(request, now, "unrecognized_provider_status");
    }

    const originHashes = extractTxHashes(swapDetails.originChainTxHashes);
    const destinationHashes = extractTxHashes(swapDetails.destinationChainTxHashes);
    const nearHashes = extractStringHashes(swapDetails.nearTxHashes);
    const intentHashes = extractStringHashes(swapDetails.intentHashes);
    const txRefs: string[] = [];
    for (const hash of [...originHashes, ...destinationHashes, ...nearHashes, ...intentHashes]) {
      if (!txRefs.includes(hash)) txRefs.push(hash);
      if (txRefs.length >= MAX_TX_REFS) break;
    }
    // Source-chain hash only — never substitute a destination-chain hash.
    const chainTxHash = originHashes[0] ?? null;

    // Explicit amounts only; missing/malformed values stay null (never synthesized).
    const deliveredAmount = parseDigits(swapDetails.amountOut);
    const rawRefunded = parseDigits(swapDetails.refundedAmount);
    const refundedAmount =
      rawRefunded !== null && BigInt(rawRefunded) > 0n ? rawRefunded : null;
    const refundReason = sanitizeReason(swapDetails.refundReason);

    let reason: string | null = refundReason;
    if (state === "failed" && !reason) reason = "provider_failed";
    if (state === "partial" && !reason) reason = "incomplete_deposit";

    return {
      state,
      corroborated: true,
      providerRef: request.providerRef ?? correlationId,
      chainTxHash,
      deliveredAmount,
      refundedAmount,
      txRefs,
      reason,
      observedAt: now,
    };
  }

  private unverifiedStatus(
    request: PaymentStatusRequest,
    now: Date,
    reason: string,
  ): PaymentProviderStatus {
    return {
      state: "unknown",
      corroborated: false,
      providerRef: request.providerRef ?? null,
      chainTxHash: null,
      deliveredAmount: null,
      refundedAmount: null,
      txRefs: [],
      reason,
      observedAt: now,
    };
  }

  private validDepositAddress(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > IDENTIFIER_MAX) return null;
    return trimmed;
  }

  private validMemo(value: unknown): string | null | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    if (trimmed.length > IDENTIFIER_MAX || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
    return trimmed;
  }

  private invalidResponse(message: string): PaymentProviderError {
    return new PaymentProviderError(message, "invalid_response", false);
  }
}
