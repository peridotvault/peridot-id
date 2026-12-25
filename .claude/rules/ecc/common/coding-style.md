# Coding Style

> PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file.

## Immutability (default)

Prefer creating new objects over mutating existing ones:

```
WRONG:  modify(original, field, value) → changes original in-place
CORRECT: update(original, field, value) → returns new copy with change
```

Rationale: immutable data prevents hidden side effects and makes debugging easier. Storage/ORM/stateful APIs and language idioms (for example Rust) may require mutation; follow the language rule and Arctis skill there.

## Core Principles

### KISS (Keep It Simple)

- Prefer the simplest solution that actually works
- Avoid premature optimization
- Optimize for clarity over cleverness

### DRY (Don't Repeat Yourself)

- Extract repeated logic into shared functions or utilities
- Avoid copy-paste implementation drift
- Introduce abstractions when repetition is real, not speculative

### YAGNI (You Aren't Gonna Need It)

- Do not build features or abstractions before they are needed
- Avoid speculative generality
- Start simple, then refactor when the pressure is real

## File Organization

- High cohesion, low coupling
- Keep source files focused; extract modules when a file becomes hard to navigate
- Test, generated, and vendored files are exempt from soft size ceilings
- Organize by feature/domain per the Arctis skill; never invent a folder layout over it

## Error Handling

- Handle errors explicitly at every level
- Provide user-friendly error messages in UI-facing code
- Log detailed error context on the server side
- Never silently swallow errors
- Map domain errors to the repository's shared HTTP error envelope (Arctis backend)

## Input Validation

- Validate all untrusted input at the trust boundary
- Use schema-based validation where available (Zod in this repo)
- Fail fast with clear error messages
- Never trust external data (API responses, user input, file content)

## Naming Conventions

- Descriptive names: the name says what the thing holds or does, without a comment
- Boolean names read clearly as claims
- Constants and types visually distinct where the language convention draws that line
- Follow `AGENTS.md` naming (`pid`, `peridot_id`, `PeridotID`, `@peridotvault/pid-*`)

## Code Smells to Avoid

- **Deep nesting**: prefer early returns once branches start stacking
- **Magic numbers**: use named constants for meaningful thresholds, delays, and limits
- **Long functions**: split into focused pieces with clear responsibilities

## Code Quality Checklist

Before marking work complete:
- [ ] Code is readable and well-named
- [ ] Functions are focused
- [ ] Files are focused
- [ ] No deep nesting
- [ ] Proper error handling
- [ ] No hardcoded values (use constants or config)
- [ ] Prefer immutable updates where idiomatic
