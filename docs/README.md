# Documentation

Start with the [implementation plans](plan/README.md) for the approved identity,
external-wallet login, fiat access, embedded modal and usage-pricing direction.
Plans explicitly distinguish completed local work from unimplemented capabilities.

## Active references

| Document | Purpose |
|---|---|
| [Architecture and stack](ARCHITECTURE.md) | System boundaries, technologies and repository layout |
| [Database](DATABASE.md) | Data model and identity invariants; verify against Prisma schema |
| [Wallet data and market history](DATA_ARCHITECTURE.md) | Client caches, `/v1/market/*`, on-chain history sync and the fiat display feed |
| [Security](SECURITY.md) | Authentication, wallet trust boundaries and incident guidance |
| [Fiat ledger](FIAT_LEDGER.md) | Active internal balance and accounting model |
| [App payments](FIAT_PAYMENTS.md) | Checkout, payment events and refunds |
| [Relying-party sessions](RP_SESSIONS.md) | Session recipe and Live2Dev integration example |
| [Smart wallet specification](prds/PRD_v5.md) | Wallet specification; current code and contract whitepaper settle implementation status |
| [Contract whitepaper](../contracts/WHITEPAPER.md) | Canonical smart-account contract specification |

## Operations

- [Network modes](NETWORK_MODES.md)
- [Chain registry](CHAIN_REGISTRY.md)
- [Relayer runbook](RELAYER_RUNBOOK.md)
- [Relayer dashboards](RELAYER_DASHBOARDS.md)
- [Payment provider operations — internal](FIAT_LEDGER.md#payment-provider-operations-internal)
- [Retired hosts](RETIRED_HOSTS.md)
- [Database normalization audit](audits/2026-11-19-database-normalization.md)
- [Security regression evidence](security/ant860-poc/README.md)
- [Additional contract security evidence](security/ant868-b4-v5.md)

These references are retained because they support operation, recovery or security;
cleanup does not certify every historical statement as current production behavior.

## Canonical developer documentation

- Public guides: [apps/docs](../apps/docs/README.md), including
  [SDK usage](../apps/docs/sdk.mdx) and [authentication](../apps/docs/authentication.mdx).
- API contract: [OpenAPI](../packages/openapi/src/openapi.yaml).
- SDK package: [SDK README](../packages/sdk-js/README.md).
- Local setup: [repository README](../README.md).
- Deployment: [deployment runbook](../deploy/README.md).

Do not maintain a second manual endpoint list or copy the SDK guide here.

## Historical material

Historical specifications, decisions and a consolidated summary of superseded
references live in [archive](archive/README.md). They are excluded from the active
reading list. New implementation plans belong in `docs/plan/` as `.md` files.

## Agent integration

- [Implementation status, remaining stages and Binance developer setup](plan/07-agent-integration.md).
- [Engineering PRD and acceptance criteria](plan/PRD-Agent-Integration.md):
  requirements and audit baseline; the implementation plan tracks the selected delivery scope.
