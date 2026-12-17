# ADR-0005: Jupiter swap quotes with server binding and lazy fee ATA

- Status: Accepted
- Date: 2026-12-17

## Context

The wallet needs Solana swaps without shipping provider keys or trusting
arbitrary client-built instructions. The integrator fee must be charged on the
accepted side of the pair and must not require an upfront company-funded fee
account. External wallets sign and broadcast their own transaction, while the
smart-account path submits a server-validated batch.

## Decision

- The API quotes through Jupiter `/swap/v2/build`, normalizes/validates
  programs, mints, and signer delegation, and returns one quote bound to a
  30-second `quoteId` and call hash for smart-account execution.
- Token identity is always the mint (or stable asset key), never the display
  symbol; clients reject a quote whose `outputMint` differs from the selected
  asset.
- Integrator fee: `PID_SWAP_FEE_BPS` (default 50 bps, clamped 0–100), only on
  SOL/USDC/USDT sides, embedded via `platformFeeBps`/`feeAccount`.
- The fee treasury is the existing SVM relayer wallet. Its fee ATA is created
  lazily; the one-time idempotent ATA creation is prepended to the swap quote
  batch and paid by the swapper, not by pre-funding the relayer.

## Consequences

- Smart-account quotes are stored server-side until expiry and bound to the
  exact calls; external-wallet quotes are not replayed through the relayer.
- Arbitrary RPC failures or fee-account creation failures fail the swap
  cleanly, and the UI closes on success with a toast plus portfolio refresh.
- Details: [SWAP.md](../SWAP.md) and [NETWORK_MODES.md](../NETWORK_MODES.md).
