# `@peridotvault/pid-evm`

EVM adapter for PeridotID counterfactual smart accounts (CREATE2).

- Address = `CREATE2(factory, salt=accountSeed, EIP-1167-proxy-of-implementation)`.
  Same factory + implementation on Monad / BSC / Arbitrum → one address everywhere.
- Authority = secp256r1 passkey `(x, y)`, set on `initialize` (rotation never moves it).
- V4 permissions (`contracts/WHITEPAPER.md` §10): scoped P-256 session
  keys (`DOMAIN_PERM` v2 for grant/revoke/module, ops `0x10..0x16`;
  `DOMAIN_EVM_PERM_V3` binds `maxTotalFee` + `feeRecipient` in execution
  payloads), nonfinancial-only scope, constrained ERC-7579, owner-only ERC-1271.
  Builders: `buildPermissionId`, `buildGrantPayload`, `buildRevokePayload`,
  `buildPermExecPayload` (V3, requires `feeRecipient`), `buildExec7579Payload`,
  `buildModulePayload`, `build1271Challenge`, canonical transfer calldata,
  `DENIED_SELECTORS`; calldata via `EvmAdapter` (`buildGrantPermissionData`,
  `buildExecuteWithPermissionDataV2` 14 args with `feeRecipient`; the deprecated
  V1 `buildExecuteWithPermissionData` / `buildExecuteFromExecutorData` throw).
- No `web3.js`, no `viem` — pure `@peridotvault/pid-core` math + plain JSON-RPC reads.
  Deployment goes through `contracts/evm` (forge script / relayer) in phase 1.
