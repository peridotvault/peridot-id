// Bounded normalization + digest helpers for Agent Payments (PRD §5/§6).
import { createHash } from "node:crypto";
import type {
  AgentPaymentAmountMode,
  AgentPaymentPrivacyMode,
  AgentPaymentQuoteView,
} from "@peridotvault/pid-types";
import type { PaymentProviderQuote } from "../../../../integrations/payments/payment-provider";

/** Hardcoded safety bounds (PRD §8: bounded inputs, no env-tuning of security caps). */
export const AGENT_PAYMENT_MIN_EXPIRY_SECONDS = 60;
export const AGENT_PAYMENT_MAX_EXPIRY_SECONDS = 900;
export const AGENT_PAYMENT_DEFAULT_EXPIRY_SECONDS = 600;
export const AGENT_PAYMENT_LIST_DEFAULT = 20;
export const AGENT_PAYMENT_LIST_MAX = 50;
/** Pending-review cap per PID + client: abuse throttle, not a balance check. */
export const AGENT_PAYMENT_MAX_OPEN_PER_CLIENT = 25;
/** Env kill switch: blocks new requests + dispatch; reads/reconciliation stay up. Default ON (set "false" to disable). */
export const AGENT_PAYMENTS_ENABLED_KEY = "PID_AGENT_PAYMENTS_ENABLED";
/**
 * Simulated mock-provider execution toggle. Default ON for local/dev; set
 * "false" to refuse simulated providers. Wallet signing still refuses simulated plans.
 */
export const AGENT_PAYMENTS_MOCK_EXECUTION_KEY = "PID_AGENT_PAYMENTS_MOCK_EXECUTION";
/** Read-only preflight endpoint flag. Default ON (set "false" to disable). */
export const AGENT_PAYMENT_PREFLIGHT_ENABLED_KEY = "PID_AGENT_PAYMENT_PREFLIGHT_ENABLED";

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const SOURCE_REF_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const CHAIN_RE = /^(eip155|solana):([A-Za-z0-9._-]{1,64})$/;
const ASSET_RE = /^(eip155|solana):([A-Za-z0-9._-]{1,64})\/([A-Za-z0-9:._-]{1,128})$/;
const AMOUNT_RE = /^[0-9]{1,30}$/;
const EIP155_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
export const SIGNED_OPERATION_REF_RE = /^[A-Za-z0-9._:/+-]{8,256}$/;
export const CHAIN_TX_HASH_RE = /^[A-Za-z0-9:_-]{8,128}$/;
export const APPROVAL_DIGEST_RE = /^[0-9a-f]{64}$/;

export interface NormalizedRequest {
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
  expiresInSeconds: number;
  requestHash: string;
  requestTerms: Record<string, unknown>;
}

/** Validation failure at the trust boundary. */
export class RequestValidationError extends Error {}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeChain(value: string, field: string): string {
  const raw = value.trim();
  const match = CHAIN_RE.exec(raw);
  if (!match) throw new RequestValidationError(`${field} must be a CAIP-2 chain id`);
  return `${match[1].toLowerCase()}:${match[2]}`;
}

export function normalizeAsset(value: string, chain: string, field: string): string {
  const raw = value.trim();
  const match = ASSET_RE.exec(raw);
  if (!match) throw new RequestValidationError(`${field} must be a canonical asset id`);
  const assetChain = `${match[1].toLowerCase()}:${match[2]}`;
  if (assetChain !== chain) throw new RequestValidationError(`${field} must be on ${chain}`);
  const assetPart = match[1].toLowerCase() === "eip155" ? match[3].toLowerCase() : match[3];
  return `${assetChain}/${assetPart}`;
}

export function normalizeAddress(chain: string, value: string, field: string): string {
  const raw = value.trim();
  if (chain.startsWith("eip155:")) {
    if (!EIP155_ADDRESS_RE.test(raw)) throw new RequestValidationError(`${field} is not a valid EVM address`);
    return raw.toLowerCase();
  }
  if (chain.startsWith("solana:")) {
    if (!SOLANA_ADDRESS_RE.test(raw)) throw new RequestValidationError(`${field} is not a valid Solana address`);
    return raw;
  }
  throw new RequestValidationError(`${field} chain is not supported`);
}


export function normalizeRequest(input: {
  idempotencyKey: string;
  sourceRef: string;
  sourceChain: string;
  sourceAsset: string;
  amount: string;
  amountMode: string;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  purpose: string;
  privacyMode: string;
  expiresInSeconds?: number;
}): NormalizedRequest {
  const idempotencyKey = (input.idempotencyKey ?? "").trim();
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new RequestValidationError("idempotencyKey is invalid");
  }
  const sourceRef = (input.sourceRef ?? "").trim();
  if (!SOURCE_REF_RE.test(sourceRef)) throw new RequestValidationError("sourceRef is invalid");
  const sourceChain = normalizeChain(input.sourceChain ?? "", "sourceChain");
  const destinationChain = normalizeChain(input.destinationChain ?? "", "destinationChain");
  const sourceAsset = normalizeAsset(input.sourceAsset ?? "", sourceChain, "sourceAsset");
  const destinationAsset = normalizeAsset(input.destinationAsset ?? "", destinationChain, "destinationAsset");
  const amountRaw = (input.amount ?? "").trim();
  if (!AMOUNT_RE.test(amountRaw)) throw new RequestValidationError("amount must be base-unit digits");
  const amountValue = BigInt(amountRaw);
  if (amountValue <= 0n) throw new RequestValidationError("amount must be greater than zero");
  const amount = amountValue.toString();
  if (input.amountMode !== "exact_in" && input.amountMode !== "exact_out") {
    throw new RequestValidationError("amountMode must be exact_in or exact_out");
  }
  const amountMode: AgentPaymentAmountMode = input.amountMode;
  const recipient = normalizeAddress(destinationChain, input.recipient ?? "", "recipient");
  const purpose = (input.purpose ?? "").trim();
  if (purpose.length < 1 || purpose.length > 280 || CONTROL_CHARS_RE.test(purpose)) {
    throw new RequestValidationError("purpose must be 1–280 plain-text characters");
  }
  if (input.privacyMode !== "public" && input.privacyMode !== "basic" && input.privacyMode !== "advanced") {
    throw new RequestValidationError("privacyMode must be public, basic or advanced");
  }
  const privacyMode: AgentPaymentPrivacyMode = input.privacyMode;
  const expiresInSeconds = input.expiresInSeconds ?? AGENT_PAYMENT_DEFAULT_EXPIRY_SECONDS;
  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < AGENT_PAYMENT_MIN_EXPIRY_SECONDS ||
    expiresInSeconds > AGENT_PAYMENT_MAX_EXPIRY_SECONDS
  ) {
    throw new RequestValidationError(
      `expiresInSeconds must be between ${AGENT_PAYMENT_MIN_EXPIRY_SECONDS} and ${AGENT_PAYMENT_MAX_EXPIRY_SECONDS}`,
    );
  }
  const requestTerms = {
    sourceRef,
    sourceChain,
    sourceAsset,
    amount,
    amountMode,
    destinationChain,
    destinationAsset,
    recipient,
    purpose,
    privacyMode,
    expiresInSeconds,
  };
  return {
    idempotencyKey,
    ...requestTerms,
    requestTerms,
    requestHash: sha256Hex(canonicalJson(requestTerms)),
  };
}

export function isSaneTimestamp(value: Date): boolean {
  return Number.isFinite(value.getTime());
}

export function parseUnits(value: unknown, field: string): bigint {
  if (typeof value !== "string" || !AMOUNT_RE.test(value)) {
    throw new RequestValidationError(`${field} must be base-unit digits`);
  }
  const parsed = BigInt(value);
  if (parsed < 0n) throw new RequestValidationError(`${field} must not be negative`);
  return parsed;
}

export interface ApprovalDigestInput {
  intentId: string;
  pid: string;
  clientId: string;
  grantId: string;
  resource: string;
  environment: string;
  apiOrigin: string;
  sourceAccountId: string;
  sourceAddress: string;
  sourceChain: string;
  sourceAsset: string;
  destinationChain: string;
  destinationAsset: string;
  recipient: string;
  purpose: string;
  amountMode: string;
  amount: string;
  sourceAmount: string;
  destinationAmount: string;
  destinationMinAmount: string;
  feeAsset: string;
  feeAmount: string;
  maxFeeAmount: string;
  provider: string;
  providerVersion: string;
  providerQuoteId: string;
  providerQuoteVersion: string;
  providerRef: string;
  depositAddress: string;
  refundAddress: string;
  privacyMode: string;
  quoteExpiresAt: string;
  expiresAt: string;
}

/** Bound review digest (PRD §6): requester, source, chains/assets/amounts, payee, provider, addresses, fee bounds, privacy, deadlines. */
export function computeApprovalDigest(input: ApprovalDigestInput): string {
  return sha256Hex(canonicalJson(input));
}


export function quoteViewFromProvider(
  quote: PaymentProviderQuote,
  provider: string,
  providerVersion: string,
  simulated: boolean,
): AgentPaymentQuoteView {
  return {
    provider,
    providerVersion,
    simulated,
    providerQuoteId: quote.quoteId,
    providerRef: quote.providerRef,
    quoteVersion: quote.quoteVersion,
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
    privacyMode: quote.privacyMode as AgentPaymentPrivacyMode,
    quoteExpiresAt: quote.expiresAt.toISOString(),
    privacyDisclosure: quote.privacyDisclosure ?? null,
  };
}

export function providerQuoteFromView(quote: AgentPaymentQuoteView): PaymentProviderQuote {
  return {
    providerRef: quote.providerRef,
    quoteId: quote.providerQuoteId,
    quoteVersion: quote.quoteVersion,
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
    privacyMode: quote.privacyMode,
    expiresAt: new Date(quote.quoteExpiresAt),
    // Legacy quote snapshots predate disclosure and carry null; funding never reads it.
    privacyDisclosure: (quote.privacyDisclosure ?? null) as unknown as PaymentProviderQuote["privacyDisclosure"],
  };
}
