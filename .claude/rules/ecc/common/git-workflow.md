# Git Workflow

> PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file.

## Branch Flow

Follow `AGENTS.md`:

- Everything flows `branch → dev → test → main`.
- No pull requests: merge locally, push `dev`, fast-forward `test` from `dev`, then promote `test` to `main` (`git push origin test:main`).
- Feature branches are short-lived and land in `dev`. Never open a PR unless the owner asks.
- `local` is a separate integration branch before `dev` (`local → dev → test → main`).
- Worktrees commit on their own branch, then `git local-ship` (`git push local HEAD:local`) so the parent dev server (`local`) hot-reloads. Never force-push `local`; the parent must be clean and pushes must be fast-forward.
- Commit only when asked; never commit secrets or `.env`-like files.

## Commit Message Format

```
<type>(<area>): <description>

<optional body>
```

Types: feat, fix, refactor, docs, test, chore, perf, ci. Match the repo's recent history style.

## Pull Requests

PRs are not part of this repo's flow. Only if the owner explicitly asks for one: analyze the commit history, summarize the change and verification, and include a test plan. Use `-u` when pushing a new branch.
