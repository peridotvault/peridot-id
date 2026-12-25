# Security Guidelines

> PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file. The `security-audit` skill is authoritative for reviews; ECC security agents are supplementary.

## Mandatory Security Checks

Before ANY commit:
- [ ] No hardcoded secrets (API keys, passwords, tokens) or credentials in code/tests/docs
- [ ] All untrusted inputs validated at the trust boundary (Zod schemas, contract/signature checks)
- [ ] SQL injection prevention (parameterized queries/Prisma)
- [ ] XSS prevention (no unsanitized HTML)
- [ ] Authentication/authorization and session checks verified (cookie scopes, token allowlists, SSO/fiat rules)
- [ ] Error messages don't leak secrets or internal details
- [ ] Provider keys stay server-side (CoinGecko, DOKU, etc.); client code never calls provider hosts
- [ ] Contract authority/signature/expiry rules follow `AGENTS.md`/contracts skill (secp256r1 low-S, chain clock, PDAs)

## Secret Management

- NEVER hardcode secrets in source code
- Use Infisical Cloud (project `peridot-id-uf-w9`, envs `dev`/`test`/`main`, folders `/apps/api`, `/apps/wallet`) via the repo commands; legacy failure fallback `INFISICAL_ENABLED=0` reads `deploy/.env.$ENV`
- Never commit `.env*` files (except `.env.example` templates with placeholders) or add secrets to docs/client code
- Validate required secrets at startup
- Rotate any secret that may have been exposed

## Security Response Protocol

If a security issue is found:
1. STOP immediately
2. Use the `security-audit` skill and/or `ecc:security-reviewer`
3. Fix CRITICAL issues before continuing
4. Rotate any exposed secrets
5. Review the codebase for similar issues
