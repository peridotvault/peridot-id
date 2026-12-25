---
name: monorepo
description: Coordinate architecture work across multiple frontend, backend, and game applications in a monorepo. Use when a change spans apps, shared packages, or repository-wide architecture checks; apply the Arctis frontend, backend, and game skills per application without imposing a monorepo tool or directory layout.
metadata:
  origin: Arctis
---

# Arctis Monorepo Architecture

Use this skill to coordinate work across applications. It defines no required package manager, build system, `apps/` layout, or cross-package dependency graph.

## When to Activate

- A change spans multiple applications, contracts, or shared packages in a monorepo.
- Coordinating frontend, backend, game, or contracts ownership per application.
- Deciding which application owns a shared contract or package before moving code.
- Running repository-wide architecture/validation commands across affected applications.

## During coding

1. Read the repository's `AGENTS.md` and inspect workspace manifests, application entrypoints, package boundaries, and existing validation commands. Classify applications by their code, not by directory names such as `app`, `api`, `admin`, or `web`.
2. For each affected frontend application, use the `frontend` skill and select its framework adapter and apply routing/feat/shared ownership within that application. For each affected backend application, use the `backend` skill and its module/layer rules. Backend and React SPA/Next.js tests stay outside application source; other frontend frameworks use their adapter test conventions. For each game application or engine-based dedicated server, use the `game` skill and its native engine layout and test conventions. Do not apply web folder or test-placement rules to games. If a required skill is unavailable, report that and follow the repository's essential architecture instructions; do not claim the missing skill was loaded.
3. Identify the owner of shared contracts or packages before moving code across applications. Prefer explicit, stable interfaces and the repository's existing package conventions. Shared game/service protocols must not pull client presentation, engine assets, or server internals into unrelated applications. Do not merge independent frontend feature boundaries across apps or invent a universal monorepo layout to resolve one change.
4. Keep changes scoped to the affected applications and packages. Preserve the existing build and dependency workflow unless the task calls for changing it.
5. Run each affected application's relevant lint, type-check, test, and architecture commands. Run the frontend validator with the appropriate profile for each supported React SPA/Next.js application; use native tooling and manual review for other frontend adapters and the backend validator for each affected backend application when available. The executable frontend/backend profiles enforce external tests for their covered application types; do not apply them to unsupported frameworks. For games, use the engine-specific compile/import, scene/asset, test, and build checks described by the game skill; it has no bundled executable validator. Report commands run, unresolved violations, and checks that could not run.

## Anti-Patterns

- Imposing a package manager, build system, `apps/` layout, or universal dependency graph the repository does not use.
- Classifying an application's role from its directory name instead of its code.
- Applying game rules to web apps or web folder/test rules to games; running executable validators on unsupported frameworks.
- Moving shared contracts or packages without naming their owner, or letting shared game/service protocols pull presentation, engine assets, or server internals into unrelated apps.
- Using a universal monorepo reorganization to solve a change scoped to one application.
- Claiming a skill was loaded or a check passed when it was unavailable or unrun.

For work confined to a single application, use its `frontend`, `backend`, or `game` skill directly. This skill adds coordination, not a replacement architecture for any application type.

## Related Skills

- [frontend](../frontend/SKILL.md)
- [backend](../backend/SKILL.md)
- [game](../game/SKILL.md)
- [contracts](../contracts/SKILL.md)
