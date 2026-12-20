// Shared money-domain pre-dispatch policy for Agent Payments (PRD §6).
//
// One check used atomically with the dispatch claim (API/withdraw funding) and
// re-run immediately before broadcast: kill switch, live identity, live grant
// scope/source selection, source ownership/chain, provider simulation and the
// frozen approval plan/version/digest/deadlines.
import { createHash } from "node:crypto";
import { AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS } from "@peridotvault/pid-types";
import type { AgentPaymentFundingPlan } from "@peridotvault/pid-types";

export class AgentPaymentGateError extends Error {
  constructor(
    readonly code: "feature_disabled" | "capability_error" | "conflict" | "not_found",
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentPaymentGateError";
  }
}

/**
 * N2: immutable identity for one signed operation bound to a dispatch claim.
 * Callers pass a canonical array/object of the signed bytes hash plus every
 * execution-bound scalar (chain, target, amount, nonce, deadline, slot).
 */
export function boundOperationHash(operation: unknown): string {
  return createHash("sha256").update(JSON.stringify(operation)).digest("hex");
}

/** Exact base-unit integer string from Prisma Decimal/BigInt/string (never scientific notation). */
export function baseUnitsString(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    if (!/^\d+$/.test(value)) throw new Error("Invalid base-unit amount");
    return value;
  }
  if (value && typeof value === "object") {
    const toFixed = (value as { toFixed?: unknown }).toFixed;
    if (typeof toFixed === "function") {
      const out = (toFixed as (digits: number) => string).call(value, 0);
      if (/^\d+$/.test(out)) return out;
    }
  }
  throw new Error("Invalid base-unit amount");
}

export interface DispatchIntentSnapshot {
  id: string;
  pid: string;
  clientId: string;
  grantId: string;
  resource: string;
  status: string;
  version: number;
  approvalDigest: string | null;
  fundingPlan: unknown;
  sourceAccountId: string;
  sourceAddress: string;
  sourceChain: string;
  sourceAsset: string;
  destinationChain: string;
  destinationAsset: string;
  provider: string;
  providerVersion: string;
  quoteExpiresAt: Date | null;
  expiresAt: Date;
  executionExpiresAt: Date | null;
  dispatchClaimId: string | null;
  depositAddress?: string | null;
}

export interface DispatchGrantSnapshot {
  id: string;
  pid: string;
  clientId: string;
  resource: string;
  scopes: string[];
  accountIds: string[];
  status: string;
}

export interface DispatchSourceSnapshot {
  id: string;
  pid: string;
  status: string;
  address: string;
  accountType: string;
  chain: { namespace: string; reference: string; isActive: boolean };
}

export type DispatchMode = "precheck" | "claim" | "recheck";

export interface DispatchPolicyInput {
  intent: DispatchIntentSnapshot;
  identityStatus: string | null;
  grant: DispatchGrantSnapshot | null;
  source: DispatchSourceSnapshot | null;
  now: Date;
  killSwitchEnabled: boolean;
  mockExecutionEnabled: boolean;
  providerSimulated: boolean;
  providerCaps: { chains: string[]; assets: string[] } | null;
  expected: {
    mode: DispatchMode;
    version?: number;
    digest?: string;
    sourceAccountId?: string;
    chain?: string;
    claimId?: string;
  };
}

export interface DispatchEvaluation {
  ok: boolean;
  error?: AgentPaymentGateError;
  plan?: AgentPaymentFundingPlan;
  /** Earliest of intent / execution / quote / plan deadlines (epoch ms). */
  deadlineMs?: number;
}

function fail(
  code: AgentPaymentGateError["code"],
  reason: string,
  message: string,
): DispatchEvaluation {
  return { ok: false, error: new AgentPaymentGateError(code, reason, message) };
}

function isFundingPlan(value: unknown): value is AgentPaymentFundingPlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.intentId === "string" &&
    typeof p.digest === "string" &&
    typeof p.sourceChain === "string" &&
    typeof p.sourceAsset === "string" &&
    typeof p.destinationChain === "string" &&
    typeof p.destinationAsset === "string" &&
    typeof p.sourceAmount === "string" &&
    typeof p.destinationMinAmount === "string" &&
    typeof p.depositAddress === "string" &&
    typeof p.expiresAt === "string"
  );
}

export function evaluateAgentPaymentDispatch(input: DispatchPolicyInput): DispatchEvaluation {
  const { intent, expected, now } = input;
  if (!input.killSwitchEnabled) {
    return fail("feature_disabled", "kill_switch", "Agent payments are disabled");
  }
  if (input.identityStatus !== "active") {
    return fail("capability_error", "identity_inactive", "Identity is not active");
  }
  const grant = input.grant;
  if (
    !grant ||
    grant.status !== "active" ||
    grant.pid !== intent.pid ||
    grant.clientId !== intent.clientId ||
    grant.resource !== intent.resource ||
    !grant.scopes.includes("payments:request") ||
    !grant.accountIds.includes(intent.sourceAccountId)
  ) {
    return fail("capability_error", "grant_unavailable", "Payment grant is no longer active or sufficient");
  }
  const source = input.source;
  if (
    !source ||
    source.pid !== intent.pid ||
    source.status !== "active" ||
    source.id !== intent.sourceAccountId
  ) {
    return fail("capability_error", "source_unavailable", "Payment source is no longer active");
  }
  if (!source.chain.isActive) {
    return fail("capability_error", "source_chain_inactive", "Payment source chain is not active");
  }
  if (`${source.chain.namespace}:${source.chain.reference}` !== intent.sourceChain) {
    return fail("capability_error", "source_chain_mismatch", "Payment source chain does not match");
  }
  const sameSourceAddress = intent.sourceChain.startsWith("eip155:")
    ? source.address.toLowerCase() === intent.sourceAddress.toLowerCase()
    : source.address === intent.sourceAddress;
  if (!sameSourceAddress) {
    return fail("capability_error", "source_unavailable", "Payment source address no longer matches");
  }
  if (expected.sourceAccountId && expected.sourceAccountId !== intent.sourceAccountId) {
    return fail("capability_error", "source_unavailable", "Payment source does not match this account");
  }
  if (expected.chain && expected.chain !== intent.sourceChain) {
    return fail("capability_error", "source_chain_mismatch", "Payment source chain does not match this chain");
  }
  if (input.providerCaps) {
    if (
      !input.providerCaps.chains.includes(intent.sourceChain) ||
      !input.providerCaps.chains.includes(intent.destinationChain)
    ) {
      return fail("capability_error", "unsupported_chain", "Chain is not supported by the payment provider");
    }
    if (
      !input.providerCaps.assets.includes(intent.sourceAsset) ||
      !input.providerCaps.assets.includes(intent.destinationAsset)
    ) {
      return fail("capability_error", "unsupported_asset", "Asset is not supported by the payment provider");
    }
  }

  const plan = isFundingPlan(intent.fundingPlan) ? intent.fundingPlan : null;
  const simulated = input.providerSimulated || plan?.simulated === true;
  if (simulated && !input.mockExecutionEnabled) {
    return fail(
      "capability_error",
      "simulated_provider",
      "Simulated payment providers cannot fund real transfers",
    );
  }

  if (expected.mode === "recheck") {
    if (intent.status !== "submitting" || !intent.dispatchClaimId || intent.dispatchClaimId !== expected.claimId) {
      return fail("conflict", "already_dispatched", "Payment dispatch claim is not valid");
    }
  } else {
    if (intent.status !== "approved") {
      if (intent.status === "expired") {
        return fail("conflict", "expired", "Payment request has expired");
      }
      if (intent.dispatchClaimId) {
        return fail("conflict", "already_dispatched", "Payment was already dispatched");
      }
      return fail("conflict", `status_${intent.status}`, "Payment is not approved for funding");
    }
    if (intent.dispatchClaimId) {
      return fail("conflict", "already_dispatched", "Payment was already dispatched");
    }
  }
  if (!intent.approvalDigest || !plan || plan.intentId !== intent.id || plan.digest !== intent.approvalDigest) {
    return fail("conflict", "missing_funding_plan", "Payment has no bound funding plan");
  }
  if (expected.version !== undefined && intent.version !== expected.version) {
    return fail("conflict", "stale_version", "Payment version is stale — refresh and review again");
  }
  if (expected.digest !== undefined && intent.approvalDigest !== expected.digest) {
    return fail("conflict", "digest_mismatch", "Payment terms changed; review again");
  }
  if (
    plan.sourceChain !== intent.sourceChain ||
    plan.sourceAsset !== intent.sourceAsset ||
    plan.destinationChain !== intent.destinationChain ||
    plan.destinationAsset !== intent.destinationAsset ||
    (intent.depositAddress && plan.depositAddress !== intent.depositAddress)
  ) {
    return fail("conflict", "funding_plan_mismatch", "Funding plan does not match the reviewed quote");
  }
  const planExpiry = Date.parse(plan.expiresAt);
  if (!Number.isFinite(planExpiry)) {
    return fail("conflict", "funding_plan_mismatch", "Funding plan has no valid deadline");
  }
  const deadlines = [
    intent.expiresAt.getTime(),
    planExpiry,
    ...(intent.executionExpiresAt ? [intent.executionExpiresAt.getTime()] : []),
    ...(intent.quoteExpiresAt ? [intent.quoteExpiresAt.getTime()] : []),
  ];
  const deadlineMs = Math.min(...deadlines);
  if (!Number.isFinite(deadlineMs) || deadlineMs <= now.getTime()) {
    return fail("conflict", "expired", "Payment request has expired");
  }
  // M3: chain authorization ends at paymentDeadline - safety margin; inside
  // that margin the operation needs a fresh review, not a new signature.
  if (deadlineMs - AGENT_PAYMENT_CHAIN_EXPIRY_MARGIN_SECONDS * 1000 <= now.getTime()) {
    return fail(
      "conflict",
      "fresh_review_required",
      "Payment deadline is too close to sign safely — review and approve again",
    );
  }
  return { ok: true, plan, deadlineMs };
}
