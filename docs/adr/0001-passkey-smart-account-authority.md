# ADR-0001: Passkey authority for non-custodial smart accounts

- Status: Accepted
- Date: 2026-12-17

## Context

Users need an on-chain wallet without PeridotID holding signing material. The
same account identity must work across Solana and EVM, while a relayer is still
needed to sponsor network fees for users without the native gas coin.

## Decision

- Authority is the user's secp256r1 passkey. The server stores public material
  only (`authorities`), never private keys.
- Solana account: program PDA seeded
  `["peridot_id","account",sha256(pid)]`; the program verifies the passkey
  assertion via the Secp256r1 precompile and instruction introspection.
- EVM account: CREATE2 smart account with the same passkey model, with V4
  scoped session keys on-chain.
- Fee sponsorship is a separate server-held relayer key; it pays transaction
  fees and is reimbursed under the signed fee policy. Relayer sponsorship is not
  custody of the user's authority.

## Consequences

- Every signing path must bind the exact chain, program/account, nonce, expiry,
  and fee bound in the signed payload; replay across chains or policies is a
  security defect.
- The relayer needs native balance for the gas coin on each active cluster.
- Contract and client changes must keep passkey verification and payload
  domains aligned; see [ARCHITECTURE.md](../ARCHITECTURE.md) and
  [SECURITY.md](../SECURITY.md).
