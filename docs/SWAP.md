# Swap / Buy (Solana)

Phase 1 covers crypto SPL tokens bought from the token detail screen using the
user's Solana smart account. Tokenized stocks, ETFs and xStocks stay without a
Buy action until compliance review.

## Revenue

- Integrator fee: `PID_SWAP_FEE_BPS` (default `50` = 0.5%, clamped 0–100),
  embedded in Jupiter Swap V2 `/build` via `platformFeeBps` + treasury ATA
  `feeAccount`. Fee is shown separately in the quote (amount + mint) and lands
  on-chain in the same swap transaction.
- Accepted fee coins are **SOL, USDC and USDT only**. The fee is charged in
  the accepted side of the pair (input, or output for SOL input / when the
  input is not accepted). Pairs with neither side in that set swap without a
  platform fee (`feeBps: 0`).
- Fee treasury owner: the existing SVM relayer wallet (`RELAYER_SVM_SECRET_KEY`);
  its ATA per fee mint is created lazily. `JUPITER_API_KEY` is server-side only.
  Swap is always enabled — there is no env feature flag to turn it off.
- No spread or trade-surplus capture; relayer/network fees stay under the
  existing signed fee-policy flow.

## Flow

1. `POST /v1/wallet/swap/quote` (authenticated) resolves the caller's active
   smart account (or, when `owner` is a linked Solana wallet credential of the
   identity, uses that external wallet as `taker`), asks Jupiter
   `/swap/v2/build` with the fee params, validates program allowlist/mints/
   signer delegation, and returns normalized quote calls with a 30-second
   `quoteId` (only smart-account quotes are stored for relay binding).
2. Wallet `BuyDrawer` shows pay-token choices from smart-account balances,
   received amount, fee, min received, price impact and route. The `/swap`
   screen picks the source provider (smart account or linked Phantom wallet).
3. Confirm signs one `execute_batch` (discriminator 36, V4 fee-capped domain)
   covering setup + swap + cleanup atomically; `POST /v1/wallet/execute-batch`
   validates `quoteId` against the stored call hash before relaying. For an
   external wallet, `pid-solana`'s `buildExternalSwap` assembles the quoted
   calls into one transaction and Phantom signs+broadcasts it directly.

## Program note

`execute_batch` is a new additive instruction (disc 36). Mainnet go-live still
requires deploying/auditing the Solana smart-account program and seeding the
`solana-mainnet` program contract.


## EVM / BSC swaps

The `/swap` screen also supports linked external EVM wallets (MetaMask / Phantom
EVM) on the chains KyberSwap Aggregator serves: `1` Ethereum, `56` BSC,
`8453` Base, `42161` Arbitrum, `137` Polygon, `10` Optimism (mainnet rows only).

- Quote endpoint: `POST /v1/wallet/swap/evm/quote` (`chainReference`, `tokenIn`,
  `tokenOut`, `amountIn`, `owner`). The owner must be a linked `evm` credential
  of the authenticated PID. The API calls KyberSwap `/routes` + `/route/build`
  server-side and returns normalized router calldata (`routerAddress`, `data`,
  `transactionValue`) plus expected/min output.
- Fee: the same `PID_SWAP_FEE_BPS` (default `50` = 0.5%) is applied in the
  input token via KyberSwap `feeAmount` + `isInBps=true` + `chargeFeeBy=currency_in`.
  The API verifies the provider response actually applied the requested fee
  receiver and bps before returning a quote.
- Fee recipient: `PID_EVM_SWAP_FEE_RECIPIENT` if set and valid; otherwise the
  address of `RELAYER_EVM_PRIVATE_KEY`, else the chain's dashboard EVM relayer
  key. Missing recipient while fee > 0 fails closed (`503`).
- Chain-scoped picker: both the Solana and EVM swap pickers show the chain logo
  as a badge on the token icon, state which chain the trade runs on, and only
  list/accept the opposite token from that same chain. Provider tabs live
  inside the picker modal (not on the swap screen), next to the search field's
  chain dropdown; switching provider/chain in the modal keeps the list scoped
  to that provider and chain.
- Client: `swapWithEvmWallet` switches the injected wallet to the chain, checks
  ERC-20 allowance and sends an exact `approve` transaction (waiting for it)
  when needed, then sends the router transaction. Success closes the screen,
  toasts, and invalidates the EVM balance/token caches for that chain + address.
- Explore / token detail `BuyDrawer`: `ExploreDetail.contracts` carries the
  per-network contract decimals; a token's Solana and supported EVM contracts
  become selectable targets. Solana targets use the Jupiter/Peridot path; EVM
  targets use the Kyber quote flow and linked MetaMask / Phantom EVM tabs, with
  a chain selector when the token exists on multiple supported EVM chains.
  Unpriced tokens accept a direct pay-token amount instead of requiring a USD
  conversion. Buy is disabled only while Explore detail is still loading.
- Not yet wired: Peridot EVM smart-account swaps (only linked external EVM
  wallets); the EVM smart account currently has activation/first-action paths.
