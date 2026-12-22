# PRD — Payment Privacy Disclosure and Preflight

**Status:** Proposed — documentation only. No implementation, schema migration,
provider call or production change is authorized by this document.

**Date:** 2026-12-22

**Scope:** PeridotID Agent Payments (`apps/api`, `apps/wallet`, `packages/types`)
and optional wallet swap preflight.

**Builds on:**

- [Agent Payments PRD](AGENT_PAYMENTS.md)
- [Agent Payments roadmap](AGENT_PAYMENTS_ROADMAP.md)
- [Provider validation](AGENT_PAYMENTS_PROVIDER_VALIDATION.md)
- [Swap / Buy](../SWAP.md)
- [Architecture](../ARCHITECTURE.md), [Security](../SECURITY.md),
  [Chain registry](../CHAIN_REGISTRY.md)

**Inspiration boundary:** These features adapt product patterns observed in the
Claire private payments router (provider privacy disclosure, read-only
simulation with checks, and a future multi-provider quote seam). PeridotID is
not being redesigned into Claire. Claire's visual system, components, routing
model, privacy protocols, transport, storage model and browser SDK are out of
scope.

---

## 1. Objective

PeridotID already has a server-authoritative Agent Payments coordinator with a
strong safety model: immutable request terms, frozen quotes, approval digest,
passkey/external-wallet signing, atomic dispatch claims, corroborated receipts
and fail-closed provider configuration.

This PRD adds three capabilities on top of that foundation without changing
signing authority or the PeridotID design:

1. **Per-provider privacy disclosure** shown in review and receipt, replacing
   generic privacy-mode copy with provider-versioned facts about what is hidden,
   what stays public and whom the user trusts.
2. **Read-only preflight** before approval/signing: a provider dry quote plus
   wallet-side transaction simulation that returns checks and never authorizes,
   allocates funds or mutates payment state.
3. **A future multi-provider seam** that can quote more than one validated
   provider and rank them conservatively, without silently downgrading the
   requested privacy mode. This is gated and not part of the first rollout.

A small optional follow-up adds the same preflight pattern to the existing
linked-EVM-wallet swap flow.

### Success criteria

- A user reviewing an agent payment sees provider-specific privacy facts, not
  only a generic `public | basic | advanced` label.
- A completed/refunded receipt carries the same privacy disclosure the user
  reviewed.
- A user can run a read-only preflight and see checks before signing; the
  preflight never changes intent status, quote, approval digest or dispatch
  state.
- Existing safety properties remain intact: no agent signing authority, no
  funding before approval + signature, no second debit, no silent privacy
  downgrade, no feature default-on.
- PeridotID visual design, brand, typography, layout and component system do
  not change.

---

## 2. Current implementation baseline

The following is the code this PRD extends. Paths are relative to the
repository root.

| Area | Current implementation | Gap |
|---|---|---|
| Provider contract | `apps/api/src/integrations/payments/payment-provider.ts`: `PaymentProvider`, capabilities, quote, funding plan, status, errors | No structured privacy disclosure; no dry-quote/preflight method |
| NEAR Intents adapter | `near-intents-provider.ts`, `near-intents-config.ts`, `near-intents-client.ts` | Quote always sends `dry: false`; privacy copy is not provider-owned |
| Mock provider | `apps/api/src/integrations/payments/mock-payment-provider.ts` | No disclosure metadata; no explicit preflight |
| Coordinator | `apps/api/src/modules/money/services/agent-payments/agent-payments.service.ts` | `buildReceipt` copies `privacyMode` only; no preflight path |
| Quote/digest helpers | `agent-payments.helpers.ts` (`quoteViewFromProvider`, `computeApprovalDigest`) | Quote snapshot has no disclosure field |
| Mapper | `agent-payments.mapper.ts` | No privacy disclosure mapping/fallback for legacy rows |
| API routes | `apps/api/src/modules/money/api/agent-payments/agent-payments.controller.ts` | No preflight endpoint |
| Shared types | `packages/types/src/agent-payments.ts` | `AgentPaymentQuoteView` and `AgentPaymentReceipt` have `privacyMode` only |
| Wallet model | `apps/wallet/src/feat/agent/utils/agentPaymentsModel.ts` | `PRIVACY_COPY` is hardcoded per mode; receipt display has no disclosure |
| Wallet review | `apps/wallet/src/pages/agent/AgentPaymentReview.tsx` | Generic "Privacy limits" block; no preflight UI |
| Wallet inbox/receipt | `apps/wallet/src/pages/agent/AgentPayments.tsx` and review receipt block | Receipt shows mode but not hides/leaks/trust |
| MCP | `apps/api/src/modules/identity/services/mcp/mcp-tools.ts` and MCP service | Tool results expose current quote/receipt shape only |
| EVM swap | `apps/wallet/src/feat/chain/components/EvmSwap.tsx`, `BuyDrawer.tsx`, `feat/chain/utils/externalSend.ts` | Quote is validated server-side, but the router call is not simulated before `eth_sendTransaction` |
| Tests | `apps/api/tests/unit/feature/money/agent-payments/`, `apps/wallet/test/`, `packages/sdk-js/test/` | No disclosure, preflight or dry-quote coverage |

### Current safety invariants that must not regress

- `PID_AGENT_PAYMENTS_ENABLED` defaults on (explicit `"false"` disables requests/dispatch; reads/reconciliation stay up).
- `PID_PAYMENT_PROVIDER=mock` remains the default until live gates pass.
- Approval returns a bound signing plan, never spending authority.
- Dispatch claim, live policy recheck and operation admission remain the only
  authorization points.
- Receipts are emitted only for corroborated `completed` / `refunded` outcomes.
- Provider credentials and hosts stay server-side in Infisical/env.
- Existing `PaymentProvider` `simulated` capability means a mock/simulated
  provider. Do not overload that name for preflight; use `supportsDryQuote` /
  `preflight`.

---

## 3. Design and copy constraints (PeridotID, not Claire)

### 3.1 Visual and component constraints

- `brand.md` remains the source of truth. Dark-only theme, peridot green
  accents, wallet Manrope + Host Grotesk, dashboard Space Grotesk. No Claire
  colors, fonts, gradients, cards or layout.
- Reuse existing wallet primitives and patterns: `Card`, `Section`,
  `SectionHead`, `DetailRow`, `AmountRow`, `Label`, `UIButton`, `Pressable`,
  `Badge`, `BottomSheet` (only dialog surface), `PaymentStatusChip`, ui-sdk
  controls. Do not add a second modal, drawer or card style.
- No new UI dependency and no new icon set. Use the existing `lucide-react`
  barrel if an icon is required.
- Prefer existing labels and status language. New sections use the same
  typography, spacing, surface tokens and list rhythm as the current review
  screen.
- No Claire-style "route cards", "best route" badges, route marquee or
  simulation toggle screen. The preflight is an inline review section/action,
  not a new page.

### 3.2 Architecture constraints

- Backend boundaries follow the Arctis backend skill and `docs/ARCHITECTURE.md`:
  provider HTTP/SDK code stays in `apps/api/src/integrations/payments/`;
  coordinator logic stays in `apps/api/src/modules/money/services/agent-payments/`;
  MCP stays in `apps/api/src/modules/identity/`.
- MCP and money modules must not import each other directly; use the existing
  shared seam under `apps/api/src/shared/`.
- Shared DTO/contract types live in `packages/types/src/agent-payments.ts`.
  The API and wallet must not duplicate shapes.
- Wallet rules from `apps/wallet/AGENTS.md`: pages import `shared/`, `feat/`
  or same-group pages only; `feat/<domain>` imports only its own folder and
  `shared/`; no cross-feat imports; no new top-level `src/*.ts` files.
- Only `packages/core` and `packages/solana` may import `@solana/web3.js`. Any
  Solana transaction simulation/serialization helper belongs in
  `packages/solana`, not in the wallet app.
- No Prisma schema migration is expected for Phases 1, 2 or 4. Phase 1 stores
  disclosure in the existing `AgentPaymentIntent.quote` JSON snapshot. Phase 3
  uses existing provider/providerVersion columns.

### 3.3 Copy and honesty rules

- Privacy modes describe a **requested** mode, not a guarantee. Until the
  provider validation gates in `AGENT_PAYMENTS.md` §7 are closed, wording must
  say "requested" / "provider documentation" rather than claiming verified
  anonymity.
- Never claim "anonymous", "unlinkable", "untraceable", "fully private" or
  equivalent. Public origin deposits and destination payouts remain visible and
  may be linkable by address, amount and timing.
- Use "What is hidden", "What stays public", "Who you trust" as disclosure
  categories. Keep strings short and plain.
- Each disclosure carries a `basis`:
  - `documented` — based on provider documentation or provider response, not
    independently verified by PeridotID.
  - `validated` — based on evidence accepted through the provider validation
    gate.
- Do not copy Claire's route metadata wording verbatim. Each provider string
  must be written for PeridotID and reviewed against the provider validation
  evidence.

---

## 4. Phase 1 — Provider privacy disclosure and receipt enrichment

### 4.1 Problem

`AgentPaymentPrivacyMode` is a three-value enum (`public`, `basic`,
`advanced`). The wallet renders the same generic copy for every provider
(`PRIVACY_COPY` in `agentPaymentsModel.ts`), and the receipt carries only the
mode. That is insufficient once a second provider exists and is already weaker
than desired for the first provider: the review cannot state precisely what
the chosen provider exposes.

### 4.2 Goals

- Provider owns a structured, versioned privacy disclosure for each quote.
- The disclosure is frozen with the quote snapshot, shown in review and
  repeated in the corroborated receipt.
- Legacy intents without a stored disclosure fall back to current conservative
  mode copy.
- No change to payment lifecycle, signing, dispatch or DB schema.

### 4.3 Non-goals

- No new privacy protocol or provider.
- No change to the approval digest in the first slice (see §4.6).
- No public documentation claim that any mode is "validated" until evidence
  exists.

### 4.4 Contract

Add to `packages/types/src/agent-payments.ts`:

```ts
export type AgentPaymentPrivacyBasis = "documented" | "validated";

export interface AgentPaymentPrivacyDisclosure {
  /** What the provider claims is not visible to public observers. */
  hides: string[];
  /** What remains visible or linkable on public chains / to third parties. */
  leaks: string[];
  /** Who the user must trust for the privacy claim to hold. */
  trust: string[];
  /** Optional provider-specific caveat (bounded, plain text). */
  notes?: string;
  /** Evidence level behind the strings. */
  basis: AgentPaymentPrivacyBasis;
}
```

Add `privacyDisclosure: AgentPaymentPrivacyDisclosure` to:

- `PaymentProviderQuote` in
  `apps/api/src/integrations/payments/payment-provider.ts`
- `AgentPaymentQuoteView` in `packages/types/src/agent-payments.ts`
- `AgentPaymentReceipt` in `packages/types/src/agent-payments.ts`

Keep `AgentPaymentSummary` unchanged in Phase 1 to avoid widening list payloads;
review and receipt are the surfaces that need disclosure.

Validation rules for provider values (server-side, before persisting):

- `hides`, `leaks`, `trust`: arrays of 1–8 non-empty strings, each trimmed and
  bounded (for example ≤ 240 characters).
- `notes`: optional bounded string (for example ≤ 400 characters).
- No control characters or HTML; the wallet renders as plain text.
- `basis` must be one of the enum values.
- Unknown/missing fields fail the quote as `invalid_response` for live
  providers; legacy stored rows are handled by the mapper fallback.

### 4.5 Provider implementations

- `NearIntentsPaymentProvider`:
  - Build disclosure from static provider config/constants and the requested
    privacy mode; keep it conservative and align with
    `AGENT_PAYMENTS_PROVIDER_VALIDATION.md` (public entry/exit remain linkable;
    private shard is not payer/payee unlinkability; confidential entitlement is
    still an owner gate).
  - Example shape (final wording requires owner/provider evidence review):
    - `hides`: swap execution details on the provider's private shard, only
      when the requested confidential mode is granted.
    - `leaks`: origin-chain deposit to the provider deposit address;
      destination-chain payout to the recipient; amount and timing may be
      linkable.
    - `trust`: provider private shard/solver infrastructure; provider
      retention and access controls.
    - `basis`: `"documented"` until the privacy gate is validated.
- `MockPaymentProvider`:
  - Explicitly states that it is a local mock/simulated provider with no
    on-chain privacy, no real funds and no provider trust.
  - `basis`: `"documented"`.

The provider version in `PaymentProviderCapabilities` remains the version stamp;
bump `NEAR_INTENTS_PROVIDER_VERSION` only when disclosure semantics change, or
introduce a separate `disclosureVersion` if preferred. The chosen approach must
be documented in the implementation commit.

### 4.6 Coordinator, mapper and digest

- `agent-payments.helpers.ts`:
  - `quoteViewFromProvider` copies `quote.privacyDisclosure` into the
    `AgentPaymentQuoteView` persisted in `AgentPaymentIntent.quote`.
  - `providerQuoteFromView` copies it back when reconstructing a provider quote.
- `agent-payments.mapper.ts`:
  - `mapQuote` returns the stored disclosure when present and valid.
  - For legacy rows where `quote.privacyDisclosure` is absent, return `null`
    (type allows `AgentPaymentPrivacyDisclosure | null` for stored views) so the
    wallet applies its existing conservative mode fallback.
- `agent-payments.service.ts`:
  - `buildReceipt` copies the disclosure from the stored quote snapshot.
  - Receipts remain available only for corroborated `completed` / `refunded`
    intents; disclosure does not affect eligibility.
- Approval digest:
  - Provider name + `providerVersion` are already part of
    `ApprovalDigestInput`, so the disclosure is indirectly bound to the
    reviewed provider version.
  - Recommendation for the first slice: do **not** add disclosure strings to
    the digest, to avoid invalidating existing intents/tests. Revisit if the
    owner wants the exact wording cryptographically bound; if so, add it as a
    versioned digest change with legacy compatibility.
- MCP:
  - `peridot.get_payment` and `peridot.get_payment_receipt` return the same
    disclosure fields as the REST views/receipts. MCP tool schemas remain
    string-compatible; verify the existing result serialization does not drop
    nested objects.

### 4.7 Wallet UI

Files:

- `apps/wallet/src/feat/agent/utils/agentPaymentsModel.ts`
  - Add a pure helper that resolves display disclosure: stored disclosure if
    present, otherwise existing `privacyModeInfo` fallback.
  - Keep `privacyModeInfo` for legacy/mock compatibility and error copy.
- `apps/wallet/src/pages/agent/AgentPaymentReview.tsx`
  - Replace the generic "Privacy limits" block content with the resolved
    disclosure using existing `Card` / `Label` / `DetailRow` patterns.
  - Show `basis` as a small muted note: "Provider documentation" or
    "Validated" (plain label, no new badge style).
  - Keep the existing approval/reject actions and signing flow unchanged.
- `apps/wallet/src/pages/agent/AgentPayments.tsx` (receipt rendering; reuse the
  same component/helper if a shared receipt block exists)
  - Add the same disclosure block to the receipt view.

No new page, modal, dialog, animation or design token.

### 4.8 Tests

- API unit:
  - `near-intents-provider.spec.ts`: quote includes valid disclosure; invalid
    provider disclosure fails closed; provider version/config mapping.
  - `mock-payment-provider.spec.ts`: mock disclosure shape.
  - agent-payments service/mapper tests: quote snapshot persists disclosure;
    receipt repeats it; legacy rows without disclosure fall back safely; no
    change to receipt eligibility.
  - MCP tool result test: get payment/receipt include disclosure.
- Wallet:
  - `apps/wallet/test/agent-payments.test.mjs`: model resolves stored
    disclosure, falls back for legacy rows, renders bounded plain text.
- Typecheck/architecture:
  - `pnpm --filter @peridotvault/pid-api test` (targeted suites),
    `pnpm --filter @peridotvault/pid-wallet test`, backend/frontend
    architecture validators, `pnpm typecheck`.

### 4.9 Acceptance criteria

- [ ] A new quote stores a provider-versioned privacy disclosure.
- [ ] Review shows hides/leaks/trust + basis from the stored quote, not generic
  mode copy.
- [ ] A completed/refunded receipt returns the same disclosure.
- [ ] Legacy intents render the current conservative fallback without errors.
- [ ] No schema migration, no payment lifecycle change, no signing/dispatch
  change, no PeridotID design change.

---

## 5. Phase 2 — Read-only preflight before approval and signing

### 5.1 Problem

The review screen shows frozen quote terms, but the user cannot run a safe
read-only check that the provider route is still available and the wallet
transfer would likely succeed. A failed route, changed bounds or a reverting
wallet call is currently discovered only after approval or at the wallet
prompt.

### 5.2 Goals

- Add an optional provider dry quote that never allocates a deposit address and
  never moves or reserves funds.
- Add an owned, first-party API endpoint that returns preflight checks without
  mutating the intent.
- Add wallet-side transaction simulation before the signer prompt for external
  wallets, where the existing RPC and prepared transaction allow it.
- Clearly label preflight as advisory and read-only.

### 5.3 Non-goals

- Preflight is not an approval, not a receipt and not a dispatch authorization.
- Do not call provider deposit submit, status reconciliation or any state
  transition from preflight.
- Do not add a new MCP tool or new OAuth scope.
- Do not replace the existing dispatch gate or pre-signer live policy check.

### 5.4 Provider contract

Add to `apps/api/src/integrations/payments/payment-provider.ts`:

```ts
export interface PaymentProviderPreview {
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
  privacyMode: string;
  privacyDisclosure: AgentPaymentPrivacyDisclosure;
  expiresAt: Date;
  routeAvailable: boolean;
  reason?: string;
}

export interface PaymentProvider {
  // existing members unchanged
  supportsDryQuote?: boolean;
  dryQuote?(request: PaymentQuoteRequest): Promise<PaymentProviderPreview>;
}
```

- `capabilities()` gains `supportsDryQuote: boolean` (or the optional method is
  the capability; choose one and keep it consistent). Do not reuse
  `simulated`.
- `NearIntentsPaymentProvider`:
  - Implements `dryQuote` by sending `POST /v0/quote` with `dry: true` and the
    same validated request mapping used by `quote` (amount mode, asset map,
    slippage, confidentiality, refund/recipient types).
  - Does not require or persist a deposit address; validates echoed privacy
    mode, amounts, bounds and route availability.
  - Reuses `NearIntentsClient` timeout/retry/body-size/redirect protections.
  - Never calls `/v0/deposit/submit` or `/v0/status`.
- `MockPaymentProvider`:
  - Deterministic `dryQuote` with no state mutation; `supportsDryQuote: true`.
- Providers without dry quote support are treated as "preflight unavailable"
  by the API, not as a failed payment.

### 5.5 API endpoint

Add to `AgentPaymentsController` (same guards as existing first-party routes):

```
POST /v1/agent/payments/:id/preflight
Guards: MainnetOnlyGuard, JwtAuthGuard, FirstPartySessionGuard, CsrfOriginGuard
Throttle: 30 / minute per caller (or existing controller convention)
Body: {} (no caller-supplied terms)
```

Behavior:

1. Load the owned intent using the same non-disclosing not-found rule as
   `GET /v1/agent/payments/:id`. Wrong owner/client returns not found.
2. Allow only reviewable states (`pending_approval`, and optionally `approved`
   before dispatch). Terminal/expired/dispatched intents return a structured
   conflict/capability error without provider I/O.
3. Reconstruct the provider request from the frozen quote/terms (never from
   request body).
4. Run local checks:
   - provider still reports the route, chain, asset, amount bounds and requested
     privacy mode as supported;
   - frozen quote is not expired;
   - returned preview terms match the frozen quote (amounts, minimum, assets,
     chains, privacy mode);
   - disclosure is present and valid.
5. Call `dryQuote` only when the provider supports it; otherwise return
   `{ ok: true, checks: [{ id: "provider_dry_quote", status: "skipped", ... }] }`
   or a structured "unsupported" check without failing the review.
6. Return:

```ts
export interface AgentPaymentPreflightCheck {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail" | "skipped";
  detail?: string;
}

export interface AgentPaymentPreflightResponse {
  ok: boolean;
  readOnly: true;
  checks: AgentPaymentPreflightCheck[];
  preview?: PaymentProviderPreview; // bounded, no deposit address
}
```

7. No DB write, no event row, no intent version bump, no quote/digest change.
8. Feature flag: `PID_AGENT_PAYMENT_PREFLIGHT_ENABLED` default `true`; when
   off, return `feature_disabled` or hide the action in the wallet. Keep the
   existing kill switch effective.

### 5.6 Wallet review UI

- `AgentPaymentReview.tsx`:
  - Add an inline "Run preflight" action using the existing `UIButton`
    (secondary/outline style), placed near the review actions or privacy
    section, not a new screen.
  - Render checks with existing `Card` / `DetailRow` / status text patterns
    (reuse `PaymentStatusChip` or plain status labels; do not invent a new
    component family).
  - Label clearly: "Read-only preflight. Nothing was signed or sent."
  - A failed check shows the reason and keeps Approve available only per the
    existing gate rules; the authoritative dispatch gate still decides.
  - Do not auto-run on every render/open by default. If a single run on review
    open is desired later, add explicit throttling/feature flag; first slice is
    user-triggered.
- `agentPaymentsApi.ts` / model:
  - Add typed API call and pure check-formatting helpers.
  - Map structured errors through the existing `agentPaymentErrorMessage`
    conventions.

### 5.7 Wallet-side funding preflight

Run before the dispatch claim where possible; never insert new work between
`/dispatch/check` or `/dispatch/admit` and the actual signer invocation.

- **EVM external wallet** (`apps/wallet/src/feat/chain/utils/externalSend.ts`):
  - Add a small JSON-RPC helper using the existing RPC URL and raw `fetch`
    pattern (`eth_call` and/or `eth_estimateGas`) for native/ERC-20 transfer
    and ERC-20 approve calls.
  - Use it before `eth_sendTransaction` in the agent funding path and before
    approve/router calls in the swap paths where feasible.
  - Map revert/insufficient-funds errors to readable wallet errors; never
    swallow them into a successful state.
  - This is advisory; the wallet prompt remains the final signature authority.
- **Solana external wallet**:
  - Add a `simulateTransaction` helper in `packages/solana` (the only place
    allowed to import `@solana/web3.js`) that accepts the prepared transaction
    and RPC URL and returns `{ ok, error }`.
  - Use it for prepared `buildExternalTransfer` / `buildExternalSwap`
    transactions before asking Phantom to sign, where the transaction can be
    serialized without prompting the wallet.
  - Do not replace Phantom's own preflight; add the read-only check and clear
    error copy.
- **PeridotID smart-account funding**:
  - Existing relayer/passkey path already has quote/fee/policy checks. No new
    chain simulation is required in this phase; record the provider preflight
    as the only new check unless the existing flow exposes a safe simulation
    seam.

### 5.8 Tests

- Provider:
  - `near-intents-provider.spec.ts`: `dryQuote` sends `dry: true`, validates
    echoed privacy/amounts, rejects malformed response, never allocates
    deposit/state, uses bounded client.
  - `mock-payment-provider.spec.ts`: deterministic preview, no state change.
- API:
  - preflight endpoint auth/ownership/CSRF/throttle; non-disclosing not found;
    allowed states only; no mutation/event/version change; local check
    failures; provider dry-quote failure mapping; feature flag off.
- Wallet:
  - API client/model tests; preflight check rendering/fallback; EVM simulation
    helper with mocked RPC responses (success, revert, timeout); Solana
    simulate helper unit tests in `packages/solana/test`.
- Safety regression:
  - Existing dispatch gate, approval digest, receipt and signing tests must
    pass unchanged.

### 5.9 Acceptance criteria

- [ ] Preflight is read-only: no intent status, version, quote, digest, event
  or dispatch state changes.
- [ ] Provider dry quote never allocates a deposit address or calls
  submit/status.
- [ ] Wallet displays clear pass/warn/fail/skipped checks and marks the run as
  read-only.
- [ ] Wallet-side EVM/Solana preflight failures surface readable errors before
  the signer prompt.
- [ ] Feature defaults off; existing payment flows work with preflight disabled.
- [ ] No design-system changes; existing components reused.

---

## 6. Phase 3 — Multi-provider registry and conservative ranking (gated, not now)

### 6.1 Trigger

Do not implement until a second provider passes the gates in
`AGENT_PAYMENTS.md` §7 (Hinkal is the documented fallback candidate only if
NEAR is proven incompatible). The current MVP is one validated provider; adding
breadth without gate evidence is out of scope.

### 6.2 Design sketch

- Keep `PAYMENT_PROVIDER` for the current single-provider deployment.
- Add an optional provider directory/router in
  `apps/api/src/integrations/payments/` used only when
  `PID_PAYMENT_PROVIDERS` lists more than one enabled provider (feature flag
  `PID_MULTI_PROVIDER_QUOTING=false` default).
- Each provider implements the same `PaymentProvider` contract and declares
  capabilities/disclosure.
- Quote flow:
  - validate request and source/grant once;
  - quote eligible providers in parallel with per-provider timeout;
  - normalize quotes and collect explicit unavailable reasons;
  - rank only quotes that support the requested chain/asset/amount/privacy
    mode;
  - persist the chosen provider name/version and quote snapshot as today.
- Ranking policy (conservative, not a copied scoring formula):
  - requested privacy mode is a hard filter, never silently downgraded;
  - prefer the lowest `maxFeeAmount` in the same fee asset when comparable;
  - if `etaSeconds` is added later, use it as a tie-breaker after fee;
  - otherwise preserve configured provider order;
  - never rank a provider higher for privacy claims that are not evidenced.
- Provider switch rule:
  - a new provider or changed quote creates a new intent and fresh user review;
  - funded intents stay on their original provider for reconciliation;
  - no automatic retry/route-hop between pools.
- UI: only when enabled, show available quotes and unavailable reasons using
  existing PeridotID review patterns. No Claire route-card design.

### 6.3 Exit gate

- [ ] At least two providers pass the live validation gates and owner
  acceptance.
- [ ] Contract tests prove no silent privacy downgrade, no double quote charge,
  no cross-provider reconciliation and no new authority path.
- [ ] Feature flag off by default; rollback returns to the existing single
  provider without rewriting stored intents.

---

## 7. Phase 4 — EVM swap preflight (optional, small)

### 7.1 Scope

Apply the same read-only simulation idea to the existing linked-EVM-wallet
swap flow. This is independent of Agent Payments and does not change the swap
design.

### 7.2 Behavior

- In `apps/wallet/src/feat/chain/components/EvmSwap.tsx` and `BuyDrawer.tsx`,
  before sending the router transaction via `swapWithEvmWallet`
  (`externalSend.ts`):
  - if an approval transaction is required, send/wait for approval as today;
  - then simulate the router call with `eth_call` / `eth_estimateGas` from the
    connected owner address;
  - on revert/insufficient funds, show the existing error/notice surface and
    do not open the wallet prompt.
- Reuse the same JSON-RPC helper added for Phase 2; no new dependency.
- Do not simulate with stale allowance state before the approval has landed.
- Server-side KyberSwap quote validation and fee checks remain unchanged.

### 7.3 Tests

- Mocked RPC success/revert/timeout for the simulation helper.
- Wallet test for aborting before `eth_sendTransaction` on simulation failure.
- Existing swap quote/fee tests unchanged.

---

## 8. Cross-cutting data flow

```mermaid
flowchart TD
  A[Agent requests payment via MCP] --> B[Coordinator validates request]
  B --> C[Provider quote + privacyDisclosure]
  C --> D[(AgentPaymentIntent.quote JSON snapshot)]
  D --> E[Wallet review: terms + disclosure]
  E --> F{User runs preflight?}
  F -->|yes| G[POST /v1/agent/payments/:id/preflight]
  G --> H[Provider dryQuote: dry true, no deposit allocation]
  H --> I[Read-only checks returned]
  I --> E
  E --> J[Approve: freeze version + digest]
  J --> K[Wallet preflight + signing ceremony]
  K --> L[Dispatch gate claim/check/admit]
  L --> M[Broadcast funding]
  M --> N[Provider status reconciliation]
  N --> O[Corroborated receipt + disclosure]
```

Preflight branches never write to the intent, never allocate a deposit address
and never enter the dispatch path.

---

## 9. Security and privacy requirements

1. **No new authority.** Preflight, disclosure and ranking are read-only. Only
   the existing approval + signature + dispatch gate path can move funds.
2. **No state mutation from preflight.** No status transition, version bump,
   event, quote change, digest change, provider deposit allocation or
   `notifyDeposit` call.
3. **Ownership checks.** Preflight uses the authenticated PID and existing
   non-disclosing not-found behavior; MCP bearers cannot call first-party
   preflight.
4. **Untrusted provider data.** Validate lengths, enums and bounded arrays
   before persisting/rendering; treat provider strings as plain text; never
   render HTML.
5. **No privacy downgrade.** If a provider cannot support the requested privacy
   mode, return an explicit capability error. Never fall back to `public` or
   silently change mode (this intentionally differs from some router fallback
   patterns).
6. **No overclaiming.** `basis` distinguishes documented vs validated; wording
   rules in §3.3 apply to API, wallet and MCP results.
7. **Feature flags and kill switch.** Preflight and multi-provider quoting are
   default-off flags; the existing agent payments kill switch still blocks new
   requests and dispatch while reads/reconciliation remain available.
8. **No credentials in outputs.** Provider credentials, auth headers and raw
   provider bodies never appear in preflight responses, logs, intents or
   receipts.
9. **RPC preflight limits.** Wallet RPC calls use existing bounded timeouts and
   never block indefinitely; failures are shown as errors, not silent success.
10. **No live provider calls in tests.** All new provider tests use mocked
    transports; live gate validation remains an explicit owner decision.

---

## 10. Rollout and compatibility

| Feature | Default | Rollback |
|---|---|---|
| Phase 1 disclosure | Included with quote/receipt; no separate flag required | Legacy fallback already covers rows without disclosure; revert code leaves stored JSON harmless |
| Phase 2 preflight | `PID_AGENT_PAYMENT_PREFLIGHT_ENABLED=true` | Disable flag; endpoint returns feature-disabled; no state to undo |
| Phase 3 multi-provider | `PID_MULTI_PROVIDER_QUOTING=false` | Disable flag; existing single-provider path unchanged; stored intents keep provider routing |
| Phase 4 EVM swap preflight | Follows existing swap behavior; can be disabled with a small code flag if needed | Remove/disable helper call; swap transaction path returns to current behavior |

No production deployment, funding or live provider call is authorized by this
document. Phase 0 live gates from `AGENT_PAYMENTS.md` remain open and
owner-controlled.

---

## 11. Workstreams and orchestration boundaries

This section is written for parallel execution (Herdr or otherwise) without
shared-file conflicts.

| Wave | Owner surface | Files (primary) | Depends on | Exit gate |
|---|---|---|---|---|
| W1 — Contract | `packages/types` + API provider contract | `packages/types/src/agent-payments.ts`, `apps/api/src/integrations/payments/payment-provider.ts` | — | Types/contracts reviewed; no wallet edits yet |
| W2 — API disclosure | API providers + coordinator/mapper/receipt/MCP | `near-intents-provider.ts`, `near-intents-config.ts`, `mock-payment-provider.ts`, `agent-payments.helpers.ts`, `agent-payments.mapper.ts`, `agent-payments.service.ts`, MCP result mapping | W1 | API tests + backend architecture validator pass |
| W3 — Wallet disclosure | Wallet model + review/receipt | `agentPaymentsModel.ts`, `agentPaymentsApi.ts`, `AgentPaymentReview.tsx`, `AgentPayments.tsx`, wallet tests | W1, W2 contract | Wallet tests + frontend architecture validator pass |
| W4 — Preflight API | Provider `dryQuote` + controller/service + types | `payment-provider.ts`, providers, `agent-payments.controller.ts`, service, DTOs, API tests | W2 | Preflight endpoint tests + no-mutation assertions pass |
| W5 — Preflight wallet | Review UI + EVM/Solana preflight helpers | `AgentPaymentReview.tsx`, `agentPaymentsModel.ts`, `agentPaymentsApi.ts`, `externalSend.ts`, `packages/solana` helper + tests | W4 | Wallet + solana tests, validators pass |
| W6 — EVM swap preflight | Swap call sites + helper | `EvmSwap.tsx`, `BuyDrawer.tsx`, `externalSend.ts`, wallet tests | W5 helper | Swap tests + existing quote tests pass |
| W7 — Multi-provider | Only after gate decision | `integrations/payments` directory/router + config + tests | Owner gate approval | Gate evidence + contract tests; not scheduled now |

Rules:

- One writer per shared file per wave. W1 is the contract checkpoint; W3/W5
  must not invent DTO shapes outside `packages/types`.
- API and wallet work can run in parallel after W1, but W5 must wait for the W4
  endpoint shape.
- Do not change `AGENT_PAYMENTS.md` requirements; this PRD is additive.
- No PRs: follow repository branch flow (branch → `dev` → `test` → `main`)
  when implementation is authorized.
- Run relevant API/wallet/solana tests, backend/frontend architecture
  validators and `pnpm typecheck` before merging.

---

## 12. Open decisions

1. Should exact disclosure strings be added to the approval digest, or is
   binding `providerVersion` sufficient? Recommendation: keep digest unchanged
   in Phase 1; revisit after wording validation.
2. Who approves the provider disclosure wording and `basis` level for NEAR
   Intents? Must align with the owner/provider validation gate.
3. Should preflight run only on explicit user action, or once on review open
   with a cache? Recommendation: explicit action first; avoid provider calls
   on every review open.
4. Which RPC endpoint does the wallet use for EVM/Solana preflight (configured
   chain RPC vs public RPC), and what timeout/retry budget is acceptable?
5. Is `supportsDryQuote` a capabilities field, an optional method, or both?
   Pick one representation before W4.
6. When a second provider passes gates, what is the exact ranking tie-break
   order and fee comparability rule? Do not decide before provider evidence.

---

## 13. Explicitly out of scope (do not port from Claire)

- Privacy Pools, Hinkal, Zama and AnomaPay adapters as a bundle; Hinkal remains
  a conditional fallback only after NEAR gates fail.
- Nym mixnet transport.
- Local/browser-only receipt storage.
- Browser router SDK, multi-route execution, route hopping or cross-pool
  transfers.
- Claire visual design, colors, typography, route cards, best-route badges,
  animations, layout, or component library.
- Silent privacy-mode fallback.
- Open generic proxy endpoints or new public provider APIs.
- Any change to PeridotID identity, OAuth/MCP consent, signing authority,
  fiat ledger or chain registry.

---

## 14. References

- [Agent Payments PRD](AGENT_PAYMENTS.md)
- [Agent Payments roadmap](AGENT_PAYMENTS_ROADMAP.md)
- [Agent Payments provider validation](AGENT_PAYMENTS_PROVIDER_VALIDATION.md)
- [Swap / Buy](../SWAP.md)
- [Architecture](../ARCHITECTURE.md)
- [Security](../SECURITY.md)
- [Network modes](../NETWORK_MODES.md)
- [Wallet AGENTS.md](../../apps/wallet/AGENTS.md)
- [Repository AGENTS.md](../../AGENTS.md)
