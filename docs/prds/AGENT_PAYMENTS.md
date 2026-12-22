# PRD — Agent Payments through authenticated MCP

**Version:** 1.0  
**Date:** 2026-12-20  
**Status:** Product direction agreed; proposed implementation, provider validation blocked/open  
**Target:** BNB Privacy Hackathon — NEAR Intents / Confidential Payments  
**Builds on:** existing PID identity, login, OAuth consent, authenticated MCP,
passkey smart accounts, external-wallet connectors and transaction submission.

This is the first dedicated Agent Payments PRD found in the repository. Existing
AI integration is documented in [Insight](../../apps/docs/insight.mdx); its payment
stage is explicitly unavailable. No Binance Agent ID / ERC-8004 requirement was
found in the inspected documentation or implementation. Neither is a prerequisite
for this product. This PRD defines the payment stage without changing existing
features or claiming deployment.

## 1. Objective and product decisions

An AI assistant can ask its user to pay a recipient. PeridotID turns that request
into a bounded payment intent, shows it to the user, and executes only after the
user approves and supplies the required transaction signature. The assistant can
read progress and a minimal receipt; it never receives spending authority.

- Reuse the user's permanent `<handle>@pid`, credentials and OAuth infrastructure.
  No agent identity NFT, Binance Agent ID, ERC-8004 registration or new user identity.
- Support every existing enabled login method: Google OAuth, email OTP, passkey,
  and external-wallet login (Phantom / MetaMask paths). Login authenticates a PID;
  it does not authorize spending or make an external key a smart-account owner.
- Extend the API's authenticated MCP server. Consent to connect an assistant and
  approval of each payment are separate decisions.
- Prefer PeridotID Smart Accounts for native in-wallet approval and owner-passkey
  signing. Smart-account provisioning remains optional for linked-wallet users
  under [ADR-0007](../adr/0007-smart-account-optional.md).
- Users approve or reject in PeridotID. Approved operations use existing signing,
  fee review, submission and confirmation infrastructure. External sources still
  require their own wallet's signature and any network/account switch.
- NEAR Confidential Intents is the preferred payment provider. It does not replace
  PeridotID wallets, identity, credentials or OAuth. Validate Hinkal only if NEAR
  cannot satisfy the compatibility and confidentiality gates below.
- Defer x402, autonomous delegated payments, payment session keys, recurring or
  scheduled payments, agent-controlled custody and agent-side signing. Existing
  gameplay/session-key features are unchanged and confer no agent-payment rights.
- MVP covers one validated token/route with a BNB Chain leg and one payment per
  approval. Fiat Checkout/ledger issuance, payroll batches, arbitrary calldata and
  general trading tools are outside this PRD.

## 2. Inspected implementation and gaps

Inspection is of the working tree on the date above, not evidence of production
availability. Existing unrelated local edits were left untouched.

| Area | Actual evidence | Gap for this product |
|---|---|---|
| Identity and login | [Auth controller](../../apps/api/src/modules/identity/api/auth/auth.controller.ts), [wallet auth](../../apps/api/src/modules/identity/api/auth/wallet/wallet-auth.controller.ts), [identity/access plan](../plan/README.md): Google, OTP, passkey, wallet proof, claim/link and sessions | Verify every method preserves the payment return path and correct PID; do not add login providers by inference from generic schema examples |
| MCP OAuth | [OAuth service](../../apps/api/src/modules/identity/services/oauth/oauth.service.ts), [controller](../../apps/api/src/modules/identity/api/oauth/oauth.controller.ts): metadata, authorization code + S256 PKCE, exact registered redirects, resource audience, hashed codes/refresh tokens, rotating refresh, grants and revocation | Payment request scope, explicit re-consent and payment-specific grant enforcement |
| Authenticated MCP | [Controller](../../apps/api/src/modules/identity/api/mcp/mcp.controller.ts), [guard](../../apps/api/src/modules/identity/api/mcp/mcp-auth.guard.ts), [dispatch](../../apps/api/src/modules/identity/services/mcp/mcp.service.ts): stateless JSON-RPC over POST `/mcp`, bearer-only, live grant lookup, per-PID throttle | No payment tools or coordinator; live identity/account/scope checks need payment-specific validation |
| Current tools | [Tool declarations](../../apps/api/src/modules/identity/services/mcp/mcp-tools.ts): identity, class recommendations, risk profile read/write, rebalance preferences read/write | No balances, payment creation, approval, transaction signing or settlement tools. `payments:read` is reserved, not a working payment API |
| Consent and SDK | [Consent screen](../../apps/wallet/src/pages/auth/Consent.tsx), [agent client](../../packages/sdk-js/src/agent-client.ts), [types](../../packages/types/src/agent.ts): connection consent/list/revoke | Account selection is EVM-only and initially selects all displayed accounts; no Solana/external payment-source grant model or payment approval inbox |
| Withdrawal intents | [Intent service](../../apps/api/src/modules/money/services/intent/intent.service.ts), [controller](../../apps/api/src/modules/money/api/intent/intent.controller.ts), [Prisma](../../apps/api/prisma/schema.prisma): five-minute Solana withdrawal intents and transaction recording | `approved`/`rejected` enum values do not establish a usable approval flow. Recording a supplied hash marks an intent executed; this is not verified provider settlement |
| Native signing | [Wallet SDK](../../packages/sdk-js/src/wallet/wallet-client.ts): explicit first-party passkey signer, V4 withdrawal/execute/batch payloads, quote/fee bounds, relayer submission and confirmation; [contracts](../../contracts/WHITEPAPER.md) describe EVM and SVM accounts | Prove the selected provider deposit operation on the actual deployed chain/account version. Existing generic execution is not proof of provider integration |
| External signing | [Send drawer](../../apps/wallet/src/feat/chain/components/SendDrawer.tsx), [external sends](../../apps/wallet/src/feat/chain/utils/externalSend.ts): injected-wallet transaction signing/broadcast | Bind provider payment terms to the connected account/chain; retain rejection and missing-extension states |
| Providers | [CheckoutAdapter](../../packages/payments/src/checkout-adapter.ts) is fiat money-in; no NEAR Confidential Intents or Hinkal adapter found | A crypto settlement adapter and reconciliation model are new work; do not repurpose fiat issuance or claim the checkout interface supports private crypto payments |
| Other MCP surface | [apps/mcp](../../apps/mcp/README.md) is an ICP documentation canister with four read-only documentation tools | It is not the authenticated wallet MCP server and must not gain payment authority |

Relevant constraints reviewed: root [AGENTS.md](../../AGENTS.md), wallet
[AGENTS.md](../../apps/wallet/AGENTS.md), [architecture](../ARCHITECTURE.md),
[database](../DATABASE.md), [security](../SECURITY.md), [network modes](../NETWORK_MODES.md),
[ADRs](../adr/README.md), [smart-wallet PRD](PRD_v5.md), [interaction PRD](PRD_v6.md),
the [archived fiat PRD](../archive/prds/PRD_v6.md), identity/access plans and
[fiat payments](../FIAT_PAYMENTS.md) / [ledger](../FIAT_LEDGER.md).
Older paths, fee models and wallet assumptions in narrative docs can lag source;
this PRD's inventory uses current code, with no unrelated historical cleanup.

## 3. Architecture and trust boundaries

```mermaid
flowchart TD
  A[AI assistant / MCP client] -->|Resource-bound OAuth bearer| M[Authenticated API MCP]
  M -->|Validated request; PID + grant + accounts| P[Payment coordinator]
  P --> D[(Payment intents / attempts / events)]
  P -->|Quote and reconcile| N[NEAR Confidential Intents adapter]
  P -.->|Validated fallback for new intents| H[Hinkal SDK/API adapter]
  A -->|Show approval link| U[User opens PeridotID]
  U -->|Existing login + fetch owned intent| W[PeridotID payment review]
  W -->|Approve exact terms| S[Existing owner-passkey signing]
  W -->|Approve exact terms| E[External wallet signing prompt]
  W -->|Reject| P
  S --> T[Existing adapter / relayer submission]
  E --> T
  T --> C[Origin-chain provider deposit]
  C --> N
  N --> R[Recipient settlement or source refund]
  R -->|Corroborated status| P
  P -->|Minimal status / receipt| M
```

The coordinator is a new money-domain capability; provider HTTP/SDK integration
belongs in `apps/api/src/integrations/`. Preserve the four-module architecture:
MCP lives in `identity`, payments in `money`, and neither imports the other.
Define a narrow shared payment capability contract in `src/shared/` and wire it
at the composition root, following the backend architecture rules. Do not give
MCP the generic wallet execute service as a tool.

Proposed crypto provider contract: `capabilities`, `quote`, `prepareFunding`,
`getStatus`, and optional `notifyDeposit`. These are internal names, not existing
SDK methods. Normalize asset/chain IDs, bounds, privacy mode and provider status;
persist provider name/version with each intent. Quotes never move funds.
Funding uses the user's approved signature through an existing submission path.
Adapters hold integration credentials, never the user's signing authority.

Persist new payment-intent, execution-attempt and append-only event records
(schema names to be finalized during implementation). Separate them from the
existing withdrawal `Intent` and fiat `FiatPayment` semantics. Record PID,
requesting client/grant, granted source reference, immutable request terms,
quote version, provider routing/reference, deadlines, approval digest, signed
operation reference, transaction identifiers and reconciled outcome. Use
TIMESTAMPTZ and decimal strings/integer base units; never floating-point money.
Keep financial audit evidence under the database's restrictive retention/deletion
conventions. No private keys, recovery phrases or OAuth bearer tokens in intents.

Identity remains on the mainnet identity stack. Payment records belong to their
execution stack; bind the intent to its API origin, network and CAIP-2 chain.
MCP resource URLs are distinct audiences. The current MCP guard validates locally
against its grant DB and JWT secret: cross-stack OAuth/grant access is a validation
gate, not something cookie introspection automatically solves. MVP may expose
payments on one validated stack only and must clearly identify that environment.

## 4. User flows

### Connect and request

1. The user configures the existing authenticated `/mcp` resource in an assistant.
   OAuth discovery, registered redirect, state and S256 PKCE remain in use.
2. PeridotID resumes consent after any existing enabled login method. A new user
   completes normal PID claiming. Existing credentials are linked explicitly,
   never silently merged. Account switching must not change the consenting owner.
3. Consent identifies the registered client, scopes and selected eligible sources.
   Request permission says “request payments for your review”, never “spend”.
   Existing grants get no new permission automatically.
4. The assistant submits recipient, assets, amount, source and purpose. Server
   validates ownership, grant, route and limits, obtains a quote and returns an
   opaque intent ID, expiry, safe summary and canonical PeridotID approval link.
5. The assistant presents that link. Chat messages such as “yes” or “approved”
   cannot change payment state or replace the wallet approval.

### Review and native smart-account payment

1. User opens the intent in PeridotID, or finds it in a proposed payment inbox.
   An opaque link is a locator, not authorization; fetch requires the owning PID.
   Login resumes the same intent and environment, without an arbitrary return URL.
2. Review shows the registered requester, untrusted purpose as plain text, source
   wallet, network, actual recipient, source/destination assets, exact debit cap,
   recipient amount/minimum, all fees, slippage, provider, refund address, privacy
   limits and expiry. Distinguish the provider deposit address from the payee.
3. Reject makes the intent terminal with no signature or deposit. Approve freezes
   the displayed version and starts the existing fee-review/passkey ceremony.
   A boolean approval alone cannot move money.
4. The wallet signs only the validated funding operation using the existing
   payload builders and fee caps. The existing submission path broadcasts it;
   the coordinator associates the attempt and tracks provider settlement.
5. Pending settlement remains pending. Confirmed recipient delivery produces the
   receipt; a refund is a separate outcome. A quote change requires fresh review.

### External wallet and missing signer

The same PeridotID review/reject flow applies. After approval, reconnect the
selected external wallet and verify the exact account and chain before its own
signature prompt. Rejection there prevents execution. An external-wallet login
signature is never reused for payment. A Google/OTP login without a smart-account
passkey may review/reject, then use an eligible linked external source or complete
the existing authorized setup flow. Do not require smart-account creation to
connect an assistant, and never bypass credential enrollment protections.

Closing a review or cancelling a signature does not approve it. The user can
return while terms are valid. Once funding is broadcast, show tracking rather
than offering a misleading “cancel payment” action.

## 5. Proposed API and MCP contract

Everything in this section is proposed. The current OpenAPI and MCP tools remain
the implementation contract until this stage ships; do not advertise these as
available endpoints or modify generated OpenAPI artifacts in this documentation task.

| Proposed MCP tool | Required scope | Behavior |
|---|---|---|
| `peridot.request_payment` | New `payments:request` | Validate and quote one intent; requires idempotency key; returns review link and expiry, never a signature or execution credential |
| `peridot.get_payment` | Existing reserved `payments:read` | Return status and minimal summary for an intent created by this PID + client + grant |
| `peridot.list_payments` | `payments:read` | Cursor-paginated, bounded list limited to this connection's requests |
| `peridot.get_payment_receipt` | `payments:read` | Return minimal corroborated settlement/refund evidence; pending is not a receipt |

There are no MCP approve, sign, execute, arbitrary transaction, URL-fetch or
delegation tools. Keep the existing preference tools. Requesting clients normally
ask for both payment scopes; either scope alone must enforce its narrower rights.
Default/omitted scope parsing must not silently add `payments:request` (the current
parser defaults to all listed scopes). Require explicit consent and reauthorization.

Proposed request fields: `idempotencyKey`, `sourceRef`, source/destination CAIP-2
chains, canonical asset identifiers, base-unit amount and amount mode, recipient,
bounded plain-text purpose and requested expiry. Source refs may identify an owned
smart-account row or an explicitly linked external wallet. No caller-supplied PID,
provider URL, funding address, calldata, spender or refund override. Server selects
a validated provider and binds an owned refund destination. MVP must guarantee a
displayed recipient amount/minimum; if a route cannot meet it, refuse the quote.

| Proposed HTTP endpoint | Auth and purpose |
|---|---|
| `GET /v1/agent/payments?cursor=…` | First-party owning user session; payment inbox |
| `GET /v1/agent/payments/:id` | First-party owning user session; full review snapshot |
| `POST /v1/agent/payments/:id/approve` | First-party user session + CSRF protection; expected version/digest; persist review decision and return the bound signing plan, not spending authority |
| `POST /v1/agent/payments/:id/reject` | First-party user session + CSRF protection; expected version; no transaction |
| `POST /v1/agent/payments/:id/submission` | First-party owning user session; attach execution-attempt/transaction reference and reconcile against the frozen funding plan; never trust a supplied hash as success |
| `GET /v1/agent/payments/:id/receipt` | First-party owning user session; verified outcome |

Creation is initially through authenticated MCP, delegating to the shared
coordinator; a parallel bearer REST creation API is unnecessary. Existing signing
submission endpoints keep their own authentication and signature checks. MCP
bearers, app credentials and RP tokens cannot call user approval endpoints.
Agent reads additionally bind PID + client + grant; the user can inspect all their
requests and audit history even after disconnecting a client.

Responses include `id`, state, `version`, provider/privacy summary, `expiresAt`,
`approvalUrl`, and structured errors. Wrong owner/connection returns a non-disclosing
not-found; stale version/idempotency conflict is a conflict; unsupported source,
route or missing signer is an explicit capability error; throttling is retryable.
Use bounded JSON schemas and existing MCP tool-error conventions. No secrets or
signed payloads in tool results, URLs, logs or receipts. Review links stay on the
configured PeridotID origin. Polling is bounded/backed off; no SSE dependency.

## 6. Payment intent lifecycle and execution safety

| State | Meaning and allowed transition |
|---|---|
| `preparing` | Persist idempotent request before provider I/O; validated quote → `pending_approval`; definitive pre-funding error → `failed`; timeout stays recoverable |
| `pending_approval` | User can approve → `approved`, reject → `rejected`; deadline → `expired`; disconnected grant → `cancelled` |
| `approved` | Exact version reviewed, waiting for required signer and dispatch; valid signed operation plus atomic dispatch claim → `submitting`; quote/approval expiry → `expired`; user rejection before dispatch → `rejected` |
| `submitting` | Persist attempt before any broadcast; hash/observed deposit → `submitted`; uncertain response remains here for reconciliation; proven no funding and definitive failure → `failed` |
| `submitted` | Origin transaction pending/confirmed; provider recognizes funding → `settling`; proven reverted/dropped with no funding → `failed` |
| `settling` | Provider processing; verified delivery → `completed`; verified refund → `refunded`; unresolved/partial/late funding → `reconciliation_required` |
| `reconciliation_required` | Indeterminate funds/outcome; automated or operator reconciliation only, no fresh debit; resolved evidence → `settling`, `completed` or `refunded` |
| `completed`, `refunded`, `rejected`, `expired`, `cancelled`, `failed` | Terminal; no automatic retry or reapproval. New payment requires a new intent and user review |

After dispatch, intent expiry does not stop reconciliation or imply cancellation.
Late deposit evidence against an expired/cancelled record creates a reconciliation
incident/attempt record without reviving its approval. Existing signed transactions
cannot be recalled: cancellation before dispatch is best effort once a signed
operation exists. Explain that boundary and never claim revocation reverses a
broadcast or invalidates an already-issued chain signature.

- Unique idempotency key scoped to PID + client + grant + environment. Identical
  retries return the same intent; different normalized terms with that key fail.
- Use database transactions, version compare-and-set and a unique dispatch claim
  per intent. Record attempts before submission; duplicate tabs, tool retries and
  worker restarts must not produce another economic debit.
- Bind review digest to requester, source, chain/network, assets, amounts, payee,
  provider, deposit/refund addresses, fee bounds, privacy mode and deadlines.
  Sign the actual operation using existing builders; do not invent a new signature
  scheme. Server/client validation must prove the funding plan matches the review.
- Recheck active identity, live grant scopes/accounts, source ownership/linkage,
  quote expiry and chain immediately before approval and dispatch. Revocation
  blocks new requests/dispatch; funded payments keep reconciling. Removal of a
  source or credential never widens permission to another source.
- Bind effective signing expiry to the earliest intent, provider and chain-signature
  deadline. Use chain clock for chain authorization and a safety margin. Refreshing
  economic terms creates a new review version and invalidates previous approval.
- Do not resubmit new funding after an ambiguous timeout. Reconcile by persisted
  attempt, chain transaction and provider reference first. Never equate origin-chain
  confirmation, relayer acknowledgement or an agent-provided hash with payee delivery.
- Partial deposits, fees, underpayment and refunds retain amounts/references and
  audit events. Unexpected funds are never silently credited to the IDR ledger.

## 7. Provider validation and hackathon scope

External references checked 2026-12-20; no provider call, funded transaction,
deployment or compatibility test was performed for this PRD.

The [hackathon brief](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon)
names Confidential Payments within the NEAR Confidential Intents track. Target
one real agent request → PeridotID review → user signature → confidential
settlement demo with a BNB Chain leg. Confirm track eligibility and supported
environment before selecting the demo route; mocks alone do not pass acceptance.

NEAR's [Confidential Swaps guide](https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/confidential-swaps)
documents an origin-chain deposit route using `confidentiality: basic|advanced`.
This is the first candidate: the user's PeridotID account signs a normal funding
transfer, without replacing their wallet. Public deposits and payouts remain
visible and potentially linkable. Describe confidential execution accurately;
never promise unlinkable payers/payees or fully private BNB settlement.

The [1Click flow](https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/making-a-request)
discovers supported tokens, quotes a route, funds its deposit address and polls
status. Validate exact recipient output, fees, refund routing and delivery evidence.
The alternative [signed-intent flow](https://docs.agentsonintents.com/integration/distribution-channels/1click-api/quickstart/signed-intent-execution)
uses balances already in Intents. Its listed WebAuthn support does not establish
compatibility with PeridotID's passkey payloads, EVM contract owner or Solana PDA.
Do not require moving users to a new provider wallet to work around a failed gate.

| Gate | Required evidence before implementation proceeds |
|---|---|
| NEAR access and route | Confirm credentials/access, BNB asset and network support, confidential mode on the actual route, liquidity/minimums and acceptable payee output semantics |
| Smart-account funding | Reproducible transfer from the actual PeridotID account/version to a quote deposit address; prove it accepts contract/PDA-origin funding, token handling, refund address and fee review |
| Signing compatibility | Deposit path through existing owner-passkey execution first; if provider signatures are necessary, prove its exact signing format and verification support without keys in the agent/server or a broad delegated session |
| Settlement and recovery | Actual delivery plus a controlled failed/refunded case; durable references, finality, timeout/duplicate handling and visibility sufficient for a trustworthy receipt |
| Privacy | Document observers and exposed fields at each leg, provider/validator/bridge trust, data retention and any selective disclosure actually available. Demonstrate the claimed confidential step |
| MCP and network boundary | Client handshake, login resume for every method, audience/grant checks, explicit scopes, revocation and testnet/mainnet routing on the chosen stack |

Hinkal is a conditional fallback, not an automatic retry provider. Its
[SDK](https://hinkal.io/docs/hinkal-sdk-hinkal-sdk) and
[API](https://hinkal.io/docs/hinkal-api-getting-started) are candidates to evaluate
for existing-wallet integration and individual-operation approval. Validate live
BNB support, smart-account/PDA compatibility, required signature format, custody,
any protocol identity/key material and recovery before selection. Its
[MCP offering](https://hinkal.io/docs/hinkal-mcp-overview) creates a custodial wallet
and signs server-side, so it does not satisfy this PRD. A reusable signing session
also does not satisfy per-payment authorization. If the SDK/API requires either,
reject that path. Switching providers creates a fresh quoted intent and approval;
funded NEAR intents remain on NEAR for reconciliation. If neither provider passes,
report the blocker rather than weaken user approval or confidentiality claims.

## 8. Security requirements

1. Preserve authentication, connection consent, payment review, signing authority
   and fee sponsorship as separate boundaries. Relayer keys may submit/pay gas;
   they cannot supply the user's missing authority. No agent key custody.
2. Require HTTPS outside loopback, exact OAuth redirects, S256 PKCE, state/resource
   binding, short access tokens, refresh rotation/reuse detection and live grant
   checks. Do not accept an MCP bearer as a wallet session. Explicitly test inactive
   PIDs and grant narrowing; current grant lookup alone is not proof of these checks.
3. Protect cookie-authenticated approval/rejection/submission with CSRF/origin
   controls. Derive ownership from the authenticated PID. Validate source account
   against both live ownership and grant selection, not JWT account claims alone.
4. Treat prompts, recipient labels and provider data as untrusted. Bound lengths,
   escape text, prevent approval-link spoofing and SSRF; use server-configured
   provider hosts and route allowlists. No agent-supplied executable transaction data.
5. Show exact recipients/assets/decimals and fee caps. Enforce amount/rate/pending
   intent limits per PID/client and distributed throttling appropriate to deployment;
   the existing in-process MCP request bucket alone is not a payment abuse control.
6. Enforce lifecycle atomicity and operation binding in §6. Never auto-approve after
   model output, login, a past approval, balance availability or an OAuth grant.
   Never issue agent payment session keys or unlimited token approvals.
7. Minimize exposed payment metadata: assistants receive only their requests and
   essential outcome, not full balances/history, confidential view keys or signing
   material. Encrypt sensitive stored provider data under existing secret-management
   policy; restrict logs/access and establish retention before real-money rollout.
8. Keep provider credentials server-side (Infisical); store no authority secrets.
   Authenticate callbacks if provided and corroborate chain/provider status. Keep
   append-only audit events for requester, review version, decision, dispatch,
   settlement and recovery, with safe correlation IDs.
9. Reuse wallet UI primitives (`BottomSheet`, ui-sdk controls, existing amount and
   fee formatting), accessible approve/reject actions and visible network warnings.
   The first-party wallet uses inline signing, never its hosted login/popup path.
10. Provider selection and live grant revocation stop new requests and dispatch
    while reads and reconciliation stay available; do not gate the built feature
    behind a feature-toggle env flag. Existing money/market providers and features
    remain untouched. No production deployment or funding is authorized by this PRD.

## 9. Implementation phases and validation

| Phase | Deliverables and exit gate | Status |
|---|---|---|
| 0 — Evidence and feasibility | This PRD; obtain NEAR access, select exact BNB route/token, validate funding/signatures/privacy/refunds; evaluate Hinkal only on documented NEAR incompatibility | Documentation complete; technical gates open |
| 1 — Contracts and persistence | Shared coordinator seam, provider contract, durable intent/attempt/events, idempotency and lifecycle, explicit scope consent, source grants and network boundaries; API/MCP contract tests | Not implemented |
| 2 — User approval and signing | Payment inbox/deep link, all-login resume, immutable review, native passkey funding first, external-wallet prompts, rejection and expiry handling; signing-binding tests | Not implemented |
| 3 — Provider execution | Validated NEAR adapter, deposit submission, corroborated delivery/refunds, retry-safe reconciliation, rate limits and safe receipts | Not implemented |
| 4 — Hackathon demo and hardening | Real validated BNB route, repeatable user-approved demo, negative cases, privacy evidence, recovery runbook and documented limitations; separate production readiness review | Not implemented |

Tests belong under `apps/api/tests/`, SDK tests and existing wallet test locations.
Verify concurrent duplicate requests/approvals/rejections, stale quote and wrong
chain/source, token decimals, revoked/narrowed grants, inactive PID, wrong audience,
cross-user/connection access, lost responses around broadcast, worker restart,
late/partial deposits, refunds, fake callbacks/hashes and finality/reorg handling.
Browser E2E must exercise Google, OTP, passkey and external-wallet login, login
resume, account switching, signature cancellation, missing extension and mismatched
external signer. Prove no chain/provider funding side effect before approval and
signature, and exactly one funding action under concurrent retries.

Run relevant API/SDK/wallet tests, backend and frontend architecture validation,
and `pnpm typecheck` when implementing. Existing contract regressions apply if
signing integration changes. Use local/mocked providers for failure coverage,
then a separately authorized minimal-value supported live route for compatibility
evidence. No production code or funded test is part of this documentation change.

## 10. Acceptance criteria

- [ ] Every existing enabled login method connects an assistant and resumes the
  correct owned payment review; no new PID, provider identity or smart account is
  required merely to authenticate.
- [ ] A resource-bound, explicitly consented MCP connection can request/read only
  authorized intents. Old grants gain no payment-request scope automatically.
- [ ] A valid request returns one persistent intent, bounded quote, expiry and
  canonical approval link; identical retries return the same ID.
- [ ] Native review prioritizes an eligible PeridotID Smart Account, shows all
  terms/privacy limits and offers accessible approve/reject inside PeridotID.
- [ ] Without both user approval and a valid source-wallet signature, no funding
  transaction executes. No MCP tool or OAuth permission can bypass either step.
- [ ] Smart-account signatures use existing payload builders, nonce/deadline/fee
  caps and submission infrastructure; external wallets preserve their own signing
  prompt and reject mismatched account/chain.
- [ ] Rejection, expiry, stale versions and grant revocation block new dispatch;
  already-broadcast operations are accurately tracked through settlement/refund.
- [ ] Concurrent retries and ambiguous timeouts cannot trigger a second debit.
  Receipts require corroborated recipient settlement; refund/pending/unknown remain
  distinguishable and auditable.
- [ ] NEAR Confidential Intents is demonstrated as a provider on the validated BNB
  route without replacing PeridotID identity or wallet authority; privacy claims
  match observed public/private boundaries and the hackathon track requirements.
- [ ] If NEAR fails a gate, record the incompatibility and Hinkal SDK/API results;
  adopt fallback only if the same authority/privacy requirements pass. Otherwise
  mark the demo blocked, with no custodial or autonomous workaround.
- [ ] Existing login, wallet, fiat, preference tools and public documentation MCP
  continue to work; x402 and delegated/autonomous spending remain deferred.

## 11. Open blockers and decisions to close

- No payment MCP tools, payment coordinator, crypto provider adapter, approval
  inbox, dedicated persistence or verified settlement receipt exists yet.
- NEAR compatibility is unproven, not known incompatible. Confirm credentials,
  BNB route/token/environment, recipient amount guarantees, deployed smart-account
  readiness, refund behavior and provider status evidence before promising a demo.
- Confidential execution is not full payment unlinkability. Decide whether the
  validated route's privacy benefit meets Confidential Payments judging requirements.
- Current OAuth account selection is EVM-only; add a source model covering approved
  native/external paths without treating all logged-in wallets as consented sources.
- Current scope defaults and token-carried scopes/accounts need explicit payment
  permission handling and live narrowing checks. MCP cross-stack identity/grant
  routing is unverified and needs an explicit single-stack or cross-stack design.
- Hinkal smart-account signature support, per-operation authority and custody
  requirements remain unvalidated. Its custodial MCP cannot serve as the fallback.
- Before rollout, set exact token/route allowlists, maximum payment/pending-request
  limits, approval TTL safety margin, reconciliation SLA, data retention and incident
  ownership. These are launch gates, not implied existing configuration.
