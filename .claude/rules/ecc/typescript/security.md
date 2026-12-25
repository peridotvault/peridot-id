---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
---
# TypeScript/JavaScript Security

> This file extends [common/security.md](../common/security.md) with TypeScript/JavaScript specific content. PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file.

## Secret Management

```typescript
// NEVER: Hardcoded secrets
const apiKey = "sk-proj-xxxxx"

// ALWAYS: Runtime environment / secret manager (Infisical in this repo)
const apiKey = process.env.API_KEY

if (!apiKey) {
  throw new Error('API_KEY not configured')
}
```

- Provider keys and hosts stay server-side (client code never calls CoinGecko Pro/Blockscout hosts).
- Never put real values in `VITE_*` variables. Follow the `AGENTS.md` env split and Infisical folders.
- Validate untrusted input at trust boundaries with Zod (backend) or existing contract/client validation; map errors to the shared error envelope without leaking internals.

## Agent Support

- Use the `security-audit` skill for reviews; `ecc:security-reviewer` / `ecc:security-scan` are supplementary.
