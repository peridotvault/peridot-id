# Architecture

```text
Clients (React + Vite web wallet and developer apps) -> SDK (@peridotvault/pid-sdk-js) -> PeridotID API -> PostgreSQL
                                  |
                                  +-> Solana adapter (@peridotvault/pid-solana) -> Solana RPC(s)
                                  |     |
                                  |     +-> Peridot smart-account program (Pinocchio, PDA)
                                  |
                                  +-> EVM adapter (@peridotvault/pid-evm) -> EVM RPC(s)
                                        |
                                        +-> PeridotAccount + PeridotPermissionExecutor
                                            (Solidity, CREATE2; V4 scoped permissions, WHITEPAPER.md §10)
```

Refresh-token state lives in the `sessions` table — PostgreSQL is the only datastore.
(On-chain V4 **session keys** are unrelated to this table; see DATABASE.md.)

Modules (`src/modules/<module>/{api,schemas,services,repositories}`, four domains):
- `identity` — auth, PID claims, credentials/passkeys, permissions, session keys, OAuth, MCP
- `profile` — profile, experience/XP
- `money` — wallet, accounts/activation (Solana PDA + EVM CREATE2), fiat, fees, intents, agent payments, batch queue, market
- `platform` — health, env, OpenAPI

Cross-cutting code lives in `src/shared/`; chain registry/adapter integrations (including the
chain/token read APIs) live in `src/integrations/`.

Non-custodial wallet model (WHITEPAPER.md §§1–2, 10–11):
- Smart Account = a program PDA seeded `["peridot_id","account",sha256(pid)]`; authority is the
  user's secp256r1 passkey, verified on-chain via the Secp256r1 precompile + instruction
  introspection (secp256r1 owner passkey).
- EVM counterpart = CREATE2 `PeridotAccount` (same passkey model, RIP-7212-style verify)
  with V4 scoped P-256 session keys + constrained ERC-7579 + owner-only ERC-1271 (WHITEPAPER.md §10).
  Nothing in the permission layer ports to Solana (structurally different boundary).
- User passkeys authorize smart-account operations. Fee sponsorship is a separate
  authority: the EVM backend loads a relayer signing key in
  `apps/api/src/modules/money/services/account/evm-activation.service.ts`. Do not interpret
  non-custodial user authority as absence of server-held relayer keys.
  See [relayer operations](RELAYER_RUNBOOK.md).

Repo:
```
apps/api      NestJS (identity, profile, money, platform modules)
apps/docs      Mintlify docs source (deployed manually to docs.peridot.id)
apps/wallet   React + Vite web wallet
contracts/svm/smart-account   Pinocchio smart-account program
contracts/evm                 Counterfactual smart accounts + permission executor (Solidity/Foundry)
packages/openapi / types / sdk-js / solana / evm / core
```

Environments: local (solana-test-validator) · devnet (staging) · mainnet (production).
Only `packages/core` (primitives) and `packages/solana` (chain adapter) may import `@solana/web3.js`
(web3.js layering rule, CI-enforced).

## Technology stack

- API: NestJS, TypeScript, Prisma, PostgreSQL, JWT and Passport Google OAuth.
- Web wallet: React + Vite; native iOS/Android applications are not shipped.
- Contracts: Rust + Pinocchio on Solana; Solidity + Foundry on EVM.
- Client adapters: `@solana/web3.js` stays inside `packages/core` and `packages/solana`;
  `packages/evm` and `packages/core` provide EVM and permission builders.
- API contracts: OpenAPI and shared TypeScript types/SDK.
- Deployment: Docker and the [deployment runbook](../deploy/README.md);
  [network modes](NETWORK_MODES.md) describes mainnet/testnet boundaries.
- Local agent work adds OAuth authorization and a hand-written, stateless
  MCP Streamable HTTP endpoint (`/mcp`, JSON-RPC JSON responses) without
  `@modelcontextprotocol/sdk`. See the [Insight guide](../apps/docs/insight.mdx).
  This is local implementation status, not a deployment claim.

The [Agent Payments PRD](prds/AGENT_PAYMENTS.md) defines the proposed payment
stage: authenticated MCP requests, per-payment review in PeridotID, existing
user signing, and NEAR Confidential Intents as a provider (Hinkal validation as
a conditional fallback). Payment tools, coordination and provider settlement
are not implemented; OAuth connection consent does not grant spending power.

The module list above is an overview. The full current registration is
`apps/api/src/app.module.ts` (`AppModule`), including fiat, fees, administration,
PID claims, session keys, experience, security events, and the local agent,
OAuth and MCP modules. Database details belong in [DATABASE.md](DATABASE.md).

`apps/api/src` follows the Arctis backend layout: one directory per module under
`src/modules/<module>/{api,schemas,services,repositories}`, cross-cutting code in
`src/shared/`, chain adapters in `src/integrations/`, and every spec under
`apps/api/tests/` (mirrored per module in `tests/unit/feature/<module>/`). The four
modules are `identity`, `profile`, `money` and `platform`. Module boundaries are
enforced by `.agents/skills/backend/scripts/validate-architecture.mjs` in CI — a
module never imports another module; shared capabilities go through `src/shared/`.


## Known follow-up (Arctis structural debt)

The four-module layout is validated, but most domain services still call Prisma directly
(`this.prisma.*`) instead of going through `repositories/` (identity/profile/platform
repositories are empty placeholders), 8 files in `api/` query Prisma directly (guards/filters),
and the chain/token HTTP controllers live under `src/integrations/chain/`. Recommendation:
migrate one module at a time behind repository interfaces (identity first — auth/PID/credentials),
move guard/filter DB access into services/repositories, and relocate chain/token controllers into
`modules/<owning>/api/` with a tightened validator boundary. Deferred this wave (no behavior
change, high churn).
