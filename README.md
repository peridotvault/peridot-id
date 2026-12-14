# PeridotID

Gaming Identity Platform — Authentication, Identity, and Profile for the Peridot ecosystem.
One Google sign-in, one permanent identity (`ifal@pid`), one personal wallet across
every Peridot product.

## Live URLs

| Service | URL |
|---|---|
| API | `https://api.peridot.id/v1` |
| Docs | `https://docs.peridot.id` |
| OpenAPI spec | `GET /v1/openapi.yaml` (API reference at `https://docs.peridot.id/api/overview`) |

## Repo layout

```
apps/api            NestJS API (auth, identity, profile, wallet, permissions)
apps/dashboard      Developer dashboard (Vite + React, port :3303)
apps/wallet         React + Vite web wallet
apps/docs            Public docs site (Mintlify source; board user deploys manually to docs.peridot.id)
contracts/svm       Pinocchio smart-account program (Rust)
contracts/evm       Counterfactual smart accounts + V4 permission layer (Solidity/Foundry, WHITEPAPER.md §10)
packages/sdk-js     Browser SDK
packages/types      Shared TypeScript types
packages/openapi    OpenAPI 3.0 specification (source of truth)
packages/evm        EVM adapter + permission builders
packages/core       Browser-neutral primitives (hashes, WebAuthn, custody)
```

## Quick start

Prereqs: Node.js 20+, pnpm, PostgreSQL 16+ (or Supabase), Solana toolchain 2.3.x for program work.

The local Postgres database is **`peridot_id`** (not `peridot` — that's the wider
ecosystem). `docker compose up -d` creates it; `DATABASE_URL` in `apps/api/.env`.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # add Google OAuth creds to test login
docker compose up -d                     # Postgres (optional; only if not using Supabase)
pnpm --filter @peridotvault/pid-api db:deploy
pnpm --filter @peridotvault/pid-api dev  # API on :3301
pnpm --filter @peridotvault/pid-wallet dev:web  # wallet on :8081
```

Local chain: `cd contracts/svm && solana-test-validator --reset` (ledger stays
under `contracts/svm/`). Scripts: `pnpm test`, `pnpm typecheck`.

## SDK

```ts
import { Peridot } from '@peridotvault/pid-sdk-js';

const peridot = Peridot({
  baseUrl: 'https://api.peridot.id',
  solanaRpcUrl: 'https://api.devnet.solana.com',
  onUnauthorized: async () => {
    const ok = await peridot.auth.refresh();
    if (!ok) {
      const url = await peridot.auth.login();
      if (url) window.location.assign(url);
    }
    return ok; // true → the request that hit the 401 is replayed once
  },
});

const loginUrl = await peridot.auth.login(); // Google OAuth URL — navigate to it
if (loginUrl) window.location.assign(loginUrl); // first sign-up claims ifal@pid
const me = await peridot.identity.me();       // { pid: 'ifal@pid', ... }
await peridot.profile.update({ displayName: 'PeridotPlayer' });
const rows = await peridot.wallet.createAccount(); // wallet chain rows
```

## Documentation

The approved next-stage product direction and implementation status are tracked in
[`docs/plan/README.md`](docs/plan/README.md). External wallet login,
the embedded login modal, and Web3 MAU metering are planned, not current SDK features.


- [Docs site](https://docs.peridot.id) — getting started, authentication flow,
  API reference (generated from the OpenAPI spec), SDK guide, self-hosting/deployment.
  (Mintlify-hosted; source in `apps/docs`. Legacy `pid.peridotvault.com/docs*`
  paths are dead and do not redirect — update bookmarks to `docs.peridot.id`.)
- `docs/` — active architecture, database, security, and operations references; implementation plans in `docs/plan/` and historical material in `docs/archive/`.
- `AGENTS.md` — agent run book (naming, environment, login split, verification).

## Deploy

See the [self-hosting guide](https://docs.peridot.id/self-hosting). In short:
API + web/app on the VPS via `deploy/compose.yaml`; Postgres per the deploy guide.

## License

[MIT](LICENSE)
