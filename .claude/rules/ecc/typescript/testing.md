---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
---
# TypeScript/JavaScript Testing

> This file extends [common/testing.md](../common/testing.md) with TypeScript/JavaScript specific content. PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file.

## Test Placement and Commands

Follow `AGENTS.md` and the matching Arctis skill:

- API tests: Jest specs in `apps/api/tests/` (mirrored per module), never `apps/api/src/`.
- Frontend tests: follow the Arctis frontend adapter; reuse the app's existing test setup. Do not add Playwright or a second test runner for ECC unless the app already uses it.
- Contract tooling tests (node scripts, Forge, cargo) live under the chain/product owner as `AGENTS.md` describes.
- Run `pnpm typecheck` and the touched area's tests/validators; report failures rather than hiding them.

## Agent Support

- `ecc:e2e-runner` / `ecc:tdd-guide` are optional supplements, not required.
