# ADR-0003: Mainnet/testnet are separate stacks sharing one identity

- Status: Accepted
- Date: 2026-12-17

## Context

Tests need real chain activity without risking production funds or state.
Operators need one login and one PID across both networks, but the stacks must
not share a database or disk.

## Decision

- Two independent stacks (API, DB, chain data) on separate hosts: mainnet and
  testnet. Frontend origins are shared (`peridot.id`, `dashboard.peridot.id`);
  the mode switch chooses the API origin per page load.
- Identity tables (PID, passkey, profile, sessions) live only on the mainnet
  stack. Testnet proxies identity routes to mainnet and verifies other
  authenticated requests by introspection.
- Cross-stack sessions rely on `.peridot.id` cookie scope; testnet materialises
  bare shadow `Identity` rows by PID when a FK needs it.
- Reset policy and non-resettable registry rows are defined in
  [NETWORK_MODES.md](../NETWORK_MODES.md).

## Consequences

- A mainnet outage also blocks testnet login, while testnet data remains intact.
- Testnet writes must never depend on local copies of identity tables.
- Deployment and boot fail loudly when `PID_NETWORK` disagrees with the stage's
  host.
