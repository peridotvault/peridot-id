# Historical documentation

These files are retained for traceability, not current implementation instructions.
Use the [active documentation](../README.md) and [current plans](../plan/README.md).

| Document | Why archived |
|---|---|
| [ux-audit-scope-ANT-330.md](<ux-audit-scope-ANT-330.md>) | Task-specific historical audit scope; retained for traceability. |
| [FUTURE_UNIFIED_LEDGER.md](<FUTURE_UNIFIED_LEDGER.md>) | Frozen provider-specific migration proposal, not an approved current migration. |
| [business_model-onchain.md](<business_model-onchain.md>) | Earlier transaction-only revenue model; current identity/MAU direction is in docs/plan. Historical fee assumptions are not changed by this move. |
| [prds/PRD_v4(done).md](<prds/PRD_v4(done).md>) | Completed historical architecture with superseded identity/account model. |
| [prds/PRD_v6.md](<prds/PRD_v6.md>) | Historical provider-ledger architecture; active fiat uses the internal ledger. |

## Superseded reference summary (consolidated 2026-12-01)

The old manual API list and SDK snippets duplicated maintained references and
included obsolete wallet descriptions. Use the [OpenAPI contract](../../packages/openapi/src/openapi.yaml),
[SDK README](../../packages/sdk-js/README.md) and [public SDK guide](../../apps/docs/sdk.mdx).
The old API audit (2026-10-28) reported incomplete OpenAPI coverage for batch,
PID reports, auth extras, wallet execution, fiat administration and registry/admin
routes. That gap is historical evidence, not resolved by this cleanup: check
controllers when a route is absent and verify coverage before claiming parity.

The old roadmap mixed completed foundation work with unapproved social/gaming,
extension, guardians and ecosystem ideas. It is replaced by the
[current plans](../plan/README.md), not a commitment to those ideas.
Mainnet rollout, external audit and upgrade-authority custody remain release
concerns governed by the [contract whitepaper](../../contracts/WHITEPAPER.md).
Its historical EVM/SVM session notes are not a fresh security or deployment certification.
