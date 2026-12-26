# Agent Payments — orchestration roadmap

Companion to [AGENT_PAYMENTS.md](AGENT_PAYMENTS.md). Product/technical contract lives in the PRD; this file records who executes what, in which worktree, and in what order.

Orchestrator: Claude Code terminal `t7` (`HERDR` core session, repo checkout `peridot-id/`).
Agents run in dedicated git worktrees under `../peridot-id-wt/` (sibling of the checkout) so parallel work never shares a working tree. Only the orchestrator merges into `dev` (branch flow: branch → dev → test → main).

## Phases

| Phase | PRD §9 | Wave | Executor | Worktree / branch | State |
|---|---|---|---|---|---|
| 0 — Evidence and feasibility | Docs evidence from public sources | 1 | Codex (`provider-research`) | merged in `dev` (`fa34b42`) → [AGENT_PAYMENTS_PROVIDER_VALIDATION.md](AGENT_PAYMENTS_PROVIDER_VALIDATION.md) | done — all 6 gates still open |
| 0 — Live gates | Provider credentials, funded BNB route, signing/privacy compatibility | — | Owner (human) — needs secrets/funds | — | **blocked on owner** |
| 1 — Contracts and persistence | Shared coordinator seam, provider contract, Prisma intent/attempt/event, idempotency + lifecycle, `payments:request` scope consent, source grants, MCP tools, user REST endpoints, tests | 1 | Claude Code (`payments-api`, `t33`) | merged in `dev` (`b62b810`, `4c2ecd6`) | done — mock provider only; see follow-ups |
| 2 — User approval and signing (wallet) | Payment inbox, review screen, deep link + login resume, approve/reject, signing/submission wiring against frozen contract types | 2 | Claude Code (`payments-wallet`, `t35`) | merged in `dev` (`15d5bf3`) | done for Solana SOL smart account + linked external wallets; EVM smart-account/SPL funding gap open |
| 2b — Contract fix | `clientId` (requester) on `AgentPaymentSummary` + wallet inbox row | 3 | Codex (`summary-client`, `t37`) | merged in `dev` (`9349c49`) | done — verified Jest 16/16, wallet 323/323, validators, typecheck |
| 2c — Smart-account funding capability | EVM V4 deposit transfer (native/ERC-20) + SPL token deposit→ATA through existing passkey/fee-review/relayer path | 3 | Claude Code (`payments-funding`, `t39`) | merged in `dev` (`98a3f0c3`) | done — API 190 targeted/1459 full, wallet 325, sdk 116, solana 8, validators, typecheck |
| 2 — Verification | Independent review of Phase 1+2 diff against PRD §6/§8/§10 | 4 | Codex (`payments-review`, `t3f`) | worktree removed | done — 0 critical / 3 high / 5 medium / 1 low |
| 5 — Review fixes (hardening) | Fix H1–H3, M1–M5, L1 + regression tests | 5 | Claude Code (`payments-hardening`, `t3h`) | merged in `dev` (`dbd0b21f`) | done — API 255 targeted, wallet/sdk/solana pass, validators pass |
| 6 — Fix verification | Independent re-review of all 9 findings + new regressions | 6 | Codex (`payments-rereview`, `t3k`) | worktree removed | done — 5 fixed (H1,M2,M4,M5,L1), 4 partial (H2,H3,M1,M3), new N1 (API DI bootstrap) |
| 7 — Second hardening round | Fix N1 + residuals: H2 recovery/lost hash/claim-before-sign/abandon, H3 pre-signer live check, M1 token-account decode, M3 external deadline margin | 7 | Claude Code (`payments-hardening-2`, `t3n`) | merged in `dev` (`5e76eccc`) | done — API 19 targeted suites/264 tests, wallet 335, sdk 120, solana 19, validators pass |
| 8 — Second fix verification | Independent re-review of N1 + residuals + new regressions | 8 | Codex (`payments-rereview-2`, `t3q`) | worktree removed | done — N1/M1/H3/M3 fixed; H2 partial → N2(high), N3(med), N4(med), N5(low) |
| 9 — Third hardening round | Fix N2 (claim↔operation binding), N3 (abandon vs admitted send), N4 (wallet attachment never discards hash), N5 (recovery refs persisted + fake parity) | 9 | Claude Code (`payments-hardening-3`, `t3s`) | merged in `dev` (`bf7da1f6`) | done — API 20 targeted suites/283 tests, wallet 345, sdk 120, solana 19, validators pass |
| 10 — Third fix verification | Independent re-review of N2–N5 + regressions | 10 | Codex (`payments-rereview-3`, `t3v`) | worktree removed | done — N3/N4/N5 fixed; N2 partial → N6/N7/N8 (med) + Solana stale-nonce replay note |
| 11 — Fourth hardening round | Fix N6 (EVM fee-mutable identity), N7 (Solana first-action restart binding), N8 (exclusive broadcast owner), stale-nonce replay ordering | 11 | Claude Code (`payments-hardening-4`, `t3x`) | merged in `dev` (`d14217d3`) | done — API 24 targeted suites/343 tests, wallet 345, sdk 120, solana 19, validators pass; new migration `20261221000000_relayer_send_leases` unverified on Postgres |
| 12 — Fourth fix verification | Independent re-review of N6–N8 + stale-nonce + regressions | 12 | Codex (`payments-rereview-4`, `t3z`) | worktree removed | done — N6/N7/stale-nonce recorded-signature fixed; N8 partial → N8-A, N8-B, N9 (med) |
| 13 — Fifth hardening round | Fix N8-A (lease lifetime + fenced writes + evidence-based takeover + persisted prepared tx), N8-B (decide from current slot after ownership), N9 (no unrelated history attach; exact identity only) | 13 | Claude Code (`payments-hardening-5`, `t41`) | merged in `dev` (`2c5c3106`) | done — API 24 targeted suites/352 tests, wallet 345, sdk 120, solana 19, validators pass; new migration `20261222000000_relayer_prepared_tx` unverified on Postgres |
| 14 — Fifth fix verification | Independent re-review of N8-A/N8-B/N9 + migrations + regressions | 14 | Codex (`payments-rereview-5`, `t43`) | worktree removed | done — N8-B/N9 fixed; N8-A partial → N10 (fallback activation), N11 (legacy slots) |
| 15 — Sixth hardening round | Fix N10 (Solana fallback activation fenced/persisted leg), N11 (legacy ambiguous slots parked, protocol stamp), ChainRpc raw-send hook fail-closed | 15 | Claude Code (`payments-hardening-6`, `t45`) | merged in `dev` (`1743cd9c`) | done — API 24 targeted suites/368 tests, wallet 345, sdk 120, solana 22, validators pass |
| 16 — Sixth fix verification | Independent re-review of N10/N11/ChainRpc hook + migrations + regressions | 16 | Codex (`payments-rereview-6`, `t47`) | worktree removed | done — N10/N11/ChainRpc fixed, regressions intact, **no remaining in-scope real-funding safety blocker found**; no new findings |
| 3 — Provider execution | Validated NEAR adapter, deposit submission, corroborated delivery/refunds, reconciliation | — | Claude Code (`near-provider`) | `feat/near-intents-provider` (based on `dev` `512f6461`) | **adapter implemented + unit-tested against mocked 1Click HTTP; live gates still blocked on owner** |
| 4 — Hackathon demo and hardening | Real BNB route demo, negative cases, privacy evidence, runbook | — | TBD | — | **blocked on Phase 3** |

## Phase 3 provider adapter result (`feat/near-intents-provider`)

- `NearIntentsPaymentProvider` in `apps/api/src/integrations/payments/near-intents-provider.ts` (plus `near-intents-config.ts`, `near-intents-client.ts`) implements the `PaymentProvider` contract for the 1Click `ORIGIN_CHAIN` flow: `POST /v0/quote` (`dry:false`, `swapType` from amount mode, explicit `confidentiality`, `refundType`/`recipientType` origin/destination chain), `GET /v0/status?depositAddress=…`, optional `POST /v0/deposit/submit` in `notifyDeposit`. HTTPS base/fetch is operator-configured; bounded timeouts, retries (429/5xx/network only), `redirect: "error"`, bounded response body, no credential/body logging.
- Fail-closed config: `PID_PAYMENT_PROVIDER=mock` default; `near_intents` requires `NEAR_INTENTS_API_KEY` (or legacy `NEAR_INTENTS_JWT`) and fails at boot when misconfigured. Explicit allowlists/bounds via `NEAR_INTENTS_ASSET_MAP` (defaults to the researched BSC BNB/USDC/USDT 18-dec + Base USDC 6-dec ids), `NEAR_INTENTS_CHAINS`, `NEAR_INTENTS_ASSETS`, `NEAR_INTENTS_PRIVACY_MODES` (default `basic`), `NEAR_INTENTS_MIN_AMOUNT`/`MAX_AMOUNT`, `NEAR_INTENTS_QUOTE_TTL_MS` (cap 15m), `NEAR_INTENTS_SLIPPAGE_BPS`, timeouts/retries/response-size caps. `capabilities().simulated=false` (live-capable); agent payments and preflight are always enabled, with no feature env flag.
- Status mapping is corroborated only against the persisted deposit address + correlation refs: `PENDING_DEPOSIT`→pending, `KNOWN_DEPOSIT_TX`→funded, `INCOMPLETE_DEPOSIT`→partial, `PROCESSING`→settling, `SUCCESS`→completed with explicit `swapDetails.amountOut`, `REFUNDED`→refunded with explicit positive `refundedAmount` (missing stays null → coordinator reconciliation), `FAILED`→failed (never normalized to refunded), unknown states → unverified unknown. `chainTxHash` is origin-chain only; destination hashes stay in bounded `txRefs`; missing amounts are never synthesized. Quotes requiring a deposit memo are rejected (contract has no memo field).
- All adapter/selection/coordinator-shape tests use a mocked `fetch` transport: quote request/response mapping, exact_out minimum guarantee, allowlist/bounds/privacy/address rejections, timeout/retry/malformed/oversized handling, prepareFunding binding, every status mapping + corroboration/mismatch + source-vs-destination hash, notifyDeposit, secret non-leakage, boot selection fail-closed. **No live 1Click call was made and no funds moved.**
- Still blocked on owner (Phase 0 live gates; not claimed as passed): partner credentials/confidential entitlement in Infisical, exact route/limits confirmation, one minimum-value owner-passkey deposit from the deployed PID account with observed delivery, one controlled failure/refund deposit, privacy/hackathon wording acceptance, retention/selective-disclosure answers. Until then keep `PID_PAYMENT_PROVIDER=mock` (default).

## Orchestrator decisions

1. **Isolation:** one agent = one worktree = one branch. One owner per file surface per wave. Orchestrator merges.
2. **Phase 1 is one backend owner.** `apps/api` (money module, Prisma, shared seam, integrations/payments, identity scope/MCP changes, `packages/types` payment types) has a single writer to avoid cross-agent merge conflicts in the Prisma schema, composition root and shared contract.
3. **Contract-first checkpoint.** The Phase 1 agent commits `packages/types` payment types + Prisma schema + route shapes first and reports the commit to the orchestrator; Wave 2 (wallet) branches from that checkpoint so UI work never codes against guessed DTOs.
4. **Scopes.** `payments:request` is a new explicit scope. Omitted `scope` in the OAuth authorize request must NOT silently include payment scopes (today's parser defaults to all). `payments:read` stays read-only.
5. **No live provider in Phase 1.** Ship the provider contract + a local/mock adapter; NEAR adapter only after Phase 0 live gates pass. No secrets in intents; no signing authority for agents.
6. **Phase 0 live gates are owner decisions**, not delegated: NEAR credentials/access, funded BNB route, privacy mode on the real route. The research agent only compiles public evidence and a gate-by-gate checklist; it does not claim compatibility without evidence.
7. **Fallback rule:** Hinkal is evaluated only if NEAR is proven incompatible, and only via SDK/API path (never its custodial MCP).
8. **No new dependencies** for Phase 1 unless stdlib/repo already cannot do it; follow `AGENTS.md` architecture rules (module boundaries, `apps/api/tests/`, backend/frontend validators, `pnpm typecheck`).

## Phase 2 wallet result (merged in `dev`, rebased `15d5bf3`)

- API client + structured error mapping; `/agent/payments` inbox and `/agent/payments/:id` review deep link with all-login resume (same-tab validated, network-mode scoped); review shows exact terms, real decimals, deposit address separated from payee, privacy limits; reject/approve with `expectedVersion` + `expectedDigest`; bound signing-plan validation; **Solana smart-account native SOL** funding via inline passkey + `withdraw(onQuote)` fee review; linked external EVM/Solana wallet signing with exact account/chain checks; submission attach, tracking, receipt only for completed/refunded; `reconciliation_required` state.
- Verified by orchestrator: wallet tests 323/323, frontend architecture validator pass, forbidden hosted-login strings absent.
- Open gaps (Phase 2c follow-up): (1) PeridotID **EVM smart-account** funding transfer to quote deposit address is not expressible in the wallet SDK/relayer today; (2) **SPL token** funding on the Solana smart account lacks `depositAddress → ATA` handling in withdraw; unsupported sources currently show an explicit capability message and stay rejectable. (3) Summary rows lacked `clientId` — fixed in 2b.

## MCP security audit (2026-12-20, independent Codex audit of `1743cd9c`)

Report `/tmp/mcp-security-audit.md`. Verdict: **NOT SAFE for unrestricted production exposure** — 0 critical, 0 high, 3 medium, 4 low. No MCP tool path approves, signs, executes, delegates spending or bypasses owner signing; no arbitrary-PID takeover / cross-owner disclosure / unsigned funding path found. Source-grounded (auditor sandbox prevented runtime tests).
- **M1 (med):** deleted identities keep renewable MCP access to identity/preference tools (guard/refresh/code exchange don't check active identity; identity delete doesn't revoke MCP grants/codes/refresh; mainnet payment tools do check active identity).
- **M2 (med):** testnet MCP/payments trust local shadow identity status (shadow rows default active, not synced); testnet `/mcp`, `/oauth/*`, `/v1/agent/oauth/*` are served locally without mainnet authoritative status.
- **M3 (med):** removing a client from `MCP_OAUTH_CLIENTS` / `[]` doesn't disable existing access tokens or refresh families; guard/rotation don't check client registration.
- **L1 (low):** consent view not bound to the PID that loaded it (identity-confusion race across tabs; bounded, no IDOR).
- **L2 (low, release-blocking interop):** no urlencoded parser installed for `/oauth/token`; standard form-encoded token/refresh requests fail (`unsupported_grant_type`).
- **L3 (low):** Google login loses pending `/consent?request=` deep link (ordinary login methods preserve it).
- **L4 (low):** consent/payment links omit stack env; wrong saved wallet mode → deterministic not-found.
- Also noted: `apps/docs/insight.mdx` stale (payment tools/scopes missing, TTL env mentions wrong), `MCP_RESOURCE_URL` boot validation hardening, process-local throttles, provider txRefs unbounded before future live adapter.
- Recommended next: fix M1/M3 + L1–L4, and either block testnet MCP/OAuth or add authoritative mainnet status contract (M2); keep payment flags off; then independent re-review.

### Fix wave 17–20 result (final, `107f273f`)

Independent re-review 2 (`/tmp/mcp-audit-rereview2.md`): **N1 and O1 fixed; all regressions intact; docs fixed with scope qualifications; no new confirmed security findings.** Verdict: controlled **mainnet-only pilot** is security-reasonable on source review. Testnet MCP/OAuth/agent-payment routes are disabled by design (404) until an authoritative mainnet status contract exists. Remaining manual/runtime items: all-login Google + fresh-claim/setup browser/mounted acceptance, real Postgres concurrency verification (migrations are applied — see deployment status below), provider live gates (simulated mock execution requires explicit `PID_AGENT_PAYMENTS_MOCK_EXECUTION=true`, default off), edge/distributed throttling + resource-URL config validation.

| Wave | Work | Executor | Worktree / branch | State |
|---|---|---|---|---|
| 17 — MCP audit fixes | M1 active identity at MCP auth/exchange/refresh + delete revokes grants/codes/refresh; M2 disable MCP/OAuth/agent-payment routes on testnet (single-stack MVP); M3 live enabled-client check on bearer + refresh; L1 bind consent view to viewing PID; L2 bounded urlencoded parser for `/oauth/token` + HTTP test; L3 Google login resume for `/consent?request=`; L4 `env` param in consent/payment links; docs/insight + consent copy corrections | Claude Code (`mcp-hardening`, `t4c`) | merged in `dev` (`80eebec6`, rebased on top of newer dev commits) | done — API 14 MCP/OAuth suites/135 tests, wallet 352, sdk 120, solana 22, validators pass; migration `20261223000000_mcp_oauth_consent_binding` applied (see deployment status) |
| 18 — MCP audit fix verification | Independent re-review of M1–M3 + L1–L4 + regressions | Codex (`mcp-rereview`, `t4g`) | worktree removed | done — M2/M3/L1/L2/L4 fixed; M1 partial (O1 concurrent issuance), L3 partial (N1 Google resume URL overwritten) |
| 19 — MCP residual fixes | N1 (consent resume URL ownership/address-bar race + regression test), O1 (serialize identity cleanup with code exchange/refresh/consent issuance via identity row FOR UPDATE/transaction), docs claims | Claude Code (`mcp-hardening-2`, `t4j`) | merged in `dev` (`107f273f`) | done — API OAuth/MCP/identity suites 82 tests, wallet 356, validators pass |
| 20 — MCP residual verification | Independent re-review of N1/O1 + regressions | Codex (`mcp-rereview-2`, `t4m`) | worktree removed | done — N1/O1 fixed, regressions intact, no new confirmed security findings; controlled mainnet-only pilot security-reasonable on source review |

## Final verification status (2026-12-20, after `1743cd9c`)

Independent Codex re-review 6 (`/tmp/agent-payments-rereview6.md`): **N10, N11, ChainRpc hook fixed; all prior regression checks intact; no remaining in-scope real-funding safety blocker found; no new findings.** Source unchanged by reviewer.
- Qualification: migrations are additive and aligned with Prisma schema; they were verified on a scratch DB before merge and are now applied everywhere (local 103/103, deployed stacks — see deployment status). `20261222000000_relayer_prepared_tx` was updated in place before being applied; if an older pre-application snapshot exists outside local/deployed DBs, re-run `prisma migrate deploy` from the current branch rather than reusing that snapshot. Legacy ambiguous relayer rows (NULL protocol) park and need operator exact-identity/conclusive evidence handling.
- Remaining out-of-scope/known limits: Phase 0 live provider gates (NEAR entitlement, funded validation, refund, privacy), mock-only provider (simulated mock execution requires explicit `PID_AGENT_PAYMENTS_MOCK_EXECUTION=true`, default off; no enable/disable feature flag), no provider webhook route, pre-existing generic `execute/execute-batch` paths not lease-rewritten, documented external EOA no-on-chain-deadline boundary, heartbeat relies on Node timers.
- OAuth consent account selection now covers both EVM (`eip155`) and Solana accounts as payment sources.
- Dev DB migration status: applied — local `prisma migrate status` reports 103 migrations, schema up to date; deployed API containers run `prisma migrate deploy` at boot.

## Fifth re-review result (2026-12-20, after `2c5c3106`)

Report `/tmp/agent-payments-rereview5.md`. N8-B, N9 fixed; N8-A fixed for ordinary EVM/Solana spend/execute slots (heartbeat, owner-token fencing, prepared tx identity, exact-identity recovery). Remaining:
- **N10 (med):** Solana first-action fallback activation broadcast is not fenced/persisted (escapes lease/prepared identity; old owner can activate after takeover).
- **N11 (med):** pre-upgrade signature-null relayer slots look "fresh" after migration → lease expiry allows a new signed envelope while old tx may still land. Needs protocol/version stamp + conservative park of legacy rows.
- Compatibility caveat: `ChainRpc.sendRawTransaction` optional fallback skips `beforeSend` hook — fail closed when hook supplied.

## Fourth re-review result (2026-12-20, after `d14217d3`)

Report `/tmp/agent-payments-rereview4.md`. N6 (EVM stable identity), N7 (Solana restart), stale-nonce recorded-signature ordering fixed; prior safeguards intact. N8 partial:
- **N8-A (med):** 60s lease expires while a send is still live → duplicate broadcast; completion/outcome writes not fenced by owner token; old owner can overwrite successor state. Takeover must be evidence-based, prefer identical persisted raw tx, never create a new signed envelope just because lease expired.
- **N8-B (med):** slot creation and lease acquisition separate → caller paused after `claimSlot` resumes with stale `proceed`, acquires free lease, ignores current recorded signature/status and broadcasts again. Must decide from current slot after ownership acquisition.
- **N9 (med):** stale-nonce recovery fallback uses newest successful account history without correlating to the bound operation → can attach an unrelated incoming/other tx as funding signature. Must correlate by exact identity or keep unknown/reconciliation.

## Third re-review result (2026-12-20, after `bf7da1f6`)

Report `/tmp/agent-payments-rereview3.md`. N3 (admission/abandon), N4 (memory-first attachment), N5 (recovery refs persistence) fixed; prior named fixes intact; original high N2 fresh-operation second debit closed. N2 still partial:
- **N6 (med):** EVM bound operation hash includes mutable unsigned relay fee data → identical retry after gas-price change fails `claim_bound` and cannot recover.
- **N7 (med):** Solana first-action restart (after activation, before spend) reroutes to active branch with a different binding → strands the authorized spend.
- **N8 (med):** concurrent identical admissions can both broadcast while chain nonce is still zero (unchanged nonce does not prove not-in-flight) → exclusive send owner/lease per claim operation.
- Solana stale-nonce check happens before identical-operation replay lookup → recorded signature cannot be replayed/attached after landing.

## Second re-review result (2026-12-20, after `5e76eccc`)

Report `/tmp/agent-payments-rereview2.md`. N1 (DI bootstrap), M1 (SPL token decode), H3 (pre-signer live check) and M3 (deadline boundary) verified fixed. H2 partial → new findings:
- **N2 (high):** existing claim reusable for a different signed operation (fresh nonce/deadline) after lost attachment on EVM/Solana → atomically bind claim to one operation identity before broadcast; identical replay only.
- **N3 (med):** `/abandon` can terminalize an in-flight signed send → explicit send/operation admission boundary; abandon only before admission; post-admission rejection = incident, stays reconciling.
- **N4 (med):** wallet durable attachment can discard returned hash when storage fails or status-only cleanup → in-memory POST + visible recovery reference + clear only after server confirms exact hash.
- **N5 (low):** recovery refs not persisted on intent by real repository (test fake wrote them) → persist on intent+attempt, align fake, add repository mapping test.

## Re-review result (2026-12-20, after `dbd0b21f`)

Independent Codex re-review report in `/tmp/agent-payments-rereview.md` (source-grounded; its runtime sandbox was blocked, so no test runs by reviewer).
- **Fixed:** H1 (defaults off + simulation gate), M2 (exact minimum delivery / explicit refund amounts), M4 (expiry sweep + atomic quota), M5 (NUMERIC(78,0) + exact Decimal mapping), L1 (live scope before replay).
- **Partial → hardening-2:** H2 (lost-hash claimed attempt cannot reconcile from provider evidence; markBroadcast failure version mismatch in wallet fallback; smart-account signs before claim), H3 (injected wallet no live policy check after connection/chain-switch waits before new signature; Solana quote/sign unbound), M1 (resolver doesn't decode initialized/frozen/mint/program; accepts Token-2022), M3 (injected EOA/Solana have no payment deadline enforcement).
- **New N1 (medium, boot-blocking):** `PAYMENT_PROVIDER` no longer resolvable for `AgentPaymentsService` (module export regression) — API cannot start.

## Independent review result (2026-12-20, before hardening)

Reviewer Codex against `fa34b42..98a3f0c3`: 0 critical, 3 high, 5 medium, 1 low. Full report stored in `/tmp/agent-payments-review.md` (review worktree removed).
- **H1** mock provider default-on can authorize real transfers to synthetic BNB addresses → default feature OFF; simulated providers refused by all signing/broadcast paths; mock execution only behind explicit `PID_AGENT_PAYMENTS_MOCK_EXECUTION=true`.
- **H2** dispatch claim happens after broadcast (lost response allows second debit) → persist attempt + atomic dispatch claim before any broadcast across EVM/Solana/injected-wallet; new `POST /v1/agent/payments/:id/dispatch` for external-wallet pre-claim; unresolved claim blocks fresh funding.
- **H3** actual funding bypasses live grant revocation/narrowing + kill switch → shared money-domain pre-dispatch check inside the claim and before broadcast; Solana withdraw carries intent binding.
- **M1** linked Phantom SPL bypasses verified deposit resolution → reuse fail-closed resolver, direct transfer to verified token account, no ATA creation/guessing.
- **M2** underpayment accepted as completed / missing refund amount invented → require delivered ≥ destinationMinAmount; refunded needs explicit corroborated amount.
- **M3** chain authorization outlives reviewed deadline → clamp signing deadline to min(chain time + lifetime, plan deadline − margin); server-side enforcement.
- **M4** pending limit ignores expiry and is racy → expired pending rows stop counting; atomic quota reservation.
- **M5** BIGINT overflows normal 18-decimal token amounts → NUMERIC(78,0) (migration not deployed to shared DB yet; update in place, verify on scratch DB).
- **L1** idempotency replay skips live request-scope check → enforce live grant + `payments:request` before replay.

## Phase 1 result (merged in `dev`, rebased hashes `b62b810` + `4c2ecd6`)

- Shared seam `apps/api/src/shared/agent-payments.ts`, wired via `AgentPaymentsBridgeModule` in `app.module.ts`; money domain `apps/api/src/modules/money/{api,schemas,services,repositories}/agent-payments`; provider contract + `MockPaymentProvider` in `apps/api/src/integrations/payments` (no live provider).
- MCP: `payments:request` added; `parseScope` omitted/empty = non-payment defaults (`wallet:read`, `rebalance:write`, `risk:write`); 4 tools through the seam; live grant + source checks; non-disclosing not-found.
- REST `/v1/agent/payments/*` first-party session only (`FirstPartySessionGuard` rejects app/SSO/MCP bearers); approve/reject/submission CSRF; receipt only for corroborated completed/refunded.
- No feature-toggle env flag: agent payments and preflight are always enabled; revoke the grant or remove the OAuth client to stop flow. Simulated mock execution requires an explicit `PID_AGENT_PAYMENTS_MOCK_EXECUTION=true` (default off; the wallet refuses simulated plans).
- Verified by orchestrator: backend architecture validator pass; agent-payment + MCP + scope specs 27/27 pass (agent reported full API 1445 pass, typecheck pass).
- Follow-ups: migrations applied (see deployment status); OAuth consent account selection now covers EVM (`eip155`) and Solana accounts (Phase 1 note: was EVM-only); no provider webhook route yet (reconciliation on submission/reads; `notifyDeposit` hook present); provider is mock-only until Phase 3, and simulated mock execution requires explicit `PID_AGENT_PAYMENTS_MOCK_EXECUTION=true` (default off).

## Phase 0 public evidence — result (2026-12-20)

See [AGENT_PAYMENTS_PROVIDER_VALIDATION.md](AGENT_PAYMENTS_PROVIDER_VALIDATION.md). No gate passed; nothing was called or funded live.
- NEAR 1Click `ORIGIN_CHAIN` confidential deposits (`basic`/`advanced`) avoid provider signed-intent signing — first candidate.
- BSC tokens discovered live: BNB, USDC (18 dec), USDT (18 dec); Base USDC (6 dec). Discovery is not a quote/route guarantee.
- Public entry/exit transfers remain linkable; a private shard is not payer/payee unlinkability. Confidential access may require whitelisting/KYB.
- Hinkal: normal session mode authorizes writes without fresh signature (incompatible); custodial MCP disqualified. Fallback only if NEAR is proven incompatible via explicit modes/SDK.
- Hackathon brief: 2026-12-15 → 2027-01-15, Confidential Payments nomination in NEAR Confidential Intents track; eligibility/network/privacy acceptance still to confirm with organizers.

## Gates that need the owner before Phase 3

- NEAR partner credentials/confidential entitlement (put in Infisical, never in docs/chat) + confirm exact BNB route/environment/token, modes supported, fees/limits.
- Authorize a bounded live validation: one minimum-value owner-passkey deposit from the actual deployed PID smart account, observed payee delivery.
- Authorize one controlled failure/refund deposit; confirm privacy wording/linkable entry-exit accepted by hackathon, and retention/selective-disclosure answers.
- Confirm MCP client/redirects, chosen API stack, test accounts for all login methods before E2E boundary tests (Phase 1/2 can run locally with mocks).

## Contract checkpoint (Wave 2 base)

Commit `2ba4ba0` (`feat(agent-payments): contract types and schema` on `feat/agent-payments-api`):
- `packages/types/src/agent-payments.ts` — `AgentPaymentStatus`, `AgentPaymentView`/`DetailView`/`Summary`/`Page`/`Receipt`, `AgentPaymentQuoteView`, `AgentPaymentFundingPlan`, `AgentPaymentSigningPlan`, approve/reject/submission request+response shapes, MCP tool args.
- Prisma `AgentPaymentIntent` / `AgentPaymentAttempt` / `AgentPaymentEvent` + enum, additive migration `20261220000000_agent_payments` (TIMESTAMPTZ, BigInt base units, unique idempotency `(pid, clientId, grantId, environment, idempotencyKey)`, unique dispatch claim, append-only trigger).
- REST routes: `GET /v1/agent/payments`, `GET /:id`, `POST /:id/approve` `{expectedVersion, expectedDigest}`, `POST /:id/reject` `{expectedVersion}`, `POST /:id/submission` `{expectedVersion, signedOperationRef, chainTxHash}`, `GET /:id/receipt`. `approvalUrl = <WALLET_URL>/agent/payments/<id>`.
- Wallet agent may not edit the contract types; contract gaps are reported to `t7`.

## Deployment status (2026-12-24 / 2026-12-26)

- **Migrations:** all migrations (including `20261223000000_mcp_oauth_consent_binding`, agent-payments, and relayer) are applied. Local `prisma migrate status`: 103/103 up to date. Deployed API containers run `prisma migrate deploy && node dist/main.js` at boot.
- **Deployed API:** SHA `2ecbc4f5` on main and test (deployed 2026-12-24); `origin/main` = `origin/test` = `origin/dev` = `2ecbc4f5`. `GET https://api.peridot.id/v1/health` and `GET https://testnet-api.peridot.id/v1/health` both return `ok` with `sha: 2ecbc4f5`.
- **MCP surface:** mainnet authenticated wallet MCP is live at `https://api.peridot.id/mcp` (OAuth 2.1 + PKCE; built-in `chatgpt`/`claude` clients; resource URL `<API_URL>/mcp`). Testnet answers 404 for `/mcp`, `/oauth/*`, `/.well-known/oauth-*`, `/v1/agent/*`.
- **Docs MCP canister:** live at `https://mcp.peridot.id` (ICP canister `apps/mcp`, 4 docs tools — not the authenticated wallet MCP).
- **2026-12-26:** MCP docs canister cycles topped up (+10T); record in `apps/mcp/docs/topup-runbook.md`.

## Doing the merge

Each executor commits on its branch and reports to `t7` via `hc send t7 "..."`. Orchestrator reviews the diff, runs the relevant checks, and merges into `dev` locally.
