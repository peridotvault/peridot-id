# Peridot EVM contracts

Counterfactual smart accounts (CREATE2) — the EVM counterpart of the Solana
smart-account program. Salt = `sha256(pid)`, so one identity owns one address per
`(factory, implementation)` and rotation never moves it.

V4 adds the permission layer (`contracts/WHITEPAPER.md` §10, canonical): scoped
P-256 session keys + constrained ERC-7579 + owner-only ERC-1271, with V3 payloads
frozen. Nothing in V4 ports to Solana.

## Contracts

- Guardian time-lock recovery (both implementations): owner-signed `setGuardian` /
  `cancelRecovery` (DOMAIN_V3, ops `0x17`/`0x18`), guardian-only `initiateRecovery`
  (one pending request, `RECOVERY_DELAY = 3 days`), permissionless `finalizeRecovery`
  after the delay (rotates authority, bumps session generation, increments nonce);
  `updateAuthority` and `setGuardian` clear any pending recovery. Owner `executeV4`
  / activation payloads bind `feeRecipient` (signed, paid `networkFee`).
- `src/smart-account/PeridotAccount.sol` — passkey-owned account, V3 authorization + fee schema
  (`contracts/WHITEPAPER.md` §§2–3, canonical): the `secp256r1` authority is set on
  the passkey-bound `initialize`; `execute` / `updateAuthority` verify a WebAuthn
  assertion whose challenge is the V3 domain-separated payload (op-tagged, account-
  and chain-bound, policy-bound, no amounts). `execute` mirrors SVM `withdraw_sol`:
  the submitter attests `networkFee`, the contract sanity-checks it against measured
  gas (`GasAnomaly`), recomputes `protocolFee` from policy, and splits relayerFee →
  `msg.sender`, protocolFee → factory vault; `initialize` does the same for
  activation (SVM `activate` parity, pre-funded counterfactual).
  V4 adds owner ops under `DOMAIN_PERM = "PID|EVM|PERMISSION|v2"` (ops
  `0x10..0x16`): owner-signed `grantPermission` / `revokePermission` (consume
  the owner nonce, ≤30d grant TTL), owner-gated `installModule` /
  `uninstallModule` (validator/executor types only), and owner-only
  `isValidSignature` with account+chain defensive rehash. Permission EXECUTION
  payloads verify under `DOMAIN_PERM_V3 = "PID|EVM|PERMISSION|v3"`, binding
  `maxTotalFee` and `feeRecipient`: direct single-call `executeWithPermission`
  (14 args, strict per-permission `seq`, exact scope match, spend caps;
  `feeRecipient` paid) and ERC-7579 `executeFromExecutorV2`
  (`onlyExecutorModule`, single + batch on `PeridotAccountBatch`). Legacy V1
  entrypoints (`execute(bytes32,bytes)`, 12-arg `executeWithPermission`,
  `executeFromExecutor`) are hard-closed and revert `LegacyDeprecated` first;
  the V3 fee paths are hard-closed (`V3Deprecated`). A transient `_locked`
  mutex covers every untrusted-call path. There is intentionally NO
  `delegatecall` anywhere in this file (CI-enforced); `supportsExecutionMode`
  is true for single `call` only on `PeridotAccount` (single + batch on
  `PeridotAccountBatch`).
- `src/smart-account/PeridotPermissionExecutor.sol` — ERC-7579 type-2 module, thin forwarder to
  `executeFromExecutorV2` (enforces nothing itself; installed by the owner).
- `src/smart-account/PeridotFactory.sol` — EIP-1167 proxy factory (`deployAndInit` / `predict`;
  there is intentionally NO bare `deploy` — a deployed-but-uninitialized proxy is a
  squat vector) AND canonical revenue vault (`receive()` accumulates protocol fees;
  `addAdmin` / `removeAdmin` / `withdrawRevenue`, admin-only, floor ≥1 admin, with
  events; no path touches user accounts). Salt = `bytes32(pidToSeed32(pid))`, so
  rotation never moves the address. `deployAndInit` is permissionless but
  user-authorized (ANT-610: any submitter — official relayer, volunteer, or the
  user self-relaying — may call with a valid user authorization; passkey binds
  salt, authority, policy, deadline, chainid, factory). No creation allowlist
  remains: `deploysPaused` (admin-only, default off) is the narrow kill-switch
  for creation only. Constructor: `(implementation, admins[])`.
- `src/smart-account/Base64Url.sol` — tiny base64url decoder for the challenge field.
- `src/escrow/PeridotEscrow.sol` — bilateral native/ERC-20 escrow. Depositor creates and
  funds with rules; beneficiary accepts before the deadline; rules lock the refund window
  (`refundBeforeExpiry`, mutually exclusive with beneficiary `claimBeforeExpiry`) and the
  expiry outcome (`RefundDepositor` or `PayBeneficiary`). Depositor can always `release`
  to the beneficiary; `refund` is open while unaccepted, then only per rules. Beneficiary
  payouts (`release`/`claim`) charge the immutable 1% protocol fee (`FEE_BPS = 100`,
  floor, no minimum) in the escrow asset to the constructor-set `feeRecipient`; refunds
  are fee-free. No owner/admin path, fee-on-transfer tokens rejected at funding,
  effects-before-interactions + reentrancy lock around token/native transfers.
  Tests: `test/escrow/PeridotEscrow.t.sol` (21).
- `lib/openzeppelin-contracts/` — vendored sources used (MIT): `proxy/Clones.sol`
  for deterministic proxies, `utils/cryptography/P256.sol` for signature
  verification (RIP-7212 precompile where present, pure Solidity fallback —
  low-S enforced either way). `lib/forge-std/` is a submodule.

## Prereqs

Foundry (`forge`, `cast`, `anvil`). All commands run from `contracts/evm` —
chain state and build output stay here, never at repo root.

## Build & tests

```sh
cd contracts/evm
forge build
forge test
```

## Test vectors

`test/smart-account/PeridotAccount.t.sol` happy path uses a real P-256 signature by privkey 1
(pubkey = generator G). To regenerate after touching the payload layout:

1. `forge test --match-test test_LogVector -vv` → prints payload `h`.
2. Sign `h` as a RAW prehashed P-256 digest with privkey 1 (NOT via a
   hash-then-sign API — e.g. python `ecdsa.SigningKey.sign_digest`), normalize
   to low-S. See `test/smart-account/vectors/README.md`.
3. Paste `r`/`s` into `VEC_ACT_*` / `VEC_EXE_*` / `VEC_ROT_*`, set `VEC_READY = true`,
   `forge test` (29 tests).

## Localnet

```sh
cd contracts/evm
anvil &   # localhost:8545, funded default keys
DEPLOYER_EVM_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
ADMINS=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 \
  forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
```
(The key above is anvil's documented default test key #0 — localnet only,
never mainnet. The previous README revision carried a corrupted 63-hex-digit
variant that `cast`/forge cannot decode; corrected ANT-763.)

First run deploys implementation + factory and prints `IMPLEMENTATION`, `FACTORY`,
`INIT_CODE_HASH` — note them. Creation is permissionless (ANT-610): any submitter
may call `deployAndInit` with a valid user authorization — nothing about the
submitter is authorized: authority, fee policy and recipients are fixed by the
user's signed authorization + the factory's immutables, and the fee split pays
`networkFee` to the actual caller. The admin-only `setDeploysPaused` is the narrow
creation kill-switch (default off; spend + revenue paths unaffected). `ADMINS`
(required, comma-separated) seeds the revenue administrators —
same value on every chain; the factory itself accumulates protocol revenue
(`withdrawRevenue`, admin-only). (Localnet deploys against anvil's own chain id;
API wiring below is for testnet and up.) Wire the API (DB-first, ANT-193 —
chain config lives in the `chains` registry, fee minima in the chain fee
policy; both are dashboard-managed via the admin API, never `.env`):

```sh
EVM_FACTORY_ADDRESS=<factory>
EVM_IMPLEMENTATION_ADDRESS=<implementation>
```

Without the relayer key, `POST /v1/account/evm/:chainRef/activate` only confirms
an out-of-band deployment to ACTIVE (set the per-chain key via the dashboard
admin endpoint `PUT /v1/admin/chains/:id/evm-relayer` — the key is DB-managed
in `evm_relayer_keys`, never an env var — to enable API-driven `deployAndInit`,
which now requires the user's V3 activation assertion in the body).
Protocol revenue lands in the factory vault itself (no treasury address anywhere);
`requiredWei`/`networkFeeWei` cover the attested network cost so READY means funded.

## Testnet

Phase-1 chains — same flow on each, same addresses everywhere:

| Chain | ref | RPC env |
|---|---|---|
| Monad Testnet | `10143` | `EVM_RPC_URL_10143` |
| BSC Testnet | `97` | `EVM_RPC_URL_97` |
| Arbitrum Sepolia | `421614` | `EVM_RPC_URL_421614` |
| Base Sepolia | `84532` | `EVM_RPC_URL_84532` (`EVM_RPC_URL` fallback) |

1. Deploy the implementation identically everywhere. Cheapest: the keyless
   CREATE2 deployer (`0x4e59b44847b379578588920cA78FbF26c0B4956C`, already on
   all four testnets) with the same bytecode → same address.
2. Run the factory script with that address on each chain:
    ```sh
    IMPLEMENTATION=0x... ADMINS=0x... DEPLOYER_EVM_PRIVATE_KEY=0x... \
      forge script script/Deploy.s.sol --rpc-url $EVM_RPC_URL_97 --broadcast
    ```
   Deploying the factory through the same keyless deployer keeps the factory
   address identical too. Verify both addresses on each chain's explorer.
3. Register the outputs in the `chains` registry (dashboard admin API —
   chains list, contract upserts for `factory` / `account_implementation`,
   RPC URLs per chain). The `db:seed` env vars (`EVM_FACTORY_ADDRESS`,
   `EVM_IMPLEMENTATION_ADDRESS`, `EVM_RPC_URL_<ref>`) are bootstrap-only for
   fresh local DBs; the registry rows are the source of truth afterwards.
   Chain fee minima come from the chain fee policy (dashboard admin API
   `POST /v1/admin/fee-policies`, public read `GET /v1/fee-policy`) —
   `serviceFee = max(networkFee × bps / 10_000, MIN_FEE[chain])`.

## Batch factory (Phase-1b, ANT-763)

`PeridotAccount` (frozen legacy) is 27,392 deployed bytes — over the EIP-170
24,576 limit, so it can never be deployed again. New accounts use the V4-only
`PeridotAccountBatch` (21,280 bytes), deployed behind a NEW factory instance
(the old factory's `implementation` is immutable; old accounts are untouched).
Batch mirrors the `PeridotAccount` `sessionGeneration` epoch: `grantPermission`
stamps the current epoch into each record, `updateAuthority` saturating-bumps
it, and stale permission executions (single or batch) revert
`SessionStaleGeneration` before expiry/seq checks. Both implementations bind
`feeRecipient` in V3 permission-execution payloads and reject V1 entrypoints.

1. Deploy the batch factory with `USE_BATCH_IMPL=1` (same keyless-CREATE2
   discipline as above for identical addresses everywhere):
    ```sh
    USE_BATCH_IMPL=1 IMPLEMENTATION=0x... ADMINS=0x... DEPLOYER_EVM_PRIVATE_KEY=0x... \
      forge script script/Deploy.s.sol --rpc-url $EVM_RPC_URL_10143 --broadcast
    ```
   With `IMPLEMENTATION` unset the script deploys the batch implementation
   itself; prefilling it reuses one audited bytecode address on every chain.
2. Register the batch pair as `factory_v2` / `account_implementation_v2`
   contract rows on the same chain (dashboard admin API contract upsert —
   `versionLabel` e.g. `v2-batch`). The API resolves v1 rows by default;
   callers pass `version: 2` for batch (`deploymentFor(ref, 2)`).
   No migration: existing accounts keep resolving their v1 factory/impl.
3. Testnet first: batch factory joins a chain ONLY after testnet proof +
   Tobias audit + board approval (mainnet gating). Never self-execute a
   mainnet/value-bearing deploy — hand the audited bytecode + addresses to
   Trevor (DevOps) for the testnet pipeline and to the board for mainnet.

## Mainnet

Target chains TBD — the flow is identical to testnet: same bytecode everywhere,
same deployer discipline, verify on each explorer, register RPCs + factory in
the `chains` registry (dashboard admin API, never env). Key management: deployer keys live in a
hardware wallet/keystore and pass via env only — never committed, never pasted
into chat/logs.

## Notes

- `out/`, `cache/`, `broadcast/` are gitignored. Broadcast receipts contain no
  secrets, but deployer keys only ever travel via `DEPLOYER_EVM_PRIVATE_KEY` env.
- `deriveEvmSmartAccountAddress` (`@peridotvault/pid-evm`) must stay byte-identical
  to `PeridotFactory` salt handling — the forge parity test (`test_LogCreate2Parity`)
  is the cross-check.
