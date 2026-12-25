# Agent Orchestration

> PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file. Arctis skills are the architecture authority; ECC agents are supplementary.

## Available Agents

ECC agents ship with the `ecc@arctis-skills` plugin (bundled by `arctis@arctis-skills`), not in `~/.claude/agents/`. Invoke through the Agent tool with a plugin-scoped `subagent_type`:

```text
Agent(subagent_type: "ecc:code-reviewer", prompt: "...")
```

| Agent | Purpose | When to Use |
|-------|---------|-------------|
| ecc:planner | Implementation planning | Large multi-file changes |
| ecc:architect | System design | Architectural decisions |
| ecc:code-reviewer | Code review | After non-trivial code changes |
| ecc:security-reviewer | Security analysis | Security-sensitive changes |
| ecc:build-error-resolver | Fix build errors | Build/typecheck failures |
| ecc:refactor-cleaner | Dead code cleanup | Code maintenance |
| ecc:typescript-reviewer | TS/JS review | TypeScript changes |
| ecc:rust-reviewer | Rust review | Rust changes (host crates; on-chain rules from `contracts` + `AGENTS.md` still win) |
| ecc:doc-updater | Documentation | Doc updates |

For the full roster, see `/ecc:ecc-guide`. Before spawning an ECC agent for architecture or framework work, load the matching Arctis skill; the agent's findings must respect the repo's architecture validators and `AGENTS.md`.

## When to Use Agents

- Use agents when the task is large, parallelizable, or benefits from an independent review pass.
- Do not spawn agents for trivial edits or when the work fits in one context; do not re-delegate a task already sized for a single agent.
- Independent operations may run in parallel.

## Delegation Completion Contract

1. **Your final message IS the deliverable.** Never end a turn with "waiting for background agents"; ending the turn while children run orphans their results.
2. **If you delegate, you own collection.** Wait for results, integrate them, then return. Fire-and-forget delegation is forbidden.
3. **Decompose only when the work cannot fit in one context.**

## Multi-Perspective Analysis

For complex, high-risk problems, split roles:
- Factual reviewer
- Senior engineer
- Security/contract expert
- Consistency/boundary reviewer
