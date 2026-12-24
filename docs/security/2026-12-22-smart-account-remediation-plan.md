# Smart-account audit remediation plan — 2026-12-22

Status: implemented on `feat/contract` (2026-12-24) — WP1–WP7 landed in the SVM and EVM fixes, plus EVM V1/7579 execution paths hard-closed and permission executions moved to `DOMAIN_PERM_V3` binding `feeRecipient`. Testnet only; mainnet not deployed. Second-pass audit (2026-12-24) additionally fixed: SVM canonical `TOKEN_2022_PROGRAM_ID`/`NATIVE_LOADER_ID` byte constants, executable-game check and prefund absorption in `register_session`; EVM `PeridotAccountBatch` rotation/ERC-1271 aligned to `DOMAIN_V3` (matching core/adapter builders), and adapter ERC-7579 single-calldata bytes encoding. Final work package (2026-12-24): SVM guardian time-lock recovery (instructions 38–41, separate config/ticket PDAs, SDK/core builders), EVM guardian time-lock recovery on both implementations, and signed `feeRecipient` binding for EVM owner execute (direct/7579 single/batch) + factory activation. The earlier owner/activation relayer-fee residual is closed.
Source audit: smart-account security review 2026-12-22 (SVM program + spot-check EVM
`PeridotAccountBatch` / `PeridotAccount` / `PeridotFactory`; Stellar out of scope).

All findings below were re-verified against the tree at `feat/contract` (`9626051c`).

Implementation verification (2026-12-24, `feat/contract`, after recovery + fee binding):
- SVM: `cargo test --offline` 141 passed; live local-validator suites integration 71, b1-close 25, session 35, recovery 27 passed (V5 cap + V5 rotation epoch + InitTreasury upgrade-authority gate + prefunded-session absorption + guardian time-lock recovery); V5 cross-cluster replay probe passed on two validators.
- EVM: `forge test --root contracts/evm` 162 passed (V1 deprecations, V3 permission/fee recipient binding, Batch generation epoch, Batch 1271 V3 parity, guardian recovery + owner/activation feeRecipient binding); all three anvil e2e loops passed.
- Packages/API: pid-core 26, pid-solana 36, pid-sdk-js 122, pid-evm adapter 6 passed; affected API specs 147 passed (7 suites); full `pnpm typecheck` passed.

## Findings and work packages

| WP | Finding | Severity | Primary file(s) |
|---|---|---|---|
| 1 | `execute_v5` has no signed fee bound (`network_fee` unsigned, no `max_total_fee`) | Critical (latent) | `contracts/svm/smart-account/src/instructions/execute_v5.rs`, `packages/core/src/hash.ts`, `packages/solana/src/instructions.ts` |
| 2 | `update_authority_v5` does not bump `session_generation` | High | `contracts/svm/smart-account/src/instructions/update_authority_v5.rs` |
| 3 | EVM `PeridotAccountBatch` has no session-generation epoch | High | `contracts/evm/src/smart-account/PeridotAccountBatch.sol` |
| 4 | `init_treasury` first-writer-wins race (no deployer/upgrade-authority gate) | High (deploy risk) | `contracts/svm/smart-account/src/instructions/init_treasury.rs`, `deploy/svm-init-treasury-atomic.mjs` |
| 5 | EVM permission `feeRecipient` not bound to the signed payload | Low | `contracts/evm/src/smart-account/PeridotAccountBatch.sol` |
| 6 | `add_admin` does not reject PDA/off-curve keys | Low | `contracts/svm/smart-account/src/treasury.rs` |
| 7 | `withdraw_token_v4` documents account 4 = token program but never checks it; Token-2022 accounts pass the extension gate then fail in the classic SPL Token CPI | Low | `contracts/svm/smart-account/src/instructions/withdraw_token_v4.rs` |

Verified evidence (current lines):

- WP1: `execute_v5.rs:149` reads `network_fee`; payload at `:164-176` binds
  `OP_EXECUTE_V5 ‖ program_id ‖ cluster_id ‖ account_id ‖ nonce ‖ expiry ‖ policy_version ‖ call_hash`
  (no fee bound); only check is `lamports() >= total` at `:180`. Discriminant 21 is
  live in `lib.rs:116` (V3 siblings are hard-closed via `check_v3_fee_path_closed()`,
  `execute.rs:75`). Wallet does not call V5 yet; SDK builders exist
  (`buildExecutePayloadV5` / `buildExecuteInstructionV5`).
- WP2: `update_authority_v5.rs:93-94` calls only `set_authority` + `increment_nonce`;
  `update_authority.rs:85-89` also calls `bump_session_generation()`. Session check is
  `session_execute.rs:168`.
- WP3: `PeridotAccountBatch.sol` `Permission` (`:205-225`), `updateAuthority`
  (`:439-460`), `grantPermission` (`:643-710`), `_executePermission` (`:1102`),
  `_executeBatchPermission` (`:1175`) have no generation field/check.
  `PeridotAccount.sol` already implements B3 (`:225`, `:886`, `:1024`, `:1097`).
- WP4: `init_treasury.rs:49-60` gates only `signer == initial_admin` and
  first-writer-wins; no upgrade-authority check. `deploy/svm-deploy-init-atomic.sh`
  runs deploy then init back-to-back (two separate transactions), so the race window
  exists. `programdata.rs` already exposes `parse_programdata`, `programdata_address`,
  `BPF_LOADER_UPGRADEABLE_ID`, `classify_loader`.
- WP5: `_executePermission` signed hash (`:1125-1138`) omits `feeRecipient`; submitter
  supplies it (`:1109`, `:1150`). Bounded by `maxTotalFee` (`:1141`) and `feeLimit`
  (`:1145`).
- WP6: `treasury.rs:230-245` rejects zero and duplicates only. No on-curve check exists
  in `pinocchio 0.10.2`.
- WP7: `withdraw_token_v4.rs:51` documents account 4 but the code never reads it;
  `pinocchio-token 0.5.0` `Transfer` hardcodes `crate::ID` (classic SPL Token,
  registry `transfer.rs:55`). `check_token_account_supported` / `check_token_mint_supported`
  accept Token-2022 layouts.

## Decisions needed before WP3/WP4/WP5 code lands

1. **WP4 — gate `init_treasury` on upgrade authority?** Recommended yes (see WP4).
   If the live program id is already initialized with the operator as `admins[0]`
   (verify with `deploy/svm-verify-treasury.mjs`), the fix protects future program ids
   and testnet redeploys rather than the current config.
2. **WP3 — are there live EVM accounts?** `PeridotFactory` clones a fixed immutable
   implementation (`Clones.cloneDeterministic`). A patched `PeridotAccountBatch` impl
   only covers new factory/accounts; existing clones keep the old code. Decide:
   pre-launch fix (simple), or new factory + migration plan (if live accounts exist).
3. **WP5 — bind `feeRecipient`?** Options: (a) include it in a new signed execution
   domain (`DOMAIN_PERM_V3`), (b) pin it in `Permission` at grant time, (c) accept and
   document (bounded to fee reimbursement). If doing WP3, (a) or (b) can share the
   same upgrade; otherwise defer.
4. **WP7 — Token-2022 withdrawals needed?** Recommended near-term: explicitly reject
   Token-2022 in `withdraw_token_v4` (fail early, clear error). Support it later with a
   dedicated CPI to the Token-2022 program id.
5. **WP1 rollout:** V5 execute payload/instruction layout changes while no caller
   exists. Either ship the capped V5 layout or reject discriminant 21 until the capped
   layout is ready. Confirm who holds the SVM upgrade authority and the publish window
   for `@peridotvault/pid-core` / `@peridotvault/pid-solana` (version bump + tag).

## Work packages

### WP1 — V5 execute fee cap (do second)

Change layout to mirror `execute_v4` (fee-capped):
`nonce u64 | target [u8;32] | meta_count u8 | metas | data_len u16 | data | expiry i64 |
policy u16 | network_fee u64 | max_total_fee u64 | client_json_len u16 | clientDataJSON`.

- `execute_v5.rs`: add `MAX_TOTAL_FEE_OFFSET`; extend `payload_hash_v5` parts with
  `max_total_fee` after `policy_version` (V4 order: `op ‖ account ‖ nonce ‖ expiry ‖
  policy ‖ max_total_fee ‖ call_hash`, so V5 = `op ‖ program ‖ cluster ‖ account ‖
  nonce ‖ expiry ‖ policy ‖ max_total_fee ‖ call_hash`); enforce
  `total <= max_total_fee` (`FeeExceedsMax`) before nonce burn/CPI.
- `packages/core/src/hash.ts`: `buildExecutePayloadV5` gains `maxTotalFee` in the same
  position as V4 (`buildExecutePayloadV4`).
- `packages/solana/src/instructions.ts`: `buildExecuteInstructionV5` gains
  `maxTotalFee` argument and encoding; update doc comments.
- Update unit vectors (`execute_v5.rs` tests, core/solana parity tests).
- Optional stop-gap if the layout slips: reject `Instruction::ExecuteV5` with a
  dedicated error before any validation (same pattern as `V3Deprecated`).

Acceptance: program test proves a relayer-inflated `network_fee` past `max_total_fee`
returns `FeeExceedsMax`; integration case executes V5 with the new encoding; no wallet
change required (wallet does not call V5).

### WP2 — V5 rotation revokes sessions (do first, one line + tests)

- `update_authority_v5.rs`: add `state.bump_session_generation();` after
  `set_authority` (before `increment_nonce`, same order as V3). Remove the `NOTE
  (B3 merge follow-up)` comment.
- Tests: unit source pin optional; integration: register session → rotate via V5 →
  `session_execute` fails `SessionStaleGeneration`; fresh session after rotation works.
- No SDK change.

### WP3 — EVM Batch generation epoch (bundle with WP5 if taken)

Mirror `PeridotAccount.sol` B3 exactly on `PeridotAccountBatch.sol`:

- Storage: append `uint8 public sessionGeneration` after the existing storage
  declarations (Batch has no `__gap`; never reorder existing slots; mirror
  `PeridotAccount.sol:1097-1100`); append `uint8 generation` at the end of `Permission`.
- Add `error SessionStaleGeneration()` to Batch (absent today; `PeridotAccount.sol` has it).
- `updateAuthority`: saturating bump (`if (sessionGeneration < 255) sessionGeneration++;`)
  after signature verify.
- `grantPermission`: write `generation: sessionGeneration` into the stored `Permission`.
- `_executePermission` and `_executeBatchPermission`: reject when
  `p.generation != sessionGeneration` with `SessionStaleGeneration` (add the error to
  Batch if absent), before expiry/seq checks (same order as `PeridotAccount.sol:1024`).
- Also check the other Batch permission paths (batch executor/`executeFromExecutor` if
  they read `_permissions`) for the same check.
- Tests (`forge test --root contracts/evm`): fresh grant executes; rotation makes old
  permission revert `SessionStaleGeneration`; re-grant works; legacy pre-upgrade record
  reads generation 0 matching fresh account epoch; storage layout unchanged for
  existing fields.

### WP4 — `init_treasury` authority gate

Recommended: bind init to the program's upgrade authority using existing helpers in
`programdata.rs`.

- Instruction accounts add: program account (address == `program_id`, owned by
  BPF upgradeable loader) and ProgramData PDA (`programdata_address(program_id)`).
- Verify loader owner, parse the loader `Program` state to read the ProgramData
  address, parse ProgramData via `parse_programdata`, require `has_authority` and
  `authority == initer`; also verify ProgramData address equals derived PDA.
- Reject finalized/immutable programs (no authority) — deploy runbook uses upgradeable.
- Update instruction layout docs in `instructions/mod.rs`, SDK/deploy builders
  (`deploy/svm-init-treasury-atomic.mjs` and any TS builder) and tests.
- Verify on-chain current state first: `node deploy/svm-verify-treasury.mjs <program-id>
  --expected-admin <operator> --rpc-url <rpc>` and record the result in the PR/commit.
- Tests: non-upgrade-authority signer rejected even on fresh PDAs; authority == signer
  succeeds; unit parity for Program/ProgramData parsing.

Fallback if the gate is rejected: keep first-writer-wins and enforce deploy+init+verify
in one operator run with the verify script gating all funding (already partly in
`deploy/README.md`); document the residual race explicitly.

### WP5 — EVM `feeRecipient` binding (decide, likely bundle with WP3)

- Preferred: include `feeRecipient` in the signed session execution payload under a new
  domain (`DOMAIN_PERM_V3`) so a third party cannot substitute fee recipient; keep the
  old V2 path only if in-flight grants must settle (TTL ≤ 30d).
- Alternative: store owner-approved `feeRecipient` in `Permission` at grant time.
- Tests: changing `feeRecipient` invalidates signature; `feeRecipient == 0` rejected;
  old/new domain gate behavior pinned.

### WP6 — `add_admin` PDA hygiene (low, tooling-side)

- `pinocchio 0.10.2` has no on-curve check and no curve syscall is exposed. Recommended:
  validate admin keys off-chain in the admin/API path (ed25519 public key must decompress)
  and keep the documented prohibition. Optional later: pure-Rust decompression check in
  `add_admin` if a dependency is acceptable.
- No on-chain change in this pass unless the owner asks for it.

### WP7 — `withdraw_token_v4` token program check (low)

- Read account 4 and verify its address equals `TOKEN_PROGRAM_ID` (classic SPL Token);
  reject Token-2022 early with a clear error before the extension matrix runs (or keep
  the matrix and reject right after). Document that Token-2022 withdrawals are not
  supported by this instruction yet.
- Follow-up ticket for Token-2022 support: construct the transfer CPI against
  `TOKEN_2022_PROGRAM_ID` (pinocchio-token only ships classic SPL Token bindings).
- Tests: classic token account succeeds; Token-2022 account now fails at the explicit
  gate (no longer at the CPI); wrong program account rejected.

## Execution order and branch flow

1. WP2 (one line + tests) — lowest risk, immediate mitigation of session survival.
2. WP4 (verify current on-chain config; add authority gate).
3. WP1 (breaking V5 layout; SDK/core version bump; publish tag as needed).
4. WP3 (+ WP5 if chosen) — EVM Batch upgrade; confirm factory/live-account decision first.
5. WP7; WP6 decision.

Per repo rules: feature branch → merge locally to `dev`, push `dev`, fast-forward `test`,
promote `test` to `main`. No PRs. After push, watch GitHub Actions CI and deploy runs.

## Verification matrix

- SVM unit: `cd contracts/svm/smart-account && PID_TREASURY=<key> cargo test`
  (76 existing incl. source pins; add WP1/WP2/WP4 cases).
- SVM integration with local validator: `node tests/integration.mjs` (+ session suite
  `tests/session.mjs <program-id> <forwarder-id>` after deploying mock forwarder).
- SDK parity: `pnpm --filter @peridotvault/pid-core test` (payload vectors),
  `pnpm --filter @peridotvault/pid-solana test`.
- EVM: `forge test --root contracts/evm` (add WP3/WP5 cases; keep existing 95).
- Repo: `pnpm typecheck`.
- Local runbook: `docs/ARCHITECTURE.md`, AGENTS.md run book (validator reset, deploy,
  wallet/API startup) for manual V5/session checks.

## Rollout and rollback

- SVM: program can be upgraded in place; V5 is unused by the wallet, so a changed V5
  layout breaks no live flow. Confirm upgrade authority key before starting. Rollback =
  redeploy previous `.so` via `solana program upgrade`.
- ABI/publish: changing `pid-core` / `pid-solana` builders is a published-package change
  — bump versions and push tag `v<sdk-js version>` per AGENTS.md; only publish after
  program upgrade is live (clients must not serialize the new V5 layout before the
  upgraded program accepts it).
- EVM: if accounts are live, old clones keep old implementation; describe the factory
  migration plan before writing WP3.
- Docs: update `docs/security/ant868-b4-v5.md` (V5 layout no longer identical to V3),
  `docs/DATA_ARCHITECTURE.md` not affected, whitepaper fee-cap references if present.

## Fee policy guardrails (must survive every fix)

The protocol is allowed to earn a fee; the fee must stay cost-based, signed and
visible, never a percentage of principal. Current state: `protocolFee = floor(networkFee ×
5000 bps / 10_000)` (`fee.rs`, `contracts/WHITEPAPER.md` §fee), i.e. the user pays
1.5× the network cost on every sponsored instruction (`execute`, `execute_v4`,
`withdraw_sol_v4`, `withdraw_token_v4`, `execute_batch`, `activate_v4`; EVM mirrors it).

Guardrails for WP1 and any later fee change:

- The passkey/session signs `max_total_fee`; the program never settles above it
  (WP1 restores this on V5). `network_fee` is relayer-attested only within that cap.
- Fee is charged only on the reimbursement leg (`network_fee + protocol_fee`), never
  as a cut of `amount`, token transfers, deposits or the user's balance.
- Fee policy rate lives in a signed version (`FEE_POLICY_*`). Never mutate frozen
  versions; introduce a new version to change the rate so every signature states the
  policy it accepted. `MAX_PROTOCOL_FEE_BPS` is the hard ceiling.
- A failed CPI reverts the whole instruction, so no protocol fee is collected on a
  failed action; only the real network cost is reimbursed.
- UI/API must show the breakdown (network fee, protocol fee, max) before the user
  signs; the wallet must let the user cap or reject a relayer's attested fee.
- Proposed new policy `FEE_POLICY_V3`: percentage leg 1000 bps (10% of network fee)
  plus a Solana floor `max(10% × network_fee, 10_000 lamports)` so the fee stays
  meaningful when the base network fee is 5,000 lamports. EVM has no floor (10% is
  the market rate on EVM). Old V1/V2 stay accepted only until in-flight signatures
  expire (TTL ≤ 600 s), then require V3. No fee on protocol-owned operations
  (deposit, close, session revoke).
- Fee revenue goes only to the canonical program-bound treasury/config account; no
  per-call recipient chosen by the submitter (see WP5).

### Fee benchmarks (checked 2026-12-22)

| Product | Model | Amount |
|---|---|---|
| PeridotID (current) | % of network fee | 5000 bps = 50%; user pays 1.5× gas |
| ZeroDev | subsidy markup + subscription | 8% gas sponsorship premium; chain abstraction 10–20 bps; plans $69/$399 per month |
| Pimlico | subsidy markup | 10% on Verifying Paymaster and ERC-20 Paymaster (`billed = actualGasCost × 1.1`) |
| Alchemy Gas Manager | subsidy markup | 8% admin fee on gas sponsorship |
| Metaplex | flat lamports per action (most programs) | Core create 0.0015 SOL, execute 0.00004872 SOL; Bubblegum v2 create 0.00009 / transfer 0.000006; Token Metadata create 0.01 SOL; MPL-Hybrid swap 0.005 SOL |
| Metaplex (trade/inflow) | % of trade | Genesis bonding curve 0.40–0.50%; Hydra 0.5% of new inflows |
| Squads Smart Account (mainnet) | flat creation fee | 0 (current mainnet `smartAccountCreationFee`); no per-tx protocol fee |

Takeaway: EVM market rate for sponsored gas is 8–10% (not 50%). On Solana the
protocol fee is flat and tiny because network fees are tiny; a pure percentage of
5,000 lamports is 500 lamports, below any flat benchmark. Sweet spot = 10% on EVM
plus a small Solana floor of 10,000 lamports per sponsored action; keep the signed
`max_total_fee` cap and disclose it in the UI.

## Open questions (owner to confirm)

1. Is the SVM program id already deployed and initialized on mainnet? Which cluster ids?
   Who holds the upgrade authority?
2. Are any EVM `PeridotAccountBatch` accounts live before this lands?
3. Is Token-2022 withdrawal a required feature now or can it be rejected explicitly?
4. Should WP5 bind `feeRecipient`, or accept the bounded risk?
5. Is a new SDK minor version acceptable for the V5 execute payload change?
6. New fee policy version: keep 5000 bps, or introduce e.g. `FEE_POLICY_V3` at
   1000-1500 bps with the signed `max_total_fee` cap and UI disclosure?
