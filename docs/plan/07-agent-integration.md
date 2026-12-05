# Agent integration — implementation plan

Requirements: [PRD-Agent-Integration](PRD-Agent-Integration.md), written against
commit `eb39469`. This plan is the executable half: it decides the open items,
cuts scope to the deadline, and lists the files each stage touches. S1–S3 are recorded below as locally implemented; S0 validation and S4–S6
remain open. Local implementation does not establish production readiness or
authorize deployment.

Window: **29 Nov – 9 Dec 2026**. Submission closes 9 Dec 15:00 WIB (08:00 UTC).
Code freeze **8 Dec 18:00 WIB**; 9 Dec is submission only.

Effort honesty: the PRD's full matrix is roughly six weeks of work. Ten days buys
one vertical slice — link an Agent ID, read your own wallet, prepare a payment,
approve it in the browser with the passkey, verify the receipt. Everything else
is deferred below.

## 1. Decisions this plan takes (the PRD left these open)

1. **No name-resolution service in the MVP.** No server-accessible authoritative
   resolver is proven (PRD §11, blocker 1), and the CLI is not server evidence.
   The `name.ai` string becomes owner-reported display metadata bound inside the
   signed proof; the real checks are `balanceOf(holder) > 0` on
   `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` (chain 56) at a recorded block
   plus signature recovery. UI copy must say "name as reported by the owner",
   never "resolved". Removes `resolver_unavailable` and every guessed-address path.
2. **No OAuth authorization-server dependency.** The repo already has
   `pkceS256Challenge`/`pkceVerifyS256` (`auth/sso.service.ts`), one-time hashed
   codes, refresh families and `jsonwebtoken`. `@node-oauth/oauth2-server` adds
   nothing except RFC response shapes we must match anyway. Predefined clients
   only (`MCP_OAUTH_CLIENTS` env, exact redirect URIs, no DCR/CIMD).
3. **One payment source: native BNB from the Peridot smart account.** The
   Agentic-source execution path, ERC-20 and the payment router are out. Four
   states are enough: `awaiting_review → submitted → confirmed`, plus
   `cancelled|expired|failed|submission_unknown`
   (`activation_confirmed_payment_failed` is the activation case only).
4. **Five MCP tools, not eight:** `peridot.get_identity`, `agent_id.link_start`,
   `agent_id.link_finish`, `peridot.prepare_payment`, `peridot.get_payment`.
   Unlink and cancel are wallet-UI only; a 5-minute TTL covers abandonment.
5. **Fallback ladder for the EIP-712 blocker**, decided before the spike runs:
   if the Agentic Wallet cannot produce a verifiable EIP-712 signature for a
   custom domain, fall back to holder status + a holder-sent registry tx; if it
   cannot send any transaction either, ship "verify Agent ID holder status"
   (read-only, no link) and say exactly that in the demo. No personal_sign, no
   third-party QR session, no pretending. As of the S0 evidence in §2, rung 1 is
   the documented path (`baw sign-message`, arbitrary EIP-712, Developer Mode)
   and is pending one run on a real wallet; rungs 2–3 stay as the escape hatch.

Defaults taken unless the owner objects: 15 confirmations for finality on BSC;
challenges retained 24h, intents/receipts 90 days; `payments:read` and
`wallet:read` tokens 10 minutes, refresh 30 days idle.

## 2. Stages

| Stage | Days | Deliverable | Done gate |
|---|---|---|---|
| S0 Spikes | 1 (29 Nov → 2 Dec) | chain-56 holder read and verifier proven; the wallet-side signature is the open gate | rung 1 executed once on a real Agentic Wallet |
| S1 Data + link | 2–3 | additive migration, agent module, `PeridotAgentRegistry` | link/unlink atomic; anvil holder gate passes |
| S2 OAuth | 3–4 | `/oauth/*` + metadata + consent screen + revocation | code/PKCE/resource/scope attacks rejected |
| S3 MCP | 4–5 | `/mcp` Streamable HTTP, 5 tools, token guard | ChatGPT connector does identity + link_start |
| S4 Payment | 5–7 | intent, `/approve/agent/:intentId`, execution, receipt | anvil end-to-end; tampered digest rejected |
| S5 Adversarial | 8 | the kept AC rows | full verification command list green |
| S6 Release | 8–9 | mainnet registry + BscScan verify + docs | address in `chain_contracts`; demo link live |

### S0 — spikes: evidence (2 Dec 2026)

**Gate status: one item open — the wallet-side signature.** Everything provable
without the owner's Binance App is proven below. The remaining step needs that
phone; it is scripted at the end and is the only thing standing between S0 and
rung 1 of §1.5.

#### A. The official Agent ID contract, read from chain 56

- `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` carries 8 756 bytes of code.
  `name()` = `SPACE ID Agent ID`, `symbol()` = `AI`,
  `supportsInterface(0x80ac58cd)` = true → the SPACE ID Agent ID ERC-721, and
  `tokenURI(53418…328302)` = `https://agentid.prd.space.id/metadata/ddfdsfffff.json`.
  `totalSupply()` reverts (not enumerable), so holders are only findable through
  `Transfer` logs.
- Eight holders sampled from freshly minted tokens (blocks 136 981 000 –
  136 985 413): every one is an **EOA** (`eth_getCode` = `0x`, `balanceOf` = 1).
  → today's cohort needs plain ECDSA; keep the ERC-1271 path for a future
  contract holder, but it is not on the critical path.
- `balanceOf(holder) > 0` proves *some* claim, never *which* name, and says
  nothing about control. Both checks in `agent-link.service.ts` stay mandatory.
- Public RPC also constrains the reader: `eth_getLogs` is capped at 50 blocks on
  `1rpc.io/bnb` and refused on several BSC seeds. Holder status is a `balanceOf`
  read, so this affects only diagnosis, not linking.

#### B. Our verifier against real keys

`apps/api/tests/unit/feature/identity/agent/agent-link.signature.spec.ts` (real `privateKeyToAccount`,
no mocks) proves:

- the digest the API stores equals `hashTypedData` of the stored payload;
- an EOA signature over that payload verifies for the holder and fails for any
  other address;
- the **Developer Mode artifact** — 64 bytes of hex plus a separate
  `signatureRecovery` byte — normalizes to `0x‖r‖s‖v` and verifies (viem accepts
  `v` as `00/01` as well as `1b/1c`); a single 65-byte browser blob passes
  through unchanged;
- a 64-byte blob without its recovery byte, or a payload whose `chainId` changed
  after signing, fails closed.

#### C. Official signing surface for an Agentic Wallet (verified 2 Dec 2026)

- Signing is `baw sign-message preview --signType EIP712 --message
  '{"method":"eth_signTypedData_v4","params":[<own agentic wallet address>,
  <typed data json>]}'` → `requestId` → `sign-message execute` → `{signature,
  signatureRecovery}`, with `sign-message result` while the order is
  `PENDING_CONFIRMATION`. It requires **Developer Mode**, enabled in the Binance
  App (7-day window, balance cap), and `params[0]` must be the caller's own
  Agentic Wallet address. [external-sign.md](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/external-sign.md)
- The Agent ID is the `.ai` name of that wallet: `baw wallet agent-id` returns
  `{claimed, handle, agentId}` and the domain resolves to the wallet address.
  Claiming happens in the Binance App, never through us. [agent-id-claim-status.md](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/agent-id-claim-status.md)
- **No dapp surface is documented for the Agentic Wallet.** Binance Web3 Wallet
  exposes EIP-1193 (`window.binancew3w.ethereum`) and WalletConnect v2, but that
  is the *Web3 Wallet*, a different wallet from the Agentic Wallet, with a
  different address. The Agentic Wallet FAQ additionally tells users not to scan
  a third-party site's QR code, because the site then holds agent-level control,
  and lists the allowed surfaces as Binance AI Pro and trusted agents; the
  hackathon rules in §4 of the PRD prohibit third-party web QR/pairing login.
  → injected/WalletConnect cannot be assumed to reach the holder address, and
  the QR variant is forbidden. Neither is adopted.

#### D. Open item: the owner's own signature

Needs the owner's device, ~3 minutes:

1. In the Binance App: Agentic Wallet → Settings → enable **Developer Mode**.
2. `npx skills add binance/binance-skills-hub/skills/binance-web3/binance-agentic-wallet`
   then `baw auth signin --json` → confirm the pairing code in the App (do not
   share the code or link with anyone, including this repo).
3. `baw wallet address --json` and `baw wallet agent-id --json` → the holder
   address and `.ai` name.
4. Ask the agent to run `baw sign-message preview` with the exact
   `eth_signTypedData_v4` JSON our API returns, then `sign-message execute`.
5. Record `{address, agentId, digest, signature, signatureRecovery}` in the
   spike notes and run `finish` with them.

Success = `verifyTypedData` returns true for that address on that digest. If the
App rejects the custom domain, rung 2 of §1.5 applies and this plan is re-scoped
before S4.

### Registry: what linking needs, what the code requires, what the submission needs

| Concern | Requirement |
|---|---|
| Linking itself | `balanceOf` + EIP-712 signature. **No registry.** The holder never sends a transaction, so a fresh Agent ID links with zero gas. |
| Current code | A registry is **mandatory**: `AgentLinkService.config()` returns 503 unless `agent_id` *and* `agent_registry` rows exist, the domain's `verifyingContract` is that registry address, and `proof_verified` only becomes `active` after a 15-confirmation `AgentLinked` event. Deployed as-is, linking is impossible until we deploy the registry and insert its row. |
| Submission | "BNB Chain deployment and public BscScan-verified source" is an eligibility rule (PRD §4), and the registry is the only contract of ours in this work. It must be deployed and verified — for the submission, not for the link. |

Recommended decoupling, not applied yet (it changes the signed domain, so it
lands after D, in one edit):

- `verifyingContract` → the official Agent ID contract, a value that exists on
  chain 56 and that we do not deploy. A domain separator does not need a
  deployed contract behind it, so nothing else changes.
- `config()` requires only `agent_id`; a missing `agent_registry` row means
  "receipt unavailable", not "integration unavailable".
- `proof_verified` is the usable state (holder verified, signature verified);
  `active` means "commitment also published". UI drops the "Pending registry tx"
  row when there is no hash instead of showing dead text.
- Keep the registry gate in the contract (`balanceOf(msg.sender) > 0`) and the
  15-confirmation check: that is the receipt, unchanged.

### S1 — data and link (landed 29 Nov)

Deliberate deltas from the draft above, decided while implementing:

- **One migration per stage** (`20261129_agent_links`), not one `agent_integration`
  migration. OAuth and payment tables arrive with the stage that settles their
  columns; a half-settled column set is worse than a second additive migration.
- **`chainNumber` is stored on both rows.** The EIP-155 chain id is part of the
  signed message; re-deriving it from the registry later would let a config edit
  silently change what a stored proof means.
- **The partial unique index covers `status <> 'revoked'`, not `= 'active'`.**
  A row awaiting its registry event still reserves the holder, so two concurrent
  completions cannot both create a pending attachment.
- **The wallet UI is prepare → paste signature.** No Agentic Wallet signs inside
  our browser, so the screen hands out the EIP-712 request, takes the signature
  (and optional registry tx hash) back, and shows `proof_verified` vs `active`.

- [x] Migration `20261129_agent_links`, additive only, `@db.Timestamptz(3)`:
      `AgentIdentityLink`, `AgentLinkChallenge`, live-link partial uniques.
- [x] `apps/api/src/modules/identity/services/agent/agent-link.ts` — pure EIP-712/commitment/log primitives.
- [x] `apps/api/src/modules/identity/services/agent/agent-link.service.ts` — challenge issue/consume with
      `consumedAt` compare-and-set, digest and typed data persisted verbatim,
      holder re-check at a recorded block, EOA + ERC-1271 verification, registry
      evidence at 15 confirmations.
- [x] `contracts/evm/src/PeridotAgentRegistry.sol` + `test/PeridotAgentRegistry.t.sol`:
      `link(bytes32 commitment)` gated by `balanceOf(msg.sender) > 0`, `revoke()`
      for `msg.sender` only, immutable official contract, no admin, no funds.
- [x] `agent.controller.ts`: `GET /v1/agent/links`, `POST /v1/agent/links/challenges`,
      `POST /v1/agent/links`, `POST /v1/agent/links/:id/registry`,
      `DELETE /v1/agent/links/:id` (user session + CSRF guard only).
- [x] `packages/types/src/agent.ts`, `packages/sdk-js/src/agent-client.ts`
      (`peridot.agent.*`).
- [x] Wallet: Agents tab (`pages/agents/Agents.tsx`, `/agents`) owns the Agent ID
      section + `feat/identity/hooks/useAgentLinks.ts`. Moved out of Connected
      accounts on 30 Nov so the feature has one visible home.
- [ ] Enable a network: register `agent_id` (official contract) and
      `agent_registry` (our deployment) rows in `chain_contracts`. Until then the
      API answers 503 and nothing links — fail closed, never guess an address.
- [ ] `contracts/evm/test/anvil-agent.t.mjs` end-to-end on chain 97 (needs the
      S0 holder proof, so it is blocked with S0).

Verified 29 Nov: `jest` 1341 passed (15 new in `agent-link.service.spec.ts`),
`forge test --match-contract PeridotAgentRegistry` 10 passed, wallet 127 + SDK 95
passed, `pnpm typecheck` clean, wallet architecture guard clean.

### S2 — OAuth (landed 29 Nov)

Deltas decided while implementing:

- **Audience is the resource URL, not a new `pid-mcp` audience.** RFC 8707 binds
  a token to `/mcp`; keeping that string out of `JWT_ACCESS_AUDIENCES` gives the
  separation in both directions with no new allowlist entry to forget.
- **Consent is two endpoints, not one.** `GET /oauth/consent/:id` renders the
  request (session-only), `POST /oauth/authorize/consent` consumes it. A single
  POST could not tell the screen what to show.
- **The consent page reuses `ConsentShell`, not `Approve.tsx`.** Approve is the
  dapp popup bridge (`postMessage` handshake); OAuth ends in a redirect, so
  sharing it would mean carrying a transport neither flow needs.
- **Refresh-token reuse revokes the whole grant**, not just the presented token.
  One rotated row is the only signal we get that a credential leaked.
- **One more migration** (`20261129_mcp_oauth`), same reasoning as S1.

- [x] `apps/api/src/modules/identity/{api,services,schemas}/oauth/`: `oauth.module.ts`, `oauth.controller.ts`
      (`GET /oauth/authorize`, `GET /oauth/consent/:id`,
      `POST /oauth/authorize/consent`, `POST /oauth/token`, both
      `.well-known/` documents), `oauth.service.ts`, `mcp-clients.ts`.
- [x] Predefined clients from `MCP_OAUTH_CLIENTS` (JSON, exact redirect match,
      https only except loopback), resource binding (`aud` = the `/mcp` URL),
      S256 required for every client, codes hashed and consumed atomically,
      refresh rotation with grant revocation on reuse.
- [x] Consent screen: `pages/auth/Consent.tsx` at `/consent` — client name,
      scopes in plain words, account selection, allow/deny. The URL carries only
      the request id, and an unauthenticated visitor keeps it across login.
- [x] Revoke wired into the Agents tab (`pages/agents/Agents.tsx`, moved from
      AppConnections on 30 Nov: grant + refresh family;
      `peridot.agent.connections/revokeConnection`).
- [x] Agents tab has one entry point, **Connect Agent**; Binance Agent ID is the
      only provider for now (the picker waits for a second one). MCP grants are
      listed there and revocable, but a connection is always started by the
      client app.
- [x] Distinct audience enforced by construction: MCP tokens never satisfy
      `JwtStrategy` (audience list), and a cookie/app token never satisfies the
      `/mcp` guard (audience = resource URL). The guard itself lands with S3.
- [ ] Register the real clients in `MCP_OAUTH_CLIENTS` and confirm the exact
      redirect URIs against each client's documentation (no DCR, so wrong URIs
      fail closed).

Verified 29 Nov: `jest` 1354 passed (13 new in `oauth.service.spec.ts`),
`pnpm typecheck` clean, wallet architecture guard clean.

### S3 — MCP resource (landed 30 Nov)

Deltas decided while implementing:

- **Hand-rolled JSON-RPC, no `@modelcontextprotocol/sdk`.** The surface is four
  methods with one JSON response per POST; the SDK's transport is an event
  emitter plus session state we must disable anyway. Shapes follow
  `apps/mcp/src/protocol.rs` (202 for notifications, batches rejected, JSON-RPC
  errors ride HTTP 200). No new dependency, so nothing to add to [architecture stack](../ARCHITECTURE.md#technology-stack).
- **Three tools now, the two payment tools land with S4.** A tool that cannot
  work yet is not listed: an MCP client must never see `prepare_payment` before
  the intent exists.
- **Per-PID bucket lives in the guard**, not in `ThrottlerModule`: every other
  tracker reads a cookie/app token, and reading one here would blur the
  audience separation the guard exists to enforce.
- **`GET`/`DELETE /mcp` are 405**, not an SSE stream and not a session delete —
  the server is stateless by design.
- **Tool failures are `isError` results**, not JSON-RPC errors: a missing scope,
  bad argument or rejected holder is something the model should read and
  correct, not a transport failure.

- [x] `apps/api/src/modules/identity/{api,services}/mcp/`: `mcp.module.ts` (registered in `AppModule`),
      `mcp.controller.ts` (POST/GET/DELETE `/mcp`), `mcp-auth.guard.ts`
      (signature, `aud` = resource URL, expiry, live grant + client binding on
      every call, `lastUsedAt` touched at most once a minute, per-PID 120/min).
- [x] Three tools with strict schemas (`mcp-tools.ts`), bounded results,
      read-only annotations, declared scope checked per call, unknown arguments
      rejected, `_meta`/`WWW-Authenticate: Bearer resource_metadata=…` on 401.
      No RPC, calldata, URL-fetch, SQL or free-form signing tool.
- [ ] Two payment tools (`peridot.prepare_payment`, `peridot.get_payment`) with
      S4; scopes `payments:read` already exist in `MCP_SCOPES`.
- [ ] Register the real clients in `MCP_OAUTH_CLIENTS` and walk a real ChatGPT
      connector through authorize → consent → `tools/list` (blocked on the
      connector existing, same as S0).

Verified 30 Nov: `jest` 1368 passed (14 new in `mcp.service.spec.ts` +
`mcp-auth.guard.spec.ts`), `pnpm typecheck` clean. The guard refuses a token
minted for any other audience and a revoked grant, so a live `/mcp` session dies
as soon as the owner revokes the connection.


### S4 — payment, approval, receipt (4 – 6 Dec)

- [ ] `agent-payment.service.ts`: validate an authorized chain-56
      `ChainAccount`, integer base units, live fee quote via `FeePolicyService`,
      canonical digest, 5-minute TTL, `(pid, clientId, idempotencyKey)` unique.
      Preparation can never sign or broadcast. Never `assertExecuteGateAllows`
      for EVM — it is a Solana-oriented gate; add decoded target/value/selector
      enforcement for this path instead.
- [ ] Expose one narrow internal entry on `EvmActivationService` for
      "execute this reviewed intent", reusing `buildExecutePayloadV4`/
      `buildExecuteDataV4`, relayer idempotency and the breaker. Do not duplicate
      signing code. Unactivated account: two signatures, two fees, explicit
      `activation_confirmed_payment_failed`.
- [ ] `agent-receipt.service.ts`: fetch tx + receipt independently through the
      configured RPC; verify chain, source, target, value, calldata, success,
      logs and 15 confirmations; persist block/hash/fees. A client hash is a hint.
      Unknown outcome → reconcile, never re-transfer.
- [ ] Wallet: `pages/auth/AgentApprove.tsx`, path `/approve/agent/<intentId>` in
      `shared/app/routes.ts`, cold-load handling in
      `shared/hooks/useSessionBootstrap.ts` (today a detail cold load collapses to
      its list). Verify PID, grant and account before the passkey ceremony; the
      URL carries only an opaque id.

### S5 — adversarial pass (7 Dec)

Kept AC rows: 01–08, 11–17, 19, 21, and 20 reduced to one scripted client.
Dropped: 09/10 (conditional sources and resolution), 22 (ERC-20). Each kept row
gets a test file, not a manual checkbox.

### S6 — release (7 – 8 Dec)

- [ ] Deploy the registry to BSC mainnet, verify the source on BscScan, register
      the address through the dashboard chain-contract screen (and extend its
      type validation if the new contract type needs it).
- [ ] Permission statement in the repo and in the approval UI: immutable, no
      admin, no fund custody, does not touch PeridotAccount authority.
- [ ] OpenAPI, `packages/types`, `packages/sdk-js/src/agent-client.ts`, one
      `apps/docs` page — only what shipped.
- [ ] **Distribution (the real eligibility risk, not code):** 30 distinct Agent
      ID holder addresses must interact. One link = one interaction. Ship a
      single shareable demo link, count distinct `holderAddress` rows, and start
      outreach on 2 Dec — not 8 Dec.

## 3. Not built (say so in the demo)

Name resolution, Agentic-Wallet-source execution, ERC-20, payment router,
cancel/link tools over MCP, DCR/CIMD, scheduled or recurring payments, account
hub, public directory, trading/swap, fiat payouts.

## 4. Verification

```sh
pnpm --filter @peridotvault/pid-api exec jest      # 318 existing + oauth/agent
pnpm typecheck
forge test --root contracts/evm
node contracts/evm/test/anvil-agent.t.mjs
node apps/api/tests/scripts/mcp-oauth-e2e.mjs               # scripted client, no ChatGPT
pnpm --filter @peridotvault/pid-wallet test        # routes, execute-gate
```

`apps/mcp` is untouched; run its Rust tests only if it is touched.

## 5. Risks

| Risk | Handling |
|---|---|
| Agentic Wallet cannot sign our EIP-712 domain | S0 kills or re-scopes the claim on day 1, not day 8 |
| ChatGPT connector callback unknown until the connector exists | Create the connector on 1 Dec, not at integration time |
| 30 holder interactions missed | Outreach starts 2 Dec; each link is one interaction; demo link public |
| Mainnet registry deploy inside the freeze | Deploy 7 Dec on chain 97 first, same bytecode, then 56 |
| Router-less wallet approval deep link | Cold-load branch is an explicit S4 task with a test |
| Receipt false positives | Independent fetch, exact call match, 15 confirmations, reorg-aware |

## 6. Binance developer setup

Installed locally on 2026-12-01. These tools are for the developer's AI client;
they do not connect PeridotID application users or authorize access to funds.

### Two distinct products

| Integration | Installed location | Purpose |
|---|---|---|
| Binance exchange MCP | `.codex/config.toml`, server `binance-exchange` | Official remote MCP for exchange data and an Agentic exchange sub-account. No external withdrawal scope. |
| Binance Web3 Agentic Wallet | `.agents/skills/binance-agentic-wallet/` | Official skill and references for the on-chain wallet associated with Agent ID. Uses `baw`, not the exchange MCP. |

The official `@binance/agentic-wallet@1.12.0` CLI was installed on the developer
machine using npm's global installation, matching the skill's required CLI version.
Other developers install it themselves; this is not an API runtime dependency.
The downloaded skill declares version 1.15.0. No wallet login was initiated.

### Enable in the developer client

Open this repository as a trusted Codex project and start a new session/reload
the MCP configuration. Project MCP configuration is read from `.codex/config.toml`;
the repository skill becomes available in a subsequent turn/session that loads it.
This setup does not apply automatically to an unrelated workspace directory.

For exchange access, use the client's MCP authentication action for
`binance-exchange`, or run `codex mcp login binance-exchange` from this repository.
Choose the access you actually need in Binance's consent UI. Authentication and
authenticated tool calls have not been tested by this installation.

For Agent ID/on-chain work, use the installed Agentic Wallet skill in a trusted
client. Follow its authentication reference: the client starts `baw auth signin`,
opens the exact official Binance URL, waits for user approval and completes
`baw auth verify`. Do not run that user-login flow in the PeridotID backend.
Keep tokens, wallet sessions and pairing material outside the repository.

### Fund ownership

Agent ID is a name/NFT associated with a wallet, not the container holding its
BNB or tokens. The Agentic Wallet has its own address and isolated balance.
Linking the name to a PID grants no spending authority. PeridotID can read public
on-chain balances and prepare a payment; an authorized user-side wallet client
must perform signing under the wallet's limits. Ordinary transfers require the
recipient in the Binance address book. Verify settlement after broadcast.

PeridotID's smart account and the Binance Agentic Wallet remain separate. This
installation adds neither a web connect callback nor a production payment path.

### Official references

- [Exchange MCP](https://developers.binance.com/en/docs/agent-native/mcp-server/agentic)
- [Agentic Wallet introduction](https://web3.binance.com/en/dev-docs/products/agentic-wallet/introduction)
- [Wallet security](https://web3.binance.com/en/dev-docs/products/agentic-wallet/security)
- [Official skill](https://github.com/binance/binance-skills-hub/tree/main/skills/binance-web3/binance-agentic-wallet)
- [Authentication](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/authentication.md)
- [Codex MCP configuration](https://developers.openai.com/codex/mcp)
