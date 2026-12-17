# ADR-0006: External Solana holdings are read server-side

- Status: Accepted
- Date: 2026-12-17

## Context

The web wallet shows linked external wallets next to the smart account.
Browser-facing public Solana RPCs block or reject `getTokenAccountsByOwner`
(e.g. publicnode returns `Request blocked`; the official endpoint rejects
browser origins), and silently treating that failure as an empty token list
hides purchased tokens from the portfolio.

## Decision

- The API exposes an authenticated read endpoint
  `GET /v1/wallet/solana-assets?address=...&chainReference=...`.
- The server reads the address's SOL balance and SPL/Token-2022 token accounts
  with the registry RPC list, including failover targets reachable server-side.
- SDK `solanaAssetsOf` calls this endpoint. Token-discovery failures are
  returned as a partial result (`tokensIncomplete`), never cached as a complete
  empty result.
- The chain registry must carry a working server-side RPC for Solana mainnet
  (`solana-mainnet.rpcUrls`, with the official endpoint appended as failover).

## Consequences

- External wallet holdings depend on API availability, not browser RPC CORS,
  but the client still signs nothing with the server.
- Mutations invalidate `wallet.assets:<address>` and trigger a portfolio
  refresh; a failed token read retries rather than sticking in cache.
- The registry contract is documented in
  [CHAIN_REGISTRY.md](../CHAIN_REGISTRY.md); client cache rules are in
  [DATA_ARCHITECTURE.md](../DATA_ARCHITECTURE.md).
