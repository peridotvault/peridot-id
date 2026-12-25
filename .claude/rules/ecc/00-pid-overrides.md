# PeridotID overrides (ECC)

Applies to every ECC rule under `.claude/rules/ecc/`. When instructions conflict, this precedence wins:

1. Root `AGENTS.md` and repository/CI guards.
2. Arctis skills in `.claude/skills/` (symlinks into `.agents/skills/`).
3. This file.
4. ECC `common/` rules.
5. ECC `typescript/` rules.

ECC is supplementary. It never overrides Arctis architecture, `brand.md`, or the repo run book.

## Arctis match

| Work | Load first (authority) | ECC supplement (optional) |
|------|------------------------|---------------------------|
| `apps/api` backend | `backend` skill + `validate-architecture.mjs apps/api` | `ecc:nestjs-patterns`, `ecc:prisma-patterns`, `ecc:postgres-patterns`, `ecc:typescript-patterns` |
| `apps/wallet`, `apps/dashboard` | `frontend` skill, then its framework adapter; plus `ui-sdk`, `frontend-design-guidelines`, `brand-design`, `design-taste`, `number-formatting`, `page-load-animations`, `web-design-guidelines` | `ecc:react-patterns`, `ecc:react-performance`, `ecc:motion-*` only when they do not contradict the Arctis/UI rules |
| `contracts/evm`, `contracts/svm`, `contracts/stellar` | `contracts` skill + `AGENTS.md` chain commands | `ecc:rust-patterns` (host-side Rust only), `ecc:evm-token-decimals` |
| Cross-app change | `monorepo` skill | — |
| Security review | `security-audit` skill | `ecc:security-review` / `ecc:security-scan` (never replace Arctis review) |
| UI work | `ui-sdk` + `frontend-design-guidelines` | — |

ECC plugin skills (`ecc:*`) and agents come from the ECC plugin bundled by Arctis (`ecc@arctis-skills`, a dependency of `arctis@arctis-skills`). Do not copy ECC skills into `.claude/skills/`; that directory is reserved for Arctis symlinks. Use `ecc:*` agents (`ecc:code-reviewer`, `ecc:typescript-reviewer`, `ecc:rust-reviewer`, `ecc:security-reviewer`, `ecc:planner`) as extra reviewers, not as architecture authority, and do not spawn them for trivial tasks.

## Repo overrides

- **Git flow:** short-lived branch → `local` → `dev` → `test` → `main`, local merges only; no PRs unless the owner asks. Worktrees commit and run `git local-ship` (`git push local HEAD:local`). Never force-push `local`.
- **Identity/naming:** follow `AGENTS.md` naming (`pid`, `peridot_id`, `PeridotID`, `@peridotvault/pid-*`). ECC examples using generic names do not apply.
- **Verification:** run the commands in the `AGENTS.md` Verification section for the touched area (Jest, Forge, `cargo test`, integration/session scripts, `pnpm typecheck`) plus the Arctis architecture validators. There is no 80% coverage gate; do not add `cargo llvm-cov`, coverage thresholds, or new test frameworks for ECC.
- **Test placement:** API specs live in `apps/api/tests/`, never `apps/api/src/`. Frontend tests follow the Arctis frontend adapter; contract tests mirror the product owner (`contracts/evm/test/<product>/`, SVM/Stellar workspace tests). TDD is optional; write the smallest check that would catch the regression.
- **Frontend:** Arctis frontend + `ui-sdk` + `brand.md` win over ECC React/web guidance (dark-only, token/radius rules, `BottomSheet`, `NumberField`, `confirm()` from `@ui-sdk/react/alert-dialog`). Do not add Playwright or a second test runner unless the app already uses it.
- **Backend:** module boundaries (`modules/<identity|profile|money|platform>/{api,schemas,services,repositories}/<domain>/`), layer direction, shared HTTP error envelope, and Prisma migration rules come from `backend` + `AGENTS.md`; ignore generic ECC repository/API-envelope examples that differ.
- **Market data:** CoinGecko is the only transfer/trade provider; Blockscout only as ERC-20 holdings fallback; provider keys stay server-side. ECC examples do not override this.
- **Secrets:** Infisical Cloud (`peridot-id-uf-w9`) with envs `dev`/`test`/`main`; never write secrets to `.env` examples, docs, or client code. Follow the split in `AGENTS.md`.
- **Contracts:** SVM is Pinocchio 0.10.2 with `solana-address =2.1.0`, rustc 1.84 MSRV; use the 2.3.13 Solana toolchain; no `sol_sha256` syscall; use pure-Rust `src/sha256.rs`. Do not apply ECC Rust `thiserror`/`anyhow`/`cargo llvm-cov` advice to on-chain crates.
- **Hooks:** project-local rules only; the ECC `minimal` hook profile is user-scope. Do not add per-project hook config here.
