# Holding-period returns and permanent-loss evidence

Research date: 2026-12-15. Implementation: Insight classification catalog.
This replaces the unsupported positive-CAGR return presets used in the prior
prototype. It does not validate the separate cross-asset risk proposal.

## Findings from original research and primary sources

1. **Gold does not guarantee a positive long-term return.** Erb and Harvey,
   *The Golden Dilemma* (Financial Analysts Journal, 2013; NBER WP 18706),
   examine changing real valuations and long-horizon outcomes. Their findings
   contradict a rule that gold necessarily becomes profitable after ten years.
   [Published paper, author-hosted](https://people.duke.edu/~charvey/Research/Published_Papers/P113_The_golden_dilemma.pdf),
   [working-paper DOI](https://doi.org/10.3386/w18706).
2. **Individual stocks are not diversified indices.** Bessembinder's research
   shows highly concentrated long-run wealth creation. Market index returns
   cannot be assigned to each large-cap company as that company's expected
   return. [Author's university research page and data](https://wpcarey.asu.edu/department-finance/faculty-research/do-stocks-outperform-treasury-bills).
3. **Daily-reset leverage changes multi-period outcomes.** SEC/FINRA document
   actual leveraged and inverse funds losing value while the benchmark gained.
   Holding period and realized return sequence matter; losses are not inevitable
   for every leveraged fund in every market. A generic buy-and-hold CAGR cannot
   represent them. [SEC/FINRA investor alert](https://www.sec.gov/files/investor/pubs/leveragedetfs-alert.htm).
4. **Crypto samples must include failures.** Ammann, Liebi, Burdorf and Stöckl,
   *Survivorship and Delisting Bias in Cryptocurrency Markets* (working paper),
   investigate performance distortions from truncated samples. The current
   dataset does not provide point-in-time market-cap cohorts including dead
   coins. BTC or a set of current winners cannot estimate those cohorts.
   [Author's paper page](https://www.sebastianstoeckl.com/publications/wp2022_liebi_survivorship/).
5. **Stable price targets are not zero-loss distributions.** BIS research across
   68 stablecoins finds deviations from parity across all studied coins. The
   analysis supports separating peg/redemption risk from passive yield; it does
   not supply universal 1/3/5/10-year default probabilities.
   [Kosse et al., BIS Papers 141 (2023)](https://www.bis.org/publications/paper-141-will-real-stablecoin-please-stand-up).
6. **Zero recovery is possible for an equity holder.** SEC explains that common
   stock can become worthless in bankruptcy. A positive earlier return does not
   eliminate a later permanent loss. [SEC corporate bankruptcy guide](https://www.sec.gov/files/investor/pubs/bankrupt.htm).

These sources do **not** establish universal 1–10 scores based only on cap tiers,
or a rule that every small-cap token fails and every large-cap asset recovers.
The old ordinal numbers remain explicitly labeled internal presets.

## Empirical snapshot and reproducibility

Source: [Aswath Damodaran, NYU Stern historical annual returns](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html),
retrieved 2026-12-15; source labels its update January 2026. Although its page
heading says 1928–2024, actual rows run through 2025. We retain the common
1972–2025 sample (54 complete calendar years), avoiding most of the earlier
fixed-price gold regime. This start date is an implementation choice, not an
optimality claim.

Included series: gold USD annual price returns, S&P 500 annual total returns
including dividends, US small-cap bottom-decile annual portfolio returns.
These are historical benchmarks. US indices are not global equity classes,
and bottom-decile stocks do not equal every market's small-cap definition.
Token custody, wrapper claims and replication risk are not in underlying data.

Committed CSV: `data/nyu-annual-benchmarks-1972-2025.csv`.
CSV SHA-256: `e0dcdcf6e738816726bac32a06ab132555009eba42c5d01cd6accffa1cecb1bb`.
Frontend snapshot: `apps/wallet/src/feat/chain/utils/annualBenchmarks.ts`.

To reproduce, save the source HTML and run:

```sh
python3 scripts/research/build-insight-benchmarks.py /path/to/histretSP.html
```

The generator validates column positions and complete year coverage. Inputs are
the source's rounded annual percentages; figures are approximate accordingly.
No provider keys, fabricated returns or hidden external model calls are used.

## Holding-period method

For a Y-year holding period, calculate `product(1 + annual return) - 1` for every
complete consecutive Y-year calendar window. Show linearly interpolated P10,
median and P90; count windows with a negative cumulative return; retain worst
and best windows and their dates. Counts for 1/3/5/10 years are 54/52/50/45.
Returns are cumulative, nominal USD, before inflation, fees, tax and custody.
Windows overlap, are not independent samples, and do not estimate a future loss
probability. Calendar endpoints miss intrayear drawdowns and monthly entry risk.
P10–P90 excludes observed tails and is not a guaranteed interval.

Our computations from the source snapshot:

| Gold holding period | Loss windows | Median cumulative | Worst cumulative | Worst dates |
| --- | --- | --- | --- | --- |
| 1Y | 19/54 | +5.8% | -32.6% | 1981 |
| 3Y | 18/52 | +19.7% | -36.3% | 2013–2015 |
| 5Y | 15/50 | +33.9% | -44.6% | 1981–1985 |
| 10Y | 10/45 | +54.8% | -40.1% | 1988–1997 |

The S&P 500 proxy also has losing ten-year windows: 2/45 in this sample, with
1999–2008 about -12.8% cumulatively. These figures are our calculations, not
numbers asserted by the cited academic papers. Different datasets, currencies,
entry dates or windows yield different values. No results are claimed for
unsupported mid-cap or crypto cohorts.

## Product changes and remaining limits

- The catalog shows historical P10–P90 ranges for supported benchmarks, with
  source links and loss frequencies in each class drawer. No longer compound
  a fixed optimistic annual rate into every horizon.
- Cash has a nominal zero-yield baseline. Stablecoin cells explicitly show
  zero passive yield, not a historical zero-loss return distribution.
- Crypto cap tiers use the limited samples above; unmatched/delisted coins
  remain outside the evidence. Leveraged/inverse products have their own
  rebalanced fund basket and stay outside the buy-and-hold simulation.
- Leveraged/inverse products have a separate classification and do not inherit
  broad-ETF model parameters. Identification is a limited symbol/name registry,
  not a complete payoff taxonomy.
- Supported illustrative simulations use historical annual sample means and
  sample standard deviations, using common-calendar portfolio returns to preserve observed annual covariance.
  This remains a synthetic lognormal model, not an empirically validated joint
  forecast or a reproduction of the empirical holding-period distribution.
  Unsupported classes prevent a whole-portfolio simulation.
- Lognormal paths never reach exact zero. The class drawer separately displays
  a **-100% zero-recovery stress for an affected non-cash position**, including
  instrument failure where applicable. It does not assign an event probability,
  insert arbitrary failure events into sampled paths, imply physical gold can
  disappear in price, or claim simultaneous total loss is the portfolio forecast.
- Permanent-failure likelihood, recovery, delisting-adjusted crypto returns,
  conditional valuation/regime forecasts, real returns, adjusted ETF histories
  and instrument-specific legal evidence remain uncalibrated. Research findings
  justify these missing-data boundaries; they do not fill them with numbers.

## Monthly class proxies (2026-12-15)

All proxy inputs are Yahoo Finance monthly bars fetched 2026-12-15, excluding
the partial 2026-12 month. Reproduce with
`python3 scripts/research/build-insight-proxies.py`.

- **cryptoLarge / cryptoEtf** — `cryptoBasketMonthly.ts`: equal-weight,
  monthly-rebalanced basket of 26 major crypto assets (BTC, ETH, XRP, BNB, SOL,
  ADA, DOGE, LTC, BCH, XLM, TRX, EOS, LINK, DOT, AVAX, ATOM, XTZ, NEO, ETC,
  SHIB, NEAR, ALGO, FIL, ICP, AAVE, MKR; 2014-10 to 2026-11, constituents enter
  as data starts). Includes faded assets (EOS, XLM, LTC, BCH, ETC); coins with
  no Yahoo history and delisted tokens are still excluded. CMC20 itself has
  only about one year of data, so older `cryptoEtf` windows use this proxy.
- **equityMid** — `marketProxiesMonthly.ts`: IJH adjusted close (S&P MidCap 400
  ETF total-return proxy), 2000-06 to 2026-11.
- **leveraged** — `marketProxiesMonthly.ts`: equal-weight, monthly-rebalanced
  basket of TQQQ, SQQQ, UPRO and SPXU adjusted closes, 2010-03 to 2026-11.
  Both long and inverse daily-reset funds are included; illustrative evidence
  only, kept out of the buy-and-hold simulation.

Holding-period windows are overlapping rolling months; moments annualise
monthly log returns (volatility ×√12; arithmetic expected return matching the
mean annualised log drift). Source links are shown in the class drawer.
Limitations: survivor/data availability bias remains; proxies are not
delisting-adjusted indices; overlapping windows are not independent or future
probabilities.

Current proxy snapshots:

| Class / horizon | Windows | Loss windows | Median cumulative | P10–P90 | Worst |
| --- | --- | --- | --- | --- | --- |
| crypto 1Y | 134 | 42 | +61.8% | −50.4% to +1262.5% | −74.6% |
| crypto 3Y | 110 | 6 | +855.2% | +17.7% to +6334.9% | −54.6% |
| crypto 5Y | 86 | 9 | +2563.2% | +22.7% to +79049.7% | −66.0% |
| crypto 10Y | 26 | 0 | +121435.4% | +56315.2% to +314644.2% | +40850.1% |
| equityMid 1Y | 306 | 79 | +11.6% | −8.8% to +32.0% | −41.8% |
| equityMid 3Y | 282 | 29 | +35.7% | −0.0% to +66.6% | −39.6% |
| equityMid 5Y | 258 | 5 | +57.9% | +18.6% to +107.2% | −20.6% |
| equityMid 10Y | 198 | 0 | +160.7% | +108.3% to +228.8% | +48.7% |
| leveraged 1Y | 197 | 156 | −3.2% | −12.1% to +2.7% | −29.2% |
| leveraged 3Y | 173 | 168 | −9.7% | −30.0% to −2.8% | −36.6% |
| leveraged 5Y | 149 | 149 | −21.3% | −34.3% to −11.7% | −37.8% |
| leveraged 10Y | 81 | 81 | −42.6% | −48.7% to −37.3% | −50.4% |

Annualised monthly-volatility/arithmetic expected return moments:
crypto basket 95.1% / +170.5%; equityMid 17.8% / +11.1%; leveraged basket
9.2% / −4.4%.

## Crypto cap-tier samples (2026-12-15)

`cryptoMid`, `cryptoSmall` and `cryptoMicro` now use **pooled individual-coin**
monthly holding-period windows, not a rebalanced index: a current cap-band
sample from CoinGecko Pro daily history 2013-04 to 2026-11 (mid 37 coins,
small 42, micro 44). Curated faded/failed coins are included; coins with no
provider history or a history that simply stops are excluded, so a true
delisting-adjusted cohort is still a limitation. Source:
[CoinGecko API](https://www.coingecko.com/en/api), retrieved 2026-12-15.

| Tier / horizon | Windows | Loss windows | Median cumulative | P10–P90 |
| --- | --- | --- | --- | --- |
| Mid 1Y | 2616 | 1341 | −2.8% | −71.7% to +366.0% |
| Mid 3Y | 1732 | 689 | +44.5% | −72.2% to +1767.9% |
| Mid 5Y | 996 | 318 | +143.1% | −82.6% to +4921.8% |
| Mid 10Y | 144 | 0 | +9169.1% | +980.7% to +91604.5% |
| Small 1Y | 2983 | 1779 | −20.6% | −74.6% to +400.7% |
| Small 3Y | 2022 | 1200 | −30.9% | −84.6% to +1029.8% |
| Small 5Y | 1247 | 693 | −23.1% | −94.1% to +1788.4% |
| Small 10Y | 77 | 13 | +680.1% | −55.4% to +3636.4% |
| Micro 1Y | 4246 | 2556 | −26.3% | −83.4% to +533.7% |
| Micro 3Y | 3224 | 2035 | −45.4% | −93.5% to +2038.8% |
| Micro 5Y | 2323 | 1446 | −52.1% | −97.6% to +2475.2% |
| Micro 10Y | 641 | 306 | +9.4% | −96.0% to +1873.2% |

Pooled monthly moments: mid volatility 123.0% / arithmetic expected return
+135.2%; small 131.2% / +125.5%; micro 202.0% / +549.0%. The higher tiers have
wider short-horizon upside and heavier long-horizon loss frequencies/medians;
these are historical evidence, not forecasts. `stable` remains 0% passive
yield, not a return distribution.

## Research v1 delivery (2026-12-15)

The classification evidence is now a database-backed catalog, not a
wallet-only static list:

- Postgres tables: `asset_class_research`, `asset_class_horizons`,
  `asset_classifications` (migration
  `20261215000000_asset_classification`).
- Seed: `apps/api/prisma/seed-asset-classification.ts` loads
  `prisma/asset-classification-v1.json` and scrapes CoinGecko markets/top
  coins + tokenized stock/ETF categories + CMC20. Latest local run: 13 classes
  (11 with 1/3/5/10Y horizons) and 1,001 classified assets
  (cryptoMicro 710, cryptoSmall 155, equityLarge 45, cryptoMid 46,
  cryptoLarge 9, etf 18, gold 10, stable 7, cryptoEtf 1).
- API: public `GET /v1/insight/classification` returns classes, horizons and
  assets; the wallet classification catalog reads that endpoint
  (`useClassificationCatalog`), so users see the DB data rather than the
  sparse token registry.
- Reproduce proxies: `scripts/research/build-insight-crypto-tiers.py`
  (CoinGecko Pro cap-tier samples) and
  `scripts/research/build-insight-proxies.py` (Yahoo monthly proxies).

Empirical direction in this snapshot: higher-risk tiers have wider
short-horizon upside and heavier long-horizon losses (micro 1Y median −26.3%
with P90 +533.7%; micro 10Y 306/641 windows negative; leveraged 10Y median
−42.6%). These are historical overlapping-window frequencies, not forecasts
or failure probabilities. Survivor/data-availability bias remains; a
point-in-time delisting-completed crypto cohort is still not available.
