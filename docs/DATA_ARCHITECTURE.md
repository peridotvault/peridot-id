# Wallet data and market history

The wallet uses React, Zustand for reactive preferences/source selection and market freshness, and Dexie for durable display data. Zustand does not replace IndexedDB or server authority. No query library or external cache service was added.

## Sources of truth

- Crypto balances and transactions: the selected chain RPC. Display history is a reconstructable device cache, never signing authority.
- Fiat balance and settlement: the existing PostgreSQL fiat ledger and corroborated DOKU flow. The display feed does not replace balance replay or journal export.
- Quotes and historical prices: the Nest market service normalizes provider output into internal asset identifiers, source, observation time and freshness. These are display prices, not execution quotes.
- Portfolio chart: values observed on this device, saved in five-minute buckets per PID, network, source selection and chain selection. The span before the first observation is filled from price history priced at current holdings (`estimateHistory`); observed points win their bucket. Both inputs are resampled onto one fixed tick grid per range (`RANGE_STEP`: 10 min / 1 h / 4 h / 3 d) so the chart never jumps between provider granularities. The estimate is not a historical balance — deposits/withdrawals before the first observation are not represented. Deposits/withdrawals affect the observed part; the chart is not profit/loss.

## Market API

`GET /v1/market/quotes?assets=coin:sol,coin:usdc` accepts up to 30 assets. Native IDs: `coin:sol`, `coin:usdc`, `coin:eth`, `coin:bnb`, `coin:mon`; Solana tokens: `solana:<mint>`. Returns `quotes` and explicit `missing` IDs. Each quote includes `source`, `observedAt` in milliseconds and `stale`.

`GET /v1/market/history?asset=coin:sol&days=7` accepts 1–365 days for supported native assets. Returns USD `[timestampMs, price]` samples. Resolution buckets: five minutes for one day, hourly up to 90 days, daily for longer windows. Granularity cannot exceed upstream coverage. Existing buckets are upserted with correction overlap; the service refreshes a tail once initial coverage exists. Archive rows survive cache expiry and API restarts. Public history requests remain bounded to one year; no claim is made that an upstream public plan provides older data.

Quotes refresh after five minutes. History refreshes after 15 minutes for 1–7 days and six hours for longer windows. Stored responses are served immediately while revalidating. Requests coalesce per asset; provider calls have bounded concurrency, eight-second timeouts and 429 cooldown. Missing/failed quotes never become fresh zero prices. A cold outage returns unavailable; a warm outage retains source timestamps and reports stale. Request refresh is demand-driven, not a continuously running market collector.

`MarketProvider` is the substitution boundary. `CoinGeckoProvider` currently implements it, with GeckoTerminal for Solana token quotes. Provider IDs, URLs and credentials live on the API. A second provider is not configured automatically. Add an adapter implementing the same internal contract and select its Nest DI binding; preserve asset identity, resolution and source metadata when changing feeds.

## Client cache and history

- Wallet private read keys include network and verified PID. Rows come in three tiers: `session` (belongs to its writing tab), `device` (survives restarts, still keyed by the verified PID, dropped on logout/account switch and pruned after 7 days) and `local` (public slow-moving data). The remembered PID lives in `localStorage`, so a reopened installed app reads its own rows without a fresh network round-trip. Clearing is split by intent: `clearApiCache()` (invalidation — chain selection, network switch, profile edit, another tab) drops rows but keeps the identity, while `forgetApiCache()` (logout, account switch) drops the identity too. Public `market.*` entries survive private cache invalidation. Late requests cannot restore invalidated data. The first-party SDK uses memory caching to avoid duplicate sessionStorage persistence.
- Display reads that must still render with no network (balances, tokens, activation, profile, identity, passkeys, fiat balance/activity, EVM balances) are `device` reads with `staleOnError`: a failed request returns the last saved number instead of zero. Session state is still server-authoritative — a `401` locks the app, and only a transport failure (`navigator.onLine === false` or `TypeError`) falls back to the saved identity so an offline boot lands on Home rather than the login screen.
- On-chain history uses the existing SDK `HistoryStore` interface with a Dexie implementation. Each row is keyed by network/chain/account scope and event ID. The ambiguous legacy address-only history is not imported across networks; it is rebuilt from RPC.
- SDK history first exposes `cachedHistory()`, then fetches signatures with independent forward and backward cursors for each observed account. Four RPC operations run concurrently per phase. Newly discovered and previously observed token accounts are included. Failed parsing does not advance persisted cursors. Rows are not truncated to the visible page size. Older history syncs in batches on subsequent refreshes; there is no assertion that RPC provides unlimited archival coverage.
- Parsing preserves both SOL and token legs. Token deltas use bigint, include newly created/closed token accounts and retain canonical mint IDs. Transfers are labelled sent/received, not inferred buys/sells. Accurate cost basis needs verified trade legs and execution amounts; the app does not fabricate it from nearest market prices.
- Dexie may be cleared/evicted or unavailable. The cache remains a convenience and falls back to memory; chain and server data remain authoritative. Locally observed portfolio snapshots cannot be reconstructed after device storage is lost.
- Chain registry rows (`GET /v1/chains`) are persisted per network in `localStorage` (`pid_chains_cache_v1:<mode>`). They are chain metadata, not account data, so they survive logout; the 30s in-memory TTL still forces a refresh whenever the API is reachable, and the stored copy is only what an offline boot builds Home rows from.
- PWA (`vite-plugin-pwa`, wallet app only): the service worker precaches the build shell (JS/CSS/HTML/SVG) and Google Fonts so an installed app opens offline; `navigateFallback` serves `index.html` for client routes. `/v1/*` responses are never put in the HTTP cache — balances and auth stay network-only, with IndexedDB as the durable offline layer. `sw.js` and `manifest.webmanifest` must be served no-cache (nginx location in `Dockerfile.app`), otherwise an installed device keeps an old build.
- PWA updates: `registerType: "prompt"` — no `skipWaiting`/`clientsClaim`, so a new build waits instead of taking over. `src/shared/app/pwa.ts` registers the worker, notices the waiting build (including after a focus-triggered `registration.update()`), and the shell asks before swapping: `UpdatePrompt` shows an indeterminate bar and applies the update on confirm, then reloads on `controllerchange`. The browser downloads the precache itself, so no real percentage can be reported — the bar only moves while the swap is in flight. Declining keeps the current build (the waiting worker just stays) and the prompt returns on the next launch.

## Fiat display feed

`GET /v1/fiat/activity?before=<entry-id>&limit=50` returns bounded newest-first rows and `nextCursor`. The cursor is validated against the authenticated PID. An index on `(pid, replaySeq)` supports the feed. `/fiat/ledger` remains the full audited statement; `/fiat/balance` retains the existing replay behavior.

The wallet displays its saved feed, fetches the newest page, offers older pages and reconciles up to three pending deposits per refresh. After reconciliation it fetches the newest ledger page again. This endpoint is a display page API, not an immutable change-data stream for all historical status edits.

## Rollout

1. Build the workspace dependencies (core, Solana, SDK) and API/wallet.
2. Apply the checked-in `20261208000000_market_archive` migration with the normal deployment migration command. It creates only `market_cache`, `market_price_points`, and the fiat feed index; it does not rewrite money records.
3. Deploy the API before the wallet, since the wallet now uses `/v1/market/*` and `/v1/fiat/activity`.
4. Optionally set `COINGECKO_DEMO_API_KEY` in API secrets; never use a `VITE_` variable. Compose forwards this variable. Empty uses the public endpoint.
5. Verify cold and warm reads, provider outage, mainnet/testnet isolation, account switching and deposit reconciliation. Monitor provider calls/429s, history coverage, DB size and first-visible-data latency before adding infrastructure.

Market archives are shared per asset, not duplicated per wallet. No Redis, worker queue, provider subscription or SDK publication is required by this change. Multi-instance API deployments share durable PostgreSQL data, but request coalescing is per process; cross-instance refresh coordination is a separate scaling step.
