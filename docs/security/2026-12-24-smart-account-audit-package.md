# Smart-account audit package (2026-12-24)

Status: internal audit complete + remediation verified; **external independent audit still
required before mainnet**. Mainnet is not deployed (testnet only). This file is the ready-to-send
scope and evidence pack for an external auditor.

## Target

- Repository: `peridot-id` (worktree `feat/contract`).
- Candidate contract-code freeze: commit `deec6140` (includes `e23f34cd` SVM recovery,
  `b79be3ad` EVM recovery + fee-recipient binding, and earlier fixes `81e0617f`, `6e35edcb`,
  `705e470c`); repository head at review `a1ceee89` plus this documentation commit; no contract
  code changes after `deec6140`.
- Scope paths:
  - `contracts/svm/smart-account/src/**`
  - `contracts/svm/smart-account/tests/**`
  - `contracts/evm/src/smart-account/**`
  - `contracts/evm/test/smart-account/**`
  - `contracts/evm/script/Deploy.s.sol`
  - `deploy/svm-deploy-init-atomic.sh`, `deploy/svm-init-treasury-atomic.mjs`
  - `packages/core/src/hash.ts`, `packages/core/src/evm.ts` (payload parity)
  - `packages/solana/src/instructions.ts`, `packages/evm/src/adapter.ts` (calldata parity)
- Out of scope for this package: Stellar contracts, EVM escrow, API business logic, wallet UI,
  deployment infrastructure (except the SVM deploy scripts listed), third-party dependencies.

## System model / trust boundaries

- Smart account is owned by a secp256r1 (P-256) WebAuthn passkey; authority is verified on-chain.
- **SVM** (`CiwLJ…` local default): PDA seeds include stored claim-time `key_hash`; owner ops are
  passkey-signed domain-separated payloads with nonce/expiry/TTL; sessions are Ed25519 keys bound
  to a vault and allowlisted game program with expiry, sequence, scope, protected-account
  snapshots, and session-generation revocation on rotation. Revenue vault is a program-owned PDA
  initialized by the program upgrade authority and administered by a floor-1 admin set. Close is a
  two-phase grace/tombstone flow.
- **EVM** (`PeridotAccount` legacy + `PeridotAccountBatch` V4-only): EIP-1167 clones behind
  immutable `PeridotFactory`; CREATE2 salt binds `(pidHash, x, y)`; owner/session P-256 signatures
  are domain-separated; V4 fees are capped by signed `maxTotalFee` and gas sanity; permission
  executions use `DOMAIN_PERM_V3` binding `feeRecipient`; owner/activation payloads bind
  `feeRecipient`; V1/V3 fee paths are hard-closed; sessions are nonfinancial-only with scope,
  expiry, sequence and generation-revocation checks.
- **Guardian time-lock recovery (both chains)**: owner configures a single guardian; guardian
  initiates a 3-day recovery to a new authority; the current owner passkey can cancel at any time
  before finalize; finalize is permissionless after the chain-clock deadline; finalize rotates
  authority, bumps session generation, consumes nonce, refunds ticket rent. SVM uses separate
  guardian-config/recovery-ticket PDAs and keeps the vault layout unchanged; EVM appends
  `guardian` + `RecoveryRequest` storage. Rotation clears/invalidates pending recovery.

## Findings resolved before this package

2026-12-22 audit (`docs/security/2026-12-22-smart-account-remediation-plan.md`):
- SVM V5 execute fee cap (`max_total_fee` signed, `split_fee_v4`, `FeeExceedsMax`) — fixed.
- SVM V5 authority rotation bumps session generation — fixed.
- SVM `InitTreasury` upgrade-authority gate via program + ProgramData accounts — fixed.
- SVM `withdraw_token_v4` classic-token-program gate and `AddAdmin` SDK on-curve check — fixed.
- EVM Batch session-generation epoch — fixed.
- EVM V1/ERC-7579 legacy uncapped entrypoints hard-closed (`LegacyDeprecated`) and V1 permission
  path removed — fixed.
- EVM permission execution binds `feeRecipient` + `maxTotalFee` under `DOMAIN_PERM_V3`, direct
  14-arg overload — fixed.

2026-12-24 second pass (fixed in `81e0617f`):
- Corrected canonical `TOKEN_2022_PROGRAM_ID` and `NATIVE_LOADER_ID` byte constants.
- `register_session` requires an executable game program and uses prefund-absorbing PDA creation.
- `PeridotAccountBatch` rotation/ERC-1271 aligned to `DOMAIN_V3` matching core/adapter builders.
- Adapter ERC-7579 single-calldata builders encode `bytes executionCalldata` with correct length
  envelope.

2026-12-24 recovery / fee binding (fixed in `e23f34cd` + `b79be3ad`):
- SVM guardian time-lock recovery instructions 38–41 with SDK/core builders and tests.
- EVM guardian time-lock recovery on both implementations.
- EVM owner `executeV4` (direct, 7579 single/batch) and `deployAndInitV4` bind `feeRecipient` in
  the signed payload; the submitter can no longer redirect the fee to an arbitrary address.
- Accepted/last residual from the second pass (`owner/activation` relayer fee) is closed by the
  signed `feeRecipient` binding; `networkFee` stays attested and is bounded by `maxTotalFee` +
  gas sanity (same relayer model as SVM).

## Post-audit local integration review (2026-12-25)

Latest `local` integrated fast-forward (`d42579e7..a1ceee89`, commit "chore(agent): add ECC
rules and sync Arctis skills"). No smart-account, SDK parity, or deploy-script code changed
since `deec6140`; the candidate contract-code freeze is unchanged.

Incoming changes reviewed with the latest installed Arctis/ECC rules and an independent
`ecc:security-reviewer` pass (zero findings):

- API SSO bearer allowlist (`apps/api/src/shared/jwt-auth.guard.ts`) widened only for exact
  `GET`/`HEAD` routes under `/v1/identity/me`, `/v1/profile/*`, `/v1/auth/introspect`, and the
  caller's own `/v1/fiat/{balance,ledger,deposits,fee-policy}`; credentials/account/admin/write
  routes remain denied. Existing aud/scope, CSRF, ownership, and fail-closed checks preserved.
- Wallet route-settle and chain-history hook adjustments: no auth, injection, or secret issue.
- Arctis/ECC rule and plugin settings sync: configuration only; no secrets or runtime changes.

Verification after the merge: affected API suites 14/281 passed, wallet 419 passed, full
`pnpm typecheck` passed. All contract/SVM/EVM test evidence below remains valid because no
contract code changed.

## Test evidence (reproducible)

Run from repo root unless noted:

```sh
forge test --root contracts/evm                    # 162 passed
cd contracts/svm/smart-account && cargo test --offline   # 141 passed (cd back after)
pnpm --filter @peridotvault/pid-core test          # 26 passed
pnpm --filter @peridotvault/pid-solana test        # 36 passed
pnpm --filter @peridotvault/pid-evm test           # 6 passed
pnpm --filter @peridotvault/pid-sdk-js test        # 122 passed
pnpm typecheck                                     # all workspace projects passed
# Affected API specs (money/account + chain-registry + permissions): 7 suites, 147 tests passed
```

Live SVM local-validator suites (isolated validator, then stopped):
- `tests/integration.mjs`: 71 passed
- `tests/b1-close.mjs`: 25 passed
- `tests/session.mjs`: 35 passed
- `tests/recovery.mjs`: 27 passed
- V5 cross-cluster replay probe (two validators, distinct `PID_CLUSTER_ID`): passed

EVM anvil loops (all passed): `anvil-v4-e2e.mjs`, `anvil-v4-perm-e2e.mjs`,
`anvil-v4-batch-e2e.mjs`.

Note: `tests/recovery.mjs` and host tests cannot execute the 3-day SVM finalize-success leg on a
fixed-clock validator; that leg is covered by pure host maturity/codec tests and EVM `vm.warp`
tests; a testnet soak (initiate → wait 3 days → finalize) is required before mainnet.

## Suggested external-audit focus

1. SVM recovery PDAs/codecs, revision/old-authority staleness checks, ticket overwrite semantics,
   cancel/finalize rent/lamport accounting and account-ordering source pins.
2. EVM recovery storage append layout, `setGuardian`/`cancelRecovery` owner payload binding,
   `initiateRecovery`/`finalizeRecovery` auth and reentrancy, and `updateAuthority` clear behavior.
3. EVM owner/activation `feeRecipient` binding across direct, ERC-7579 single/batch and factory
   activation paths; zero/redirect/substitution cases; SDK adapter ABI parity.
4. SVM V5 execute fee-cap layout/parity with SDK builders; V5 rotation epoch; InitTreasury
   authority parser on real ProgramData; token/loader constants; session prefund/executable gates.
5. Payer/relayer model assumptions (`maxTotalFee`, gas sanity), ERC-7579 mode separation, and
   domain separation across V3/V4/PERM_V1/V2/V3.
6. Deploy scripts: SVM program id/cluster id build discipline, InitTreasury accounts/authority,
   EVM factory/implementation/admin deployment.

## Artifacts to give the auditor

- Source at the frozen commit + this file + `docs/security/2026-12-22-smart-account-remediation-plan.md`.
- `contracts/WHITEPAPER.md`, `docs/SECURITY.md`, `docs/CHAIN_REGISTRY.md`, `contracts/svm/README.md`,
  `contracts/evm/README.md`.
- Test logs/commands above; deployment scripts; no mainnet addresses exist yet.
