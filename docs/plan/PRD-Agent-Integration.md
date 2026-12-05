# PeridotID Agent Integration — Engineering PRD

Status: proposed; implementation and deployment are not authorized by this document.
Audit date: 2026-11-29 (Asia/Jakarta). Repository baseline: `eb394693540bfdd7aa58018223f719000380e6c9`.
Location follows `docs/README.md` and `docs/plan/README.md`: active implementation plans live in `docs/plan/`.

## 1. Outcome and boundaries

Enable a signed-in PID owner to prove and link their Binance Agent ID, consent to narrowly scoped wallet access from ChatGPT or another OAuth-capable MCP client, prepare a one-time BNB Chain payment, explicitly approve/sign it, and obtain a chain-verified receipt. Preserve the existing PID and PeridotID passkey smart account.

Three separate authorities must remain separate: PeridotID login identifies the user; Agent ID proof establishes control of an external holder address; a transaction signature authorizes one specific asset movement. Neither OAuth consent nor Agent ID ownership grants spending authority over the PeridotID account.

In scope: Agent ID resolution/holder verification/link/unlink, self-scoped wallet reads, OAuth MCP, one-time BNB/native-token payments, explicit signing, receipts, and an Agent-ID-gated BNB contract integration. A narrowly allowlisted ERC-20 extension is conditional on the acceptance gates below.

Out of scope: scheduled payments, split bills, subscriptions, account resale, multiwallet/account-hub refactors, changes to founding credentials or Google unlink policy, autonomous spending grants, trading strategies, swaps, exchange trading, fiat payouts, new fiat issuance, and changes to existing financial permission restrictions. No public directory for looking up another person's wallets by name.

## 2. Evidence classification and audit limits

**Code-verified** below means the committed implementation was read, not that a live deployment was exercised. **Official** means primary documentation retrieved on the audit date. **Proposed** means a requirement or future path/symbol, not existing functionality. **Blocked** means an integration assumption still needs a working proof before release.

The audit inventoried applications, packages, API controllers/services, Prisma models, contract families, frontend routing, test files and CI; it traced relevant authentication, linking, signing, relaying, ledger and intent paths. This is a focused engineering audit across the repository, not an exhaustive security certification of every line or vendored dependency. No secrets, live database, user Binance sessions, or production configuration were read. Tests were inspected, not executed; no current passing-test count is claimed. No migration, build, chain transaction, deployment or source-code change was performed.

## 3. Actual architecture and reuse map — code-verified

Paths in this document are repository-relative; symbols identify the relevant implementation.

| Area | Exact evidence | Existing behavior and integration consequence |
|---|---|---|
| Workspace | `package.json`, `pnpm-workspace.yaml`; `apps/api/src/app.module.ts::AppModule` | pnpm TypeScript packages; NestJS API composes auth, identity, profile, wallet/account, credentials, intents, fiat, permissions/session keys, fees, relayer-dependent services, batch queue, usage and XP. Add focused modules; do not create a second identity backend. |
| HTTP boundary | `apps/api/src/main.ts::bootstrap`; `common/jwt-auth.guard.ts`, `common/csrf-origin.guard.ts`, `common/user-token.guard.ts::UserTokenGuard` | Validation, CORS, cookies, throttling and network identity proxy already exist. Machine app tokens are rejected on user wallet writes. New MCP tokens need their own audience/scope boundary, not a bypass of this guard. |
| PID creation | `apps/api/src/auth/claim.service.ts::ClaimService`; `common/pid.ts`; `prisma/schema.prisma::Identity` | PID is the permanent primary key; claim flow owns creation. Reuse existing login and PID claim rather than automatically creating/merging PIDs from Agent ID names. |
| Login | `auth/auth.controller.ts::AuthController`, `auth/auth.service.ts::AuthService`, `auth/google.strategy.ts`, `auth/email/email-otp.service.ts`, `credentials/credential.service.ts` | Google, email OTP, passkey and external-wallet login are implemented. Session families and revocation already exist. Agent linking is an authenticated attachment, not a replacement login system. |
| External wallets | `auth/wallet/wallet-auth.service.ts::WalletAuthService.challenge/verifyLogin/link/unlink/consume`; `wallet-signature.ts::normalizeWalletAddress/verifyWalletSignature` | Five-minute server-built single-use proof; action, address, namespace, reference and session context are stored. EVM uses viem `verifyMessage` (plain-message proof), Solana Ed25519. Global credential uniqueness prevents implicit reassignment. This signature format is incompatible with Agentic Wallet EIP-712-only signing. |
| Unlink reality | `identity/identity.service.ts::unlinkCredential`; `auth/wallet/wallet-auth.service.ts::unlink`; `schema.prisma::IdentityCredential` | Current unlink deletes a credential after a minimum-one-credential check. No founding-credential field or Google-specific permanent-binding check exists in these paths. Earlier discussion is not evidence that such a policy is implemented. Do not change that policy in this work. |
| SSO / apps | `auth/sso.service.ts::SsoService`, `pkceS256Challenge`, `pkceVerifyS256`, `rpScope`; `auth/apps.service.ts::PidAppsService`; `schema.prisma::SsoCode/SsoGrant/PidApp` | Existing one-time `pid_code`, S256 helper, RP grants, redirect validation, refresh/session machinery and app registry are reusable primitives. Existing `/v1/auth/authorize`, `/exchange`, `/rp/refresh`, `/token` are custom SSO/app-token interfaces, not proof of a complete MCP OAuth authorization server. Origin-level RP rules must not substitute for exact OAuth redirect URI registration. |
| Signing | `packages/core/src/webauthn.ts::BrowserPasskeySigner`; `apps/api/src/credentials/credential.service.ts`; `schema.prisma::Authority` | Passkey public authority is stored; browser authenticator produces signatures. External wallet credential ownership does not replace this signing authority. |
| SDK | `packages/sdk-js/src/client.ts`; `wallet/wallet-client.ts::PeridotWallet`; `auth-client.ts`, `identity-client.ts`, `wallet-login.ts` | Reuse client/auth/read conventions. `withdraw/execute/getBalance/tokens/history` substantially follow the Solana adapter path; EVM address/activation helpers exist but do not constitute complete BNB payment UX. |
| Solana | `packages/solana/src/adapter.ts`, `instructions.ts`; `contracts/svm/smart-account/src/lib.rs`, `auth.rs`, `instructions/*`; `wallet/sponsored-withdraw.service.ts` | Mature passkey smart account, sponsored transfer/execute and session instructions. Preserve unchanged; do not route a BNB payment through Solana intent semantics. |
| EVM | `packages/core/src/evm.ts`; `packages/evm/src/adapter.ts::EvmAdapter.getAddressBound/buildExecutePayloadV4/buildExecuteDataV4`; `contracts/evm/src/PeridotAccount.sol::executeV4`, `_verifyWithKey`; `PeridotFactory.sol` | Bound CREATE2 address commits PID hash and claiming passkey. V4 owner authorization binds chain, account, nonce and fee ceiling; P-256 validation uses OpenZeppelin. Reuse this account and encoding, not a newly invented wallet. |
| EVM orchestration | `apps/api/src/account/evm-activation.service.ts::EvmActivationService.viewOf/activate/activateAndExecute/relayExecute/broadcastExecute/reconcileExecute`; `account.controller.ts` | `/v1/account/evm/:chainRef/first-action` sequences deployment and execution. It is **two transactions**, not atomic. Execution is private service logic; receipt reconciliation currently focuses on relay fees. V3 policy is rejected in the current execution path. Add payment binding/reconciliation around V4 without removing safeguards. |
| Registry | `chain/chain-registry.service.ts::ChainRegistryService`, `deploymentFor`; `schema.prisma::Chain/ChainContract/Token/TokenDeployment/EvmRelayerKey`; `prisma/seed.ts` | DB-first chain/contracts/RPC configuration; absent contracts leave EVM unavailable. Seed includes BSC testnet reference `97`; this is not evidence of mainnet `56` deployment or runtime readiness. Existing dashboard manages contracts and tokens. |
| Stellar | `packages/stellar/src/index.mjs`, `scope.mjs`, `network.mjs`; `contracts/stellar/account`, `factory`, `policy` | Separate contract and scope/network helper work exists; no full shared Stellar payment adapter is established by the package entry point. Excluded from this integration. |
| Intent / activity | `apps/api/src/intent/intent.service.ts::IntentService.createIntent/recordTransaction/recordActivity`; `schema.prisma::Intent/Transaction` | Current intent types are `WITHDRAW_SOL/WITHDRAW_TOKEN`, a five-minute TTL, and Solana network fields. `recordTransaction` accepts a caller hash, creates a submitted row, then marks intent executed; it does not itself verify settlement and is not one atomic intent/transaction write. Do not reuse this as proof of a successful BNB payment. |
| Relayer | `relayer/relayer-idempotency.service.ts::RelayerIdempotencyService`; `circuit-breaker.service.ts`; `schema.prisma::RelayerBroadcast` | Existing broadcast deduplication, recovery and breaker controls should remain under the payment orchestration. An API timeout is not permission to issue a new payment. |
| Permissions | `permissions/permissions.service.ts::PermissionsService.validateGrant`; `session-keys/session-keys.service.ts::SessionKeysService`; `contracts/evm/src/PeridotPermissionExecutor.sol` | EVM validation explicitly accepts only nonfinancial kind 1. Solana session registration is a separate bounded game authority. Neither is an autonomous agent payment capability; do not relax them. |
| Fiat and payments | `fiat/fiat-ledger.service.ts::FiatLedgerService.issueForDeposit/transferInquiry/transferConfirm/appendChained/lockAccounts`; `fiat-payments.service.ts::FiatPaymentsService`; `packages/payments/src/checkout-adapter.ts` | Internal IDR ledger with transactional debit/credit/fee posting, provider-correlated deposits, checkout/refund/event machinery. Its inquiry/confirmation pattern informs UX only. BNB movement must not credit IDR or use fiat transfer confirmation as its signer. |
| Wallet navigation | `apps/wallet/src/App.tsx`; `shared/app/routes.ts::pathOf/screenOf`; `shared/hooks/useSessionBootstrap.ts`; `pages/route.tsx` | Custom screen state and URL map, not React Router. New approval deep links must survive cold load; existing detail paths sometimes collapse to list pages. |
| Approval UI | `apps/wallet/src/pages/auth/Approve.tsx::Approve`; `feat/auth/hooks/usePopupRequest.ts`; `feat/auth/utils/knownPrograms.ts::assertExecuteGateAllows`; `pages/chain/Send.tsx` | Review-before-passkey and fee/expiry/receipt handling exist. Reuse components and security gates; current popup request transport is not a persisted, authenticated MCP approval URL. |
| Identity UI | `pages/identity/ConnectedAccounts.tsx`, `AppConnections.tsx`, `Settings.tsx`, `Sessions.tsx` | Natural homes for Agent ID attachment and client consent/revocation. No account hub or new top-level navigation product is needed. |
| Dashboard | `apps/dashboard/src/pages/route.tsx::AppRoutes`; `feat/admin/chain-contracts.tsx`, `chain-tokens.tsx`; `feat/workspace/apps-manager.tsx` | React Router workspace/admin screens cover app and chain operations. Reuse configuration surfaces; no separate agent administration suite in MVP. |
| API definitions | `packages/openapi/src/openapi.yaml`; `apps/api/src/openapi/openapi.controller.ts`; `packages/types/src/*`; `apps/docs` | Extend canonical definitions with implemented endpoints; do not publish a speculative API as shipped. |
| Existing MCP | `apps/mcp/src/protocol.rs::handle_post`, `SUPPORTED_VERSIONS`; `tools.rs`; `http.rs`; `Cargo.toml` | Rust ICP canister, stateless Streamable HTTP JSON responses, documentation tools only: `search_docs`, `get_integration_guide`, `get_example`, `get_sdk_reference`. No user-wallet OAuth or Binance integration found in audited API/SDK/MCP/schema surfaces. Keep public docs MCP independent. |

### Database relationships to preserve

`Identity.pid` owns credentials, devices, authorities, chain accounts, intents and transactions. `Profile` is 1:1; `IdentityCredential` has unique `(provider, providerUserId)` plus a migration-level case-insensitive non-null email uniqueness rule. `Device → Session` carries session rotation/revocation. `WalletAuthChallenge` and `CredentialChallenge` track ceremonies. `ChainAccount` is unique by `(pid, chainId, accountType)`, and records the claiming authority. `Transaction.chainAccountId` is required, making external Agentic Wallet receipts unsuitable for careless insertion as a PeridotID smart-account transaction. `Transaction.txHash` is globally unique today. `FiatLedgerEntry`, `FiatLedgerEvent`, `FiatPayment`, provider transaction/webhook models and XP/usage models have distinct purposes. There is no Agent ID attachment, OAuth resource grant, or BNB payment state model in the inspected schema.

## 4. Official constraints verified on 2026-11-29

### Hackathon

Submission ends **9 December 2026, 15:00 WIB** (08:00 UTC); review ends 17 December and public review ends 20 December at the same time. Eligibility requires real Agent ID use, BNB Chain deployment and public BscScan-verified source. Innovation eligibility requires a live product and at least 30 interacting Agent ID holder addresses during submissions. Only submitted contracts count. Prohibited: third-party web QR/pairing login, server-held wallet login sessions for ordering, confirmation bypass, unauthorized transfers, sensitive credential collection and brand impersonation. Owner permissions must be disclosed. Agent ID must not become a wallet-surveillance directory. These are launch gates, not actions performed by this PRD. [Official announcement](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf).

Agent ID is a non-transferable `name.ai` associated with an Agentic Wallet, with one claim per KYC-verified user; this is not permission for PeridotID to infer or expose the user's KYC details. [Official Binance announcement account](https://www.binance.com/en/square/post/389517582957261).

The announced BSC Agent ID contract is `0x60b9262456de011f7d15a54cdd8c48baaa8b022f`; `balanceOf(address) > 0` establishes holder status only. It does not establish control of that address or prove that a particular name maps to it. [Contract resource in announcement](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf).

### Product boundaries

Agentic Wallet supports BSC, Ethereum, Base and Solana. It is MPC keyless; keys cannot be exported. Default operations are restricted; plain-message `personal_sign`/`eth_sign` is unsupported, including ordinary SIWE-style proofs. EIP-712 is the supported message format. Transfers require the recipient in the Binance address book. [Current Web3 introduction, updated 21 November](https://web3.binance.com/en/dev-docs/products/agentic-wallet/introduction).

Developer Mode is enabled only in the Binance App, expires, has separate quotas and remains subject to risk rejection. Custom calls and EIP-712 signatures require preview, explicit confirmation, and execute using the preview's `requestId`. An expired or rejected preview cannot be executed. Broadcast and pending-App-confirmation results are not settlement. [Developer Mode](https://web3.binance.com/en/dev-docs/products/agentic-wallet/use-cases/developer-mode).

Binance's **exchange MCP** is a different product: dedicated exchange sub-account, no withdrawal scope, internal transfers only. It cannot fund PeridotID on-chain or prove Agent ID ownership. Do not substitute it for Agentic Wallet. [Binance MCP documentation](https://developers.binance.com/en/docs/agent-native/mcp-server/agentic).

Official domain resolution uses `baw wallet resolve-domain --name … --binanceChainId … --json`; retain the returned chain, address, fallback and address-type information. Every fresh resolution requires the user to see and separately confirm the destination before sending. Resolution errors must not become guessed addresses. [Official domain-resolution reference](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/domain-resolve.md).

### OpenAI / MCP

OpenAI currently documents OAuth 2.1 authorization-code with S256 PKCE, protected-resource and authorization-server metadata, resource binding, and CIMD, DCR or predefined clients. Token verification remains the resource server's responsibility. The older Apps SDK auth URL redirects to the current Plugins documentation. Choose a supported registration method; DCR is not the only option. Stable callbacks depend on issuer-identification support, so use the actual connection metadata rather than guessing a callback URL. [OpenAI authentication](https://developers.openai.com/plugins/build/auth).

Generic MCP compatibility requires discovery and challenge handling, resource-targeted tokens, and no token passthrough to unrelated upstream services. [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).

## 5. Proposed architecture and flows

### 5.1 Deployment boundaries

Add `apps/api/src/agent/` for PID-scoped Agent ID and payment orchestration; `apps/api/src/mcp/` for authenticated Streamable HTTP; and `apps/api/src/oauth/` for OAuth integration using a maintained authorization-server library/provider. Reuse Nest services in process instead of minting a broad first-party cookie for MCP. Preserve `apps/mcp` as the independent public documentation canister. Proposed names/paths in this section do not exist yet.

The OAuth authorization server authenticates against existing PeridotID login/claim. The MCP resource validates its own access tokens and calls only scoped agent services. The wallet browser signs PeridotID account actions. A trusted user-side Binance client runs official Agentic Wallet capabilities with its own session. PeridotID receives public proof/transaction artifacts only, never Binance session tokens, pairing codes, secrets, or a hosted QR sign-in.

ChatGPT-only MVP supports PeridotID OAuth, linked-identity reads, payment preparation and a browser passkey approval link. Binance signing from ChatGPT is conditional on a demonstrated official/trusted client capability; a remote MCP connection alone does not install or run `baw`. If unavailable, return `client_capability_unavailable` and a clear handoff to a supported trusted client. Never claim “works in every AI client.”

### 5.2 Agent ID resolution and linking

1. User signs into their existing PID. `agent_id.prepare_link` accepts their claimed name and holder address; PID comes exclusively from the authenticated grant.
2. Query holder status on chain 56 and treat the name as owner-reported text. There is no server-accessible resolver: `baw wallet resolve-domain` and `wallet agent-id` require a user Binance session (decided 2 December 2026, plan §1.1). Do not hash a label and assume its token ID, and never render the name as resolved. An Agent ID mint is a public, permissionless claim: the existence of the name is unverified unless the owner's own signature covers it, which is why the name hash is inside the signed proof.
3. Issue proposed `AgentIdLink` EIP-712 data: domain name `PeridotID Agent Link`, version `1`, chain ID `56`, verified registry contract address; message includes operation `LINK`, opaque PID-bound commitment, holder address, name hash, random nonce, issued-at and expiry. Proposed TTL: five minutes. Persist exact typed data and expected digest server-side. This proof grants no allowance, transfer or smart-account authority.
4. Trusted Binance client checks Developer Mode and previews the exact typed data. The user approves; it returns a signature artifact to `agent_id.complete_link`. No fallback to `personal_sign`. For contract holders, implement a verified EIP-1271 path or fail closed with an explicit unsupported-holder result; do not assume EOA recovery works for every wallet.
5. Server verifies domain/digest/signature, current PID, action, expiry and unused nonce; independently rechecks authoritative resolution and holder status at a recorded block. Consume challenge and create attachment atomically. Require the holder to match resolution for this identity association; ambiguous/fallback ownership results cannot establish a link.
6. Separately, and **optionally**, offer a direct owner transaction to the registry in §8 as a public receipt. `proof_verified` (holder status + signature) is already a usable link; `active` means the commitment is published as well. Linking must not require the registry — the deployed, BscScan-verified contract is a competition-eligibility artifact and a receipt, not a precondition. The on-chain commitment remains pre-bound to this PID and challenge, and holder eligibility is revalidated before preparing a holder-gated payment.

Unique active attachment by `(chainId, agentIdContract, holderAddress)` and one active attachment per PID for MVP. Name is a validated display association, never a PID replacement or login credential. Concurrent links to different PIDs return conflict; no implicit reassignment. A fresh authenticated unlink revokes local attachment and pending related intents, without changing PID, login credentials or balances. If the on-chain registry has a public binding, display a separate owner-signed revoke step; local unlink alone cannot erase chain history.

Resolution for payments is limited to a user-specified recipient in a payment flow. Display full destination, chain and resolution warnings; get a separate confirmation of the resolved destination. Freeze the reviewed address in the intent. If resolution changes before signing, invalidate and re-review. No enumeration endpoint or cross-PID portfolio lookup.

### 5.3 OAuth consent and scopes

Proposed scope vocabulary:

| Scope | Permits | Explicitly does not permit |
|---|---|---|
| `identity:read` | Current PID label and own Agent ID attachment status | Credential emails, session inventory, other PIDs |
| `agent-id:link` | Prepare/complete/revoke own attachment proof | Change PID or passkey authority |
| `wallet:read` | Selected chain/account addresses and balances | Fiat ledger, arbitrary address balances, writes |
| `payments:prepare` | Create/cancel own pending payment intent | Signing or broadcasting funds |
| `payments:read` | Read own intent and verified receipt | Guess another user's receipt by ID |

No `wallet:sign`, `wallet:execute`, `fiat:transfer`, unlimited or background-spending scope in MVP. User consent also selects permitted chain/account IDs; clients cannot widen them with a tool argument. Proposed short access lifetime: ten minutes; rotated refresh grants: thirty days maximum inactivity, with reuse revoking the family. Values are product defaults to review, not existing settings.

The OAuth implementation must register exact redirects, bind authorization codes to client/resource/scopes/PKCE/PID, consume codes atomically, and reject scope escalation on refresh. Use distinct MCP token audience and grant IDs; do not accept app credentials, RP tokens or first-party cookies as MCP bearer tokens. Check signature, issuer, audience, expiry and current grant revocation on every private call. Metadata and `WWW-Authenticate` discovery must agree; tool auth failures expose the appropriate MCP authentication challenge. Return no token or secret in model-visible content.

First release may use predefined registered clients, including a second interoperable client, rather than implementing dynamic registration prematurely. If CIMD is enabled, defend metadata/JWKS fetches against SSRF and use exact validated redirects. This is a proposed security requirement. Existing SSO PKCE helpers and login UI can be reused, but custom SSO token responses must not be relabeled as OAuth compliance.

Consent screen displays client identity, PID, scopes, selected accounts and revocation option. Reauthorization never silently changes PID. Disconnect in App Connections revokes the MCP grant and refresh family immediately for future requests; pending approval URLs become unusable. Already broadcast transactions remain trackable and cannot be recalled.

### 5.4 Proposed MCP contracts

All tools use strict JSON input/output schemas, bounded result sizes and per-PID/client limits. Identity is always taken from the validated grant. Reads get read-only annotations; mutations are accurately marked. An annotation is not authorization. Declare OAuth `securitySchemes` with each tool's actual scopes and use `_meta["mcp/www_authenticate"]` when tool-level authentication recovery is required. These complement HTTP challenges, not server-side enforcement. Implement protocol negotiation, initialize/list/call, malformed-request handling and transport tests independently of the public docs canister.

| Tool | Input | Result / service |
|---|---|---|
| `peridot.get_identity` | `{}` | PID label, own attachment status; `identity:read` |
| `agent_id.prepare_link` | `{name, holderAddress}` | Challenge ID, typed data, expiry; `agent-id:link` |
| `agent_id.complete_link` | `{challengeId, signature, registryTxHash?}` | Verified/pending/active status; backend proof and chain checks |
| `agent_id.unlink` | `{linkId}` | Local revocation status plus any required on-chain revoke handoff |
| `peridot.get_wallet` | `{chainRef, accountId}` | Authorized account, native/allowlisted token balances, units, observation block/time; `wallet:read` |
| `peridot.prepare_payment` | `{accountId, chainRef, recipient, asset, amountBaseUnits, idempotencyKey}` | Immutable intent summary, fees, expiry, browser approval URL or supported client request artifact; `payments:prepare` |
| `peridot.get_payment` | `{intentId}` | Current lifecycle state, confirmation evidence and receipt; `payments:read` |
| `peridot.cancel_payment` | `{intentId}` | Cancel only a non-broadcast pending intent; `payments:prepare` |

There is no arbitrary RPC, calldata, URL-fetch, SQL, wallet export or free-form signing tool. Do not trust names, token metadata or upstream descriptions as executable instructions. The server builds allowed transfer calldata. Proposed errors include `scope_required`, `link_conflict`, `ownership_unverified`, `resolver_unavailable`, `unsupported_chain`, `client_capability_unavailable`, `dev_mode_required`, `quote_expired`, `approval_required`, `intent_conflict`, and `receipt_pending`. Preserve upstream diagnostic codes without exposing credentials.

## 6. Payment intent, approval and receipt requirements

### PeridotID smart-account path — primary

`prepare_payment` validates an authorized chain-56 account from `ChainAccount`, selected asset registry, recipient and positive integer amount. Never use floating-point amounts. Return current balance, asset contract/decimals, recipient, account, chain, network fee, protocol fee, maximum total debit and expiry. Preparation cannot sign or submit.

Persist a canonical digest covering PID/grant, chain, source account, recipient, asset, amount, calldata hash, link/registry reference, nonce, quote/policy version, fee cap and deadline. Proposed intent TTL is five minutes. A browser approval URL carries only an opaque intent identifier; possession is not authorization. Browser login must match PID, active grant and permitted account. Resolve state from the server after cold load, show complete details, and obtain a deliberate click followed by the existing passkey ceremony.

Use `EvmAdapter.buildExecutePayloadV4/buildExecuteDataV4` and the existing `EvmActivationService` relayer controls. The browser must verify that canonical call data and fee cap correspond to the reviewed intent. Apply `assertExecuteGateAllows` where `peridot.wallet.execute` is used; provide equivalent decoded target/selector enforcement for the new EVM path. Do not assume its existing Solana-oriented UI gate covers EVM automatically.

For an unactivated account, disclose separate deployment and payment signatures/transactions and both fees. Reuse `activateAndExecute` sequencing but report `activation_confirmed_payment_failed` when applicable. Never present deployment success as payment success. An existing activated account should reuse the execute leg through a narrowly exposed internal service, not duplicate signing code.

### Agentic Wallet source — conditional path

Support ordinary native/token transfer only through the user's trusted official client, subject to address-book rules. Custom registry calls use Developer Mode. The remote PeridotID API only prepares an intent and verifies public execution evidence. Before each execution the client reviews the exact artifact, awaits explicit confirmation and checks current wallet capabilities. Never substitute a custom contract call to evade an address-book rejection. No server-stored Binance login sessions, credential relay or unsupported raw signing fallback.

For a client that cannot attest local explicit approval through an approved integration, keep this source disabled and use the PeridotID browser-signing path. A model-supplied `approved: true` field is not acceptable approval evidence. Binance's preview/execute confirmation and PeridotID's own authenticated review must both remain intact where applicable.

### Lifecycle and reconciliation

Proposed states: `awaiting_review → awaiting_signature → submitted → confirmed`; alternatives `cancelled`, `expired`, `failed`, `submission_unknown`, and `activation_confirmed_payment_failed`. Persist approval digest and signer evidence before broadcast. Use database compare-and-set/transaction locks for competing approvals, cancellation and submission. Unique `(pid, clientId, idempotencyKey)` returns the same intent for the same digest; changed content returns conflict. Existing relayer idempotency is an additional lower layer, not the entire payment state machine.

Receipt verification fetches the transaction and receipt independently using configured RPC: correct chain, expected source (smart account execution versus outer relayer sender), intended target/value/calldata, success status, emitted execution/payment events and token movement. Match contract log address, amount, asset and beneficiary; a client-submitted hash is only a hint. Confirm the configured finality threshold and persist block number/hash, tx hash, gas/fee amounts and verification time. The threshold must be pinned by the release decision, not inferred from one successful RPC response.

Unknown broadcast outcomes trigger lookup/reconciliation, not a new transfer. Handle RPC outage, reverted calls, replacement transactions and reorgs without manufacturing success. Submitted-before-expiry may finalize after expiry; expiry must not suppress tracking. Return the actual paid fees, source, destination, chain, transaction link and finality state in the receipt. Fee quotations are not settled amounts. Keep external-source receipts separate from required PeridotID `Transaction.chainAccountId` rows.

## 7. Proposed persistence and API changes

Prefer additive models; no destructive re-keying or rewrite of current identity/wallet tables.

| Proposed model | Minimum fields / invariants |
|---|---|
| `AgentIdentityLink` | PID FK, chain ID, official contract, holder address, name, verified name association, opaque commitment, status, verified block/hash/time, registry tx/event, revokedAt; partial unique active PID and active holder/contract/chain constraints |
| `AgentLinkChallenge` | PID/grant, typed data + digest, nonce, expected holder/name, expiresAt, consumedAt; atomic one-use and action binding |
| `McpOAuthGrant` | PID/client/resource, scopes, allowed account/chain IDs, consent version, creation/last-use/revocation; opaque grant ID |
| OAuth client/code/refresh state | Prefer provider/library storage; exact redirects, hashed code/token material, code PKCE/resource binding, refresh-family reuse detection; never Binance wallet sessions |
| `AgentPaymentIntent` | PID/grant/client, idempotency key, source kind/account/address, chain, asset, amount as decimal base units, canonical payload/digest, fee quote/version/cap, deadline, approval status, lifecycle state |
| `AgentPaymentAttempt` / receipt | Intent FK, unique chain+tx hash, immutable call digest, broadcast state, block/hash, verified movement and finality evidence, error code, separate activation hash if applicable |

Use `@db.Timestamptz(3)` to match current schema convention. Preserve signed typed-data format/version for verification, restrict proof access and redact logs; define retention before release. Unlink is a status change with audit, not an unbounded public identity history. No migration is included in this task.

Proposed REST under `/v1/agent`: own links/challenges, payment prepare/read/cancel, browser-only review/submit, and receipt verification. Proposed `/mcp` resource and `/oauth/*` endpoints belong to the new API modules. Exact paths must be specified in OpenAPI during implementation. Browser submission requires the real user session and CSRF/origin protections; MCP access tokens cannot call unrestricted wallet writes. Keep all public receipt reads PID-scoped.

Use existing `SecurityEventService` for consent, link proof, rejection, approval, submission and reconciliation events, keyed by correlation ID/intent/grant. No raw tokens, pairing material, full signatures or sensitive login messages in logs. Add bounded retries/backoff and RPC/resolver timeouts. Proposed targets: private read p95 under two seconds excluding upstream outage; preparation p95 under five seconds excluding human confirmation; no settlement latency guarantee. Return freshness and degraded status instead of an invented zero balance.

## 8. BNB Chain contract integration — proposed

Status separation (2 December 2026): linking needs `balanceOf` + EIP-712 only, with no
transaction. The registry below is the submission artifact and an **optional** public
receipt; the current API makes it mandatory (`AgentLinkService.config()` 503 without an
`agent_registry` row, and `verifyingContract` = that address), which is recorded as debt
to remove in plan S0, not as a product requirement.

Do not modify PeridotAccount authority or transfer the Agent ID NFT. Add a small, noncustodial `contracts/evm/src/PeridotAgentRegistry.sol` with an interface to the official Agent ID contract. Proposed `link(bytes32 commitment)` requires `balanceOf(msg.sender) > 0`, stores the caller's current commitment and emits `AgentLinked(holder, commitment)`; `revoke()` only affects `msg.sender`. The API activates a link only if the event matches its previously verified PID-bound challenge. Public commitments must use random salt rather than a reversible plain PID hash.

This direct holder call is the initial concrete Agent ID application: it enables that PID's agent payment preparation. Requiring only an API badge or an unrelated smart-account deployment would not establish this contract interaction. Do not assume a Peridot smart account holds the Agent ID: its holder is an external address. Do not use `tx.origin`. A transaction through the Peridot account has a different caller from the Agent ID holder.

Suggested registry has immutable official contract and no admin mint, asset withdrawal, arbitrary execution, proxy upgrades or retained user funds. Publish an explicit permission statement. Confirm official contract code/ABI and deployed bytecode at chain 56 before implementation release. Local mocks and chain-97 tests prove logic only, not real Agent ID mainnet integration.

If payments must enforce holder eligibility fully on-chain, add a separately reviewed, immutable `PeridotAgentPaymentRouter` that reads the registry's holder commitment and live Agent ID balance, binds the payer smart-account address by an owner-approved registry action, and forwards an exact native payment with an intent-digest event. This is a conditional design decision, not a claim that the initial registry already enforces payment eligibility. Do not deploy a router until its payer-binding design is proven against substitution/replay. A simpler MVP may gate preparation in the API using the registry, with that trust boundary explicitly disclosed.

ERC-20 support is gated on exact-amount approval and verified transfer handling; reject fee-on-transfer/rebasing/unknown tokens in MVP. Never request unlimited allowance. Existing smart-account execution fees must be shown separately from any router amount. No incentive-volume generation or synthetic holder interactions.

## 9. File-level implementation plan — proposed, not executed

| Work | Reuse / proposed change sites | Completion gate |
|---|---|---|
| A: provider proof spike | New `apps/api/src/agent/agent-id.service.ts`; reuse `wallet-signature.ts` normalization only; official client-side EIP-712 flow | Real documented resolver, holder proof and one direct registry call demonstrated; no plaintext signing |
| B: OAuth | New `apps/api/src/oauth/`; existing `auth/sso.service.ts` PKCE helpers, `AuthService`, login/claim UI | Discovery, exact redirects, client registration, resource binding and revocation tested independently of old SSO |
| C: MCP | New `apps/api/src/mcp/`; register in `AppModule`; keep `apps/mcp` unchanged | ChatGPT plus one other OAuth client completes authorization and scoped reads |
| D: data and links | `apps/api/prisma/schema.prisma`, new additive migrations; new agent module and DTOs | Atomic link challenges/uniqueness; no PID/login changes |
| E: payment | New `agent-payment.service.ts`, `agent-receipt.service.ts`; reuse `EvmActivationService`, `EvmAdapter`, relayer/breaker | Exact reviewed call is signed once; receipt verified; unknown outcomes reconcile |
| F: wallet UI | `pages/identity/ConnectedAccounts.tsx`, `AppConnections.tsx`; new `pages/auth/AgentApprove.tsx`; `pages/route.tsx`, `shared/app/routes.ts`, `shared/hooks/useSessionBootstrap.ts` | Cold-load approval, PID switching, cancellation and revocation work; obey wallet AGENTS import boundaries |
| G: contract | New `contracts/evm/src/PeridotAgentRegistry.sol`, matching Foundry tests; optional router after decision | Real holder gate and public permission disclosure; no smart-account authority change |
| H: contracts/docs | `packages/types/src/`, new `packages/sdk-js/src/agent-client.ts`, `client.ts`, OpenAPI and `apps/docs` | Document only supported features and client capability limits |

Use existing dashboard chain/token/contract pages to configure approved deployments. New chain-contract type registration may require extending existing admin validation and registry lookup; merely inserting an arbitrary string is not an implementation plan. Mainnet registry/readiness must be verified explicitly, not inferred from seed data.

## 10. Tests and measurable acceptance

### Existing regression assets — inspected, not run

- API auth/link: `auth/wallet/wallet-auth.service.spec.ts`, `wallet-signature.spec.ts`, `auth/claim.service.spec.ts`, `auth/sso.service.spec.ts`, `identity/identity.service.spec.ts`, `credentials/credential.recovery.spec.ts`.
- Authorization/network: `common/user-token.guard.spec.ts`, `app-token-surface.spec.ts`, `network-auth.spec.ts`, `identity-proxy.spec.ts`, `csrf-origin.guard.spec.ts`.
- Payment/relay: `intent/intent.service.spec.ts`, `account/evm-activation.service.spec.ts`, `account/evm-calldata.spec.ts`, `relayer/relayer-idempotency.service.spec.ts`, `relayer-hardening.spec.ts`, `fiat/fiat-ledger.service.spec.ts`, `fiat-payments.service.spec.ts`.
- UI/SDK: `apps/wallet/test/routes.test.mjs`, `execute-gate.test.mjs`, `fee-review.test.mjs`, `first-action.test.mjs`, `send-receipt.test.mjs`; `packages/sdk-js/test/wallet-login.test.mjs`, `chain-echo.test.mjs`.
- Contracts: `contracts/evm/test/PeridotAccount.t.sol`, `PeridotBindB1.t.sol`, `PeridotPermission.t.sol`, `PeridotBatch.t.sol`, `anvil-v4-e2e.mjs`; Solana `contracts/svm/smart-account` tests; docs MCP `apps/mcp/tests/mcp_tests.rs`.
- CI `.github/workflows/ci.yml` covers typecheck, builds/architecture guards, Forge and root `pnpm test`; root test script covers API + SDK, not every workspace suite. Do not interpret root success as new agent E2E coverage.

### Required new acceptance matrix

| ID | Scenario | Pass condition |
|---|---|---|
| AC-01 | Existing user connects client | Existing PID reused; consent lists scopes/accounts; no new PID or credential |
| AC-02 | New user arrives from OAuth | Existing claim flow completes; returns to same OAuth request without losing PKCE/state |
| AC-03 | Bad OAuth code/redirect/client/resource/verifier; replay | Rejected before token issue; consumed code cannot succeed twice under concurrency |
| AC-04 | Wrong audience, expired/revoked token, missing scope, other PID ID | No private data or state mutation; correct auth challenge; no cookie/app-token fallback |
| AC-05 | Read-only grant attempts prepare/sign | Denied; no signature, intent or broadcast created |
| AC-06 | Valid Agent ID proof | Exact EIP-712 fields, owner control, resolution and live holder status independently checked; correct registry event activates link |
| AC-07 | Holding NFT without signature; valid signature without NFT; wrong name/domain/chain/PID; expired/reused proof | All rejected; balanceOf alone never links an identity |
| AC-08 | Simultaneous links/unlink | At most one active PID attachment per holder; revoked link blocks new gated intents; unrelated login credentials unchanged |
| AC-09 | Binance Developer Mode disabled/expired/risk-blocked; unsupported client | Clear actionable unavailable state; no downgrade, web QR session collection or execution |
| AC-10 | Name resolution fails/changes/fallback | No guessed destination; renewed review when changed; required fallback/address-type disclosure before transfer |
| AC-11 | Prepare native BNB payment | Correct authorized source, chain 56, integer amount, live quote, max debit and opaque approval URL; no asset movement |
| AC-12 | Approval opened after logout, wrong PID switch, expired quote, revoked grant | Block before passkey; fresh login cannot switch the intent owner |
| AC-13 | Tamper recipient/value/calldata/chain/account/fees after review | Signature/digest or server validation rejects; reviewed immutable intent remains authoritative |
| AC-14 | Double-click, retries, timeout after broadcast, concurrent cancellation | At most one economic transfer; recover same intent/hash; no blind retry on ambiguous outcome |
| AC-15 | New smart account activation succeeds, payment fails | Separate activation receipt and explicit partial outcome; never “payment completed” |
| AC-16 | Fake hash, unrelated same-value transfer, wrong-chain hash, revert, reorg | No confirmed receipt; independently verify exact call/logs/source/finality |
| AC-17 | Successful transfer | User-reviewed amount and beneficiary match chain evidence; receipt includes actual fees, block/hash and confirmation state |
| AC-18 | Registry nonholder/replay/cross-owner revoke | Contract rejects; legitimate holder direct call emits matching event; no hidden privileged withdrawal |
| AC-19 | Prompt injection in name/metadata/tool result | Treated as data; no additional calls, destinations, approvals or scope escalation |
| AC-20 | Client compatibility | ChatGPT and one independently configured MCP OAuth client pass same read/prepare/revoke scenarios; Binance handoff limitations documented |
| AC-21 | Existing behavior | Auth/PID, Solana sends, fiat ledger, EVM V4 fee-cap/nonce, public docs MCP and network isolation regressions pass |
| AC-22 | ERC-20, if enabled | Exact approval amount, supported decimals, actual transfer logs and fees tested; nonstandard tokens refused |

Implementation validation commands should include targeted Jest suites, `pnpm typecheck`, wallet and SDK tests, `forge test --root contracts/evm`, and docs MCP host tests if touched. Use mocks for deterministic provider failures; use fork tests pinned to a BSC block for official contract compatibility; conduct a separately authorized live smoke test for the real provider/holder/receipt flow. Automated tests must not spend real funds or deploy by default.

## 11. Blockers, decisions and delivery gates

| Item | Status / decision owner | Required resolution |
|---|---|---|
| Authoritative name resolution | **Decided — no resolver in the MVP** | Official resolution exists only as `baw wallet resolve-domain` / `wallet agent-id`, which need a user Binance session; there is no server-accessible resolver ABI. The name is therefore owner-reported display metadata inside the signed proof, and `balanceOf` proves a claim, never which name. Revisit only if Binance publishes a public resolver. |
| Typed proof and signature verifier | **Partially closed — wallet integration** | Chain-side half proven 2 Dec (contract, holder status, EOA holders) and our verifier proven against the exact Developer Mode artifact (`agent-link.signature.spec.ts`). Still open: one real Agentic Wallet signing our domain via `baw sign-message`. Transport is fixed to the trusted-client CLI: no injected/WalletConnect surface is documented for the Agentic Wallet and third-party QR login is prohibited. |
| ChatGPT Binance execution | **Blocker for that source only — client integration** | Demonstrate trusted official capability/handoff; otherwise ship ChatGPT PeridotID signing only and disclose that restriction. Exchange MCP is not a workaround. |
| BSC mainnet configuration | **Unverified — chain operations** | Inspect approved runtime registry, deployed account/registry bytecode, RPC, relayer readiness, fees and finality policy in a separately authorized stage. Audit did not access runtime DB. |
| OAuth implementation | **Decision — backend owner** | Select maintained provider/library, issuer/resource URLs and predefined-client versus CIMD strategy; retain existing PID authentication. |
| Payment on-chain gate | **Decision — contract/product owner** | Initial direct-holder registry plus API eligibility gate, or reviewed router with cryptographic payer binding. Do not represent the former as fully on-chain payment enforcement. |
| Asset/source scope | **Recommended default** | Native BNB from Peridot smart account first; Agentic source and allowlisted ERC-20 only after their tests pass. |
| Finality and retention | **Decision — backend/operations** | Pin confirmation/reorg policy and proof/receipt/audit retention; no silent indefinite storage. |
| Competition delivery | **Separate release gate** | Submission deadline, verified public contracts and genuine holder interactions must be independently met. PRD completion is not competition eligibility. |

Delivery sequence: provider/resolver proof → OAuth and own-wallet reads → Agent ID link + direct registry integration → native BNB intent/browser approval/receipt → cross-client and adversarial validation → optional external-source/token path. Public release requires closing all relevant blockers and a fresh review of official rules. Deployment, contract verification, user acquisition and competition submission are future actions, not part of this audit.

## 12. Audit conclusion

PeridotID already supplies the core identity, passkey, EVM account, relay and UI building blocks. The missing integration is a scoped OAuth resource and agent orchestration boundary, EIP-712 Agent ID proof, persistent BNB payment consent/receipt lifecycle, and a real holder-gated contract interaction. The current documentation MCP, custom RP SSO, Solana intents and nonfinancial session permissions cannot be treated as those capabilities without the explicit additions and tests above.
