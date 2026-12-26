// Agent payments wallet side: routes, login-resume helper, review view model,
// approve/reject/submission state rules and API error mapping.
// Run: node --test "test/*.test.mjs" from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { FeeApprovalDeniedError } from "@peridotvault/pid-sdk-js";
import {
  agentPaymentPath,
  agentPaymentRouteOf,
  isTopLevelScreen,
  pathOf,
  screenOf,
} from "../src/shared/app/routes.ts";
import {
  clearAgentPaymentLink,
  isAgentPaymentPath,
  resolveAgentPaymentLink,
} from "../src/shared/app/agentPaymentResume.ts";
import {
  AgentPaymentsApiError,
  abandonAgentPaymentDispatch,
  admitAgentPaymentDispatch,
  approveAgentPayment,
  checkAgentPaymentDispatch,
  claimAgentPaymentDispatch,
  listAgentPayments,
  preflightAgentPayment,
  rejectAgentPayment,
  submitAgentPayment,
  getAgentPayment,
  toAgentPaymentFailure,
} from "../src/feat/agent/utils/agentPaymentsApi.ts";
import {
  agentPaymentErrorMessage,
  buildAbandonDispatchRequest,
  buildApproveRequest,
  buildDispatchAdmissionRequest,
  buildDispatchCheckRequest,
  buildDispatchRequest,
  buildRejectRequest,
  canApprove,
  canReject,
  classifySource,
  describeAsset,
  formatAssetAmount,
  inboxOrder,
  isAgentPaymentExpired,
  isDefinitivePreSignRejection,
  isPreflightUnavailable,
  isTrackingStatus,
  preflightErrorMessage,
  preflightStatusView,
  preflightView,
  prepareSigning,
  privacyDisclosureView,
  privacyModeInfo,
  purposeSummary,
  receiptDisplay,
  reviewAssets,
  shouldFetchReceipt,
  shouldRefetchPayment,
  signatureResultFromError,
  signingPlanFor,
  signingSupport,
  statusLabel,
  submissionFromSignature,
  validateSigningPlan,
} from "../src/feat/agent/utils/agentPaymentsModel.ts";
import {
  clearPendingAgentAction,
  readPendingAgentAction,
  savePendingAgentAction,
} from "../src/feat/agent/utils/agentPendingActions.ts";
import {
  createPendingActionMemory,
  evidenceRetained,
  flushPendingAgentAction,
  persistPendingAction,
  resolvePendingAction,
} from "../src/feat/agent/utils/agentPendingSync.ts";

const DIGEST = "a".repeat(64);
const NOW = Date.parse("2026-12-20T12:00:00Z");
const FUTURE = "2026-12-20T12:10:00Z";

const CHAINS = [
  {
    id: "c-bsc",
    namespace: "eip155",
    reference: "56",
    name: "BNB Smart Chain",
    nativeSymbol: "BNB",
    decimals: 18,
    rpcUrls: ["https://bsc.example"],
    explorerUrl: null,
    logoUrl: null,
    isTestnet: false,
    isActive: true,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "c-base",
    namespace: "eip155",
    reference: "8453",
    name: "Base",
    nativeSymbol: "ETH",
    decimals: 18,
    rpcUrls: ["https://base.example"],
    explorerUrl: null,
    logoUrl: null,
    isTestnet: false,
    isActive: true,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "c-sol",
    namespace: "solana",
    reference: "mainnet-beta",
    name: "Solana",
    nativeSymbol: "SOL",
    decimals: 9,
    rpcUrls: ["https://sol.example"],
    explorerUrl: null,
    logoUrl: null,
    isTestnet: false,
    isActive: true,
    createdAt: "",
    updatedAt: "",
  },
];

const TOKENS = [
  {
    id: "t-usdt",
    chainNamespace: "eip155",
    chainReference: "56",
    mint: "0x55d398326f99059ff775485246999027b3197955",
    symbol: "USDT",
    name: "Tether USD",
    decimals: 18,
    logoUrl: null,
    isVisible: true,
    isPinned: true,
    sortOrder: 0,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "t-usdc",
    chainNamespace: "eip155",
    chainReference: "8453",
    mint: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    logoUrl: null,
    isVisible: true,
    isPinned: true,
    sortOrder: 0,
    createdAt: "",
    updatedAt: "",
  },
];

const META = { chains: CHAINS, tokens: TOKENS };
const USDT = "eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955";
const USDC = "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const DEPOSIT = "0x2222222222222222222222222222222222222222";
const REFUND = "0x3333333333333333333333333333333333333333";
const SOURCE = "0x4444444444444444444444444444444444444444";
const SOL_RECIPIENT = "11111111111111111111111111111113";

function makeView(overrides = {}) {
  const { quote: quoteOverrides, ...rest } = overrides;
  const quote = {
    provider: "mock",
    providerVersion: "1.0.0",
    simulated: false,
    providerQuoteId: "q-1",
    providerRef: "mockq_1",
    quoteVersion: "1",
    sourceChain: "eip155:56",
    sourceAsset: USDT,
    sourceAmount: "1000000000000000000",
    destinationChain: "eip155:8453",
    destinationAsset: USDC,
    destinationAmount: "2500000",
    destinationMinAmount: "2000000",
    feeAsset: USDT,
    feeAmount: "2500000000000000",
    maxFeeAmount: "5000000000000000",
    depositAddress: DEPOSIT,
    refundAddress: REFUND,
    privacyMode: "basic",
    quoteExpiresAt: FUTURE,
    ...(quoteOverrides ?? {}),
  };
  const base = {
    id: "pay_abc123",
    status: "pending_approval",
    version: 3,
    provider: "mock",
    providerVersion: "1.0.0",
    privacyMode: "basic",
    expiresAt: FUTURE,
    createdAt: "2026-12-20T11:55:00Z",
    updatedAt: "2026-12-20T11:55:00Z",
    approvalUrl: "https://peridot.id/agent/payments/pay_abc123",
    source: { ref: "acct_1", chain: "eip155:56", asset: USDT, address: SOURCE },
    destination: { chain: "eip155:8453", asset: USDC, recipient: RECIPIENT },
    amounts: {
      amountMode: "exact_out",
      sourceAmount: quote.sourceAmount,
      destinationAmount: quote.destinationAmount,
      destinationMinAmount: quote.destinationMinAmount,
      feeAsset: quote.feeAsset,
      feeAmount: quote.feeAmount,
      maxFeeAmount: quote.maxFeeAmount,
    },
    purpose: "Pay for the shared design subscription",
    clientId: "pidapp_assistant",
    grantId: "grant_1",
    environment: "production",
    resource: "https://api.peridot.id/mcp",
    idempotencyKey: "idem-key-123456",
    quote,
    approvalDigest: DIGEST,
    fundingPlan: null,
    depositAddress: DEPOSIT,
    refundAddress: REFUND,
    quoteExpiresAt: FUTURE,
    approvedAt: null,
    rejectedAt: null,
    cancelledAt: null,
    completedAt: null,
    refundedAt: null,
    failedAt: null,
    signedOperationRef: null,
    chainTxHash: null,
    dispatchClaimId: null,
    reconciliationRequired: false,
    attempts: [],
    events: [],
  };
  return { ...base, ...rest, quote, amounts: {
    amountMode: "exact_out",
    sourceAmount: quote.sourceAmount,
    destinationAmount: quote.destinationAmount,
    destinationMinAmount: quote.destinationMinAmount,
    feeAsset: quote.feeAsset,
    feeAmount: quote.feeAmount,
    maxFeeAmount: quote.maxFeeAmount,
  } };
}

function makePlan(view, overrides = {}) {
  const q = view.quote;
  return {
    intentId: view.id,
    digest: view.approvalDigest,
    provider: q.provider,
    providerVersion: q.providerVersion,
    simulated: false,
    sourceChain: q.sourceChain,
    sourceAsset: q.sourceAsset,
    sourceAmount: q.sourceAmount,
    destinationChain: q.destinationChain,
    destinationAsset: q.destinationAsset,
    destinationAmount: q.destinationAmount,
    destinationMinAmount: q.destinationMinAmount,
    feeAsset: q.feeAsset,
    feeAmount: q.feeAmount,
    maxFeeAmount: q.maxFeeAmount,
    depositAddress: DEPOSIT,
    refundAddress: REFUND,
    recipient: RECIPIENT,
    privacyMode: q.privacyMode,
    expiresAt: FUTURE,
    version: view.version,
    ...overrides,
  };
}

function approvedView(overrides = {}) {
  const base = makeView(overrides);
  const plan = {
    intentId: base.id,
    digest: base.approvalDigest,
    provider: base.quote.provider,
    providerVersion: base.quote.providerVersion,
    simulated: false,
    sourceChain: base.quote.sourceChain,
    sourceAsset: base.quote.sourceAsset,
    sourceAmount: base.quote.sourceAmount,
    destinationChain: base.quote.destinationChain,
    destinationAsset: base.quote.destinationAsset,
    destinationAmount: base.quote.destinationAmount,
    destinationMinAmount: base.quote.destinationMinAmount,
    feeAsset: base.quote.feeAsset,
    feeAmount: base.quote.feeAmount,
    maxFeeAmount: base.quote.maxFeeAmount,
    depositAddress: DEPOSIT,
    refundAddress: REFUND,
    recipient: RECIPIENT,
    privacyMode: base.quote.privacyMode,
    expiresAt: FUTURE,
  };
  const fundingPlan = Object.prototype.hasOwnProperty.call(overrides, "fundingPlan") ? overrides.fundingPlan : plan;
  return { ...base, status: "approved", version: base.version + 1, approvedAt: "2026-12-20T11:58:00Z", fundingPlan };
}

function fakeTransport(responses) {
  const calls = [];
  const resolve = (method, path, body) => {
    const key = `${method} ${path.replace(/\?.*$/, "")}`;
    const handler = responses[key] ?? responses[path] ?? responses[method];
    if (!handler) throw new Error(`unexpected ${method} ${path}`);
    calls.push({ method, path, body });
    return Promise.resolve(typeof handler === "function" ? handler(body, path) : handler);
  };
  return {
    calls,
    get: (path) => resolve("GET", path),
    post: (path, body) => resolve("POST", path, body),
  };
}

describe("agent payment routes", () => {
  it("parses the inbox and review deep links", () => {
    assert.deepEqual(agentPaymentRouteOf("/agent/payments"), { screen: "agent-payments", id: null });
    assert.deepEqual(agentPaymentRouteOf("/agent/payments/"), { screen: "agent-payments", id: null });
    assert.deepEqual(agentPaymentRouteOf("/agent/payments/pay_abc-123"), { screen: "agent-payment", id: "pay_abc-123" });
    assert.deepEqual(agentPaymentRouteOf("/agent/payments/550e8400-e29b-41d4-a716-446655440000/"), {
      screen: "agent-payment",
      id: "550e8400-e29b-41d4-a716-446655440000",
    });
  });

  it("rejects arbitrary or malformed paths", () => {
    assert.equal(agentPaymentRouteOf("/agent/payments/a/b"), null);
    assert.equal(agentPaymentRouteOf("/agent/payments/..%2F..%2Fsettings"), null);
    assert.equal(agentPaymentRouteOf("/agent/payments/%3Cscript%3E"), null);
    assert.equal(agentPaymentRouteOf("/agent/payment"), null);
    assert.equal(agentPaymentRouteOf("/send"), null);
    assert.equal(agentPaymentRouteOf("/agent/payments/x?redirect=https://evil.example"), null, "query strings never parse as ids");
  });

  it("registers both screens in the wallet registry", () => {
    assert.equal(pathOf("agent-payments"), "/agent/payments");
    assert.equal(agentPaymentPath("pay_abc123"), "/agent/payments/pay_abc123");
    assert.equal(agentPaymentPath(null), "/agent/payments");
    assert.equal(agentPaymentPath("../evil"), "/agent/payments");
    assert.equal(screenOf("/agent/payments"), "agent-payments");
    assert.equal(screenOf("/agent/payments/pay_abc123"), "agent-payment");
    assert.equal(screenOf("/agent/payments/"), "agent-payments");
    assert.equal(isTopLevelScreen("agent-payments"), false);
    assert.equal(isTopLevelScreen("agent-payment"), false);
  });
});

describe("agent payment deep-link login resume", () => {
  function memoryStorage() {
    const map = new Map();
    return {
      map,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  }

  it("keeps the review path across a full-page OAuth round-trip", () => {
    const storage = memoryStorage();
    const first = resolveAgentPaymentLink("/agent/payments/pay_abc123", "mainnet", storage);
    assert.deepEqual(first, { screen: "agent-payment", id: "pay_abc123" });
    // Google returns to the bare origin; the same-tab pending link resumes.
    const resumed = resolveAgentPaymentLink("/", "mainnet", storage);
    assert.deepEqual(resumed, { screen: "agent-payment", id: "pay_abc123" });
  });

  it("resumes the inbox link too and lets a live path win over a stale pending link", () => {
    const storage = memoryStorage();
    resolveAgentPaymentLink("/agent/payments", "mainnet", storage);
    assert.deepEqual(resolveAgentPaymentLink("/", "mainnet", storage), { screen: "agent-payments", id: null });
    resolveAgentPaymentLink("/agent/payments/pay_one", "mainnet", storage);
    assert.deepEqual(resolveAgentPaymentLink("/agent/payments/pay_two", "mainnet", storage), {
      screen: "agent-payment",
      id: "pay_two",
    });
  });

  it("never resumes across environments or from a stored arbitrary URL", () => {
    const storage = memoryStorage();
    resolveAgentPaymentLink("/agent/payments/pay_abc123", "mainnet", storage);
    assert.equal(resolveAgentPaymentLink("/", "testnet", storage), null, "testnet boot must not resume a mainnet link");

    storage.setItem("pid_pending_agent_payment", JSON.stringify({ path: "https://evil.example/agent/payments/pay_x", mode: "mainnet" }));
    assert.equal(resolveAgentPaymentLink("/", "mainnet", storage), null);
    assert.equal(storage.getItem("pid_pending_agent_payment"), null, "invalid pending link is dropped");

    storage.setItem("pid_pending_agent_payment", JSON.stringify({ path: "/agent/payments/pay_x?next=https://evil.example", mode: "mainnet" }));
    assert.equal(resolveAgentPaymentLink("/", "mainnet", storage), null);
  });

  it("clears the pending link once applied", () => {
    const storage = memoryStorage();
    resolveAgentPaymentLink("/agent/payments/pay_abc123", "mainnet", storage);
    clearAgentPaymentLink(storage);
    assert.equal(resolveAgentPaymentLink("/", "mainnet", storage), null);
  });

  it("recognises agent payment paths and wires resume in the shell", () => {
    assert.equal(isAgentPaymentPath("/agent/payments/pay_abc123"), true);
    assert.equal(isAgentPaymentPath("/send"), false);
    const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
    assert.match(app, /resolveAgentPaymentLink/);
    assert.match(app, /clearAgentPaymentLink/);
    assert.match(app, /agentPaymentPath\(agentPaymentId\)/);
    assert.match(app, /agentPaymentRouteOf\(window\.location\.pathname\) === null/);
    // Every login method funnels into onLoggedIn -> routeAfterAuth -> home,
    // where the agentRoute effect opens the same review link.
    const login = readFileSync(new URL("../src/pages/auth/Login.tsx", import.meta.url), "utf8");
    assert.match(login, /useSignInMethods/);
    assert.match(login, /useEmailSignIn/);
    assert.match(login, /usePidClaim/);
    const signIn = readFileSync(new URL("../src/feat/auth/hooks/useSignInMethods.ts", import.meta.url), "utf8");
    assert.match(signIn, /onLoggedIn\(\)/);
    const bootstrap = readFileSync(new URL("../src/shared/hooks/useSessionBootstrap.ts", import.meta.url), "utf8");
    assert.match(bootstrap, /landingScreen\(\{ authInNewTab: false/);
  });
});

describe("review view model", () => {
  it("distinguishes provider deposit address from recipient and formats base units with real decimals", () => {
    const view = makeView();
    const assets = reviewAssets(view, META);
    assert.equal(assets.source.symbol, "USDT");
    assert.equal(assets.source.decimals, 18);
    assert.equal(assets.destination.symbol, "USDC");
    assert.equal(assets.destination.decimals, 6);
    assert.equal(formatAssetAmount(view.quote.sourceAmount, assets.source), "1 USDT");
    assert.equal(formatAssetAmount(view.quote.destinationAmount, assets.destination), "2.5 USDC");
    assert.equal(formatAssetAmount(view.quote.destinationMinAmount, assets.destination), "2 USDC");
    assert.equal(formatAssetAmount(view.quote.feeAmount, assets.fee), "0.0025 USDT");
    assert.notEqual(view.depositAddress, view.destination.recipient);
    const source = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    assert.match(source, /Provider deposit address — not the recipient/);
    assert.match(source, /Recipient \(payee\)/);
    assert.match(source, /requested purpose/i);
  });

  it("never assumes 18 decimals when the token registry has no row", () => {
    const unknown = describeAsset("eip155:56/erc20:0x9999999999999999999999999999999999999999", { chains: CHAINS, tokens: [] });
    assert.equal(unknown.decimals, null);
    const formatted = formatAssetAmount("1000000000000000000", unknown);
    assert.match(formatted, /base units/);
    assert.equal(formatted.includes("1 "), false, "must not print a guessed 18-decimal value");
    assert.equal(formatAssetAmount("123456789012345678901234", unknown).startsWith("123456789012345678901234"), true);
  });

  it("resolves native assets from the chain registry and labels chains", () => {
    const bnb = describeAsset("eip155:56/slip44:60", META);
    assert.equal(bnb.native, true);
    assert.equal(bnb.symbol, "BNB");
    assert.equal(bnb.decimals, 18);
    assert.equal(bnb.chainLabel, "BNB Smart Chain");
    const sol = describeAsset("solana:mainnet-beta/SOL", META);
    assert.equal(sol.native, true);
    assert.equal(sol.symbol, "SOL");
    assert.equal(sol.decimals, 9);
    assert.equal(formatAssetAmount("1000000000", sol), "1 SOL");
  });

  it("keeps privacy wording within provider limits", () => {
    for (const mode of ["public", "basic", "advanced"]) {
      const info = privacyModeInfo(mode);
      assert.ok(info.label.length > 0);
      assert.equal(/unlinkab|fully private|\banonymous\b/i.test(info.detail), false, `${mode} wording must not promise anonymity`);
    }
    assert.match(privacyModeInfo("basic").detail, /remain visible/i);
  });

  it("resolves a stored privacy disclosure with structured sections and basis", () => {
    const view = privacyDisclosureView(
      {
        hides: ["  Swap execution on the provider private shard  "],
        leaks: ["Origin deposit to the provider address", "Destination payout to the recipient"],
        trust: ["Provider shard infrastructure"],
        notes: "Only when the requested confidential mode is granted.",
        basis: "validated",
      },
      "basic",
    );
    assert.equal(view.legacy, false);
    assert.equal(view.modeLabel, privacyModeInfo("basic").label);
    assert.deepEqual(view.hides, ["Swap execution on the provider private shard"]);
    assert.equal(view.leaks.length, 2);
    assert.deepEqual(view.trust, ["Provider shard infrastructure"]);
    assert.equal(view.notes, "Only when the requested confidential mode is granted.");
    assert.equal(view.basisLabel, "Validated");
    assert.equal(view.detail, null);

    const documented = privacyDisclosureView(
      { hides: ["h"], leaks: ["l"], trust: ["t"], basis: "documented" },
      "basic",
    );
    assert.equal(documented.basisLabel, "Provider documentation");
    assert.equal(documented.notes, null);
    assert.equal(documented.legacy, false);
  });

  it("sanitizes stored disclosure text to bounded plain text", () => {
    const view = privacyDisclosureView(
      {
        hides: ["<b>Hidden</b>\nfrom\u0007 users"],
        leaks: ["<script>alert(1)</script>Deposit is public"],
        trust: ["Provider"],
        notes: "  note <i>text</i>  ",
        basis: "documented",
      },
      "advanced",
    );
    assert.equal(view.legacy, false);
    assert.deepEqual(view.hides, ["Hidden from users"]);
    assert.deepEqual(view.leaks, ["alert(1)Deposit is public"]);
    assert.equal(view.notes, "note text");
    for (const text of [...view.hides, ...view.leaks, ...view.trust, view.notes]) {
      assert.equal(/[<>]/.test(text), false, "no markup survives sanitization");
    }

    const tooLong = privacyDisclosureView(
      { hides: ["x".repeat(241)], leaks: ["l"], trust: ["t"], basis: "documented" },
      "basic",
    );
    assert.equal(tooLong.legacy, true);
    for (const bad of [
      { hides: [], leaks: ["l"], trust: ["t"], basis: "documented" },
      { hides: Array.from({ length: 9 }, () => "h"), leaks: ["l"], trust: ["t"], basis: "documented" },
      { hides: ["h"], leaks: ["l"], trust: ["t"], basis: "verified" },
      { hides: ["h"], leaks: ["l"], trust: ["t"], notes: "n".repeat(401), basis: "documented" },
      { hides: ["h"], leaks: "not-a-list", trust: ["t"], basis: "documented" },
    ]) {
      assert.equal(privacyDisclosureView(bad, "basic").legacy, true);
    }
  });

  it("falls back to conservative mode copy for legacy rows without a disclosure", () => {
    for (const missing of [null, undefined]) {
      const view = privacyDisclosureView(missing, "basic");
      assert.equal(view.legacy, true);
      assert.equal(view.basisLabel, null);
      assert.deepEqual(view.hides, []);
      assert.deepEqual(view.leaks, []);
      assert.deepEqual(view.trust, []);
      assert.equal(view.modeLabel, privacyModeInfo("basic").label);
      assert.equal(view.detail, privacyModeInfo("basic").detail);
    }
    const advanced = privacyDisclosureView(undefined, "advanced");
    assert.equal(advanced.modeLabel, privacyModeInfo("advanced").label);
    assert.equal(advanced.detail, privacyModeInfo("advanced").detail);
  });

  it("summarises and orders inbox rows with pending first", () => {
    const rows = [
      { id: "a", status: "completed", createdAt: "2026-12-20T10:00:00Z", purpose: "x" },
      { id: "b", status: "pending_approval", createdAt: "2026-12-20T09:00:00Z", purpose: "y" },
      { id: "c", status: "pending_approval", createdAt: "2026-12-20T09:30:00Z", purpose: "z" },
      { id: "d", status: "rejected", createdAt: "2026-12-20T11:00:00Z", purpose: "w" },
    ];
    assert.deepEqual(inboxOrder(rows).map((r) => r.id), ["c", "b", "d", "a"]);
    assert.equal(purposeSummary("  line one\nline two  "), "line one line two");
    assert.equal(purposeSummary("a".repeat(200)).length <= 120, true);
    assert.equal(purposeSummary("a".repeat(200)).endsWith("…"), true);
  });
});

describe("approve, reject and signing rules", () => {
  it("reject only posts the reject route and never produces a signing plan", async () => {
    const rejected = makeView({ status: "rejected", version: 4, rejectedAt: "2026-12-20T11:59:00Z" });
    const api = fakeTransport({ "POST /v1/agent/payments/pay_abc123/reject": { ok: true, data: rejected } });
    const view = makeView({ status: "pending_approval", version: 3 });
    const req = buildRejectRequest(view, NOW);
    assert.deepEqual(req, { expectedVersion: 3 });
    const res = await rejectAgentPayment(api, view.id, req);
    assert.equal(res.status, "rejected");
    assert.deepEqual(
      api.calls.map((c) => `${c.method} ${c.path}`),
      ["POST /v1/agent/payments/pay_abc123/reject"],
    );
    assert.equal(api.calls.some((c) => c.path.endsWith("/approve") || c.path.endsWith("/submission")), false);
    assert.equal(buildApproveRequest(rejected, NOW), null);
    assert.equal(signingPlanFor(rejected, NOW), null);
  });

  it("maps a stale-version conflict to a fresh review refresh", async () => {
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/approve": {
        ok: false,
        data: { statusCode: 409, code: "conflict", reason: "stale_version", message: "Payment version is stale" },
      },
    });
    await assert.rejects(
      () => approveAgentPayment(api, "pay_abc123", buildApproveRequest(makeView(), NOW)),
      (e) => {
        assert.ok(e instanceof AgentPaymentsApiError);
        assert.equal(e.code, "conflict");
        assert.equal(e.reason, "stale_version");
        return true;
      },
    );
    const failure = toAgentPaymentFailure(
      new AgentPaymentsApiError("conflict", "Payment version is stale", "stale_version"),
    );
    assert.equal(shouldRefetchPayment(failure), true);
    assert.match(agentPaymentErrorMessage(failure), /latest details/i);
    assert.match(agentPaymentErrorMessage(failure), /review them again/i);

    const digestFailure = { code: "conflict", reason: "digest_mismatch", message: "Terms changed" };
    assert.equal(shouldRefetchPayment(digestFailure), true);
    assert.match(agentPaymentErrorMessage(digestFailure), /review them again/i);
  });

  it("approve sends the fetched version and digest", async () => {
    const view = makeView();
    const approved = approvedView();
    const plan = makePlan(approved);
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/approve": { ok: true, data: { payment: approved, signingPlan: plan } },
    });
    const req = buildApproveRequest(view, NOW);
    assert.deepEqual(req, { expectedVersion: 3, expectedDigest: DIGEST });
    const res = await approveAgentPayment(api, view.id, req);
    assert.equal(res.signingPlan.version, approved.version);
    assert.deepEqual(api.calls[0].body, { expectedVersion: 3, expectedDigest: DIGEST });
  });

  it("validates the bound signing plan against the review before signing", () => {
    const view = approvedView();
    const plan = makePlan(view);
    assert.deepEqual(validateSigningPlan(view, plan, NOW), { ok: true });
    assert.equal(validateSigningPlan(view, makePlan(view, { sourceAmount: "2000" }), NOW).reason, "source_amount");
    assert.equal(validateSigningPlan(view, makePlan(view, { digest: "b".repeat(64) }), NOW).reason, "digest_mismatch");
    assert.equal(validateSigningPlan(view, makePlan(view, { depositAddress: RECIPIENT }), NOW).reason, "deposit_address");
    const badFeeView = makeView({
      status: "approved",
      version: 4,
      quote: { feeAmount: "9000000000000000", maxFeeAmount: "5000000000000000" },
    });
    assert.equal(validateSigningPlan(badFeeView, makePlan(badFeeView), NOW).reason, "fee_exceeds_max");
    assert.equal(validateSigningPlan(view, makePlan(view, { expiresAt: "2026-12-20T11:00:00Z" }), NOW).reason, "expired");
    assert.equal(validateSigningPlan(view, makePlan(view, { version: 1 }), NOW).reason, "version_mismatch");
    assert.equal(validateSigningPlan(makeView({ status: "pending_approval" }), makePlan(makeView()), NOW).reason, "not_approved");
  });

  it("a cancelled or rejected signature never submits", () => {
    const cancelled = signatureResultFromError(new FeeApprovalDeniedError());
    assert.equal(cancelled.outcome, "cancelled");
    assert.match(cancelled.message, /nothing was signed and no payment was submitted/i);
    const view = approvedView();
    const decision = submissionFromSignature(view, cancelled);
    assert.equal(decision.kind, "none");
    assert.equal("request" in decision, false);

    const rejected = signatureResultFromError(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    assert.equal(rejected.outcome, "rejected");
    const decision2 = submissionFromSignature(view, rejected);
    assert.equal(decision2.kind, "none");

    // Check the review screen only reaches submitAgentPayment after a signed outcome.
    const source = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    assert.match(source, /submissionFromSignature/);
    assert.match(source, /if \(decision\.kind === "none"\)/);
  });

  it("builds submission refs only from valid signed transaction references", () => {
    const view = approvedView();
    const solSig = "5".repeat(64);
    const sol = submissionFromSignature(view, { outcome: "signed", chain: "solana", txHash: solSig });
    assert.equal(sol.kind, "submit");
    assert.deepEqual(sol.request, {
      expectedVersion: view.version,
      signedOperationRef: `solana:${solSig}`,
      chainTxHash: solSig,
    });
    const evmHash = `0x${"ab".repeat(32)}`;
    const evm = submissionFromSignature(view, { outcome: "signed", chain: "evm", chainReference: "56", txHash: evmHash });
    assert.equal(evm.kind, "submit");
    assert.equal(evm.request.signedOperationRef, `evm:56:${evmHash}`);
    assert.equal(evm.request.chainTxHash, evmHash);
    const bad = submissionFromSignature(view, { outcome: "signed", chain: "evm", chainReference: "56", txHash: "0x123" });
    assert.equal(bad.kind, "none");
    assert.equal(bad.reason, "invalid");

    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/submission": {
        ok: true,
        data: { ...view, status: "submitted", chainTxHash: solSig, signedOperationRef: `solana:${solSig}` },
      },
    });
    return submitAgentPayment(api, view.id, sol.request).then((res) => {
      assert.equal(res.status, "submitted");
      assert.deepEqual(api.calls[0].body, sol.request);
    });
  });
});

describe("pending, receipt and terminal states", () => {
  it("opens approve only for a live pending request", () => {
    const pending = makeView();
    assert.equal(canApprove(pending, NOW), true);
    assert.equal(canReject(pending, NOW), true);
    assert.equal(canApprove(makeView({ expiresAt: "2026-12-20T11:00:00Z" }), NOW), false);
    assert.equal(canApprove(makeView({ quoteExpiresAt: "2026-12-20T11:00:00Z" }), NOW), false);
    assert.equal(isAgentPaymentExpired(pending, NOW), false);
    assert.equal(isAgentPaymentExpired(makeView({ expiresAt: "2026-12-20T11:00:00Z" }), NOW), true);
    for (const status of ["expired", "cancelled", "rejected", "completed", "refunded", "failed"]) {
      const view = makeView({ status });
      assert.equal(canApprove(view, NOW), false, status);
      assert.equal(canReject(view, NOW), false, status);
    }
    assert.equal(canApprove(makeView({ approvalDigest: null }), NOW), false);
    assert.equal(canApprove(makeView({ status: "approved" }), NOW), false);
    assert.equal(canReject(makeView({ status: "approved" }), NOW), true, "approved but unsigned can still be rejected");
  });

  it("resumes signing only from a matching bound funding plan", () => {
    const view = approvedView();
    const plan = signingPlanFor(view, NOW);
    assert.ok(plan);
    assert.equal(plan.version, view.version);
    assert.equal(plan.digest, view.approvalDigest);
    assert.equal(signingPlanFor(makeView({ status: "pending_approval" }), NOW), null);
    assert.equal(signingPlanFor(approvedView({ fundingPlan: null }), NOW), null);
    const mismatch = approvedView();
    mismatch.fundingPlan = { ...mismatch.fundingPlan, digest: "c".repeat(64) };
    assert.equal(signingPlanFor(mismatch, NOW), null);
  });

  it("tracks pending settlement without treating it as a receipt", () => {
    for (const status of ["submitting", "submitted", "settling", "reconciliation_required"]) {
      assert.equal(isTrackingStatus(status), true, status);
      assert.equal(shouldFetchReceipt(status), false, status);
    }
    for (const status of ["pending_approval", "approved", "rejected", "expired", "cancelled", "failed"]) {
      assert.equal(isTrackingStatus(status), false, status);
      assert.equal(shouldFetchReceipt(status), false, status);
    }
    assert.equal(shouldFetchReceipt("completed"), true);
    assert.equal(shouldFetchReceipt("refunded"), true);
    assert.equal(statusLabel("reconciliation_required"), "Reconciliation required");
  });

  it("renders delivered amount and refund as separate receipt outcomes", () => {
    const base = {
      id: "pay_abc123",
      provider: "mock",
      providerVersion: "1.0.0",
      privacyMode: "basic",
      sourceChain: "eip155:56",
      sourceAsset: USDT,
      sourceAddress: SOURCE,
      sourceAmount: "1000000000000000000",
      destinationChain: "eip155:8453",
      destinationAsset: USDC,
      recipient: RECIPIENT,
      deliveredAmount: null,
      refundedAmount: null,
      feeAsset: USDT,
      feeAmount: "2500000000000000",
      maxFeeAmount: "5000000000000000",
      depositAddress: DEPOSIT,
      refundAddress: REFUND,
      txRefs: ["0xabc"],
      approvalDigest: DIGEST,
      corroboratedAt: "2026-12-20T12:05:00Z",
      createdAt: "2026-12-20T11:55:00Z",
    };
    const delivered = receiptDisplay(
      { ...base, status: "completed", deliveredAmount: "2500000" },
      META,
    );
    assert.equal(delivered.title, "Payment delivered");
    assert.equal(delivered.delivered, "2.5 USDC");
    assert.equal(delivered.refunded, "—");
    assert.deepEqual(delivered.txRefs, ["0xabc"]);

    const refunded = receiptDisplay(
      { ...base, status: "refunded", refundedAmount: "1000000000000000000" },
      META,
    );
    assert.equal(refunded.title, "Payment refunded");
    assert.equal(refunded.delivered, "—");
    assert.equal(refunded.refunded, "1 USDT");
  });
});

describe("source classification and signing preparation", () => {
  const accounts = [
    {
      id: "acct_smart_evm",
      chainNamespace: "eip155",
      chainReference: "56",
      isTestnet: false,
      address: SOURCE,
      accountType: "smart_account",
      status: "active",
      activationBalance: null,
      activationRequired: null,
      createdAt: "",
    },
    {
      id: "acct_linked_evm",
      chainNamespace: "eip155",
      chainReference: "56",
      isTestnet: false,
      address: SOURCE,
      accountType: "linked_address",
      status: "active",
      activationBalance: null,
      activationRequired: null,
      createdAt: "",
    },
    {
      id: "acct_smart_sol",
      chainNamespace: "solana",
      chainReference: "mainnet-beta",
      isTestnet: false,
      address: "11111111111111111111111111111111",
      accountType: "smart_account",
      status: "active",
      activationBalance: null,
      activationRequired: null,
      createdAt: "",
    },
  ];
  const wallets = [
    { id: "w1", namespace: "evm", address: SOURCE, providerCode: "metamask", linkedAt: "", lastLoginAt: null },
  ];
  const presence = { hasEvmProvider: true, hasSolanaProvider: true };

  it("classifies smart accounts and linked wallets", () => {
    assert.equal(classifySource({ ref: "acct_smart_evm", chain: "eip155:56", address: SOURCE }, accounts, wallets).kind, "smart_evm");
    assert.equal(classifySource({ ref: "acct_linked_evm", chain: "eip155:56", address: SOURCE }, accounts, wallets).kind, "external_evm");
    const solSource = { ref: "x", chain: "solana:mainnet-beta", address: "11111111111111111111111111111111" };
    assert.equal(classifySource(solSource, [accounts[2]], []).kind, "smart_solana");
    assert.equal(classifySource({ ref: "missing", chain: "eip155:56", address: "0x9999999999999999999999999999999999999999" }, accounts, wallets).kind, "unknown");
  });

  it("prepares native smart-account, external EVM and external Solana signing routes", () => {
    const solView = makeView({
      source: { ref: "acct_smart_sol", chain: "solana:mainnet-beta", asset: "solana:mainnet-beta/SOL", address: "11111111111111111111111111111111" },
      destination: { chain: "solana:mainnet-beta", asset: "solana:mainnet-beta/SOL", recipient: SOL_RECIPIENT },
      quote: {
        sourceChain: "solana:mainnet-beta",
        sourceAsset: "solana:mainnet-beta/SOL",
        destinationChain: "solana:mainnet-beta",
        destinationAsset: "solana:mainnet-beta/SOL",
        feeAsset: "solana:mainnet-beta/SOL",
        depositAddress: "11111111111111111111111111111112",
      },
      depositAddress: "11111111111111111111111111111112",
      version: 2,
    });
    solView.fundingPlan = null;
    const solApproved = { ...solView, status: "approved" };
    const solPlan = makePlan(solApproved, {
      depositAddress: "11111111111111111111111111111112",
      sourceChain: "solana:mainnet-beta",
      sourceAsset: "solana:mainnet-beta/SOL",
      destinationChain: "solana:mainnet-beta",
      destinationAsset: "solana:mainnet-beta/SOL",
      feeAsset: "solana:mainnet-beta/SOL",
      recipient: SOL_RECIPIENT,
    });
    const solPrepared = prepareSigning(solApproved, solPlan, [accounts[2]], [], { ...presence, nowMs: NOW });
    assert.equal(solPrepared.ok, true);
    assert.equal(solPrepared.mode, "smart_solana");
    assert.equal(solPrepared.withdrawAsset, "SOL");
    assert.equal(solPrepared.amount, solApproved.quote.sourceAmount);
    assert.equal(solPrepared.to, "11111111111111111111111111111112");

    const evmView = approvedView();
    const evmPlan = makePlan(evmView);
    const ext = prepareSigning(evmView, evmPlan, [accounts[1]], wallets, { ...presence, nowMs: NOW });
    assert.equal(ext.ok, true);
    assert.equal(ext.mode, "external_evm");
    assert.equal(ext.reference, "56");
    assert.equal(ext.contract, "0x55d398326f99059ff775485246999027b3197955");
    assert.equal(ext.to, DEPOSIT);
    assert.equal(ext.from, SOURCE);

    const missing = signingSupport(evmView, [accounts[1]], wallets, { hasEvmProvider: false, hasSolanaProvider: true });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, "missing_signer");

    // EVM smart-account ERC-20 funding: exact bound plan → transfer(deposit, amount).
    const smartEvm = prepareSigning(evmView, evmPlan, [accounts[0]], [], { ...presence, nowMs: NOW });
    assert.equal(smartEvm.ok, true);
    assert.equal(smartEvm.mode, "smart_evm");
    assert.equal(smartEvm.chainReference, "56");
    assert.equal(smartEvm.to, "0x55d398326f99059ff775485246999027b3197955");
    assert.equal(smartEvm.value, "0");
    assert.equal(smartEvm.data.startsWith("0xa9059cbb"), true);
    assert.equal(smartEvm.data.length, 10 + 64 * 2);
    assert.equal(smartEvm.data.slice(10 + 24, 10 + 64).toLowerCase(), DEPOSIT.slice(2).toLowerCase());
    assert.equal(BigInt("0x" + smartEvm.data.slice(10 + 64)).toString(), evmPlan.sourceAmount);
  });

  it("prepares EVM smart-account native funding and rejects wrong chain or invalid token", () => {
    const nativeAsset = "eip155:56/slip44:60";
    const view = makeView({
      source: { ref: "acct_smart_evm", chain: "eip155:56", asset: nativeAsset, address: SOURCE },
      quote: { sourceAsset: nativeAsset, feeAsset: nativeAsset },
      version: 2,
    });
    view.fundingPlan = null;
    const approved = { ...view, status: "approved" };
    const plan = makePlan(approved, { sourceAsset: nativeAsset, feeAsset: nativeAsset });
    const prepared = prepareSigning(approved, plan, [accounts[0]], [], { ...presence, nowMs: NOW });
    assert.equal(prepared.ok, true);
    assert.equal(prepared.mode, "smart_evm");
    assert.equal(prepared.to, DEPOSIT);
    assert.equal(prepared.value, approved.quote.sourceAmount);
    assert.equal(prepared.data, "0x");

    const wrongChain = {
      ...approved,
      source: { ...approved.source, chain: "eip155:8453" },
      quote: { ...approved.quote, sourceChain: "eip155:8453" },
    };
    assert.equal(signingSupport(wrongChain, [accounts[0]], [], presence).ok, false);
    const badToken = makeView({
      source: { ref: "acct_smart_evm", chain: "eip155:56", asset: "eip155:56/erc20:not-an-address", address: SOURCE },
    });
    const bad = signingSupport(badToken, [accounts[0]], [], presence);
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "invalid_asset");
  });

  it("prepares Solana smart-account SPL funding with the mint and deposit address", () => {
    const mint = "USDCmint11111111111111111111111111111111";
    const asset = `solana:mainnet-beta/spl:${mint}`;
    const deposit = "11111111111111111111111111111112";
    const solView = makeView({
      source: { ref: "acct_smart_sol", chain: "solana:mainnet-beta", asset, address: "11111111111111111111111111111111" },
      destination: { chain: "solana:mainnet-beta", asset, recipient: SOL_RECIPIENT },
      quote: {
        sourceChain: "solana:mainnet-beta",
        sourceAsset: asset,
        destinationChain: "solana:mainnet-beta",
        destinationAsset: asset,
        feeAsset: asset,
        depositAddress: deposit,
      },
      depositAddress: deposit,
      version: 2,
    });
    solView.fundingPlan = null;
    const approved = { ...solView, status: "approved" };
    const plan = makePlan(approved, {
      depositAddress: deposit,
      sourceChain: "solana:mainnet-beta",
      sourceAsset: asset,
      destinationChain: "solana:mainnet-beta",
      destinationAsset: asset,
      feeAsset: asset,
      recipient: SOL_RECIPIENT,
    });
    const prepared = prepareSigning(approved, plan, [accounts[2]], [], { ...presence, nowMs: NOW });
    assert.equal(prepared.ok, true);
    assert.equal(prepared.mode, "smart_solana");
    assert.equal(prepared.withdrawAsset, mint);
    assert.equal(prepared.to, deposit);
    assert.equal(prepared.amount, approved.quote.sourceAmount);

    const badMint = makeView({
      source: { ref: "acct_smart_sol", chain: "solana:mainnet-beta", asset: "solana:mainnet-beta/spl:not-base58", address: "11111111111111111111111111111111" },
    });
    const bad = signingSupport(badMint, [accounts[2]], [], presence);
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "invalid_asset");

    const review = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    assert.match(review, /peridot\.wallet\.evmExecute/);
    assert.match(review, /depositAddress: prepared\.to/);
    assert.match(review, /agentPaymentIntentId: current\.id/);
    assert.match(review, /agentPaymentClaimId: current\.dispatchClaimId/);
    assert.match(review, /agentPaymentVersion: current\.version/);
    assert.match(review, /agentPaymentExpiresAt: plan\.expiresAt/);
  });
});

describe("error mapping and API client", () => {
  const view = makeView();
  it("maps every structured error code to distinct copy", () => {
    const messages = new Set();
    const cases = [
      { code: "not_found", message: "Payment not found" },
      { code: "conflict", reason: "stale_version", message: "Payment version is stale" },
      { code: "capability_error", reason: "grant_unavailable", message: "Grant gone" },
      { code: "throttled", message: "Too many" },
      { code: "feature_disabled", message: "Off" },
      { code: "validation", message: "Bad" },
      { code: "network", message: "Offline" },
    ];
    for (const c of cases) {
      const text = agentPaymentErrorMessage(c);
      assert.ok(text.length > 10);
      messages.add(text);
    }
    assert.equal(messages.size, cases.length);
    assert.match(agentPaymentErrorMessage({ code: "not_found", message: "" }), /isn't available/i);
    assert.match(agentPaymentErrorMessage({ code: "capability_error", reason: "grant_unavailable", message: "" }), /connection/i);
    assert.equal(shouldRefetchPayment({ code: "throttled", message: "" }), false);
    assert.equal(shouldRefetchPayment({ code: "network", message: "" }), false);
    assert.equal(shouldRefetchPayment({ code: "conflict", reason: "expired", message: "" }), true);
  });

  it("calls the first-party session routes with encoded ids and raises structured errors", async () => {
    const api = fakeTransport({
      "GET /v1/agent/payments": { ok: true, data: { items: [view], nextCursor: "pay_abc123" } },
      "GET /v1/agent/payments/pay_abc123": { ok: true, data: view },
      "POST /v1/agent/payments/pay_abc123/reject": {
        ok: false,
        data: { statusCode: 503, code: "feature_disabled", message: "Agent payments are disabled" },
      },
    });
    const page = await listAgentPayments(api);
    assert.equal(page.items.length, 1);
    assert.equal(page.nextCursor, "pay_abc123");
    await listAgentPayments(api, "next/cursor");
    assert.equal(api.calls[1].path, "/v1/agent/payments?cursor=next%2Fcursor");
    await assert.rejects(
      () => rejectAgentPayment(api, "pay_abc123", { expectedVersion: 3 }),
      (e) => e instanceof AgentPaymentsApiError && e.code === "feature_disabled",
    );
    // Legacy statusCode bodies still map to codes.
    const legacy = fakeTransport({
      "GET /v1/agent/payments/pay_x": { ok: false, data: { statusCode: 404, message: "Not found" } },
    });
    await assert.rejects(
      () => getAgentPayment(legacy, "pay_x"),
      (e) => e instanceof AgentPaymentsApiError && e.code === "not_found",
    );
  });

  it("keeps flat REST capability_error + reason on 422 and gate errors without statusCode", async () => {
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_x/dispatch/check": {
        ok: false,
        data: {
          statusCode: 422,
          code: "capability_error",
          reason: "grant_unavailable",
          message: "Payment grant is no longer active or sufficient",
        },
      },
      "POST /v1/agent/payments/pay_x/approve": {
        ok: false,
        data: { code: "conflict", reason: "stale_version", message: "Payment version is stale" },
      },
      "POST /v1/agent/payments/pay_x/reject": {
        ok: false,
        data: { error: { code: "validation", reason: "bad_terms", message: "Terms invalid" } },
      },
      "GET /v1/agent/payments/pay_x": {
        ok: false,
        data: { statusCode: 422, message: "Unprocessable" },
      },
    });
    await assert.rejects(
      () => checkAgentPaymentDispatch(api, "pay_x", { claimId: "claim-1" }),
      (e) =>
        e instanceof AgentPaymentsApiError &&
        e.code === "capability_error" &&
        e.reason === "grant_unavailable" &&
        /grant is no longer active/.test(e.message),
    );
    await assert.rejects(
      () => approveAgentPayment(api, "pay_x", { expectedVersion: 3, expectedDigest: DIGEST }),
      (e) => e instanceof AgentPaymentsApiError && e.code === "conflict" && e.reason === "stale_version",
    );
    await assert.rejects(
      () => rejectAgentPayment(api, "pay_x", { expectedVersion: 3 }),
      (e) => e instanceof AgentPaymentsApiError && e.code === "validation" && e.reason === "bad_terms",
    );
    await assert.rejects(
      () => getAgentPayment(api, "pay_x"),
      (e) => e instanceof AgentPaymentsApiError && e.code === "validation",
    );
  });
});

describe("login split and HTML safety guards", () => {
  const files = [];
  function collect(dir) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) collect(full);
      else if (/\.(ts|tsx)$/.test(name)) files.push(full);
    }
  }
  collect(new URL("../src/feat/agent", import.meta.url).pathname);
  collect(new URL("../src/pages/agent", import.meta.url).pathname);
  files.push(new URL("../src/shared/app/agentPaymentResume.ts", import.meta.url).pathname);

  it("introduces no hosted/popup login or raw HTML injection", () => {
    const banned = ["window" + ".open", "popup" + "BaseUrl", "openLogin" + "Popup", "HOSTED_" + "LOGIN_URL", "PROD_" + "BASE_URL"];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const token of banned) assert.equal(text.includes(token), false, `${file} contains ${token}`);
      assert.equal(text.includes("dangerouslySet" + "InnerHTML"), false, file);
      assert.equal(/href=\{[^}]*approvalUrl/.test(text), false, `${file} must not link agent-supplied approvalUrl`);
    }
  });

  it("uses shared UI primitives (BottomSheet/UIButton/Card) rather than new dialog surfaces", () => {
    const source = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    assert.match(source, /from "\.\.\/\.\.\/shared\/components\/ui\/BottomSheet"/);
    assert.match(source, /from "\.\.\/\.\.\/shared\/components\/ui\/UIButton"/);
    assert.equal(source.includes('role="dialog"'), false);
    assert.equal(source.includes("window." + "confirm("), false);
    const inbox = readFileSync(new URL("../src/pages/agent/AgentPayments.tsx", import.meta.url), "utf8");
    assert.match(inbox, /from "\.\.\/\.\.\/shared\/components\/ui\/ListRow"/);
    assert.equal(/rounded-full/.test(source + inbox), false);
  });
});

describe("hardening regressions: simulated plans, dispatch claims and verified SPL deposit", () => {
  it("refuses to sign or expose a signing plan for simulated providers", () => {
    const view = makeView({
      status: "approved",
      version: 4,
      quote: { ...makeView().quote, simulated: true },
    });
    const plan = makePlan(view, { simulated: true });
    assert.equal(validateSigningPlan(view, plan, NOW).reason, "simulated_provider");
    assert.equal(signingPlanFor(view, NOW), null);
    const prepared = prepareSigning(view, plan, [], [], {
      hasEvmProvider: true,
      hasSolanaProvider: true,
      nowMs: NOW,
    });
    assert.equal(prepared.ok, false);
    assert.equal(prepared.mode, undefined);
    assert.match(prepared.message, /didn't match|nothing was signed/i);
    // A real plan on a simulated view is also refused (no wallet-side override).
    const real = makePlan({ ...view, quote: makeView().quote }, { simulated: false });
    assert.equal(validateSigningPlan(view, real, NOW).reason, "simulated_provider");
    assert.equal(
      signingSupport(view, [], [], { hasEvmProvider: true, hasSolanaProvider: true }).code,
      "simulated_provider",
    );
  });

  it("uses the dispatch endpoint before external signing and blocks fresh signing/rejection once claimed", async () => {
    const view = approvedView();
    const req = buildDispatchRequest(view, NOW);
    assert.deepEqual(req, { expectedVersion: view.version, expectedDigest: DIGEST });
    const claimedPayment = { ...view, status: "submitting", version: view.version + 1, dispatchClaimId: "claim-1" };
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/dispatch": {
        ok: true,
        data: { payment: claimedPayment, attempt: { id: "att-1", intentId: view.id, attemptNo: 1, kind: "dispatch", status: "claimed", chainTxHash: null, signedOperationRef: null, createdAt: view.createdAt } },
      },
    });
    const claimed = await claimAgentPaymentDispatch(api, view.id, req);
    assert.equal(claimed.payment.dispatchClaimId, "claim-1");
    assert.deepEqual(
      api.calls.map((c) => `${c.method} ${c.path}`),
      ["POST /v1/agent/payments/pay_abc123/dispatch"],
    );
    assert.deepEqual(api.calls[0].body, req);

    // Claimed-but-unresolved attempt: no fresh signing plan, no reject/dispatch.
    assert.equal(signingPlanFor(claimedPayment, NOW), null);
    assert.equal(canReject(claimedPayment, NOW), false);
    assert.equal(buildRejectRequest(claimedPayment, NOW), null);
    assert.equal(buildDispatchRequest(claimedPayment, NOW), null);
    assert.equal(buildDispatchRequest({ ...view, dispatchClaimId: "claim-1" }, NOW), null);
    const claimedError = toAgentPaymentFailure(
      new AgentPaymentsApiError("conflict", "Payment was already dispatched", "already_dispatched"),
    );
    assert.equal(shouldRefetchPayment(claimedError), true);
    assert.match(agentPaymentErrorMessage(claimedError), /already|tracked|status/i);
  });

  it("maps an unresolved verified SPL deposit target to an explicit failure before signing", () => {
    const err = Object.assign(new Error("The provider deposit address has no verified token account for this mint — nothing was signed or sent."), {
      code: "deposit_target_unresolved",
    });
    const result = signatureResultFromError(err);
    assert.equal(result.outcome, "failed");
    assert.match(result.message, /can't be verified/i);
  });

  it("wires the verified deposit target, pre-signature claim, live check and deadline into every signing route", () => {
    const source = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    const send = readFileSync(new URL("../src/feat/chain/utils/externalSend.ts", import.meta.url), "utf8");
    assert.match(source, /claimAgentPaymentDispatch/);
    assert.match(source, /claimExternalDispatch\(view\)/);
    assert.match(source, /preparePhantomTransfer\(\{[\s\S]*?depositAddress: prepared\.to/);
    assert.match(source, /agentPaymentClaimId: current\.dispatchClaimId/);
    assert.match(source, /agentPaymentExpiresAt: plan\.expiresAt/);
    assert.match(send, /depositAddress\?: string/);
    assert.match(send, /buildExternalTransfer\(\{[\s\S]*?depositAddress/);

    // Smart-account routes: claim BEFORE the fee quote / passkey signer.
    const smartSol = source.slice(source.indexOf('prepared.mode === "smart_solana"'), source.indexOf('} else if (prepared.mode === "smart_evm")'));
    assert.ok(smartSol.indexOf("claimExternalDispatch(view)") >= 0);
    assert.ok(smartSol.indexOf("claimExternalDispatch(view)") < smartSol.indexOf("peridot.wallet.withdraw("));
    const smartEvm = source.slice(source.indexOf('prepared.mode === "smart_evm"'), source.indexOf('} else if (prepared.mode === "external_evm")'));
    assert.ok(smartEvm.indexOf("claimExternalDispatch(view)") >= 0);
    assert.ok(smartEvm.indexOf("claimExternalDispatch(view)") < smartEvm.indexOf("peridot.wallet.evmExecute("));

    // External EVM: claim → connect/switch waits → live policy check → signing request.
    const evmBranch = source.slice(source.indexOf('prepared.mode === "external_evm"'), source.indexOf("} else {", source.indexOf('prepared.mode === "external_evm"')));
    assert.ok(evmBranch.indexOf("claimExternalDispatch(view)") < evmBranch.indexOf("connectMetaMaskWallet("));
    assert.ok(evmBranch.indexOf("connectMetaMaskWallet(") < evmBranch.indexOf("checkClaimPolicy(current)"));
    assert.ok(evmBranch.indexOf("checkClaimPolicy(current)") < evmBranch.indexOf("sendMetaMaskTransaction("));

    // External Solana: claim → Phantom connect wait → fresh blockhash tx → live check → signing request.
    const solBranch = source.slice(source.indexOf("prepared.mode === \"external_solana\"") >= 0 ? source.indexOf("// Claim BEFORE the Phantom connection prompt") : source.indexOf("// Claim BEFORE the Phantom connection prompt"));
    assert.ok(solBranch.indexOf("claimExternalDispatch(view)") >= 0);
    assert.ok(solBranch.indexOf("claimExternalDispatch(view)") < solBranch.indexOf("connectPhantomWallet("));
    assert.ok(solBranch.indexOf("connectPhantomWallet(") < solBranch.indexOf("preparePhantomTransfer("));
    assert.ok(solBranch.indexOf("preparePhantomTransfer(") < solBranch.indexOf("checkClaimPolicy(current)"));
    assert.ok(solBranch.indexOf("checkClaimPolicy(current)") < solBranch.indexOf("sendPhantomTransaction("));
    assert.equal(source.includes("sendPreparedWithPhantom("), false, "external wallet sign no longer combines connect + sign");

    // Returned hashes are retained in memory + durably before attaching; definitive pre-sign rejection abandons the claim.
    assert.match(source, /pendingMemoryRef\.current\.set\(view\.id, action\)/);
    assert.match(source, /persistPendingAction\(view\.id, action\)/);
    assert.match(source, /resolvePendingAction\(view\.id, pendingMemoryRef\.current\)/);
    assert.match(source, /abandonClaim\(claimed\)/);

    // N3: external branches admit immediately after the live check and BEFORE the wallet signer.
    assert.ok(evmBranch.indexOf("checkClaimPolicy(current)") < evmBranch.indexOf("admitExternalClaim(current, prepared)"));
    assert.ok(evmBranch.indexOf("admitExternalClaim(current, prepared)") < evmBranch.indexOf("sendMetaMaskTransaction("));
    assert.ok(solBranch.indexOf("checkClaimPolicy(current)") < solBranch.indexOf("admitExternalClaim(current, prepared)"));
    assert.ok(solBranch.indexOf("admitExternalClaim(current, prepared)") < solBranch.indexOf("sendPhantomTransaction("));
    // Post-admission catch never abandons.
    assert.match(source, /if \(admitted\) \{[\s\S]*?if \(claimed && !admitted/);
  });
});

describe("hardening round 2: pre-signer check, abandon, durable retry, external wallet waits", () => {
  it("classifies only definitive pre-signature rejections (never timeouts/unknown)", () => {
    assert.equal(isDefinitivePreSignRejection(Object.assign(new Error("User rejected the request."), { code: 4001 })), true);
    assert.equal(isDefinitivePreSignRejection(new FeeApprovalDeniedError()), true);
    const notAllowed = new Error("operation cancelled");
    notAllowed.name = "NotAllowedError";
    assert.equal(isDefinitivePreSignRejection(notAllowed), true);
    assert.equal(
      isDefinitivePreSignRejection(Object.assign(new Error("This payment can no longer be signed"), { code: "dispatch_check_refused" })),
      true,
    );
    assert.equal(isDefinitivePreSignRejection(new Error("Request timeout after 30s")), false);
    assert.equal(isDefinitivePreSignRejection(new Error("Unknown send outcome")), false);
    assert.equal(isDefinitivePreSignRejection(new Error("RPC connection failed")), false);
  });

  it("builds claim-bound check and abandon requests only for valid claimed attempts", () => {
    assert.deepEqual(buildDispatchCheckRequest("claim-1"), { claimId: "claim-1" });
    assert.equal(buildDispatchCheckRequest(""), null);
    const approved = approvedView();
    assert.equal(buildAbandonDispatchRequest(approved), null);
    const claimed = { ...approved, status: "submitting", version: approved.version + 1, dispatchClaimId: "claim-1" };
    assert.deepEqual(buildAbandonDispatchRequest(claimed), {
      claimId: "claim-1",
      expectedVersion: claimed.version,
      reason: "signer_rejected",
    });
    assert.equal(buildAbandonDispatchRequest({ ...claimed, chainTxHash: "0x" + "a".repeat(64) }), null);
    assert.equal(buildAbandonDispatchRequest({ ...claimed, signedOperationRef: "evm:56:0xabc" }), null);
  });

  it("stores durable pending actions per intent and rejects malformed storage", () => {
    const store = new Map();
    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    };
    const req = { expectedVersion: 4, signedOperationRef: "evm:56:0x" + "a".repeat(64), chainTxHash: "0x" + "a".repeat(64) };
    savePendingAgentAction("pay-1", { kind: "submit", request: req }, storage);
    assert.deepEqual(readPendingAgentAction("pay-1", storage), { kind: "submit", request: req });
    clearPendingAgentAction("pay-1", storage);
    assert.equal(readPendingAgentAction("pay-1", storage), null);
    store.set(
      "pid_agent_pending_pay-2",
      JSON.stringify({ kind: "abandon", request: { claimId: "c", expectedVersion: 0, reason: "signer_rejected" } }),
    );
    assert.equal(readPendingAgentAction("pay-2", storage), null);
    savePendingAgentAction(
      "pay-3",
      { kind: "abandon", request: { claimId: "claim-1", expectedVersion: 2, reason: "signer_rejected" } },
      storage,
    );
    assert.deepEqual(readPendingAgentAction("pay-3", storage), {
      kind: "abandon",
      request: { claimId: "claim-1", expectedVersion: 2, reason: "signer_rejected" },
    });
  });

  it("calls the claim check and abandon endpoints with first-party POSTs", async () => {
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/dispatch/check": { ok: true, data: { ok: true } },
      "POST /v1/agent/payments/pay_abc123/abandon": { ok: true, data: { ...approvedView(), status: "failed" } },
    });
    assert.deepEqual(await checkAgentPaymentDispatch(api, "pay_abc123", { claimId: "claim-1" }), { ok: true });
    assert.equal(api.calls[0].path, "/v1/agent/payments/pay_abc123/dispatch/check");
    assert.deepEqual(api.calls[0].body, { claimId: "claim-1" });
    const failed = await abandonAgentPaymentDispatch(api, "pay_abc123", {
      claimId: "claim-1",
      expectedVersion: 4,
      reason: "signer_rejected",
    });
    assert.equal(failed.status, "failed");
    assert.equal(api.calls[1].path, "/v1/agent/payments/pay_abc123/abandon");
  });

  it("separates extension connect/switch waits from the transaction-signing request", async () => {
    const { connectMetaMaskWallet, sendMetaMaskTransaction, connectPhantomWallet, sendPhantomTransaction } =
      await import("../src/feat/chain/utils/externalSend.ts");
    const prevWindow = globalThis.window;
    const evmCalls = [];
    const evm = {
      isMetaMask: true,
      request: async ({ method }) => {
        evmCalls.push(method);
        if (method === "eth_requestAccounts") return ["0x" + "1".repeat(40)];
        if (method === "eth_chainId") return "0x61";
        if (method === "eth_sendTransaction") return "0x" + "b".repeat(64);
        return null;
      },
    };
    const phantomCalls = [];
    const phantom = {
      connect: async () => ({ publicKey: { toString: () => "11111111111111111111111111111111" } }),
      signAndSendTransaction: async () => {
        phantomCalls.push("signAndSendTransaction");
        return { signature: "5".repeat(64) };
      },
    };
    globalThis.window = { ethereum: evm, phantom: { solana: phantom } };
    try {
      await connectMetaMaskWallet({ reference: "97", from: "0x" + "1".repeat(40) });
      assert.ok(evmCalls.includes("eth_requestAccounts"));
      assert.ok(evmCalls.includes("wallet_switchEthereumChain"));
      assert.equal(evmCalls.includes("eth_sendTransaction"), false, "connect/switch never requests a signature");
      const hash = await sendMetaMaskTransaction({ from: "0x" + "1".repeat(40), to: "0x" + "2".repeat(40), amount: "10" });
      assert.match(hash, /^0x[0-9a-f]{64}$/);
      assert.equal(evmCalls.filter((m) => m === "eth_sendTransaction").length, 1);

      await connectPhantomWallet("11111111111111111111111111111111");
      assert.deepEqual(phantomCalls, []);
      const sig = await sendPhantomTransaction({});
      assert.equal(sig, "5".repeat(64));
      assert.deepEqual(phantomCalls, ["signAndSendTransaction"]);
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });

  it("a policy refusal after the connection wait aborts before any signing request", async () => {
    const { connectMetaMaskWallet } = await import("../src/feat/chain/utils/externalSend.ts");
    const prevWindow = globalThis.window;
    const calls = [];
    globalThis.window = {
      ethereum: {
        isMetaMask: true,
        request: async ({ method }) => {
          calls.push(method);
          if (method === "eth_requestAccounts") return ["0x" + "1".repeat(40)];
          if (method === "eth_chainId") return "0x61";
          return "0x" + "b".repeat(64);
        },
      },
    };
    try {
      await connectMetaMaskWallet({ reference: "97", from: "0x" + "1".repeat(40) });
      const policy = await checkAgentPaymentDispatch(
        fakeTransport({
          "POST /v1/agent/payments/pay_abc123/dispatch/check": {
            ok: false,
            data: { statusCode: 422, code: "capability_error", reason: "grant_unavailable", message: "Payment grant is no longer active or sufficient" },
          },
        }),
        "pay_abc123",
        { claimId: "claim-1" },
      ).catch((e) => e);
      assert.ok(policy instanceof AgentPaymentsApiError);
      assert.equal(policy.reason, "grant_unavailable");
      assert.equal(calls.includes("eth_sendTransaction"), false, "refused check never reaches signing");
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });
});

describe("hardening round 3: N3 pre-signer admission and N4 durable attachment", () => {
  const TX = "0x" + "a".repeat(64);
  const REF = `evm:56:${TX}`;
  const submitReq = { expectedVersion: 4, signedOperationRef: REF, chainTxHash: TX, claimId: "claim-1" };
  const submitAction = { kind: "submit", request: submitReq };

  it("N4: reports durable-save failures explicitly (throwing setItem, absent storage) instead of pretending saved", () => {
    const throwingSet = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {},
    };
    assert.deepEqual(persistPendingAction("pay-1", submitAction, throwingSet), {
      ok: false,
      reason: "write_failed",
    });
    assert.deepEqual(persistPendingAction("pay-1", submitAction, null), { ok: false, reason: "unavailable" });
    const okStore = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    assert.deepEqual(persistPendingAction("pay-1", submitAction, okStore), { ok: true });
  });

  it("N4: getItem throwing is explicit when memory has no copy; memory still wins when present", () => {
    const throwingGet = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {},
      removeItem: () => {},
    };
    const empty = createPendingActionMemory();
    assert.deepEqual(resolvePendingAction("pay-1", empty, throwingGet), {
      action: null,
      storageError: "read_failed",
    });
    assert.deepEqual(resolvePendingAction("pay-1", empty, null), {
      action: null,
      storageError: "unavailable",
    });
    const memory = createPendingActionMemory();
    memory.set("pay-1", submitAction);
    assert.deepEqual(resolvePendingAction("pay-1", memory, throwingGet), {
      action: submitAction,
      storageError: null,
    });
  });

  it("N4: POSTs directly from the in-memory action even when storage fails; evidence retained on the server clears", async () => {
    const memory = createPendingActionMemory();
    memory.set("pay-1", submitAction);
    const throwingStore = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
    };
    assert.equal(persistPendingAction("pay-1", memory.get("pay-1"), throwingStore).ok, false);
    const updated = {
      ...makeView({ status: "submitted", version: 5, chainTxHash: TX, signedOperationRef: REF }),
    };
    const api = fakeTransport({
      "POST /v1/agent/payments/pay-1/submission": { ok: true, data: updated },
    });
    const action = resolvePendingAction("pay-1", memory, throwingStore).action;
    assert.deepEqual(action, submitAction);
    const result = await flushPendingAgentAction({
      id: "pay-1",
      action,
      api,
      getView: async () => updated,
    });
    assert.equal(result.outcome, "retained");
    assert.equal(api.calls.length, 1);
    assert.deepEqual(api.calls[0].body, submitReq);
    assert.equal(result.view.chainTxHash, TX);
  });

  it("N4: evidence on a recovered attempt alone counts as retained; exact pair required", () => {
    const view = makeView({
      status: "completed",
      chainTxHash: null,
      signedOperationRef: null,
      attempts: [{ id: "att-1", chainTxHash: TX, signedOperationRef: REF }],
    });
    assert.equal(evidenceRetained(view, submitReq), true);
    assert.equal(evidenceRetained({ ...view, attempts: [{ id: "att-1", chainTxHash: TX, signedOperationRef: "solana:x" }] }, submitReq), false);
    assert.equal(evidenceRetained(makeView({ chainTxHash: TX, signedOperationRef: null }), submitReq), false);
  });

  it("N4: recovered view with null hash is never cleared; POST runs and preserves the returned hash when unconfirmed", async () => {
    const recovered = makeView({ status: "completed", version: 5, chainTxHash: null, signedOperationRef: null });
    const api = fakeTransport({
      "POST /v1/agent/payments/pay-1/submission": {
        ok: false,
        data: { statusCode: 409, code: "conflict", reason: "already_dispatched", message: "Payment was already dispatched" },
      },
      "GET /v1/agent/payments/pay-1": { ok: true, data: recovered },
    });
    const result = await flushPendingAgentAction({
      id: "pay-1",
      action: submitAction,
      api,
      getView: () => getAgentPayment(api, "pay-1"),
      currentView: recovered,
    });
    assert.equal(result.outcome, "keep");
    assert.equal(result.recoveryRef, TX);
    assert.match(result.message, new RegExp(TX));
    assert.equal(api.calls[0].path, "/v1/agent/payments/pay-1/submission");
  });

  it("N4: terminal failed view with an outstanding returned hash keeps the local evidence for recovery", async () => {
    const failed = makeView({ status: "failed", version: 5, chainTxHash: null, signedOperationRef: null });
    const api = fakeTransport({
      "POST /v1/agent/payments/pay-1/submission": {
        ok: false,
        data: { statusCode: 409, code: "conflict", reason: "status_failed", message: "Payment is no longer executable" },
      },
      "GET /v1/agent/payments/pay-1": { ok: true, data: failed },
    });
    const memory = createPendingActionMemory();
    memory.set("pay-1", submitAction);
    const result = await flushPendingAgentAction({
      id: "pay-1",
      action: submitAction,
      api,
      getView: () => getAgentPayment(api, "pay-1"),
      currentView: failed,
    });
    assert.equal(result.outcome, "keep");
    assert.equal(result.recoveryRef, TX);
    assert.deepEqual(memory.get("pay-1"), submitAction, "local evidence preserved for reconciliation");
    // A failed status alone never triggers a clear.
    assert.equal(api.calls.some((c) => c.path.endsWith("/submission")), true);
  });

  it("N4: successful retry clears only when the server returns the exact hash/ref", async () => {
    const updated = makeView({ status: "submitted", version: 5, chainTxHash: TX, signedOperationRef: REF });
    const api = fakeTransport({
      "POST /v1/agent/payments/pay-1/submission": { ok: true, data: updated },
    });
    const memory = createPendingActionMemory();
    memory.set("pay-1", submitAction);
    const result = await flushPendingAgentAction({
      id: "pay-1",
      action: submitAction,
      api,
      getView: async () => updated,
    });
    assert.equal(result.outcome, "retained");
    if (result.outcome === "retained" || result.outcome === "cleared") {
      memory.delete("pay-1");
      clearPendingAgentAction("pay-1", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    }
    assert.equal(memory.get("pay-1"), null);

    // Server returns a view without the hash -> not retained, keep evidence.
    const apiMissing = fakeTransport({
      "POST /v1/agent/payments/pay-1/submission": {
        ok: true,
        data: makeView({ status: "submitted", version: 5, chainTxHash: null, signedOperationRef: null }),
      },
      "GET /v1/agent/payments/pay-1": {
        ok: true,
        data: makeView({ status: "submitted", version: 5, chainTxHash: null, signedOperationRef: null }),
      },
    });
    const missing = await flushPendingAgentAction({
      id: "pay-1",
      action: submitAction,
      api: apiMissing,
      getView: () => getAgentPayment(apiMissing, "pay-1"),
    });
    assert.equal(missing.outcome, "keep");
    assert.equal(missing.recoveryRef, TX);
  });

  it("N3: builds and posts the pre-signer admission request for external wallets only", async () => {
    const view = makeView({ status: "submitting", version: 4, dispatchClaimId: "claim-1" });
    const evmReq = buildDispatchAdmissionRequest(view, {
      ok: true,
      mode: "external_evm",
      reference: "56",
      from: "0x" + "A".repeat(40),
      to: "0x" + "B".repeat(40),
      amount: "1000",
      providerCode: "metamask",
    });
    assert.deepEqual(evmReq, {
      claimId: "claim-1",
      expectedVersion: 4,
      operation: `evm:56:0x${"a".repeat(40)}:0x${"b".repeat(40)}:1000:native:${FUTURE}`,
    });
    const solReq = buildDispatchAdmissionRequest(view, {
      ok: true,
      mode: "external_solana",
      from: "11111111111111111111111111111111",
      to: "22222222222222222222222222222222",
      amount: "5000000",
      chain: "solana:mainnet-beta",
    });
    assert.equal(
      solReq?.operation,
      `solana:11111111111111111111111111111111:22222222222222222222222222222222:5000000:SOL:${FUTURE}`,
    );
    assert.equal(
      buildDispatchAdmissionRequest(view, {
        ok: true,
        mode: "smart_evm",
        chainReference: "56",
        from: SOURCE,
        to: DEPOSIT,
        value: "1",
        data: "0x",
      }),
      null,
    );
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/dispatch/admit": { ok: true, data: { ok: true } },
    });
    assert.deepEqual(await admitAgentPaymentDispatch(api, "pay_abc123", evmReq), { ok: true });
    assert.equal(api.calls[0].path, "/v1/agent/payments/pay_abc123/dispatch/admit");
    assert.deepEqual(api.calls[0].body, evmReq);
  });

  it("N3: a post-admission abandon report stays submitting and clears only the pending abandon action", async () => {
    const abandoned = { kind: "abandon", request: { claimId: "claim-1", expectedVersion: 4, reason: "signer_rejected" } };
    const stillSubmitting = makeView({ status: "submitting", version: 4, dispatchClaimId: "claim-1" });
    const api = fakeTransport({
      "POST /v1/agent/payments/pay-1/abandon": {
        ok: false,
        data: { statusCode: 409, code: "conflict", reason: "operation_admitted", message: "A signed operation was already admitted" },
      },
      "GET /v1/agent/payments/pay-1": { ok: true, data: stillSubmitting },
    });
    const result = await flushPendingAgentAction({
      id: "pay-1",
      action: abandoned,
      api,
      getView: () => getAgentPayment(api, "pay-1"),
    });
    assert.equal(result.outcome, "cleared");
    assert.equal(result.view?.status, "submitting");
    assert.match(result.message ?? "", /pending for reconciliation/);
  });

  it("N4/N3: review screen wires explicit storage failure, recovery reference, memory-first flush and admission guard", () => {
    const source = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    assert.match(source, /Couldn't save recovery info on this device/);
    assert.match(source, /Recovery reference \$\{result\.recoveryRef\}/);
    assert.match(source, /createPendingActionMemory\(\)/);
    assert.match(source, /admitExternalClaim\(current, prepared\)/);
    assert.match(source, /if \(admitted\)/);
    assert.match(source, /if \(claimed && !admitted && \(!signerInvoked/);
  });
});

describe("W5: read-only preflight UI model, EVM/Solana funding simulation", () => {
  const FROM = "0x" + "1".repeat(40);
  const TO = "0x" + "2".repeat(40);
  const CONTRACT = "0x" + "5".repeat(40);

  function withFetch(impl, fn) {
    const original = globalThis.fetch;
    globalThis.fetch = impl;
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        globalThis.fetch = original;
      });
  }

  function evmRpc(method, result) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, result: method === "eth_estimateGas" ? "0x5208" : result }),
    };
  }

  it("preflights with an empty body and preserves structured errors", async () => {
    const response = {
      ok: true,
      readOnly: true,
      checks: [
        { id: "quote_not_expired", label: "Frozen quote is not expired", status: "pass", detail: "Quote valid until 2026-12-20T12:10:00Z." },
        { id: "provider_dry_quote", label: "Provider dry quote", status: "skipped", detail: "Unsupported." },
      ],
    };
    const api = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/preflight": { ok: true, data: response },
    });
    const res = await preflightAgentPayment(api, "pay_abc123");
    assert.deepEqual(res, response);
    assert.equal(api.calls[0].path, "/v1/agent/payments/pay_abc123/preflight");
    assert.deepEqual(api.calls[0].body, {});

    const off = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/preflight": {
        ok: false,
        data: { statusCode: 503, code: "feature_disabled", reason: "preflight_disabled", message: "Payment preflight is disabled" },
      },
    });
    await assert.rejects(
      () => preflightAgentPayment(off, "pay_abc123"),
      (e) => e instanceof AgentPaymentsApiError && e.code === "feature_disabled" && e.reason === "preflight_disabled",
    );
    const conflict = fakeTransport({
      "POST /v1/agent/payments/pay_abc123/preflight": {
        ok: false,
        data: { statusCode: 409, code: "conflict", reason: "expired", message: "Payment request has expired" },
      },
    });
    await assert.rejects(
      () => preflightAgentPayment(conflict, "pay_abc123"),
      (e) => e instanceof AgentPaymentsApiError && e.code === "conflict" && e.reason === "expired",
    );
  });

  it("formats bounded plain-text preflight checks with status labels and tones", () => {
    const view = preflightView({
      ok: false,
      readOnly: true,
      checks: [
        { id: "check-pass", label: "<b>Quote</b> valid", status: "pass", detail: "ok" },
        { id: "check-fail", label: "Route", status: "fail", detail: "Provider <script>x</script> unavailable \u0007" },
        { id: "check-warn", label: "Fee", status: "warn" },
        { id: "check-skip", label: "Dry quote", status: "skipped" },
        { id: "check-bad", label: "Weird", status: "mystery", detail: "x".repeat(500) },
        null,
      ],
    });
    assert.equal(view.ok, false);
    assert.equal(view.checks.length, 5);
    assert.equal(view.checks[0].label, "Quote valid");
    assert.equal(view.checks[0].statusLabel, "Passed");
    assert.equal(view.checks[0].tone, "done");
    assert.equal(view.checks[1].statusLabel, "Failed");
    assert.equal(view.checks[1].tone, "danger");
    assert.equal(view.checks[1].detail.includes("<"), false);
    assert.match(view.checks[1].detail, /Provider x unavailable/);
    assert.equal(view.checks[2].detail, null);
    assert.equal(view.checks[2].statusLabel, "Warning");
    assert.equal(view.checks[3].statusLabel, "Skipped");
    assert.equal(view.checks[3].tone, "muted");
    assert.equal(view.checks[4].status, "warn");
    assert.equal(view.checks[4].statusLabel, "Unknown");
    assert.equal(view.checks[4].detail, null);
    assert.equal(preflightStatusView("pass").tone, "done");

    const many = preflightView({
      ok: true,
      readOnly: true,
      checks: Array.from({ length: 40 }, () => ({ id: "same", label: "L", status: "pass" })),
    });
    assert.equal(many.checks.length, 32);
    assert.equal(new Set(many.checks.map((c) => c.id)).size, 32);
    assert.deepEqual(preflightView({ ok: true, readOnly: true, checks: "nope" }), { ok: true, checks: [] });
    assert.deepEqual(preflightView(null), { ok: false, checks: [] });
  });

  it("distinguishes preflight-disabled from the payment kill switch", () => {
    const disabled = { code: "feature_disabled", reason: "preflight_disabled", message: "Payment preflight is disabled" };
    assert.equal(isPreflightUnavailable(disabled), true);
    assert.match(preflightErrorMessage(disabled), /preflight isn't available/i);
    const killSwitch = { code: "feature_disabled", message: "Agent payments are disabled" };
    assert.equal(isPreflightUnavailable(killSwitch), false);
    assert.match(agentPaymentErrorMessage(killSwitch), /Payment requests are turned off/i);
    assert.match(preflightErrorMessage(killSwitch), /Payment requests are turned off/i);
    assert.notEqual(preflightErrorMessage(disabled), preflightErrorMessage(killSwitch));
    assert.match(preflightErrorMessage({ code: "conflict", reason: "expired", message: "" }), /expired/i);
    assert.match(preflightErrorMessage({ code: "network", message: "" }), /Couldn't reach PeridotID/i);
  });

  it("simulates EVM funding with eth_call + eth_estimateGas and maps revert/insufficient funds/timeout", async () => {
    const { simulateEvmTransaction } = await import("../src/feat/chain/utils/externalSend.ts");
    const seen = [];
    await withFetch(
      async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push({ url, body, contentType: init.headers["content-type"] });
        return evmRpc(body.method, "0x");
      },
      () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "1000000000000000000" }),
    );
    assert.deepEqual(seen.map((s) => s.body.method), ["eth_call", "eth_estimateGas"]);
    assert.equal(seen[0].url, "https://bsc.example");
    assert.equal(seen[0].contentType, "application/json");
    assert.equal(seen[0].body.params[0].from, FROM);
    assert.equal(seen[0].body.params[0].to, TO);
    assert.equal(seen[0].body.params[0].value, "0xde0b6b3a7640000");
    assert.deepEqual(seen[0].body.params[1], "latest");
    assert.equal(seen[1].body.params.length, 1);

    const erc20 = [];
    await withFetch(
      async (_url, init) => {
        const body = JSON.parse(init.body);
        erc20.push(body);
        return evmRpc(body.method, "0x");
      },
      () => simulateEvmTransaction({ rpcUrl: ["https://bsc.example"], from: FROM, to: TO, amount: "1000", contract: CONTRACT }),
    );
    assert.equal(erc20[0].params[0].to, CONTRACT);
    assert.equal(erc20[0].params[0].value, "0x0");
    assert.match(erc20[0].params[0].data, /^0xa9059cbb/);

    const revert = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted: ERC20: transfer amount exceeds balance" } }),
    });
    await withFetch(revert, () =>
      assert.rejects(
        () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "10" }),
        (e) => /reverted/i.test(e.message) && /nothing was signed or sent/i.test(e.message),
      ),
    );

    const poor = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "insufficient funds for gas * price + value" } }),
    });
    await withFetch(poor, () =>
      assert.rejects(
        () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "10" }),
        (e) => /enough funds/i.test(e.message),
      ),
    );

    const hanging = (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort);
      });
    const started = Date.now();
    // AbortSignal.timeout's timer is unref'd: with a never-settling fetch stub
    // it leaves no live handle on Node 22, so the test runner exits first.
    const keepAlive = setTimeout(() => {}, 1000);
    try {
      await withFetch(hanging, () =>
        assert.rejects(
          () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "10", timeoutMs: 25 }),
          (e) => /didn't respond in time/i.test(e.message),
        ),
      );
    } finally {
      clearTimeout(keepAlive);
    }
    assert.ok(Date.now() - started < 1000);

    await assert.rejects(
      () => simulateEvmTransaction({ rpcUrl: [], from: FROM, to: TO, amount: "10" }),
      /No network RPC is configured/i,
    );
    await assert.rejects(
      () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "not-a-number" }),
      /invalid/i,
    );
  });

  it("validates EVM simulation results by call: ERC-20 false return, empty gas estimate, empty-return tokens", async () => {
    const { simulateEvmTransaction } = await import("../src/feat/chain/utils/externalSend.ts");

    // ERC-20 transfer returning ABI false (32 zero bytes) must fail closed.
    const falseReturn = await withFetch(
      async (_url, init) => {
        const body = JSON.parse(init.body);
        return body.method === "eth_estimateGas"
          ? evmRpc("eth_estimateGas", "0x5208")
          : evmRpc("eth_call", "0x" + "0".repeat(64));
      },
      () =>
        simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "1000", contract: CONTRACT })
          .then(
            () => ({ ok: true }),
            (e) => ({ ok: false, error: e.message }),
          ),
    );
    assert.equal(falseReturn.ok, false);
    assert.match(falseReturn.error, /rejected/i);
    assert.match(falseReturn.error, /nothing was signed or sent/i);

    // Non-returning tokens returning empty `0x` stay compatible.
    await withFetch(
      async (_url, init) => evmRpc(JSON.parse(init.body).method, "0x"),
      () =>
        simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "1000", contract: CONTRACT }),
    );

    // Empty or zero eth_estimateGas must be rejected, not treated as success.
    for (const gas of ["0x", "0x0", "0x00"]) {
      await withFetch(
        async (_url, init) => {
          const body = JSON.parse(init.body);
          const result = body.method === "eth_estimateGas" ? gas : "0x";
          return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
        },
        () =>
          assert.rejects(
            () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "10" }),
            (e) => /gas estimate/i.test(e.message) && /nothing was signed or sent/i.test(e.message),
          ),
      );
    }
  });

  it("prevents eth_sendTransaction when EVM funding simulation fails (mock provider/window)", async () => {
    const { connectMetaMaskWallet, simulateEvmTransaction } = await import("../src/feat/chain/utils/externalSend.ts");
    const prevWindow = globalThis.window;
    const methods = [];
    globalThis.window = {
      ethereum: {
        isMetaMask: true,
        request: async ({ method }) => {
          methods.push(method);
          if (method === "eth_requestAccounts") return [FROM];
          if (method === "eth_chainId") return "0x38";
          if (method === "eth_sendTransaction") throw new Error("signer must not open");
          return null;
        },
      },
    };
    try {
      await connectMetaMaskWallet({ reference: "56", from: FROM });
      assert.equal(methods.includes("eth_sendTransaction"), false);
      await withFetch(
        async () => ({
          ok: true,
          status: 200,
          json: async () => ({ jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } }),
        }),
        () =>
          assert.rejects(
            () => simulateEvmTransaction({ rpcUrl: "https://bsc.example", from: FROM, to: TO, amount: "10" }),
            /reverted/i,
          ),
      );
      assert.equal(methods.includes("eth_sendTransaction"), false, "simulation failure never opens the signer");
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });

  it("wires preflight and funding simulation in the review UI (user-triggered, before policy check/signer)", () => {
    const source = readFileSync(new URL("../src/pages/agent/AgentPaymentReview.tsx", import.meta.url), "utf8");
    assert.match(source, /preflightAgentPayment\(peridot, paymentId\)/);
    assert.match(source, /Read-only preflight\. Nothing was signed or sent\./);
    assert.match(source, /onPress=\{\(\) => void runPreflight\(\)\}/);
    assert.equal((source.match(/runPreflight\(\)/g) ?? []).length, 1, "preflight only runs on explicit user action");
    assert.match(source, /if \(isPreflightUnavailable\(failure\)\)/);

    const evmBranch = source.slice(
      source.indexOf('prepared.mode === "external_evm"'),
      source.indexOf("} else {", source.indexOf('prepared.mode === "external_evm"')),
    );
    assert.ok(evmBranch.indexOf("connectMetaMaskWallet(") < evmBranch.indexOf("simulateEvmTransaction("));
    assert.ok(evmBranch.indexOf("simulateEvmTransaction(") < evmBranch.indexOf("checkClaimPolicy(current)"));
    assert.ok(evmBranch.indexOf("checkClaimPolicy(current)") < evmBranch.indexOf("admitExternalClaim(current, prepared)"));
    assert.ok(evmBranch.indexOf("admitExternalClaim(current, prepared)") < evmBranch.indexOf("sendMetaMaskTransaction("));

    const solBranch = source.slice(source.indexOf("// Claim BEFORE the Phantom connection prompt"));
    assert.ok(solBranch.indexOf("preparePhantomTransfer(") < solBranch.indexOf("simulateTransaction("));
    assert.ok(solBranch.indexOf("simulateTransaction(") < solBranch.indexOf("checkClaimPolicy(current)"));
    assert.ok(solBranch.indexOf("checkClaimPolicy(current)") < solBranch.indexOf("admitExternalClaim(current, prepared)"));
    assert.ok(solBranch.indexOf("admitExternalClaim(current, prepared)") < solBranch.indexOf("sendPhantomTransaction("));
  });

  it("simulates prepared Phantom swaps before signAndSendTransaction", () => {
    const send = readFileSync(new URL("../src/feat/chain/utils/externalSend.ts", import.meta.url), "utf8");
    const swap = send.slice(send.indexOf("export async function swapWithPhantom"));
    assert.ok(swap.indexOf("buildExternalSwap(") < swap.indexOf("simulateTransaction("));
    assert.ok(swap.indexOf("simulateTransaction(") < swap.indexOf("signAndSendTransaction("));
    assert.match(swap, /if \(!simulation\.ok\)/);
  });
});
