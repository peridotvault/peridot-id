import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AgentPaymentStatus as PrismaAgentPaymentStatus,
  Prisma,
} from "@prisma/client";
import type {
  AgentPaymentCaller,
  ClaimAgentPaymentDispatchResponse,
  AgentPaymentDetailView,
  AgentPaymentFundingPlan,
  AgentPaymentPage,
  AgentPaymentPreflightCheck,
  AgentPaymentPreflightResponse,
  AgentPaymentPrivacyMode,
  AgentPaymentQuoteView,
  AgentPaymentReceipt,
  AgentPaymentAmountMode,
  PaymentProviderPreview,
  AgentPaymentRequestInput,
  AgentPaymentRequestResult,
  AgentPaymentSigningPlan,
  AgentPaymentStatus,
  AgentPaymentSummary,
  AgentPaymentView,
  ApproveAgentPaymentResponse,
} from "@peridotvault/pid-types";
import { randomUUID } from "node:crypto";
import {
  PaymentProviderError,
  PAYMENT_PROVIDER,
  validatePrivacyDisclosure,
  type PaymentFundingPlan,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type PaymentProviderStatus,
  type PaymentQuoteRequest,
} from "../../../../integrations/payments/payment-provider";
import { resolveServiceUrls } from "../../../../shared/app-config";
import { AgentPaymentError, type AgentPaymentsPort } from "../../../../shared/agent-payments";
import { isMcpClientEnabled } from "../../../../shared/mcp-clients";
import { pidNetwork } from "../../../../shared/network";
import { isP2002 } from "../../../../shared/db/prisma-error";
import { SecurityEventService } from "../../../../shared/security/security-event.service";
import {
  AgentPaymentsRepository,
  type AgentPaymentGrantRow,
  type AgentPaymentIntentRow,
  type AgentPaymentSourceRow,
} from "../../repositories/agent-payments/agent-payments.repository";
import {
  AGENT_PAYMENT_DEFAULT_EXPIRY_SECONDS,
  AGENT_PAYMENT_LIST_DEFAULT,
  AGENT_PAYMENT_LIST_MAX,
  AGENT_PAYMENT_MAX_OPEN_PER_CLIENT,
  AGENT_PAYMENT_PREFLIGHT_ENABLED_KEY,
  AGENT_PAYMENTS_ENABLED_KEY,
  APPROVAL_DIGEST_RE,
  CHAIN_TX_HASH_RE,
  RequestValidationError,
  SIGNED_OPERATION_REF_RE,
  canonicalJson,
  computeApprovalDigest,
  isSaneTimestamp,
  normalizeChain,
  normalizeRequest,
  parseUnits,
  providerQuoteFromView,
  quoteViewFromProvider,
  AGENT_PAYMENTS_MOCK_EXECUTION_KEY,
  type NormalizedRequest,
} from "./agent-payments.helpers";
import {
  mapAttempt,
  mapDetailView,
  mapRequestResult,
  mapSummary,
  mapView,
  type PaymentLinks,
} from "./agent-payments.mapper";
import { AgentPaymentGateError, baseUnitsString, boundOperationHash } from "../../../../shared/agent-payment-dispatch";
import { AgentPaymentDispatchGate } from "./agent-payment-dispatch.gate";
import type { AgentPaymentAttemptRow } from "../../repositories/agent-payments/agent-payments.repository";

const OPEN_STATUSES: PrismaAgentPaymentStatus[] = [
  "preparing",
  "pending_approval",
  "approved",
  "submitting",
];

const TERMINAL_REVIEW_STATUSES: PrismaAgentPaymentStatus[] = [
  "expired",
  "cancelled",
  "rejected",
  "failed",
];

const TRACKED_STATUSES: PrismaAgentPaymentStatus[] = [
  "submitting",
  "submitted",
  "settling",
  "reconciliation_required",
];

const FAILED_STATUS_REASON: Record<string, string> = {
  quote_expired: "expired",
  quote_rejected: "failed",
};

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

const PREFLIGHT_DIGITS_RE = /^\d{1,30}$/;
const PREFLIGHT_UNSAFE_RE = /[\u0000-\u001f\u007f]/;
const DISPATCHED_STATUSES: ReadonlySet<string> = new Set([
  "submitting",
  "submitted",
  "settling",
  "reconciliation_required",
]);

const PREFLIGHT_PROVIDER_ERRORS: Record<string, string> = {
  quote_expired: "Provider quote is expired.",
  quote_mismatch: "Provider preview does not match the requested terms.",
  quote_minimum_not_guaranteed: "Provider cannot guarantee the requested recipient amount.",
  unsupported_chain: "Provider does not support the requested chain.",
  unsupported_asset: "Provider does not support the requested asset.",
  unsupported_privacy: "Provider does not support the requested privacy mode.",
  amount_out_of_bounds: "Requested amount is outside provider bounds.",
  unsupported_route: "Provider does not support the requested route.",
  unsupported_deposit_memo: "Provider requires a deposit memo, which is not supported.",
  invalid_request: "Provider rejected the preflight request.",
  invalid_response: "Provider returned an invalid dry quote response.",
  provider_timeout: "Provider dry quote timed out.",
  provider_unavailable: "Provider is temporarily unavailable.",
  provider_network: "Provider dry quote request failed.",
  rate_limited: "Provider rate limited the dry quote request.",
  provider_rejected: "Provider rejected the dry quote request.",
  provider_redirect: "Provider redirect was rejected.",
  provider_auth: "Provider credentials were rejected.",
  provider_config: "Provider is not configured for dry quotes.",
};

function safePreflightProviderError(err: unknown): string {
  if (!(err instanceof PaymentProviderError)) return "Provider dry quote failed.";
  const code = /^[a-z0-9_]{1,64}$/.test(err.code) ? err.code : "provider_error";
  const message = PREFLIGHT_PROVIDER_ERRORS[code] ?? "Provider dry quote failed.";
  return `${message} (${code})`;
}

function boundedPreviewString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max || PREFLIGHT_UNSAFE_RE.test(trimmed)) return null;
  return trimmed;
}

/** Bounded, shape-validated provider preview — never forwards unknown fields. */
function parsePreflightPreview(value: unknown): PaymentProviderPreview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const disclosure = validatePrivacyDisclosure(raw.privacyDisclosure);
  if (!disclosure) return null;
  const sourceChain = boundedPreviewString(raw.sourceChain, 128);
  const sourceAsset = boundedPreviewString(raw.sourceAsset, 256);
  const destinationChain = boundedPreviewString(raw.destinationChain, 128);
  const destinationAsset = boundedPreviewString(raw.destinationAsset, 256);
  const feeAsset = boundedPreviewString(raw.feeAsset, 256);
  const privacyMode = boundedPreviewString(raw.privacyMode, 32);
  const expiresAt = boundedPreviewString(raw.expiresAt, 64);
  if (
    !sourceChain ||
    !sourceAsset ||
    !destinationChain ||
    !destinationAsset ||
    !feeAsset ||
    !privacyMode ||
    !expiresAt ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    typeof raw.routeAvailable !== "boolean"
  ) {
    return null;
  }
  const amounts: Array<string | null> = [
    raw.sourceAmount,
    raw.destinationAmount,
    raw.destinationMinAmount,
    raw.feeAmount,
    raw.maxFeeAmount,
  ].map((v) => (typeof v === "string" && PREFLIGHT_DIGITS_RE.test(v) ? BigInt(v).toString() : null));
  if (amounts.some((v) => v === null)) return null;
  let reason: string | undefined;
  if (raw.reason !== undefined) {
    if (typeof raw.reason !== "string") return null;
    const cleaned = raw.reason.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 128);
    if (cleaned.length > 0) reason = cleaned;
  }
  return {
    sourceChain,
    sourceAsset,
    sourceAmount: amounts[0] as string,
    destinationChain,
    destinationAsset,
    destinationAmount: amounts[1] as string,
    destinationMinAmount: amounts[2] as string,
    feeAsset,
    feeAmount: amounts[3] as string,
    maxFeeAmount: amounts[4] as string,
    privacyMode,
    privacyDisclosure: disclosure,
    expiresAt,
    routeAvailable: raw.routeAvailable,
    ...(reason !== undefined ? { reason } : {}),
  };
}

@Injectable()
export class AgentPaymentsService implements AgentPaymentsPort {
  private readonly logger = new Logger(AgentPaymentsService.name);

  constructor(
    private readonly repo: AgentPaymentsRepository,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly config: ConfigService,
    private readonly security: SecurityEventService,
    private readonly gate: AgentPaymentDispatchGate,
  ) {}

  // ---- MCP seam (identity → shared contract) -----------------------------

  async requestPayment(
    caller: AgentPaymentCaller,
    input: AgentPaymentRequestInput,
  ): Promise<AgentPaymentRequestResult> {
    this.assertEnabled();
    let terms: NormalizedRequest;
    try {
      terms = normalizeRequest(input);
    } catch (err) {
      throw this.validationError(err);
    }
    await this.assertIdentityActiveForAgent(caller.pid);
    // L1: live grant + required scope are enforced before any replay answer.
    const grant = await this.loadGrantOrThrow(caller, "payments:request");
    const idempotencyScope = {
      pid: caller.pid,
      clientId: caller.clientId,
      grantId: caller.grantId,
      environment: this.environment(),
      idempotencyKey: terms.idempotencyKey,
    };
    const existing = await this.repo.findByIdempotency(idempotencyScope);
    if (existing) return this.replayOrResume(existing, terms, grant);

    const source = await this.loadRequestSource(caller.pid, terms, grant);
    const caps = await this.provider.capabilities();
    this.assertProviderExecutable(caps.simulated === true);
    this.assertProviderSupports(caps, terms);

    const now = new Date();
    await this.sweepExpired({ pid: caller.pid, clientId: caller.clientId }, now);
    const requestedExpiry = new Date(now.getTime() + terms.expiresInSeconds * 1000);
    let intent: AgentPaymentIntentRow | null;
    try {
      intent = await this.repo.createIntentWithQuota(
        {
          pid: caller.pid,
          clientId: caller.clientId,
          grantId: caller.grantId,
          resource: this.mcpResource(),
          environment: this.environment(),
          apiOrigin: this.apiOrigin(),
          idempotencyKey: terms.idempotencyKey,
          requestHash: terms.requestHash,
          requestTerms: json(terms.requestTerms),
          status: "preparing",
          version: 1,
          sourceAccountId: source.id,
          sourceAddress: source.address,
          sourceChain: terms.sourceChain,
          sourceAsset: terms.sourceAsset,
          amount: terms.amount,
          amountMode: terms.amountMode,
          destinationChain: terms.destinationChain,
          destinationAsset: terms.destinationAsset,
          recipient: terms.recipient,
          purpose: terms.purpose,
          privacyMode: terms.privacyMode,
          provider: this.provider.name,
          providerVersion: this.provider.version,
          expiresAt: requestedExpiry,
        },
        {
          type: "requested",
          actor: "agent",
          data: {
            idempotencyKey: terms.idempotencyKey,
            requestHash: terms.requestHash,
            sourceChain: terms.sourceChain,
            sourceAsset: terms.sourceAsset,
            destinationChain: terms.destinationChain,
            destinationAsset: terms.destinationAsset,
            amount: terms.amount,
            amountMode: terms.amountMode,
            privacyMode: terms.privacyMode,
          },
        },
        {
          pid: caller.pid,
          clientId: caller.clientId,
          statuses: OPEN_STATUSES,
          maxOpen: AGENT_PAYMENT_MAX_OPEN_PER_CLIENT,
          now,
        },
      );
    } catch (err) {
      if (isP2002(err)) {
        const raced = await this.repo.findByIdempotency(idempotencyScope);
        if (raced) return this.replayOrResume(raced, terms, grant);
      }
      throw err;
    }
    if (!intent) {
      throw new AgentPaymentError(
        "throttled",
        "Too many pending payment requests; retry after the current ones settle or expire",
        "pending_limit",
      );
    }
    await this.security.log(caller.pid, "agent_payment.requested", {
      intentId: intent.id,
      clientId: caller.clientId,
      grantId: caller.grantId,
    });
    return this.quoteIntent(intent, terms, requestedExpiry, source);
  }

  async getPayment(caller: AgentPaymentCaller, id: string): Promise<AgentPaymentSummary> {
    await this.assertAgentRead(caller);
    const intent = await this.repo.findAgentIntent(caller.pid, caller.clientId, caller.grantId, id);
    if (!intent) throw this.notFound();
    const synced = await this.syncIntent(intent);
    return mapSummary(synced, this.links());
  }

  async listPayments(
    caller: AgentPaymentCaller,
    cursor?: string,
    limit?: number,
  ): Promise<AgentPaymentPage> {
    await this.assertAgentRead(caller);
    await this.sweepExpired({ pid: caller.pid, clientId: caller.clientId, grantId: caller.grantId });
    const page = await this.repo.listAgentIntents(
      caller.pid,
      caller.clientId,
      caller.grantId,
      this.validateCursor(cursor),
      this.validateLimit(limit),
    );
    return { items: page.rows.map((row) => mapSummary(row, this.links())), nextCursor: page.nextCursor };
  }

  async getPaymentReceipt(caller: AgentPaymentCaller, id: string): Promise<AgentPaymentReceipt> {
    await this.assertAgentRead(caller);
    const intent = await this.repo.findAgentIntent(caller.pid, caller.clientId, caller.grantId, id);
    if (!intent) throw this.notFound();
    const synced = await this.syncIntent(intent);
    return this.buildReceipt(synced);
  }

  // ---- first-party user REST --------------------------------------------

  async listUserPayments(pid: string, cursor?: string, limit?: number): Promise<AgentPaymentPage> {
    await this.sweepExpired({ pid });
    const page = await this.repo.listUserIntents(
      pid,
      this.validateCursor(cursor),
      this.validateLimit(limit),
    );
    return { items: page.rows.map((row) => mapSummary(row, this.links())), nextCursor: page.nextCursor };
  }

  async getUserPayment(pid: string, id: string): Promise<AgentPaymentDetailView> {
    const intent = await this.repo.findUserIntent(pid, id);
    if (!intent) throw this.notFound();
    const synced = await this.syncIntent(intent);
    const [attempts, events] = await Promise.all([
      this.repo.findAttempts(synced.id),
      this.repo.listEvents(synced.id),
    ]);
    return mapDetailView(synced, attempts, events, this.links());
  }

  async approvePayment(
    pid: string,
    id: string,
    input: { expectedVersion: number; expectedDigest: string },
  ): Promise<ApproveAgentPaymentResponse> {
    let intent = await this.repo.findUserIntent(pid, id);
    if (!intent) throw this.notFound();
    const now = new Date();
    if (intent.status === "pending_approval" && intent.expiresAt.getTime() <= now.getTime()) {
      intent = await this.expireIntent(intent, "pending_approval");
      throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
    }
    if (intent.status === "expired") {
      throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
    }
    if (intent.status !== "pending_approval") {
      throw new AgentPaymentError("conflict", "Payment is not awaiting approval", `status_${intent.status}`);
    }
    if (intent.version !== input.expectedVersion) {
      throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
    }
    if (
      !APPROVAL_DIGEST_RE.test(input.expectedDigest) ||
      !intent.approvalDigest ||
      intent.approvalDigest !== input.expectedDigest
    ) {
      throw new AgentPaymentError("conflict", "Payment terms changed; review again", "digest_mismatch");
    }
    if (intent.quoteExpiresAt && intent.quoteExpiresAt.getTime() <= now.getTime()) {
      intent = await this.expireIntent(intent, "pending_approval");
      throw new AgentPaymentError("conflict", "Payment quote has expired", "expired");
    }
    const quote = this.intentQuote(intent);
    if (!quote || !intent.approvalDigest) {
      throw new AgentPaymentError("conflict", "Payment terms changed; review again", "digest_mismatch");
    }
    if (this.digestForIntent(intent, quote) !== intent.approvalDigest) {
      throw new AgentPaymentError("conflict", "Payment terms changed; review again", "digest_mismatch");
    }
    this.assertProviderExecutable(quote.simulated === true);

    const authIssue = await this.authorizationIssue(intent);
    if (authIssue) {
      await this.cancelIntent(intent, "pending_approval", authIssue);
      throw new AgentPaymentError(
        "capability_error",
        "Payment grant or source is no longer available",
        authIssue,
      );
    }

    let plan: PaymentFundingPlan;
    try {
      plan = await this.provider.prepareFunding(providerQuoteFromView(quote), intent.recipient);
    } catch (err) {
      if (err instanceof PaymentProviderError && err.retryable) {
        if (err.code === "quote_expired") {
          await this.expireIntent(intent, "pending_approval");
          throw new AgentPaymentError("conflict", "Payment quote has expired", "expired");
        }
        throw new AgentPaymentError("capability_error", err.message, err.code);
      }
      const reason = err instanceof PaymentProviderError ? err.code : "prepare_failed";
      await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["pending_approval"],
        expectedVersion: intent.version,
        data: {
          status: "failed",
          failedAt: now,
          outcome: json({ state: "failed", reason }),
        },
        event: { type: "prepare_failed", actor: "system", data: { reason } },
      });
      throw new AgentPaymentError(
        "capability_error",
        "Payment provider cannot prepare this funding",
        reason,
      );
    }
    if (!this.fundingPlanMatchesQuote(plan, quote)) {
      await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["pending_approval"],
        expectedVersion: intent.version,
        data: {
          status: "failed",
          failedAt: now,
          outcome: json({ state: "failed", reason: "funding_plan_mismatch" }),
        },
        event: { type: "prepare_failed", actor: "system", data: { reason: "funding_plan_mismatch" } },
      });
      throw new AgentPaymentError(
        "capability_error",
        "Funding plan does not match the reviewed quote",
        "funding_plan_mismatch",
      );
    }
    const quoteDeadline = new Date(quote.quoteExpiresAt);
    const planDeadline = plan.expiresAt instanceof Date && isSaneTimestamp(plan.expiresAt) ? plan.expiresAt : quoteDeadline;
    const executionExpiresAt = new Date(
      Math.min(intent.expiresAt.getTime(), quoteDeadline.getTime(), planDeadline.getTime()),
    );
    if (executionExpiresAt.getTime() <= now.getTime()) {
      await this.expireIntent(intent, "pending_approval");
      throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
    }
    const fundingPlan: AgentPaymentFundingPlan = {
      intentId: intent.id,
      digest: intent.approvalDigest,
      provider: intent.provider,
      providerVersion: intent.providerVersion,
      simulated: quote.simulated === true,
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
      depositAddress: plan.depositAddress,
      refundAddress: plan.refundAddress,
      recipient: intent.recipient,
      privacyMode: quote.privacyMode,
      expiresAt: executionExpiresAt.toISOString(),
    };
    const updated = await this.repo.transitionIntent({
      id: intent.id,
      pid: intent.pid,
      from: ["pending_approval"],
      expectedVersion: intent.version,
      extraWhere: { expiresAtGt: now },
      data: {
        status: "approved",
        approvedAt: now,
        executionExpiresAt,
        fundingPlan: json(fundingPlan),
      },
      event: {
        type: "approved",
        actor: "user",
        data: { approvalDigest: intent.approvalDigest, version: intent.version + 1 },
      },
    });
    if (!updated) {
      const latest = await this.repo.findById(intent.id);
      if (!latest) throw this.notFound();
      if (latest.version !== intent.version) {
        throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
      }
      if (latest.status === "expired") {
        throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
      }
      throw new AgentPaymentError("conflict", "Payment is not awaiting approval", `status_${latest.status}`);
    }
    await this.security.log(pid, "agent_payment.approved", {
      intentId: intent.id,
      clientId: intent.clientId,
      grantId: intent.grantId,
    });
    const signingPlan: AgentPaymentSigningPlan = { ...fundingPlan, version: updated.version };
    return { payment: mapView(updated, this.links()), signingPlan };
  }

  async rejectPayment(
    pid: string,
    id: string,
    input: { expectedVersion: number },
  ): Promise<AgentPaymentView> {
    const intent = await this.repo.findUserIntent(pid, id);
    if (!intent) throw this.notFound();
    const now = new Date();
    if (intent.dispatchClaimId) {
      throw new AgentPaymentError(
        "conflict",
        "Payment was already dispatched and can no longer be rejected",
        "already_dispatched",
      );
    }
    if (intent.status === "pending_approval" || intent.status === "approved") {
      const deadline =
        intent.status === "approved" && intent.executionExpiresAt
          ? intent.executionExpiresAt
          : intent.expiresAt;
      if (deadline.getTime() <= now.getTime()) {
        await this.expireIntent(intent, intent.status);
        throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
      }
      if (intent.version !== input.expectedVersion) {
        throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
      }
      const rejected = await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["pending_approval", "approved"],
        expectedVersion: input.expectedVersion,
        extraWhere: { expiresAtGt: now },
        data: { status: "rejected", rejectedAt: now },
        event: { type: "rejected", actor: "user", data: { from: intent.status } },
      });
      if (!rejected) {
        const latest = await this.repo.findById(intent.id);
        if (!latest) throw this.notFound();
        if (latest.version !== intent.version) {
          throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
        }
        throw new AgentPaymentError("conflict", "Payment cannot be rejected in its current state", `status_${latest.status}`);
      }
      await this.security.log(pid, "agent_payment.rejected", { intentId: intent.id });
      return mapView(rejected, this.links());
    }
    throw new AgentPaymentError("conflict", "Payment cannot be rejected in its current state", `status_${intent.status}`);
  }

  /**
   * Attach a signed operation reference + chain tx hash to an EXISTING dispatch
   * claim (external-wallet path). Never creates the first attempt/claim and
   * never cancels post-broadcast: already-broadcast payments keep reconciling.
   */
  async submitExecution(
    pid: string,
    id: string,
    input: { expectedVersion: number; signedOperationRef: string; chainTxHash: string; claimId?: string },
  ): Promise<AgentPaymentView> {
    if (!SIGNED_OPERATION_REF_RE.test(input.signedOperationRef ?? "")) {
      throw new AgentPaymentError("validation", "signedOperationRef is invalid", "validation");
    }
    if (!CHAIN_TX_HASH_RE.test(input.chainTxHash ?? "")) {
      throw new AgentPaymentError("validation", "chainTxHash is invalid", "validation");
    }
    const intent = await this.repo.findUserIntent(pid, id);
    if (!intent) throw this.notFound();
    if (input.claimId !== undefined && input.claimId !== intent.dispatchClaimId) {
      throw new AgentPaymentError(
        "conflict",
        "Submission does not match the claimed dispatch attempt",
        "dispatch_claim_mismatch",
      );
    }
    // N5: exact evidence already persisted (including recovered provider
    // evidence on the intent) replays idempotently at any lifecycle stage.
    if (
      intent.chainTxHash &&
      intent.signedOperationRef &&
      intent.chainTxHash === input.chainTxHash &&
      intent.signedOperationRef === input.signedOperationRef
    ) {
      const current = await this.syncIntent(intent);
      return mapView(current, this.links());
    }
    if (
      ["submitting", "submitted", "settling", "reconciliation_required", "completed", "refunded"].includes(
        intent.status,
      )
    ) {
      if (intent.chainTxHash && intent.signedOperationRef) {
        throw new AgentPaymentError("conflict", "Payment was already dispatched", "already_dispatched");
      }
      if (intent.status !== "submitting") {
        throw new AgentPaymentError("conflict", "Payment was already dispatched", "already_dispatched");
      }
    }
    if (TERMINAL_REVIEW_STATUSES.includes(intent.status)) {
      throw new AgentPaymentError("conflict", "Payment is no longer executable", `status_${intent.status}`);
    }
    if (!intent.dispatchClaimId) {
      throw new AgentPaymentError(
        "conflict",
        "Payment dispatch must be claimed before a submission can be attached",
        "dispatch_not_claimed",
      );
    }
    if (input.claimId !== undefined && input.claimId !== intent.dispatchClaimId) {
      throw new AgentPaymentError(
        "conflict",
        "Submission does not match the claimed dispatch attempt",
        "dispatch_claim_mismatch",
      );
    }
    if (intent.status !== "submitting") {
      throw new AgentPaymentError("conflict", "Payment is not awaiting submission", `status_${intent.status}`);
    }
    if (intent.version !== input.expectedVersion) {
      throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
    }
    if (!intent.fundingPlan || !intent.approvalDigest) {
      throw new AgentPaymentError("conflict", "Payment has no bound funding plan", "missing_funding_plan");
    }
    const fundingPlan = intent.fundingPlan as unknown as AgentPaymentFundingPlan;
    if (fundingPlan.digest !== intent.approvalDigest || fundingPlan.intentId !== intent.id) {
      throw new AgentPaymentError("conflict", "Payment funding plan is no longer bound", "digest_mismatch");
    }
    if (!this.submissionMatchesPlan(fundingPlan, input)) {
      throw new AgentPaymentError(
        "capability_error",
        "Submission does not match the approved funding plan",
        "funding_plan_mismatch",
      );
    }
    const now = new Date();
    const completed = await this.repo.completeDispatchClaim({
      id: intent.id,
      pid: intent.pid,
      dispatchClaimId: intent.dispatchClaimId,
      expectedVersion: input.expectedVersion,
      signedOperationRef: input.signedOperationRef,
      chainTxHash: input.chainTxHash,
      now,
    });
    if (!completed) {
      const latest = await this.repo.findById(intent.id);
      if (!latest) throw this.notFound();
      if (
        latest.chainTxHash === input.chainTxHash &&
        latest.signedOperationRef === input.signedOperationRef
      ) {
        return mapView(await this.syncIntent(latest), this.links());
      }
      if (latest.version !== intent.version) {
        throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
      }
      throw new AgentPaymentError("conflict", "Payment was already dispatched", "already_dispatched");
    }
    await this.security.log(pid, "agent_payment.submitted", {
      intentId: intent.id,
      dispatchClaimId: intent.dispatchClaimId,
      chainTxHash: input.chainTxHash,
    });
    const synced = await this.syncIntent(completed.intent);
    return mapView(synced, this.links());
  }

  /**
   * First-party dispatch claim before an external wallet prompts for its own
   * signature (`POST /v1/agent/payments/:id/dispatch`). Atomically validates
   * live state and claims exactly once, returning the claimed attempt + view.
   */
  async claimInjectedDispatch(
    pid: string,
    id: string,
    input: { expectedVersion: number; expectedDigest: string },
  ): Promise<ClaimAgentPaymentDispatchResponse> {
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new AgentPaymentError("validation", "expectedVersion is invalid", "validation");
    }
    if (!APPROVAL_DIGEST_RE.test(input.expectedDigest ?? "")) {
      throw new AgentPaymentError("validation", "expectedDigest is invalid", "validation");
    }
    const preloaded = await this.repo.findUserIntent(pid, id);
    if (!preloaded) throw this.notFound();
    try {
      const claimed = await this.gate.claim({
        pid,
        intentId: id,
        expectedVersion: input.expectedVersion,
        expectedDigest: input.expectedDigest,
      });
      await this.security.log(pid, "agent_payment.dispatch_claimed", {
        intentId: id,
        dispatchClaimId: claimed.claimId,
      });
      return {
        payment: mapView(claimed.intent, this.links()),
        attempt: mapAttempt(claimed.attempt),
      };
    } catch (err) {
      if (err instanceof AgentPaymentGateError) {
        if (err.reason === "expired" && preloaded.status === "approved") {
          await this.expireIntent(preloaded, "approved");
        }
        if (err.code === "not_found") throw this.notFound();
        throw new AgentPaymentError(err.code, err.message, err.reason);
      }
      throw err;
    }
  }

  /**
   * H3: claim-bound live dispatch check (`POST /:id/dispatch/check`). Runs the
   * full live dispatch policy without changing claim state. The wallet calls
   * this immediately before invoking ANY signer (after connect/chain-switch/
   * fee waits). After the signer has run and broadcast, a later policy change
   * cannot recall the transaction — this is the last enforceable boundary.
   */
  async checkInjectedDispatch(
    pid: string,
    id: string,
    input: { claimId: string },
  ): Promise<{ ok: true }> {
    if (typeof input.claimId !== "string" || !/^[A-Za-z0-9._:-]{1,64}$/.test(input.claimId)) {
      throw new AgentPaymentError("validation", "claimId is invalid", "validation");
    }
    try {
      await this.gate.checkClaim({ pid, intentId: id, claimId: input.claimId });
      return { ok: true };
    } catch (err) {
      if (err instanceof AgentPaymentGateError) {
        if (err.code === "not_found") throw this.notFound();
        throw new AgentPaymentError(err.code, err.message, err.reason);
      }
      throw err;
    }
  }

  /**
   * N3: external-wallet pre-signer admission. The wallet calls this immediately
   * after `/dispatch/check` and BEFORE invoking the wallet signer. Atomically
   * binds the claim to the operation descriptor and records send admission so
   * a concurrent /abandon conflicts; only pre-admission abandon can win.
   */
  async admitInjectedDispatch(
    pid: string,
    id: string,
    input: { claimId: string; expectedVersion: number; operation: string },
  ): Promise<{ ok: true }> {
    if (typeof input.claimId !== "string" || !/^[A-Za-z0-9._:-]{1,64}$/.test(input.claimId)) {
      throw new AgentPaymentError("validation", "claimId is invalid", "validation");
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new AgentPaymentError("validation", "expectedVersion is invalid", "validation");
    }
    if (typeof input.operation !== "string" || !/^[A-Za-z0-9._:/+=-]{8,512}$/.test(input.operation)) {
      throw new AgentPaymentError("validation", "operation is invalid", "validation");
    }
    try {
      await this.gate.admitOperation({
        pid,
        intentId: id,
        claimId: input.claimId,
        expectedVersion: input.expectedVersion,
        operationHash: boundOperationHash(["external_admit", "v1", input.operation]),
        operation: { kind: "external", operation: input.operation },
      });
    } catch (err) {
      if (err instanceof AgentPaymentGateError) {
        if (err.code === "not_found") throw this.notFound();
        throw new AgentPaymentError(err.code, err.message, err.reason);
      }
      throw err;
    }
    await this.security.log(pid, "agent_payment.dispatch_admitted", {
      intentId: id,
      dispatchClaimId: input.claimId,
    });
    return { ok: true };
  }

  /**
   * H2.4/N3: pre-signature cancellation after a claim. Only the closed
   * `signer_rejected` reason is accepted, and ONLY while no signed operation
   * has been admitted. Post-admission reports are a cancellation incident in
   * audit and leave the claim submitting for reconciliation — never failed and
   * never quota-released as unfunded.
   */
  async abandonInjectedDispatch(
    pid: string,
    id: string,
    input: { claimId: string; expectedVersion: number; reason: string },
  ): Promise<AgentPaymentView> {
    if (input.reason !== "signer_rejected") {
      throw new AgentPaymentError("validation", "reason is invalid", "validation");
    }
    if (typeof input.claimId !== "string" || !/^[A-Za-z0-9._:-]{1,64}$/.test(input.claimId)) {
      throw new AgentPaymentError("validation", "claimId is invalid", "validation");
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new AgentPaymentError("validation", "expectedVersion is invalid", "validation");
    }
    const abandoned = await this.gate.abandon({
      pid,
      intentId: id,
      claimId: input.claimId,
      expectedVersion: input.expectedVersion,
    });
    if (!abandoned) {
      const latest = await this.repo.findUserIntent(pid, id);
      if (!latest) throw this.notFound();
      if (latest.dispatchClaimId && latest.dispatchClaimId !== input.claimId) {
        throw new AgentPaymentError("conflict", "Payment dispatch claim does not match", "dispatch_claim_mismatch");
      }
      const recordedIncident =
        latest.dispatchClaimId === input.claimId
          ? await this.repo.recordDispatchAbandonmentIncident({
              id,
              pid,
              dispatchClaimId: input.claimId,
              now: new Date(),
            })
          : false;
      if (recordedIncident) {
        await this.security.log(pid, "agent_payment.abandonment_reported", {
          intentId: id,
          dispatchClaimId: input.claimId,
          reason: "signer_rejected",
          disposition: "admitted_incident",
        });
        throw new AgentPaymentError(
          "conflict",
          "A signed operation was already admitted — the payment stays pending reconciliation",
          "operation_admitted",
        );
      }
      if (latest.status !== "submitting") {
        throw new AgentPaymentError("conflict", "Payment is not awaiting a signature", `status_${latest.status}`);
      }
      if (latest.version !== input.expectedVersion) {
        throw new AgentPaymentError("conflict", "Payment version is stale", "stale_version");
      }
      throw new AgentPaymentError("conflict", "Payment dispatch claim is no longer active", "already_dispatched");
    }
    if (abandoned.status === "admitted") {
      await this.security.log(pid, "agent_payment.abandonment_reported", {
        intentId: id,
        dispatchClaimId: input.claimId,
        reason: "signer_rejected",
        disposition: "admitted_incident",
      });
      throw new AgentPaymentError(
        "conflict",
        "A signed operation was already admitted — the payment stays pending reconciliation",
        "operation_admitted",
      );
    }
    await this.security.log(pid, "agent_payment.failed", {
      intentId: id,
      dispatchClaimId: input.claimId,
      reason: "signer_rejected",
    });
    return mapView(abandoned.intent, this.links());
  }

  async getUserReceipt(pid: string, id: string): Promise<AgentPaymentReceipt> {
    const intent = await this.repo.findUserIntent(pid, id);
    if (!intent) throw this.notFound();
    const synced = await this.syncIntent(intent);
    return this.buildReceipt(synced);
  }

  /**
   * Read-only preflight for a reviewable intent (PRD §5.5). Never writes the
   * intent, emits events, bumps versions, changes quotes/digests, allocates a
   * deposit or calls notifyDeposit. Advisory only: not an approval or dispatch.
   */
  async preflightUserPayment(pid: string, id: string): Promise<AgentPaymentPreflightResponse> {
    if (!this.preflightEnabled()) {
      throw new AgentPaymentError("feature_disabled", "Payment preflight is disabled", "preflight_disabled");
    }
    const intent = await this.repo.findUserIntent(pid, id);
    if (!intent) throw this.notFound();
    const now = new Date();
    if (intent.status === "expired") {
      throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
    }
    const reviewable = intent.status === "pending_approval" || intent.status === "approved";
    if (!reviewable) {
      if (intent.dispatchClaimId || DISPATCHED_STATUSES.has(intent.status)) {
        throw new AgentPaymentError("conflict", "Payment has already been dispatched", "already_dispatched");
      }
      throw new AgentPaymentError("conflict", "Payment is not awaiting review", `status_${intent.status}`);
    }
    if (intent.expiresAt.getTime() <= now.getTime()) {
      throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
    }
    const quote = this.intentQuote(intent);
    const amountMode = intent.amountMode as AgentPaymentAmountMode;
    if (!quote || (amountMode !== "exact_in" && amountMode !== "exact_out")) {
      throw new AgentPaymentError("conflict", "Payment quote is unavailable", "quote_unavailable");
    }
    const amount = baseUnitsString(intent.amount);
    const request: PaymentQuoteRequest = {
      sourceChain: intent.sourceChain,
      sourceAsset: intent.sourceAsset,
      sourceAddress: intent.sourceAddress,
      destinationChain: intent.destinationChain,
      destinationAsset: intent.destinationAsset,
      recipient: intent.recipient,
      amount,
      amountMode,
      privacyMode: intent.privacyMode,
      refundAddress: quote.refundAddress,
    };

    const checks: AgentPaymentPreflightCheck[] = [];
    const add = (
      checkId: string,
      label: string,
      status: AgentPaymentPreflightCheck["status"],
      detail?: string,
    ): void => {
      checks.push({ id: checkId, label, status, ...(detail !== undefined ? { detail } : {}) });
    };

    const quoteExpiresMs = Date.parse(quote.quoteExpiresAt);
    if (Number.isFinite(quoteExpiresMs) && quoteExpiresMs > now.getTime()) {
      add("quote_not_expired", "Frozen quote is not expired", "pass", `Quote valid until ${quote.quoteExpiresAt}.`);
    } else {
      add("quote_not_expired", "Frozen quote is not expired", "fail", "The frozen quote has expired.");
    }

    const storedDisclosure = validatePrivacyDisclosure(quote.privacyDisclosure);
    if (storedDisclosure) {
      add("privacy_disclosure", "Privacy disclosure is present and valid", "pass");
    } else {
      add(
        "privacy_disclosure",
        "Privacy disclosure is present and valid",
        "fail",
        "The stored quote privacy disclosure is missing or invalid.",
      );
    }

    let caps: PaymentProviderCapabilities | null = null;
    try {
      caps = await this.provider.capabilities();
    } catch {
      add(
        "provider_capabilities",
        "Provider capabilities are available",
        "fail",
        "Provider capabilities could not be loaded.",
      );
    }

    let preview: PaymentProviderPreview | undefined;
    if (caps) {
      const routeSupported =
        caps.chains.includes(intent.sourceChain) &&
        caps.chains.includes(intent.destinationChain) &&
        caps.assets.includes(intent.sourceAsset) &&
        caps.assets.includes(intent.destinationAsset);
      add(
        "provider_route",
        "Provider supports the frozen route",
        routeSupported ? "pass" : "fail",
        routeSupported ? undefined : "Provider no longer supports the frozen chain or asset.",
      );

      let amountSupported = false;
      try {
        const value = BigInt(amount);
        amountSupported = value >= BigInt(caps.minAmount) && value <= BigInt(caps.maxAmount);
      } catch {
        amountSupported = false;
      }
      add(
        "provider_amount",
        "Provider supports the frozen amount",
        amountSupported ? "pass" : "fail",
        amountSupported ? undefined : "The frozen amount is outside provider bounds.",
      );

      const privacySupported = caps.privacyModes.includes(intent.privacyMode);
      add(
        "provider_privacy_mode",
        "Provider supports the requested privacy mode",
        privacySupported ? "pass" : "fail",
        privacySupported ? undefined : "Provider no longer supports the requested privacy mode.",
      );

      const supportsDryQuote = caps.supportsDryQuote === true && typeof this.provider.dryQuote === "function";
      if (!supportsDryQuote) {
        add(
          "provider_dry_quote",
          "Provider dry quote",
          "skipped",
          "Provider does not support read-only dry quotes; route preflight is unavailable.",
        );
      } else {
        try {
          const rawPreview = await this.provider.dryQuote!(request);
          const parsed = parsePreflightPreview(rawPreview);
          if (!parsed) {
            add(
              "provider_dry_quote",
              "Provider dry quote",
              "fail",
              "Provider returned an invalid dry quote preview.",
            );
          } else {
            preview = parsed;
            add("provider_dry_quote", "Provider dry quote", "pass", "Provider returned a read-only preview.");
            add(
              "route_available",
              "Route is available",
              parsed.routeAvailable ? "pass" : "fail",
              parsed.routeAvailable
                ? undefined
                : `Provider reports the route is unavailable${parsed.reason ? `: ${parsed.reason}` : "."}`,
            );
            const mismatch = this.previewQuoteMismatch(parsed, quote, amount, amountMode);
            add(
              "preview_matches_quote",
              "Provider preview matches the frozen quote",
              mismatch === null ? "pass" : "fail",
              mismatch ?? undefined,
            );
          }
        } catch (err) {
          add("provider_dry_quote", "Provider dry quote", "fail", safePreflightProviderError(err));
        }
      }
    }

    const ok = checks.every((check) => check.status !== "fail");
    return {
      ok,
      readOnly: true,
      checks,
      ...(preview ? { preview } : {}),
    };
  }

  /** Returns a bounded mismatch reason, or null when the preview matches the frozen quote. */
  private previewQuoteMismatch(
    preview: PaymentProviderPreview,
    quote: AgentPaymentQuoteView,
    amount: string,
    amountMode: AgentPaymentAmountMode,
  ): string | null {
    if (
      preview.sourceChain !== quote.sourceChain ||
      preview.sourceAsset !== quote.sourceAsset ||
      preview.destinationChain !== quote.destinationChain ||
      preview.destinationAsset !== quote.destinationAsset ||
      preview.privacyMode !== quote.privacyMode
    ) {
      return "Provider preview route or privacy mode does not match the frozen quote.";
    }
    if (
      preview.sourceAmount !== quote.sourceAmount ||
      preview.destinationAmount !== quote.destinationAmount ||
      preview.destinationMinAmount !== quote.destinationMinAmount
    ) {
      return "Provider preview amounts do not match the frozen quote.";
    }
    if (
      preview.feeAsset !== quote.feeAsset ||
      preview.feeAmount !== quote.feeAmount ||
      preview.maxFeeAmount !== quote.maxFeeAmount
    ) {
      return "Provider preview fees do not match the frozen quote.";
    }
    if (!validatePrivacyDisclosure(preview.privacyDisclosure)) {
      return "Provider preview privacy disclosure is invalid.";
    }
    const requested = BigInt(amount);
    if (amountMode === "exact_in") {
      if (BigInt(preview.sourceAmount) !== requested) {
        return "Provider preview source amount does not match the requested amount.";
      }
    } else if (BigInt(preview.destinationMinAmount) < requested) {
      return "Provider preview cannot guarantee the requested recipient amount.";
    }
    return null;
  }

  // ---- internals: request + quote ---------------------------------------

  private async replayOrResume(
    intent: AgentPaymentIntentRow,
    terms: NormalizedRequest,
    grant: AgentPaymentGrantRow,
  ): Promise<AgentPaymentRequestResult> {
    if (intent.requestHash !== terms.requestHash) {
      throw new AgentPaymentError(
        "conflict",
        "Idempotency key was already used with different payment terms",
        "idempotency_mismatch",
      );
    }
    if (intent.status !== "preparing") {
      return mapRequestResult(intent, this.links());
    }
    const now = new Date();
    if (intent.expiresAt.getTime() <= now.getTime()) {
      const failed = await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["preparing"],
        expectedVersion: intent.version,
        data: { status: "failed", failedAt: now, outcome: json({ state: "failed", reason: "expired_before_quote" }) },
        event: { type: "failed", actor: "system", data: { reason: "expired_before_quote" } },
      });
      if (failed) throw new AgentPaymentError("conflict", "Payment request has expired", "expired");
      const latest = await this.repo.findById(intent.id);
      if (latest) return mapRequestResult(latest, this.links());
      throw this.notFound();
    }
    const source = await this.loadRequestSource(intent.pid, terms, grant);
    const caps = await this.provider.capabilities();
    this.assertProviderExecutable(caps.simulated === true);
    this.assertProviderSupports(caps, terms);
    return this.quoteIntent(intent, terms, intent.expiresAt, source);
  }

  private async quoteIntent(
    intent: AgentPaymentIntentRow,
    terms: NormalizedRequest,
    requestedExpiry: Date,
    source: AgentPaymentSourceRow,
  ): Promise<AgentPaymentRequestResult> {
    const quoteRequest: PaymentQuoteRequest = {
      sourceChain: terms.sourceChain,
      sourceAsset: terms.sourceAsset,
      sourceAddress: source.address,
      destinationChain: terms.destinationChain,
      destinationAsset: terms.destinationAsset,
      recipient: terms.recipient,
      amount: terms.amount,
      amountMode: terms.amountMode,
      privacyMode: terms.privacyMode,
      refundAddress: source.address,
    };
    const caps = await this.provider.capabilities();
    this.assertProviderExecutable(caps.simulated === true);
    let quote;
    try {
      quote = await this.provider.quote(quoteRequest);
    } catch (err) {
      if (err instanceof PaymentProviderError && !err.retryable) {
        await this.repo.transitionIntent({
          id: intent.id,
          pid: intent.pid,
          from: ["preparing"],
          expectedVersion: intent.version,
          data: { status: "failed", failedAt: new Date(), outcome: json({ state: "failed", reason: err.code }) },
          event: { type: "quote_rejected", actor: "system", data: { reason: err.code } },
        });
        throw new AgentPaymentError("capability_error", err.message, err.code);
      }
      // Transient/timeout: leave `preparing` so an identical retry can recover.
      throw new AgentPaymentError("capability_error", "Payment quote is temporarily unavailable", "provider_unavailable");
    }
    const now = new Date();
    try {
      this.validateQuote(quote, terms, source, now);
    } catch (err) {
      const reason = err instanceof RequestValidationError ? err.message : "quote_rejected";
      await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["preparing"],
        expectedVersion: intent.version,
        data: { status: "failed", failedAt: now, outcome: json({ state: "failed", reason }) },
        event: { type: "quote_rejected", actor: "system", data: { reason } },
      });
      throw new AgentPaymentError("capability_error", reason, "quote_rejected");
    }
    const expiresAt = new Date(Math.min(requestedExpiry.getTime(), quote.expiresAt.getTime()));
    if (expiresAt.getTime() <= now.getTime()) {
      await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["preparing"],
        expectedVersion: intent.version,
        data: { status: "failed", failedAt: now, outcome: json({ state: "failed", reason: "quote_expired" }) },
        event: { type: "quote_rejected", actor: "system", data: { reason: "quote_expired" } },
      });
      throw new AgentPaymentError("capability_error", "Payment quote is already expired", "quote_expired");
    }
    const quoteView = quoteViewFromProvider(quote, this.provider.name, this.provider.version, caps.simulated === true);
    const digest = this.digestFrom(intent, quoteView, expiresAt.toISOString());
    const updated = await this.repo.transitionIntent({
      id: intent.id,
      pid: intent.pid,
      from: ["preparing"],
      expectedVersion: intent.version,
      data: {
        status: "pending_approval",
        provider: this.provider.name,
        providerVersion: this.provider.version,
        providerQuoteId: quote.quoteId,
        providerQuoteVersion: quote.quoteVersion,
        providerRef: quote.providerRef,
        quote: json(quoteView),
        depositAddress: quote.depositAddress,
        refundAddress: quote.refundAddress,
        feeAsset: quote.feeAsset,
        feeAmount: quote.feeAmount,
        maxFeeAmount: quote.maxFeeAmount,
        sourceAmount: quote.sourceAmount,
        destinationAmount: quote.destinationAmount,
        destinationMinAmount: quote.destinationMinAmount,
        approvalDigest: digest,
        quoteExpiresAt: quote.expiresAt,
        expiresAt,
      },
      event: {
        type: "quote_accepted",
        actor: "system",
        data: {
          provider: this.provider.name,
          providerVersion: this.provider.version,
          quoteVersion: quote.quoteVersion,
          approvalDigest: digest,
        },
      },
    });
    if (updated) return mapRequestResult(updated, this.links());
    const latest = await this.repo.findById(intent.id);
    if (latest) return mapRequestResult(latest, this.links());
    throw this.notFound();
  }

  private validateQuote(
    quote: Awaited<ReturnType<PaymentProvider["quote"]>>,
    terms: NormalizedRequest,
    source: AgentPaymentSourceRow,
    now: Date,
  ): void {
    if (
      quote.sourceChain !== terms.sourceChain ||
      quote.destinationChain !== terms.destinationChain ||
      quote.sourceAsset !== terms.sourceAsset ||
      quote.destinationAsset !== terms.destinationAsset ||
      quote.privacyMode !== terms.privacyMode
    ) {
      throw new RequestValidationError("Quote does not match the requested route");
    }
    if (quote.refundAddress !== source.address) {
      throw new RequestValidationError("Quote refund address does not match the owned source");
    }
    const sourceAmount = parseUnits(quote.sourceAmount, "quote.sourceAmount");
    const destinationAmount = parseUnits(quote.destinationAmount, "quote.destinationAmount");
    const destinationMinAmount = parseUnits(quote.destinationMinAmount, "quote.destinationMinAmount");
    parseUnits(quote.feeAmount, "quote.feeAmount");
    parseUnits(quote.maxFeeAmount, "quote.maxFeeAmount");
    if (destinationMinAmount <= 0n || destinationAmount < destinationMinAmount) {
      throw new RequestValidationError("Quote cannot guarantee a recipient amount");
    }
    const requested = BigInt(terms.amount);
    if (terms.amountMode === "exact_in" && sourceAmount !== requested) {
      throw new RequestValidationError("Quote source amount does not match the requested amount");
    }
    if (terms.amountMode === "exact_out" && destinationMinAmount < requested) {
      throw new RequestValidationError("Quote cannot guarantee the requested recipient amount");
    }
    if (!validatePrivacyDisclosure(quote.privacyDisclosure)) {
      throw new RequestValidationError("Quote privacy disclosure is invalid");
    }
    if (!isSaneTimestamp(quote.expiresAt) || quote.expiresAt.getTime() <= now.getTime()) {
      throw new RequestValidationError("Quote is already expired");
    }
  }

  private fundingPlanMatchesQuote(plan: PaymentFundingPlan, quote: AgentPaymentQuoteView): boolean {
    return (
      !!plan &&
      plan.providerRef === quote.providerRef &&
      plan.quoteId === quote.providerQuoteId &&
      plan.sourceChain === quote.sourceChain &&
      plan.sourceAsset === quote.sourceAsset &&
      plan.sourceAmount === quote.sourceAmount &&
      plan.destinationChain === quote.destinationChain &&
      plan.destinationAsset === quote.destinationAsset &&
      plan.destinationAmount === quote.destinationAmount &&
      plan.destinationMinAmount === quote.destinationMinAmount &&
      plan.feeAsset === quote.feeAsset &&
      plan.feeAmount === quote.feeAmount &&
      plan.maxFeeAmount === quote.maxFeeAmount &&
      plan.depositAddress === quote.depositAddress &&
      plan.refundAddress === quote.refundAddress
    );
  }

  private intentQuote(intent: AgentPaymentIntentRow): AgentPaymentQuoteView | null {
    if (!intent.quote || typeof intent.quote !== "object" || Array.isArray(intent.quote)) return null;
    const quote = intent.quote as unknown as AgentPaymentQuoteView;
    if (typeof quote.providerRef !== "string" || typeof quote.depositAddress !== "string") return null;
    return quote;
  }

  private digestForIntent(intent: AgentPaymentIntentRow, quote: AgentPaymentQuoteView): string {
    return this.digestFrom(intent, quote, intent.expiresAt.toISOString());
  }

  private digestFrom(
    intent: AgentPaymentIntentRow,
    quote: AgentPaymentQuoteView,
    expiresAtIso: string,
  ): string {
    return computeApprovalDigest({
      intentId: intent.id,
      pid: intent.pid,
      clientId: intent.clientId,
      grantId: intent.grantId,
      resource: intent.resource,
      environment: intent.environment,
      apiOrigin: intent.apiOrigin,
      sourceAccountId: intent.sourceAccountId,
      sourceAddress: intent.sourceAddress,
      sourceChain: intent.sourceChain,
      sourceAsset: intent.sourceAsset,
      destinationChain: intent.destinationChain,
      destinationAsset: intent.destinationAsset,
      recipient: intent.recipient,
      purpose: intent.purpose,
      amountMode: intent.amountMode,
      amount: baseUnitsString(intent.amount),
      sourceAmount: quote.sourceAmount,
      destinationAmount: quote.destinationAmount,
      destinationMinAmount: quote.destinationMinAmount,
      feeAsset: quote.feeAsset,
      feeAmount: quote.feeAmount,
      maxFeeAmount: quote.maxFeeAmount,
      provider: intent.provider,
      providerVersion: intent.providerVersion,
      providerQuoteId: quote.providerQuoteId,
      providerQuoteVersion: quote.quoteVersion,
      providerRef: quote.providerRef,
      depositAddress: quote.depositAddress,
      refundAddress: quote.refundAddress,
      privacyMode: quote.privacyMode,
      quoteExpiresAt: quote.quoteExpiresAt,
      expiresAt: expiresAtIso,
    });
  }

  // ---- internals: authorization -----------------------------------------

  private async assertIdentityActiveForAgent(pid: string): Promise<void> {
    const status = await this.repo.findIdentityStatus(pid);
    if (status !== "active") {
      throw new AgentPaymentError("capability_error", "Identity is not active", "identity_inactive");
    }
  }

  private clientEnabled(clientId: string): boolean {
    return isMcpClientEnabled(this.config.get<string>("MCP_OAUTH_CLIENTS"), clientId);
  }

  private async loadGrantOrThrow(
    caller: AgentPaymentCaller,
    requiredScope: "payments:request",
  ): Promise<AgentPaymentGrantRow> {
    const grant = await this.repo.findGrant(caller.grantId);
    if (
      (caller.scopes !== undefined && !caller.scopes.includes(requiredScope)) ||
      !this.clientEnabled(caller.clientId) ||
      !grant ||
      grant.status !== "active" ||
      grant.pid !== caller.pid ||
      grant.clientId !== caller.clientId ||
      grant.resource !== this.mcpResource() ||
      !grant.scopes.includes(requiredScope)
    ) {
      throw new AgentPaymentError(
        "capability_error",
        "Payment grant is no longer active or sufficient",
        "grant_unavailable",
      );
    }
    return grant;
  }

  private async assertAgentRead(caller: AgentPaymentCaller): Promise<void> {
    const status = await this.repo.findIdentityStatus(caller.pid);
    const grant = await this.repo.findGrant(caller.grantId);
    if (
      (caller.scopes !== undefined && !caller.scopes.includes("payments:read")) ||
      status !== "active" ||
      !this.clientEnabled(caller.clientId) ||
      !grant ||
      grant.status !== "active" ||
      grant.pid !== caller.pid ||
      grant.clientId !== caller.clientId ||
      grant.resource !== this.mcpResource() ||
      !grant.scopes.includes("payments:read")
    ) {
      // Non-disclosing: wrong owner/connection looks identical to a missing id.
      throw this.notFound();
    }
  }

  private async loadRequestSource(
    pid: string,
    terms: Pick<NormalizedRequest, "sourceRef" | "sourceChain">,
    grant: AgentPaymentGrantRow,
  ): Promise<AgentPaymentSourceRow> {
    const source = await this.repo.findSourceAccount(pid, terms.sourceRef);
    if (!source) throw new AgentPaymentError("not_found", "Payment source not found");
    if (!grant.accountIds.includes(source.id)) {
      throw new AgentPaymentError(
        "capability_error",
        "Payment source is not selected in this grant",
        "source_not_granted",
      );
    }
    if (source.status !== "active") {
      throw new AgentPaymentError("capability_error", "Payment source is not active", "source_inactive");
    }
    if (!source.chain.isActive) {
      throw new AgentPaymentError("capability_error", "Payment source chain is not active", "source_chain_inactive");
    }
    let chain: string;
    try {
      chain = normalizeChain(`${source.chain.namespace}:${source.chain.reference}`, "sourceChain");
    } catch {
      throw new AgentPaymentError("capability_error", "Payment source chain is invalid", "source_chain_invalid");
    }
    if (chain !== terms.sourceChain) {
      throw new AgentPaymentError(
        "capability_error",
        "Source chain does not match the selected payment source",
        "source_chain_mismatch",
      );
    }
    return source;
  }

  private assertProviderSupports(caps: PaymentProviderCapabilities, terms: NormalizedRequest): void {
    if (!caps.chains.includes(terms.sourceChain) || !caps.chains.includes(terms.destinationChain)) {
      throw new AgentPaymentError("capability_error", "Chain is not supported by the payment provider", "unsupported_chain");
    }
    if (!caps.assets.includes(terms.sourceAsset) || !caps.assets.includes(terms.destinationAsset)) {
      throw new AgentPaymentError("capability_error", "Asset is not supported by the payment provider", "unsupported_asset");
    }
    if (!caps.privacyModes.includes(terms.privacyMode)) {
      throw new AgentPaymentError("capability_error", "Privacy mode is not supported by the payment provider", "unsupported_privacy");
    }
    const amount = BigInt(terms.amount);
    if (amount < BigInt(caps.minAmount) || amount > BigInt(caps.maxAmount)) {
      throw new AgentPaymentError("capability_error", "Amount is outside payment limits", "amount_out_of_bounds");
    }
  }

  /**
   * Expire elapsed review/preparing reservations so they stop blocking the
   * pending cap. Never touches uncertain funded attempts.
   */
  private async sweepExpired(
    scope: { pid: string; clientId?: string; grantId?: string },
    now = new Date(),
  ): Promise<void> {
    const rows = await this.repo.findElapsedOpenIntents({
      ...scope,
      now,
      limit: 100,
    });
    for (const row of rows) {
      if (row.status === "preparing") {
        await this.repo.transitionIntent({
          id: row.id,
          pid: row.pid,
          from: ["preparing"],
          expectedVersion: row.version,
          data: {
            status: "failed",
            failedAt: now,
            outcome: json({ state: "failed", reason: "expired_before_quote" }),
          },
          event: { type: "failed", actor: "system", data: { reason: "expired_before_quote" } },
        });
      } else if (row.status === "pending_approval" || row.status === "approved") {
        await this.expireIntent(row, row.status);
      }
    }
  }

  private assertProviderExecutable(simulated: boolean): void {
    if (simulated && !this.mockExecutionEnabled()) {
      throw new AgentPaymentError(
        "capability_error",
        "Simulated payment providers cannot fund real transfers",
        "simulated_provider",
      );
    }
  }

  private submissionMatchesPlan(
    plan: AgentPaymentFundingPlan,
    input: { signedOperationRef: string; chainTxHash: string },
  ): boolean {
    if (plan.sourceChain.startsWith("eip155:")) {
      const reference = plan.sourceChain.slice("eip155:".length);
      return input.signedOperationRef === `evm:${reference}:${input.chainTxHash}`;
    }
    if (plan.sourceChain.startsWith("solana:")) {
      return input.signedOperationRef === `solana:${input.chainTxHash}`;
    }
    return false;
  }

  /** Live recheck before approval/dispatch: identity, grant scope/source selection, source ownership. */
  private async authorizationIssue(intent: AgentPaymentIntentRow): Promise<string | null> {
    const status = await this.repo.findIdentityStatus(intent.pid);
    if (status !== "active") return "identity_inactive";
    const grant = await this.repo.findGrant(intent.grantId);
    if (
      !this.clientEnabled(intent.clientId) ||
      !grant ||
      grant.status !== "active" ||
      grant.pid !== intent.pid ||
      grant.clientId !== intent.clientId ||
      grant.resource !== intent.resource ||
      !grant.scopes.includes("payments:request") ||
      !grant.accountIds.includes(intent.sourceAccountId)
    ) {
      return "grant_unavailable";
    }
    const source = await this.repo.findSourceAccount(intent.pid, intent.sourceAccountId);
    if (!source || source.status !== "active" || !source.chain.isActive) return "source_unavailable";
    try {
      const chain = normalizeChain(`${source.chain.namespace}:${source.chain.reference}`, "sourceChain");
      if (chain !== intent.sourceChain) return "source_unavailable";
    } catch {
      return "source_unavailable";
    }
    return null;
  }

  private async expireIntent(
    intent: AgentPaymentIntentRow,
    from: PrismaAgentPaymentStatus,
  ): Promise<AgentPaymentIntentRow> {
    const expired = await this.repo.transitionIntent({
      id: intent.id,
      pid: intent.pid,
      from: [from],
      expectedVersion: intent.version,
      data: { status: "expired" },
      event: { type: "expired", actor: "system", data: { from } },
    });
    if (expired) {
      await this.security.log(intent.pid, "agent_payment.expired", { intentId: intent.id, from });
      return expired;
    }
    const latest = await this.repo.findById(intent.id);
    if (!latest) throw this.notFound();
    return latest;
  }

  private async cancelIntent(
    intent: AgentPaymentIntentRow,
    from: PrismaAgentPaymentStatus,
    reason: string,
  ): Promise<void> {
    const cancelled = await this.repo.transitionIntent({
      id: intent.id,
      pid: intent.pid,
      from: [from],
      expectedVersion: intent.version,
      data: { status: "cancelled", cancelledAt: new Date() },
      event: { type: "cancelled", actor: "system", data: { reason } },
    });
    if (cancelled) {
      await this.security.log(intent.pid, "agent_payment.cancelled", { intentId: intent.id, reason });
    }
  }

  // ---- internals: provider reconciliation --------------------------------

  private async syncIntent(initial: AgentPaymentIntentRow): Promise<AgentPaymentIntentRow> {
    let intent = initial;
    const now = new Date();
    if (intent.status === "preparing" && intent.expiresAt.getTime() <= now.getTime()) {
      const failed = await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["preparing"],
        expectedVersion: intent.version,
        data: { status: "failed", failedAt: now, outcome: json({ state: "failed", reason: "expired_before_quote" }) },
        event: { type: "failed", actor: "system", data: { reason: "expired_before_quote" } },
      });
      const latest = failed ?? (await this.repo.findById(intent.id));
      if (latest) intent = latest;
    }
    if (intent.status === "pending_approval" || intent.status === "approved") {
      const deadline =
        intent.status === "approved" && intent.executionExpiresAt
          ? new Date(Math.min(intent.executionExpiresAt.getTime(), intent.expiresAt.getTime()))
          : intent.expiresAt;
      if (deadline.getTime() <= now.getTime()) {
        intent = await this.expireIntent(intent, intent.status);
      }
    }
    if (intent.status === "submitting" && intent.chainTxHash) {
      const submitted = await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["submitting"],
        expectedVersion: intent.version,
        data: { status: "submitted" },
        event: { type: "submitted", actor: "user", data: { chainTxHash: intent.chainTxHash } },
      });
      if (submitted) {
        intent = submitted;
        await this.repo.updateLatestDispatchAttempt(intent.id, "submitted");
      } else {
        const latest = await this.repo.findById(intent.id);
        if (latest) intent = latest;
      }
    }
    const tracked = TRACKED_STATUSES.includes(intent.status);
    const terminalReview = TERMINAL_REVIEW_STATUSES.includes(intent.status);
    if (!tracked && !terminalReview) return intent;
    // Recovery refs: an unresolved claim may only have its attempt-persisted refs.
    const claimAttempt =
      intent.status === "submitting" ? await this.repo.findLatestDispatchAttempt(intent.id).catch(() => null) : null;
    const pollProviderRef = intent.providerRef ?? claimAttempt?.providerRef ?? null;
    const pollTxHash = intent.chainTxHash ?? claimAttempt?.chainTxHash ?? null;
    if (!pollProviderRef && !intent.providerQuoteId && !intent.depositAddress && !pollTxHash) {
      return intent;
    }
    let status: PaymentProviderStatus;
    try {
      status = await this.provider.getStatus({
        providerRef: pollProviderRef,
        quoteId: intent.providerQuoteId,
        depositAddress: intent.depositAddress,
        chainTxHash: pollTxHash,
        sourceChain: intent.sourceChain,
        sourceAsset: intent.sourceAsset,
        destinationChain: intent.destinationChain,
        destinationAsset: intent.destinationAsset,
      });
    } catch (err) {
      this.logger.warn(`provider status lookup failed for ${intent.id}: ${(err as Error)?.message ?? "unknown"}`);
      return intent;
    }
    if (!status || status.state === "unknown") return intent;
    if (terminalReview) {
      if (
        status.corroborated &&
        ["funded", "settling", "completed", "refunded", "partial", "late"].includes(status.state)
      ) {
        await this.recordLateDeposit(intent, status);
      }
      return intent;
    }
    return this.applyProviderStatus(intent, status);
  }

  private providerEvidenceTxHash(status: PaymentProviderStatus): string | null {
    // N5: only an explicit source-chain hash is proven source evidence;
    // destination settlement refs (`txRefs`) stay destination provenance.
    const candidate = status.chainTxHash;
    return typeof candidate === "string" && CHAIN_TX_HASH_RE.test(candidate) ? candidate : null;
  }

  private signedOperationRefFor(sourceChain: string, txHash: string): string {
    if (sourceChain.startsWith("eip155:")) return `evm:${sourceChain.slice("eip155:".length)}:${txHash}`;
    return `solana:${txHash}`;
  }

  /**
   * H2.1: a claimed attempt whose response/markBroadcast was lost has no stored
   * chainTxHash. Decisive corroborated provider evidence (funded/settling,
   * completed, explicit refund, partial/late, or a determined failure) is
   * attached to that same claimed attempt and the lifecycle continues — never
   * a new funding/claim, and never reviving a terminal approval.
   */
  private async reconcileClaimedAttemptFromEvidence(
    intent: AgentPaymentIntentRow,
    status: PaymentProviderStatus,
  ): Promise<AgentPaymentIntentRow | null> {
    if (!intent.dispatchClaimId) return null;
    const decisive = ["funded", "settling", "completed", "refunded", "partial", "late", "failed"];
    if (!decisive.includes(status.state)) return null;
    const now = new Date();
    const txHash = this.providerEvidenceTxHash(status);
    const signedOperationRef = txHash ? this.signedOperationRefFor(intent.sourceChain, txHash) : null;
    if (status.state === "failed") {
      const outcome = this.outcomeSnapshot(intent, status);
      const result = await this.repo.attachProviderEvidence({
        id: intent.id,
        pid: intent.pid,
        dispatchClaimId: intent.dispatchClaimId,
        expectedVersion: intent.version,
        nextStatus: "failed",
        chainTxHash: txHash,
        signedOperationRef,
        data: {
          failedAt: now,
          outcome: json({
            ...outcome,
            state: "failed",
            corroborated: true,
            reason: status.reason ?? "provider_failed",
          }),
        },
        now,
        event: {
          type: "failed",
          data: {
            providerState: status.state,
            corroborated: true,
            observedAt: status.observedAt.toISOString(),
            reconciledFromClaim: true,
          },
        },
      });
      if (!result) {
        const latest = await this.repo.findById(intent.id);
        return latest ?? intent;
      }
      await this.security.log(intent.pid, "agent_payment.failed", {
        intentId: intent.id,
        providerState: status.state,
        reconciledFromClaim: true,
      });
      return result.intent;
    }
    const attached = await this.repo.attachProviderEvidence({
      id: intent.id,
      pid: intent.pid,
      dispatchClaimId: intent.dispatchClaimId,
      expectedVersion: intent.version,
      nextStatus: "submitted",
      chainTxHash: txHash,
      signedOperationRef,
      data: {},
      now,
      event: {
        type: "provider_evidence_attached",
        data: {
          providerState: status.state,
          corroborated: true,
          observedAt: status.observedAt.toISOString(),
          chainTxHash: txHash,
          signedOperationRef,
          reconciledFromClaim: true,
        },
      },
    });
    if (!attached) {
      const latest = await this.repo.findById(intent.id);
      return latest ?? intent;
    }
    await this.security.log(intent.pid, "agent_payment.submitted", {
      intentId: intent.id,
      providerState: status.state,
      reconciledFromClaim: true,
    });
    return attached.intent;
  }

  private async applyProviderStatus(
    intent: AgentPaymentIntentRow,
    status: PaymentProviderStatus,
  ): Promise<AgentPaymentIntentRow> {
    if (!status.corroborated) return intent;
    // H2: lost claim response / failed broadcast attach — resolve the claimed
    // attempt from provider evidence before the normal lifecycle ordering.
    if (intent.status === "submitting" && !intent.chainTxHash) {
      const reconciled = await this.reconcileClaimedAttemptFromEvidence(intent, status);
      if (!reconciled) return intent;
      intent = reconciled;
      if (intent.status === "failed") return intent;
    }
    // Lifecycle ordering: submitted → settling → completed/refunded.
    if (
      (status.state === "completed" || status.state === "refunded") &&
      intent.status === "submitted"
    ) {
      const settling = await this.repo.transitionIntent({
        id: intent.id,
        pid: intent.pid,
        from: ["submitted"],
        expectedVersion: intent.version,
        data: { status: "settling" },
        event: {
          type: "settling_started",
          actor: "provider",
          data: {
            providerState: status.state,
            corroborated: true,
            observedAt: status.observedAt.toISOString(),
          },
        },
      });
      if (!settling) {
        const latest = await this.repo.findById(intent.id);
        return latest ?? intent;
      }
      await this.repo.updateLatestDispatchAttempt(intent.id, "settling");
      intent = settling;
    }
    const now = new Date();
    let next: PrismaAgentPaymentStatus | null = null;
    let extra: Prisma.AgentPaymentIntentUpdateManyMutationInput = {};
    let eventType = "";
    let reconciliationStatus: PaymentProviderStatus | null = null;

    if (status.state === "completed") {
      // M2: completed requires a corroborated delivered amount that actually
      // satisfies the frozen minimum recipient amount (exact base units).
      let delivered: bigint | null = null;
      try {
        if (status.deliveredAmount != null) {
          delivered = parseUnits(status.deliveredAmount, "deliveredAmount");
        }
      } catch {
        delivered = null;
      }
      const minimumRaw = this.settlementMinimum(intent);
      const meetsMinimum =
        delivered !== null &&
        delivered > 0n &&
        minimumRaw !== null &&
        /^\d+$/.test(minimumRaw) &&
        delivered >= BigInt(minimumRaw);
      if (!meetsMinimum) {
        return this.reconciliationFromStatus(intent, status, "settlement_amount_mismatch");
      }
      if (!["submitted", "settling", "reconciliation_required"].includes(intent.status)) return intent;
      next = "completed";
      extra = {
        completedAt: now,
        outcome: json(this.outcomeSnapshot(intent, status)),
      };
      eventType = "settled";
    } else if (status.state === "refunded") {
      // M2: refunds need an explicit corroborated amount; never substitute the
      // source amount. Partial refunds stay distinguishable via their amount.
      if (status.refundedAmount == null) {
        return this.reconciliationFromStatus(intent, status, "refund_amount_missing");
      }
      let refunded: bigint | null = null;
      try {
        refunded = parseUnits(status.refundedAmount, "refundedAmount");
      } catch {
        refunded = null;
      }
      if (refunded === null || refunded <= 0n) {
        return this.reconciliationFromStatus(intent, status, "refund_amount_invalid");
      }
      if (!["submitted", "settling", "reconciliation_required"].includes(intent.status)) return intent;
      next = "refunded";
      extra = {
        refundedAt: now,
        outcome: json(this.outcomeSnapshot(intent, { ...status, refundedAmount: refunded.toString() })),
      };
      eventType = "refunded";
    } else if (status.state === "settling" || status.state === "funded") {
      if (intent.status === "settling") return intent;
      if (!["submitted", "reconciliation_required"].includes(intent.status)) return intent;
      next = "settling";
      eventType = "settling_started";
    } else if (status.state === "partial" || status.state === "late") {
      if (!["submitted", "settling"].includes(intent.status)) return intent;
      next = "reconciliation_required";
      extra = { outcome: json(this.outcomeSnapshot(intent, status)) };
      eventType = "reconciliation_required";
      reconciliationStatus = status;
    } else if (status.state === "failed") {
      if (!["submitting", "submitted"].includes(intent.status)) return intent;
      next = "failed";
      extra = {
        failedAt: now,
        outcome: json({
          state: "failed",
          corroborated: status.corroborated,
          reason: status.reason ?? null,
          observedAt: status.observedAt.toISOString(),
          approvalDigest: intent.approvalDigest,
        }),
      };
      eventType = "failed";
    } else if (status.state === "pending") {
      return intent;
    }
    if (!next) return intent;

    const updated = await this.repo.transitionIntent({
      id: intent.id,
      pid: intent.pid,
      from: [intent.status],
      expectedVersion: intent.version,
      data: { status: next, ...extra },
      event: {
        type: eventType,
        actor: "provider",
        data: {
          providerState: status.state,
          corroborated: status.corroborated,
          observedAt: status.observedAt.toISOString(),
        },
      },
    });
    if (!updated) {
      const latest = await this.repo.findById(intent.id);
      return latest ?? intent;
    }
    await this.repo.updateLatestDispatchAttempt(intent.id, next);
    if (next === "reconciliation_required" && reconciliationStatus) {
      await this.repo.recordReconciliationAttempt({
        intentId: intent.id,
        kind: "reconciliation",
        status: "reconciliation_required",
        chainTxHash: reconciliationStatus.chainTxHash ?? intent.chainTxHash ?? null,
        providerRef: intent.providerRef,
        data: json(this.outcomeSnapshot(intent, reconciliationStatus)),
        event: {
          type: "reconciliation_recorded",
          actor: "provider",
          data: {
            providerState: reconciliationStatus.state,
            observedAt: reconciliationStatus.observedAt.toISOString(),
          },
        },
      });
    }
    await this.security.log(intent.pid, `agent_payment.${next}`, {
      intentId: intent.id,
      providerState: status.state,
    });
    return updated;
  }

  /** Frozen minimum recipient delivery (base units) for settlement validation. */
  private settlementMinimum(intent: AgentPaymentIntentRow): string | null {
    if (intent.destinationMinAmount != null) {
      try {
        return baseUnitsString(intent.destinationMinAmount);
      } catch {
        return null;
      }
    }
    const plan = intent.fundingPlan as unknown as AgentPaymentFundingPlan | null;
    if (plan && typeof plan.destinationMinAmount === "string" && /^\d+$/.test(plan.destinationMinAmount)) {
      return plan.destinationMinAmount;
    }
    return null;
  }

  /** Under-delivered or unspecified-amount settlement stays unresolved with an incident. */
  private async reconciliationFromStatus(
    intent: AgentPaymentIntentRow,
    status: PaymentProviderStatus,
    reason: string,
  ): Promise<AgentPaymentIntentRow> {
    if (intent.status === "reconciliation_required") return intent;
    if (!["submitted", "settling"].includes(intent.status)) return intent;
    const now = new Date();
    const snapshot = this.outcomeSnapshot(intent, status);
    const updated = await this.repo.transitionIntent({
      id: intent.id,
      pid: intent.pid,
      from: ["submitted", "settling"],
      expectedVersion: intent.version,
      data: { status: "reconciliation_required", outcome: json(snapshot) },
      event: {
        type: "reconciliation_required",
        actor: "provider",
        data: {
          providerState: status.state,
          reason,
          corroborated: true,
          observedAt: status.observedAt.toISOString(),
        },
      },
    });
    if (!updated) {
      const latest = await this.repo.findById(intent.id);
      return latest ?? intent;
    }
    await this.repo.updateLatestDispatchAttempt(intent.id, "reconciliation_required");
    await this.repo.recordReconciliationAttempt({
      intentId: intent.id,
      kind: "reconciliation",
      status: "reconciliation_required",
      chainTxHash: status.chainTxHash ?? intent.chainTxHash ?? null,
      providerRef: intent.providerRef,
      data: json({ ...snapshot, reason }),
      event: {
        type: "reconciliation_recorded",
        actor: "provider",
        data: {
          providerState: status.state,
          reason,
          observedAt: status.observedAt.toISOString(),
        },
      },
    });
    await this.security.log(intent.pid, "agent_payment.reconciliation_required", {
      intentId: intent.id,
      providerState: status.state,
      reason,
    });
    return updated;
  }

  /** Late deposit against a terminal record: record a reconciliation attempt, never revive approval. */
  private async recordLateDeposit(
    intent: AgentPaymentIntentRow,
    status: PaymentProviderStatus,
  ): Promise<void> {
    const snapshot = this.outcomeSnapshot(intent, status);
    const fingerprint = canonicalJson({
      state: snapshot.state,
      deliveredAmount: snapshot.deliveredAmount,
      refundedAmount: snapshot.refundedAmount,
      txRefs: [...snapshot.txRefs].sort(),
    });
    const last = await this.repo.latestEventByType(intent.id, "late_deposit_reconciliation");
    const lastData = last ? (last.data as unknown as Record<string, unknown>) : null;
    if (lastData && lastData.fingerprint === fingerprint) return;
    await this.repo.recordReconciliationAttempt({
      intentId: intent.id,
      kind: "reconciliation",
      status: "reconciliation_required",
      chainTxHash: status.chainTxHash ?? intent.chainTxHash ?? null,
      providerRef: intent.providerRef,
      data: json({ ...snapshot, fingerprint }),
      event: {
        type: "late_deposit_reconciliation",
        actor: "provider",
        data: {
          fingerprint,
          providerState: status.state,
          observedAt: status.observedAt.toISOString(),
        },
      },
    });
    await this.security.log(intent.pid, "agent_payment.late_deposit", {
      intentId: intent.id,
      providerState: status.state,
    });
  }

  private outcomeSnapshot(intent: AgentPaymentIntentRow, status: PaymentProviderStatus) {
    const txRefs =
      status.txRefs && status.txRefs.length > 0
        ? status.txRefs.filter((v): v is string => typeof v === "string")
        : status.chainTxHash
          ? [status.chainTxHash]
          : intent.chainTxHash
            ? [intent.chainTxHash]
            : [];
    return {
      state: status.state,
      corroborated: status.corroborated === true,
      provider: intent.provider,
      providerVersion: intent.providerVersion,
      providerRef: status.providerRef ?? intent.providerRef,
      chainTxHash: status.chainTxHash ?? intent.chainTxHash,
      deliveredAmount: status.deliveredAmount ?? null,
      refundedAmount: status.refundedAmount ?? null,
      txRefs,
      reason: status.reason ?? null,
      observedAt: status.observedAt.toISOString(),
      approvalDigest: intent.approvalDigest,
    };
  }

  private buildReceipt(intent: AgentPaymentIntentRow): AgentPaymentReceipt {
    if (intent.status !== "completed" && intent.status !== "refunded") {
      throw new AgentPaymentError("conflict", "Receipt is not available yet", "receipt_pending");
    }
    if (!intent.approvalDigest) {
      throw new AgentPaymentError("conflict", "Receipt is not available yet", "receipt_pending");
    }
    const outcome =
      intent.outcome && typeof intent.outcome === "object" && !Array.isArray(intent.outcome)
        ? (intent.outcome as Record<string, unknown>)
        : null;
    if (
      !outcome ||
      outcome.corroborated !== true ||
      outcome.approvalDigest !== intent.approvalDigest ||
      typeof outcome.observedAt !== "string"
    ) {
      throw new AgentPaymentError("conflict", "Receipt is not available yet", "receipt_pending");
    }
    const deliveredAmount = typeof outcome.deliveredAmount === "string" ? outcome.deliveredAmount : null;
    const refundedAmount = typeof outcome.refundedAmount === "string" ? outcome.refundedAmount : null;
    if (intent.status === "completed") {
      const minimumRaw = this.settlementMinimum(intent);
      if (
        !deliveredAmount ||
        !/^\d+$/.test(deliveredAmount) ||
        minimumRaw === null ||
        BigInt(deliveredAmount) < BigInt(minimumRaw)
      ) {
        throw new AgentPaymentError("conflict", "Receipt is not available yet", "receipt_pending");
      }
    }
    if (intent.status === "refunded" && (!refundedAmount || !/^\d+$/.test(refundedAmount) || BigInt(refundedAmount) <= 0n)) {
      throw new AgentPaymentError("conflict", "Receipt is not available yet", "receipt_pending");
    }
    return {
      id: intent.id,
      status: intent.status,
      provider: intent.provider,
      providerVersion: intent.providerVersion,
      privacyMode: intent.privacyMode as AgentPaymentPrivacyMode,
      sourceChain: intent.sourceChain,
      sourceAsset: intent.sourceAsset,
      sourceAddress: intent.sourceAddress,
      sourceAmount: baseUnitsString(intent.sourceAmount ?? intent.amount),
      destinationChain: intent.destinationChain,
      destinationAsset: intent.destinationAsset,
      recipient: intent.recipient,
      deliveredAmount,
      refundedAmount,
      feeAsset: intent.feeAsset ?? intent.sourceAsset,
      feeAmount: intent.feeAmount != null ? baseUnitsString(intent.feeAmount) : "0",
      maxFeeAmount: intent.maxFeeAmount != null ? baseUnitsString(intent.maxFeeAmount) : "0",
      depositAddress: intent.depositAddress ?? "",
      refundAddress: intent.refundAddress ?? "",
      txRefs: Array.isArray(outcome.txRefs)
        ? outcome.txRefs.filter((v): v is string => typeof v === "string")
        : [],
      approvalDigest: intent.approvalDigest,
      corroboratedAt: outcome.observedAt,
      createdAt: intent.createdAt.toISOString(),
      privacyDisclosure: validatePrivacyDisclosure(
        (this.intentQuote(intent) as { privacyDisclosure?: unknown } | null)?.privacyDisclosure,
      ),
    };
  }

  // ---- internals: misc ---------------------------------------------------

  private enabled(): boolean {
    return this.config.get<string>(AGENT_PAYMENTS_ENABLED_KEY, "true") === "true";
  }

  private mockExecutionEnabled(): boolean {
    return this.config.get<string>(AGENT_PAYMENTS_MOCK_EXECUTION_KEY, "true") === "true";
  }

  private preflightEnabled(): boolean {
    return this.config.get<string>(AGENT_PAYMENT_PREFLIGHT_ENABLED_KEY, "true") === "true";
  }

  private assertEnabled(): void {
    if (!this.enabled()) {
      throw new AgentPaymentError("feature_disabled", "Agent payments are disabled", "kill_switch");
    }
  }

  private environment(): string {
    return pidNetwork(this.config.get<string>("PID_NETWORK"));
  }

  private apiOrigin(): string {
    return resolveServiceUrls((key, def) => this.config.get(key, def)).apiUrl.replace(/\/+$/, "");
  }

  private walletUrl(): string {
    return resolveServiceUrls((key, def) => this.config.get(key, def)).walletUrl.replace(/\/+$/, "");
  }

  private mcpResource(): string {
    const explicit = (this.config.get<string>("MCP_RESOURCE_URL") ?? "").trim();
    return (explicit || `${this.apiOrigin()}/mcp`).replace(/\/+$/, "");
  }

  private links(): PaymentLinks {
    const base = this.walletUrl();
    // L4: the issuing stack environment rides the link so the wallet binds its
    // API mode to the DB that actually holds this payment.
    const env = this.environment();
    return { approvalUrl: (id: string) => `${base}/agent/payments/${id}?env=${env}` };
  }

  private validateCursor(cursor?: string): string | undefined {
    if (cursor === undefined) return undefined;
    if (typeof cursor !== "string" || !/^[A-Za-z0-9._:-]{1,64}$/.test(cursor)) {
      throw new AgentPaymentError("validation", "cursor is invalid", "validation");
    }
    return cursor;
  }

  private validateLimit(limit?: number): number {
    if (limit === undefined) return AGENT_PAYMENT_LIST_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > AGENT_PAYMENT_LIST_MAX) {
      throw new AgentPaymentError("validation", `limit must be 1-${AGENT_PAYMENT_LIST_MAX}`, "validation");
    }
    return limit;
  }

  private validationError(err: unknown): AgentPaymentError {
    if (err instanceof RequestValidationError) {
      return new AgentPaymentError("validation", err.message, "validation");
    }
    if (err instanceof AgentPaymentError) return err;
    return new AgentPaymentError("validation", "Invalid payment request", "validation");
  }

  private notFound(): AgentPaymentError {
    return new AgentPaymentError("not_found", "Payment not found");
  }
}
