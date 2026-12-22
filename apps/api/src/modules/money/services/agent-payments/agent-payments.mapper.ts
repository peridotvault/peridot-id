import type {
  AgentPaymentAmountMode,
  AgentPaymentAttemptView,
  AgentPaymentAuditEventView,
  AgentPaymentDetailView,
  AgentPaymentFundingPlan,
  AgentPaymentPrivacyMode,
  AgentPaymentQuoteView,
  AgentPaymentRequestResult,
  AgentPaymentStatus,
  AgentPaymentSummary,
  AgentPaymentView,
} from "@peridotvault/pid-types";
import type {
  AgentPaymentAttemptRow,
  AgentPaymentEventRow,
  AgentPaymentIntentRow,
} from "../../repositories/agent-payments/agent-payments.repository";
import { baseUnitsString } from "../../../../shared/agent-payment-dispatch";
import { validatePrivacyDisclosure } from "../../../../integrations/payments/payment-provider";

export interface PaymentLinks {
  approvalUrl: (id: string) => string;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function unitsOr(value: unknown, fallback: string): string {
  if (value === null || value === undefined) return fallback;
  try {
    return baseUnitsString(value);
  } catch {
    return fallback;
  }
}

function fallbackQuote(intent: AgentPaymentIntentRow): AgentPaymentQuoteView {
  const amount = unitsOr(intent.amount, "0");
  const sourceAmount = unitsOr(intent.sourceAmount, amount);
  const destinationAmount = unitsOr(intent.destinationAmount, amount);
  const destinationMinAmount = unitsOr(intent.destinationMinAmount, amount);
  const feeAmount = unitsOr(intent.feeAmount, "0");
  const maxFeeAmount = unitsOr(intent.maxFeeAmount, "0");
  return {
    provider: intent.provider,
    providerVersion: intent.providerVersion,
    // Unknown legacy rows fail closed for wallet signing.
    simulated: true,
    providerQuoteId: intent.providerQuoteId ?? "",
    providerRef: intent.providerRef ?? "",
    quoteVersion: intent.providerQuoteVersion ?? "",
    sourceChain: intent.sourceChain,
    sourceAsset: intent.sourceAsset,
    sourceAmount,
    destinationChain: intent.destinationChain,
    destinationAsset: intent.destinationAsset,
    destinationAmount,
    destinationMinAmount,
    feeAsset: intent.feeAsset ?? intent.sourceAsset,
    feeAmount,
    maxFeeAmount,
    depositAddress: intent.depositAddress ?? "",
    refundAddress: intent.refundAddress ?? "",
    privacyMode: intent.privacyMode as AgentPaymentPrivacyMode,
    quoteExpiresAt: (intent.quoteExpiresAt ?? intent.expiresAt).toISOString(),
    privacyDisclosure: null,
  };
}

export function mapQuote(intent: AgentPaymentIntentRow): AgentPaymentQuoteView {
  if (!intent.quote || typeof intent.quote !== "object" || Array.isArray(intent.quote)) {
    return fallbackQuote(intent);
  }
  const stored = intent.quote as unknown as AgentPaymentQuoteView;
  // Legacy rows have no disclosure (or an invalid one): return null so the
  // wallet applies its conservative mode copy instead of trusting bad data.
  const disclosure = validatePrivacyDisclosure((stored as { privacyDisclosure?: unknown }).privacyDisclosure);
  return { ...stored, privacyDisclosure: disclosure };
}

export function mapSummary(intent: AgentPaymentIntentRow, links: PaymentLinks): AgentPaymentSummary {
  const quote = mapQuote(intent);
  return {
    id: intent.id,
    clientId: intent.clientId,
    status: intent.status as AgentPaymentStatus,
    version: intent.version,
    provider: intent.provider,
    providerVersion: intent.providerVersion,
    privacyMode: quote.privacyMode,
    expiresAt: intent.expiresAt.toISOString(),
    createdAt: intent.createdAt.toISOString(),
    updatedAt: intent.updatedAt.toISOString(),
    approvalUrl: links.approvalUrl(intent.id),
    source: {
      ref: intent.sourceAccountId,
      chain: intent.sourceChain,
      asset: intent.sourceAsset,
      address: intent.sourceAddress,
    },
    destination: {
      chain: intent.destinationChain,
      asset: intent.destinationAsset,
      recipient: intent.recipient,
    },
    amounts: {
      amountMode: intent.amountMode as AgentPaymentAmountMode,
      sourceAmount: quote.sourceAmount,
      destinationAmount: quote.destinationAmount,
      destinationMinAmount: quote.destinationMinAmount,
      feeAsset: quote.feeAsset,
      feeAmount: quote.feeAmount,
      maxFeeAmount: quote.maxFeeAmount,
    },
    purpose: intent.purpose,
  };
}

export function mapView(intent: AgentPaymentIntentRow, links: PaymentLinks): AgentPaymentView {
  const summary = mapSummary(intent, links);
  const quote = mapQuote(intent);
  return {
    ...summary,
    grantId: intent.grantId,
    environment: intent.environment,
    resource: intent.resource,
    idempotencyKey: intent.idempotencyKey,
    quote,
    approvalDigest: intent.approvalDigest,
    fundingPlan: (intent.fundingPlan as unknown as AgentPaymentFundingPlan | null) ?? null,
    depositAddress: intent.depositAddress ?? quote.depositAddress,
    refundAddress: intent.refundAddress ?? quote.refundAddress,
    quoteExpiresAt: (intent.quoteExpiresAt ?? intent.expiresAt).toISOString(),
    approvedAt: iso(intent.approvedAt),
    rejectedAt: iso(intent.rejectedAt),
    cancelledAt: iso(intent.cancelledAt),
    completedAt: iso(intent.completedAt),
    refundedAt: iso(intent.refundedAt),
    failedAt: iso(intent.failedAt),
    signedOperationRef: intent.signedOperationRef,
    chainTxHash: intent.chainTxHash,
    dispatchClaimId: intent.dispatchClaimId ?? null,
    reconciliationRequired: intent.status === ("reconciliation_required" as AgentPaymentStatus),
  };
}

export function mapAttempt(attempt: AgentPaymentAttemptRow): AgentPaymentAttemptView {
  return {
    id: attempt.id,
    intentId: attempt.intentId,
    attemptNo: attempt.attemptNo,
    kind: attempt.kind,
    status: attempt.status,
    chainTxHash: attempt.chainTxHash,
    signedOperationRef: attempt.signedOperationRef,
    createdAt: attempt.createdAt.toISOString(),
  };
}

export function mapEvent(event: AgentPaymentEventRow): AgentPaymentAuditEventView {
  const data =
    event.data && typeof event.data === "object" && !Array.isArray(event.data)
      ? (event.data as Record<string, unknown>)
      : {};
  return {
    id: event.id,
    type: event.type,
    actor: event.actor,
    data,
    createdAt: event.createdAt.toISOString(),
  };
}

export function mapDetailView(
  intent: AgentPaymentIntentRow,
  attempts: AgentPaymentAttemptRow[],
  events: AgentPaymentEventRow[],
  links: PaymentLinks,
): AgentPaymentDetailView {
  const view = mapView(intent, links);
  return {
    ...view,
    reconciliationRequired:
      view.reconciliationRequired || attempts.some((a) => a.kind === "reconciliation"),
    attempts: attempts.map(mapAttempt),
    events: events.map(mapEvent),
  };
}

export function mapRequestResult(
  intent: AgentPaymentIntentRow,
  links: PaymentLinks,
): AgentPaymentRequestResult {
  return {
    id: intent.id,
    status: intent.status as AgentPaymentStatus,
    version: intent.version,
    expiresAt: intent.expiresAt.toISOString(),
    approvalUrl: links.approvalUrl(intent.id),
    provider: intent.provider,
    providerVersion: intent.providerVersion,
    privacyMode: intent.privacyMode as AgentPaymentPrivacyMode,
  };
}
