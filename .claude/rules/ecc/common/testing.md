# Testing Requirements

> PeridotID overrides in [00-pid-overrides.md](../00-pid-overrides.md) win over this file. There is no 80% coverage gate and TDD is not mandatory.

## What to Test

- Add or update the smallest runnable check that proves the changed behavior (existing suite, assert-based self-check, or a focused test) for non-trivial logic.
- Trivial one-line changes need no new test.
- Follow the verification commands and test layout in `AGENTS.md` and the matching Arctis skill:
  - API: `pnpm --filter @peridotvault/pid-api exec jest`; specs in `apps/api/tests/`, never `src/`.
  - EVM: `forge test --root contracts/evm`; tests mirror `test/<product>/`.
  - SVM/Stellar: workspace `cargo test` plus the integration/session scripts listed in `AGENTS.md`.
  - Frontend: follow the Arctis frontend adapter; do not add a new test runner or Playwright for ECC.
- Do not silently disable, suppress, or weaken checks; report commands run and failures.

## Test-Driven Development (optional)

When practical:
1. Write a failing check (RED)
2. Write minimal implementation (GREEN)
3. Refactor (IMPROVE)

Skip the strict loop for exploratory fixes, but leave one check behind for non-trivial logic.

## Troubleshooting Test Failures

1. Check test isolation
2. Verify mocks/fixtures
3. Fix implementation, not tests (unless tests are wrong)
4. Use `ecc:tdd-guide` only if additional help is useful

## Test Structure (Arrange-Act-Assert)

Prefer Arrange-Act-Assert:

```typescript
test('calculates similarity correctly', () => {
  // Arrange
  const vector1 = [1, 0, 0]
  const vector2 = [0, 1, 0]

  // Act
  const similarity = calculateCosineSimilarity(vector1, vector2)

  // Assert
  expect(similarity).toBe(0)
})
```

### Test Naming

Use descriptive names that explain the behavior under test:

```typescript
test('returns empty array when no markets match query', () => {})
test('throws error when API key is missing', () => {})
test('falls back to substring search when Redis is unavailable', () => {})
```
