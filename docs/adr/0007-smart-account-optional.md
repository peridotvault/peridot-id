# ADR-0007: Smart account is optional for linked-wallet users

- Status: Accepted
- Date: 2026-12-17

## Context

Not every identity has a smart-account row or deployed program yet, and users
who only connect an external wallet (e.g. Phantom) must still be able to sign
in, see balances, send, swap and view history. A setup failure on the
smart-account path must not trap the user in onboarding.

## Decision

- Linked Solana/EVM wallets are first-class sources. Provisioning and wallet
  setup treat smart-account row creation as best-effort, never a login gate.
- SDK reads (`balance`, `tokens`, `nfts`, `history`, address lookup) handle a
  missing smart account and return empty/null results; history sync watches
  linked Solana addresses when present.
- Referral and portfolio identity still use the same PID; the smart account is
  one provider under that identity, not its prerequisite.

## Consequences

- The wallet must render wallet-only portfolios and never require a passkey
  just to view linked balances.
- When the mainnet smart-account program is deployed, existing identities keep
  their linked wallets and can add the smart-account provider later.
