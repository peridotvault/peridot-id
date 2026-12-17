# Architecture Decision Records

ADRs capture decisions that shape system boundaries, data ownership, trust
models, or cross-package contracts. They explain **why**; implementation detail
stays in the linked docs and code.

Status values: `Proposed`, `Accepted`, `Superseded by ADR-NNNN`, `Deprecated`.

## Records

| ADR | Title | Status |
|---|---|---|
| [0001](0001-passkey-smart-account-authority.md) | Passkey authority for non-custodial smart accounts | Accepted |
| [0002](0002-pid-single-identity.md) | PID as the single permanent identity key | Accepted |
| [0003](0003-network-modes-one-identity.md) | Mainnet/testnet are separate stacks sharing one identity | Accepted |
| [0004](0004-coingecko-onchain-market-data.md) | CoinGecko Onchain is the market-data source, served through the API | Accepted |
| [0005](0005-jupiter-swap-quotes-and-lazy-fee-ata.md) | Jupiter swap quotes with server binding and lazy fee ATA | Accepted |
| [0006](0006-server-side-external-solana-assets.md) | External Solana holdings are read server-side | Accepted |
| [0007](0007-smart-account-optional.md) | Smart account is optional for linked-wallet users | Accepted |

## Writing a new ADR

1. Copy [0000-template.md](0000-template.md) to `NNNN-short-slug.md` (next number).
2. State the context and constraints, the decision, and the consequences
   (including what becomes harder and any follow-up).
3. Link the document that carries the operational contract (e.g.
   [NETWORK_MODES.md](../NETWORK_MODES.md), [DATA_ARCHITECTURE.md](../DATA_ARCHITECTURE.md)).
4. Add it to the table above. Do not rewrite an accepted ADR to reverse it; write
   a new ADR superseding it and update the old status.
