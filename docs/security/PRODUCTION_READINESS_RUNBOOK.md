# Smart-account production readiness runbook

Status: testnet/redeploy — code and local test suites are green. **Mainnet go is gated on the
checklist below** (independent audit, fresh testnet deployment/smoke, production keys, ops).
Companion documents: `docs/security/2026-12-24-smart-account-audit-package.md`,
`docs/security/2026-12-22-smart-account-remediation-plan.md`, `docs/SECURITY.md`,
`deploy/README.md`, `contracts/svm/README.md`, `contracts/evm/README.md`.

## Current posture (2026-12-24)

- Contract code: all high/medium findings fixed; second-pass and recovery/fee-binding fixes landed.
- Test evidence: Forge 162, SVM cargo 141, live SVM integration/b1/session/recovery 71/25/35/27,
  V5 probe pass, EVM anvil loops 3/3, packages core/solana/evm/sdk 26/36/6/122, affected API tests
  147, full `pnpm typecheck` pass.
- Not done yet: external independent audit report; fresh testnet deployment of final binaries +
  new EVM factory/implementation; production key custody; production monitoring/relayer
  failover; guardian recovery testnet soak; open-source login/escape client and domain governance
  (not selected in the current work package; required before calling the product exit-proof).

## Non-negotiable pre-mainnet gates

1. **Freeze + external audit** of the final commit; auditor confirms contracts, SDK payload parity
   and deploy scripts. No mainnet deployment or immutability action before this is complete.
2. **Fresh testnet deployment** of exactly the mainnet build artifacts (not reused pre-fix
   binaries/accounts) with the smoke matrix below passing.
3. **Production keys**: SVM program upgrade authority and EVM factory revenue admins in
   hardware/multisig custody, with documented holder, rotation and backup; no dev hot wallet.
4. **Operations ready**: monitoring/alerting, incident runbooks, relayer failover/self-pay path,
   treasury withdrawal procedure, rollback plan.
5. **Recovery/domain decision documented**: guardian configured for accounts (or explicit launch
   disclosure), domain/RP-ID continuity plan and support path for lost-passkey users.

## Artifact/build checklist

### SVM

```sh
export PATH="$HOME/.local/share/solana/install/releases/2.3.13/solana-release/bin:$PATH"
cd contracts/svm/smart-account
# Mainnet build must pin BOTH; never use default program id / zero cluster id for a named cluster.
PID_PROGRAM_ID=<target-program-id> PID_CLUSTER_ID=<cluster-genesis-hash> cargo build-sbf
# output: contracts/svm/target/deploy/peridot_smart_account.so
```

- Deploy with the production program keypair; program upgrade authority = production
  hardware/multisig key (never the developer identity).
- Run `InitTreasury` with the **upgrade-authority signer** and the new accounts
  `[initer, config, treasury, system, program, programData]`; verify config/treasury PDAs and
  `admins[0]`. `deploy/svm-init-treasury-atomic.mjs` and `svm-verify-treasury.mjs` document the
  flow; there is no public first-writer race once the authority gate is active.
- Verify V5 payload builders use the same `PID_PROGRAM_ID`/`PID_CLUSTER_ID` as the build; run the
  cross-cluster replay probe on two isolated validators.
- New recovery instructions 38–41: set a guardian only from the owner passkey; test
  set → initiate → cancel and (on a soak ledger/program with a shortened test bit or after 3
  days) mature finalize.

### EVM

```sh
forge build --root contracts/evm --sizes   # stay under 24,576 bytes; PeridotAccountBatch ~23.4KB
```

- Deploy a **new** implementation (`PeridotAccountBatch` recommended for V4/batch) and a **new**
  `PeridotFactory(implementation, admins)` plus a fresh `PeridotPermissionExecutor` on every
  target chain. Existing testnet clones are immutable and are not upgraded in place.
- Constructor `admins` = production multisig/hardware addresses (floor 1 enforced); verify
  `implementation`, `predictBound`, `deploysPaused` default false and `withdrawRevenue` auth.
- Update the chain registry rows with new `factory` + `account_implementation` addresses.
- Regenerate/deploy the new SDK packages (`pid-core`, `pid-solana`, `pid-evm`, `pid-sdk-js`) and
  rebuild API/wallet/relayer from the versions carrying:
  - owner/activation `feeRecipient` binding in V4 payloads/calldata (14-arg `executeV4`, 12-arg
    `deployAndInitV4` factory span),
  - permission `DOMAIN_PERM_V3` / 14-arg `executeWithPermission`,
  - recovery builders (`setGuardian`, `initiateRecovery`, `cancelRecovery`, `finalizeRecovery`).
- Verify ABI/selector parity with `packages/evm/test` and anvil loops before any mainnet send.

## Testnet smoke matrix (must pass with the exact release artifacts)

1. Fresh passkey login/registration; existing passkey login; wrong-origin/domain negative test.
2. SVM activate V4 and EVM deployAndInitV4 (relayer + self-submit); fee recipient binding verified
   with a different submitter address.
3. `executeV4` direct, ERC-7579 single, owner batch; permission grant/execute single+batch via
   executor; fee cap rejection and fee-recipient substitution rejection.
4. SVM V4 execute/withdraw, V5 execute cap rejection + valid path, V5 rotation epoch, session
   register/execute/revoke/close, guardian recovery initiate/cancel (and soak finalize), close
   request/cancel/finalize.
5. SVM token withdrawal (classic SPL token; Token-2022 explicitly rejected) and EVM ERC-20 call.
6. Treasury: `InitTreasury` authority rejection for non-authority, admin add/remove/floor,
   `WithdrawRevenue` amount/rent floor; EVM `withdrawRevenue` admin-only.
7. Failure paths: API/relayer down (direct self-submit with own fee payer), wrong chain/chain
   mismatch, expired/replayed nonce/seq, malformed payload, no-passkey/killed approval.
8. Restart/retry: idempotent relayer submission, nonce consumption, batch partial failure atomic.

## Production keys and governance

- **SVM upgrade authority**: hardware/multisig; held off developer machines; documented holder,
  backup and rotation. Upgrade uses the same program id; verify state/layout compatibility and
  run regression suites after any upgrade.
- **EVM factory admins**: multisig; only revenue withdrawal and `setDeploysPaused` (creation
  kill-switch). Do not give factory admins account control — they have none by design.
- **Relayer keys**: per-chain isolating keys, least-privilege gas balances, never reuse owner
  passkeys; rotate/revoke on incident.
- **Domain/RP-ID**: passkeys are origin-bound to the registered hostname (e.g. `peridot.id`);
  maintain domain/TLS continuity under neutral/durable custody and keep an emergency static
  recovery page plan. Without the origin, existing passkeys cannot be used even though the
  on-chain authority remains intact.
- **Guardian**: users should set a trusted guardian; zero guardian disables recovery. Old passkey
  can cancel any pending recovery before finalize; finalization is permissionless after delay.

## Monitoring and alerting

Alert on: SVM program upgrade authority/key changes; SVM `InitTreasury`/`AddAdmin`/`RemoveAdmin`/
`WithdrawRevenue`; EVM `AdminAdded`/`AdminRemoved`/`RevenueWithdrawn`/`DeploysPaused`;
`AuthorityUpdated`/`GuardianUpdated`/`RecoveryInitiated`/`RecoveryFinalized`/`RecoveryCancelled`;
unexpected treasury inflows/outflows; relayer error rate/latency/balance; API login/session error
spikes; fee quote rejection (`FeeExceedsMax`, `GasAnomaly`, `SessionStaleGeneration`); RPC chain-id/
genesis mismatch.

## Incident response

- **Contract bug identified**: stop new EVM deployments (`setDeploysPaused` via admin multisig);
  for SVM prepare upgrade/migration; disable affected relayer routes; publish incident notice and
  preserve tx hashes/logs. Existing EVM clones are immutable — a fix means a new factory/
  implementation and user migration (only with current passkey signature).
- **Owner passkey compromise**: freeze configured guardian recovery initiation first (guardian
  cannot spend; recovery time-lock gives owner a cancel window); rotate authority/revoke sessions;
  if owner passkey is lost, guardian initiates recovery (3 days) and anyone finalizes; if guardian
  is compromised, owner cancels/replaces guardian.
- **Relayer/API down**: users can build and submit signed payloads directly against chain RPC with
  their own fee payer; run community/open-source escape client path (planned follow-up).
- **Treasury anomaly**: revoke admin via multisig/floor guards; withdraw/redirect per admin
  runbook; preserve evidence.

## Launch strategy (to reach users/revenue faster without skipping gates)

1. Freeze and send audit package; run fresh testnet deployment + smoke matrix in parallel.
2. Pick **one chain first** (lower operational/audit surface); keep second chain for phase 2.
3. Limited beta: invite-only/API-gated onboarding, small treasury/fee volume, EVM creation pause
   switch ready, active monitoring and daily reconciliation.
4. Graduate to open onboarding only after: external audit report, 1–2 weeks clean testnet/soak,
   no open high/medium findings, key custody signed off, incident drill passed.
5. Publish SDK versions and release notes before enabling new client flows; never mix old/new
   payload shapes across wallet/API/relayer.
