---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
---
# TypeScript/JavaScript Patterns

> This file extends [common/coding-style.md](../common/coding-style.md) (the generic `common/patterns.md` is intentionally not installed). PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file.

## API Response Format

Do not use a generic `ApiResponse` envelope. Follow the repository's shared HTTP error envelope and existing route contracts (Arctis `backend` skill, `apps/api/src/shared/`). Tauri/SDK/API wrappers follow the existing package types in `packages/core` and `packages/types`.

## Repositories and Layers

Follow the Arctis backend structure: HTTP routes and validation stay in `api/`/`schemas/`, business rules in `services/`, Prisma access in `repositories/`. Do not invent generic repository interfaces or bypass layers. A module never imports another module.

## Custom Hooks

In frontend apps, follow `frontend` + `ui-sdk` + existing shared hooks (`shared/hooks`). Reuse existing primitives before writing new hooks; keep shared/feature ownership per Arctis.
