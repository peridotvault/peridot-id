---
name: frontend
description: Apply Arctis Frontend Architecture when implementing, refactoring, or reviewing React, Next.js, Vue, Nuxt, SvelteKit, Angular, or other frontend applications. Map strict composition/features/shared ownership onto official framework conventions and select only supported architecture checks.
metadata:
  origin: Arctis
---

# Arctis Frontend Architecture

**Composition connects. Features implement. Shared provides primitives. Frameworks determine physical layout.** Apply independently to each frontend application.

## When to Activate

- Implementing, refactoring, or reviewing a frontend app in React, Next.js, Vue, Nuxt, SvelteKit, Angular, or another UI framework.
- Deciding where a screen, feature, shared primitive, hook, or route entrypoint belongs.
- Checking frontend import boundaries, URL-driven navigation, overlays, or test placement.
- Selecting a framework adapter or running frontend architecture validation.

## Before coding

1. Read the project's AGENTS.md and inspect framework/version, router mode, source roots, generated files, aliases, runtime boundaries, and validation commands. Vite is build tooling and Tauri is a host, not an architecture profile.
2. Use [framework selection](references/structure.md) to load the most specific adapter: [React](references/frameworks/react.md), [Next.js](references/frameworks/nextjs.md), [Vue](references/frameworks/vue.md), [Nuxt](references/frameworks/nuxt.md), [SvelteKit](references/frameworks/sveltekit.md), [Angular](references/frameworks/angular.md), or [other](references/frameworks/other.md).
3. Read [boundaries](references/boundaries.md) for dependency rules, [routing](references/routing.md) for composition, [navigation](references/navigation.md) for URL-driven screens, overlays, transitions, and app-shell hosting, [testing](references/testing.md) for test conventions, and [enforcement](references/enforcement.md) before running checks.

## During coding

- Follow official framework conventions first. Adapters label Arctis-specific ownership mappings and defaults. Preserve an existing equivalent layout; do not force pages, app, routes, or src on every framework.
- Keep features isolated. Dependencies flow composition → features → shared, with composition → shared allowed. No cross-feature, reverse, or circular dependencies, including aliases, re-exports, templates, injection, and auto-imports.
- Keep route entrypoints thin. Native/generated routing replaces manual registration where the framework requires it. Use only the adapter's explicit composition exceptions; never import another ordinary page for reuse.
- Drive screens from the URL. Keep one route mounted at a time, push for forward and pop for back, and bind overlays to a search parameter or overlay route so they unmount when it disappears. Add PWA, service worker, and safe-area concerns only when the product explicitly targets an installable app or webview. Read [navigation](references/navigation.md).
- Shared stays feature-independent. Create only needed files and directories; do not move domain behavior into shared to evade boundaries.
- Preserve server/client, public/static, configuration, and generated-code boundaries. Test placement follows the adapter; React/Next external-test rules are not universal.

## Anti-Patterns

- Cross-feature imports, reverse imports from shared into features/composition, or cycles through aliases, re-exports, templates, or injection.
- Importing one page from another to reuse UI instead of extracting a shared primitive or feature module.
- Applying the React SPA `pages/feat/shared` tree to Next.js, Vue, Nuxt, SvelteKit, Angular, Tauri, or game UI without the matching adapter.
- Treating Vite or Tauri as a UI framework profile, or letting unparsed framework files pass through the TypeScript validator unnoticed.
- Moving domain behavior into `shared/` to dodge feature boundaries.
- Claiming a frontend validator passed when it was skipped, limited, or run on an unsupported profile.

## Before completion

Use supported executable profiles only; other adapters require native tooling and explicit manual architecture review. Run relevant available lint/type/build/tests. Report framework/version, selected adapter, checks run, violations, and coverage limits. Never claim a TypeScript scan validates unparsed framework files or that documented adapters were runtime-tested.

## Related Skills

- [backend](../backend/SKILL.md) — API/session/payment contracts the frontend talks to.
- [game](../game/SKILL.md) — engine-native UI and game runtimes.
- [monorepo](../monorepo/SKILL.md) — coordinating changes across apps and shared packages.
