# Code Review Standards

> PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file. This is a supplement to the Arctis architecture skills and validators.

## When to Review

Review before completing a non-trivial change:

- After writing or modifying code
- Before committing to shared branches
- When security-sensitive code is changed (auth, payments, user data, contracts)
- When architectural changes are made

Pre-review requirements: relevant automated checks from `AGENTS.md` pass, and Arctis validators for touched apps pass.

## Review Checklist

- [ ] Code is readable and well-named
- [ ] Functions are focused; modules own the right layer/feature
- [ ] No deep nesting; errors handled explicitly
- [ ] No hardcoded secrets or credentials
- [ ] No `console.log` or debug statements left in production code
- [ ] Tests/checks exist for the changed behavior, placed where `AGENTS.md`/Arctis requires
- [ ] Arctis boundaries and `AGENTS.md` rules respected (web3.js layering, CoinGecko, UI tokens, contracts layout)

## Security Review Triggers

STOP and use the `security-audit` skill plus `ecc:security-reviewer` when touching:

- Authentication or authorization code
- User input handling
- Database queries
- File system operations
- External API calls
- Cryptographic operations
- Payment or financial code

## Review Severity Levels

| Level | Meaning | Action |
|-------|---------|--------|
| CRITICAL | Security vulnerability or data loss risk | **BLOCK** - must fix |
| HIGH | Bug or significant quality issue | **WARN** - fix before merge |
| MEDIUM | Maintainability concern | **INFO** - consider fixing |
| LOW | Style or minor suggestion | **NOTE** - optional |

## Agent Usage

ECC plugin reviewers are optional supplements: `ecc:code-reviewer`, `ecc:security-reviewer`, `ecc:typescript-reviewer`, `ecc:rust-reviewer`. They do not replace `node .agents/skills/frontend/scripts/validate-architecture.mjs apps/wallet` / `apps/dashboard`, the backend validator, or the repo tests.

## Review Workflow

1. Run `git diff` to understand changes
2. Check security checklist first
3. Review code quality and Arctis boundaries
4. Run relevant tests and architecture validators
5. Use an appropriate ECC reviewer agent for a deeper pass when warranted

## Common Issues to Catch

### Security

- Hardcoded credentials (API keys, passwords, tokens)
- SQL injection (string concatenation in queries)
- XSS vulnerabilities (unescaped user input)
- Path traversal (unsanitized file paths)
- Missing authentication/authorization checks
- Error messages leaking sensitive data

### Code Quality

- Unfocused large functions
- Deep nesting
- Missing error handling
- Unnecessary mutation
- Missing regression checks
- Cross-layer or cross-module imports

### Performance

- N+1 queries - use JOINs or batching
- Missing pagination or unbounded queries
- Missing caching where the repo already defines one

## Approval Criteria

- **Approve**: no CRITICAL or HIGH issues
- **Warning**: only HIGH issues
- **Block**: CRITICAL issues found

## Integration with Other Rules

- [testing.md](testing.md), [security.md](security.md), [git-workflow.md](git-workflow.md), [agents.md](agents.md)
- `.claude/skills/{backend,frontend,contracts,monorepo,security-audit}/SKILL.md`
