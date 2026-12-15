# Explore: market discovery and xStocks metadata

Explore replaced Activity in the main navigation at `/explore`. There is no
global `/activity` screen; transaction history lives on each token's detail
screen and Rupiah activity lives on Money.
Clicking a feed row opens the token detail screen (`/token/<CoinGecko ID>`);
assets not held in the wallet show no Your Balance section.

The Explore page has no search box and no page-level tabs. It is three stacked
sections:

- **Explore Markets** — all asset classes combined. Tabs are Trending, Losers
  and Volume; at most five rows show.
- **Stocks** — tokenized stocks including xStocks, at most five rows. The
  heading opens `/stocks`, which lists the same combined set with Load more.
- **ETFs** — tokenized ETFs, at most five rows. The heading opens `/etfs`,
  which lists the same set with Load more.

Each row shows the asset's primary chain at the bottom right (for example
Solana, BNB Chain, Ethereum or Bitcoin).

## Data sources and boundaries

All market prices, changes, cap, volume, trends, chains and provider categories
come from CoinGecko via the server. Verified category IDs (2026-12-15):
`tokenized-stock`, `tokenized-exchange-traded-funds-etfs`, `xstocks-ecosystem`.
The `tokenized-stock` category includes xStocks entries, so Stocks shows both
tokenized stocks and xStocks; xStocks are not a separate tab. All lists CoinGecko's
market catalog; Stocks/ETFs are tokenized instruments, not stock-exchange quotes
or an entitlement to shareholder rights. All is deliberately not labeled Crypto
because provider market listings can contain tokenized assets too.

Chain labels come from `coins/list?include_platform=true` (cached in API memory
for six hours). Native coins map by id; multi-chain tokens prefer a chain the
wallet knows in the order Solana, Ethereum, BNB Chain, Base, Arbitrum, Optimism,
Polygon. A failed chain lookup never fails the feed; `chain` stays `null`.

xStocks is integrated as a **read-only metadata enrichment**, not a second price
provider. For an entry with the provider's xStocks category, the server reads
`https://api.xstocks.fi/api/v2/public/assets/<symbol>`. Issuer metadata is shown
only if its CoinGecko ID matches or a deployment's chain and address match the
provider's metadata. A conflicting explicit issuer CoinGecko ID is rejected.
Solana addresses are case-sensitive. Missing/mismatched metadata stays unverified.
A matching issuer entry is not a collateral audit or a trading entitlement.

Public API reads were verified live: category listing, an xStocks market page,
CoinGecko NVIDIA xStock metadata, and issuer NVIDIA xStock metadata. The NVIDIA
entry had a null issuer CoinGecko ID, and enrichment matched by chain contract.
No live-price figures are embedded in production code or test fixtures.

Sources:
- [CoinGecko market endpoint](https://docs.coingecko.com/reference/coins-markets)
- [CoinGecko search](https://docs.coingecko.com/reference/search-data)
- [CoinGecko coin metadata](https://docs.coingecko.com/reference/coins-id)
- [xStocks public metadata API](https://docs.xstocks.fi/apis/openapi/assets)
- [xStocks instrument disclosures](https://docs.xstocks.fi/docs/frequently-asked-questions)

## Routes and caching

- `GET /v1/market/explore?scope=all|stocks|etfs|xstocks&page=1&order=market_cap_desc|volume_desc|trending|losers&q=...`
  returns assets plus `chain`. Page bounds are 1–1000. `trending` follows
  CoinGecko's trending search order (up to 15 items, `hasMore=false`). `losers`
  ranks the largest 250 listed assets by 24h change ascending and returns five.
  `volume_desc` returns the provider's 24h-volume order. The wallet no longer
  exposes search; `q` remains API-only (`scope=all`, 64 characters maximum, up
  to 250 CoinGecko matches). Empty search results return an empty page and must
  not cause an unfiltered market request.
- `GET /v1/market/explore/:id` returns bounded metadata, reported contracts
  (all CoinGecko platforms), categories, available market values and optional
  matched issuer metadata. The token detail screen reads it for Explore-only
  assets: the detail shows the primary chain's contract and clicking it opens
  a popover with the contract address on every chain.
- `GET /v1/market/history` accepts a plain CoinGecko id as well as the held-token
  forms, so Explore-only token detail charts render their price history.
- Feed pages: API memory/inflight coalescing + existing Postgres market cache,
  TTL five minutes; browser cache five minutes. Failed refreshes may return
  at-most-one-day-old server data marked stale without changing its fetched time.
- Asset metadata: one-hour server/browser TTL. Issuer failure leaves CoinGecko
  metadata readable and unverified; issuer throttling cannot cool down CoinGecko.
- Existing provider concurrency/rate-limit handling and endpoint IP throttles
  apply. No new secrets or DB schema changes. Pro credentials use only the Pro
  host; otherwise the existing Demo/keyless CoinGecko route is used. CoinGecko
  credentials are never sent to the issuer or browser.

This is paginated catalog access, not wholesale ingestion of all CoinGecko data,
Onchain DEX listings, private endpoints, paid-only services or licensed datasets.
Search/ranking coverage depends on upstream availability and subscription limits.
No alternate market-data provider is introduced on failure.

## Feed semantics

Explore Markets tabs: Trending is CoinGecko's trending list; Losers is the
largest 250 listed assets sorted by 24h change ascending (missing changes sort
last, five returned); Volume is the provider's 24h-volume order. Stocks and ETFs
use market cap order. Rows are capped at five per Explore section; `/stocks`
loads 50 at a time and deduplicates repeated IDs. Price change is not user PnL;
no cost-basis or realized-profit claim is made.

Seven-day sparklines are provider price arrays with no invented timestamp labels.
Token capitalization is labeled as token cap, not underlying company value.
Contract/category discovery does not automatically register a wallet asset or
activate transfers, issuance, redemption, buy/sell or RFQ flows.

## Verification

Unit checks cover provider query/auth boundaries, stale/coalesced cache reads,
missing data, issuer matching, empty search behavior, sorting, pagination merge,
and route vocabulary. Local authenticated end-to-end verification remains
limited when the API/session bootstrap is unavailable; a temporary component
preview is not a substitute for authenticated integration testing.
