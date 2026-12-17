# ADR-0004: CoinGecko Onchain is the market-data source, served through the API

- Status: Accepted
- Date: 2026-12-17

## Context

Wallet screens need prices, market metadata, token discovery and transaction
history. Provider credentials and hosts must stay server-side, and adding a
second provider per capability causes silent divergence and rate-limit bugs.

## Decision

- CoinGecko Onchain is the primary source for token quotes, market metadata,
  price history and transfer/trade feeds. Clients never call provider hosts;
  they read `/v1/market/*`, and the API proxies logos and assets.
- One provider per capability. Blockscout, when configured, is only an ERC-20
  holdings/logo fallback without a Pro key, never a transfer-history source.
- Provider responses are normalized behind `MarketProvider`; missing/failed
  quotes stay missing, never zero-priced. Client caches carry source and
  freshness and are persisted by tier in IndexedDB.
- Credentials (`COINGECKO_PRO_API_KEY`, optional `COINGECKO_DEMO_API_KEY`) live
  in Infisical `/apps/api` for every environment, forwarded by compose.

## Consequences

- History feeds require the Pro key; without it only chain RPC balances remain.
- Provider outages degrade to stale cached data, and cache invalidation must
  follow mutations so portfolios do not keep old snapshots.
- Canonical behavior and limits are documented in
  [DATA_ARCHITECTURE.md](../DATA_ARCHITECTURE.md).
