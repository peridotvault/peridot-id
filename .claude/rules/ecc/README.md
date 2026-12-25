# ECC project rules (PeridotID)

Project-local ECC rule subset, matched to this repo's Arctis skills and `AGENTS.md`. Source: `ecc-universal` 2.2.3 (`rules/`). The ECC plugin bundled by Arctis (`ecc@arctis-skills`) supplies ECC skills/agents/commands; rules are not shipped by the plugin, so they live here.

## Installed

- `00-pid-overrides.md` — precedence, Arctis skill map, repo-specific overrides (read this first).
- `common/` — adapted ECC common rules that fill gaps: agents, coding style, code review, development workflow, git workflow, security, testing.
- `typescript/` — path-scoped (`**/*.ts`, `**/*.tsx`, `**/*.js`, `**/*.jsx`) rules for the monorepo: coding style, patterns, security, testing.

## Deliberately omitted

- `common/hooks.md`, `common/performance.md`, `common/patterns.md` — stale tooling/model assumptions and generic patterns that conflict with Arctis or the repo.
- `typescript/hooks.md` — no project-scoped hooks.
- `react/`, `web/` — Arctis `frontend` + `ui-sdk` + `brand.md` are authoritative; ECC copies would duplicate and contradict them.
- `rust/` — on-chain SVM constraints (no_std, Pinocchio, MSRV, no std error crates) conflict with ECC's generic Rust advice; `contracts` + `AGENTS.md` cover it.
- `python/`, `golang/`, `angular/`, `vue/`, etc. — not used in this repo.
- ECC skills — stay in the bundled plugin (`ecc@arctis-skills`); `.claude/skills/` stays Arctis-only.

## Updating

Manual by design (same as ECC's selective-install guidance). Re-copy a file from the installed `ecc-universal` package only after re-checking it against `00-pid-overrides.md`.
