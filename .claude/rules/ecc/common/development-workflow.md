# Development Workflow

> This file extends [common/git-workflow.md](./git-workflow.md) with the process before git operations. PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file.

## Feature Implementation Workflow

0. **Understand first**
   - Read `AGENTS.md` and the matching Arctis skill (`backend`, `frontend`, `contracts`, `monorepo`) for the touched area.
   - Search the repository for existing implementations, helpers, and conventions before writing new code; reuse project primitives (`shared/`, `packages/ui`, `@peridotvault/pid-ui`, `packages/core`, existing SDK types).
   - Check existing docs/READMEs/skills. Use external docs only when local evidence is insufficient.
   - Prefer stdlib, native features, and already-installed dependencies over new ones.

1. **Plan when non-trivial**
   - For multi-file, architectural, contract, or risky changes, outline steps and verification before editing.
   - Identify the owning module/feature/chain root; do not invent new structure.
   - Skip heavyweight planning docs for small fixes.

2. **Implement with a check**
   - Follow the Arctis layer/ownership rules for the touched area.
   - Write the smallest runnable check that would catch the bug/regression (test, assert, or existing suite). TDD is optional.
   - Do not add abstractions, factories, or config for a single use.

3. **Code Review**
   - Review the diff against the checklist in [code-review.md](./code-review.md).
   - Address CRITICAL and HIGH issues. Use ECC reviewer agents as a supplement when useful.

4. **Commit & Push**
   - Follow the repository branch flow in [git-workflow.md](./git-workflow.md).
   - Use conventional commits matching history (`fix(area): ...`, `feat(area): ...`).

5. **Pre-Completion Checks**
   - Run the `AGENTS.md` verification commands for the touched area and Arctis validators.
   - Report commands run, failures, and anything not executed.
