// Crypto cap-tier evidence from pooled individual-coin monthly closes (CoinGecko Pro,
// fetched 2026-12-15; 2026-12 excluded). Each tier is the current cap-band sample;
// curated faded/failed coins are included, but coins without data/delisting coverage
// remain a limitation. Windows are pooled per coin (not a rebalanced index).
// Source/method: docs/research/horizon-dependent-returns.md.
export const CRYPTO_MID_HORIZONS = [
  {
    years: 1, count: 2616, losses: 1341,
    median: -0.0278103579, low: -0.7174130159, high: 3.6604566754,
    worst: { start: "2017-12", end: "2018-12", value: -0.9442774804 },
    best: { start: "2020-10", end: "2021-10", value: 858712.5329013651 },
  },
  {
    years: 3, count: 1732, losses: 689,
    median: 0.4446562006, low: -0.7224417193, high: 17.6790824152,
    worst: { start: "2021-04", end: "2024-04", value: -0.9604861227 },
    best: { start: "2020-12", end: "2023-12", value: 135278.4633276097 },
  },
  {
    years: 5, count: 996, losses: 318,
    median: 1.4309604941, low: -0.8262712416, high: 49.2176813268,
    worst: { start: "2021-03", end: "2026-03", value: -0.9945655024 },
    best: { start: "2020-11", end: "2025-11", value: 136308.0635830655 },
  },
  {
    years: 10, count: 144, losses: 0,
    median: 91.6912400989, low: 9.8073249853, high: 916.0451647358,
    worst: { start: "2013-11", end: "2023-11", value: 0.8070356681 },
    best: { start: "2015-01", end: "2025-01", value: 2392.8547009979 },
  },
] as const;
export const CRYPTO_MID_MOMENTS = { annualReturn: 1.352317281119, volatility: 1.230441322484 };
export const CRYPTO_SMALL_HORIZONS = [
  {
    years: 1, count: 2983, losses: 1779,
    median: -0.2055988836, low: -0.7455872312, high: 4.0067919968,
    worst: { start: "2018-04", end: "2019-04", value: -0.9987777696 },
    best: { start: "2020-11", end: "2021-11", value: 2565.4826647743 },
  },
  {
    years: 3, count: 2022, losses: 1200,
    median: -0.3091795899, low: -0.8457951029, high: 10.2978203938,
    worst: { start: "2016-10", end: "2019-10", value: -0.9796904425 },
    best: { start: "2014-12", end: "2017-12", value: 551.8830905320 },
  },
  {
    years: 5, count: 1247, losses: 693,
    median: -0.2305126155, low: -0.9412941796, high: 17.8842061406,
    worst: { start: "2021-03", end: "2026-03", value: -0.9991321532 },
    best: { start: "2019-09", end: "2024-09", value: 564.9984651232 },
  },
  {
    years: 10, count: 77, losses: 13,
    median: 6.8007329483, low: -0.5544182151, high: 36.3636027787,
    worst: { start: "2016-07", end: "2026-07", value: -0.9841304598 },
    best: { start: "2015-08", end: "2025-08", value: 94.1814593378 },
  },
] as const;
export const CRYPTO_SMALL_MOMENTS = { annualReturn: 1.254602494276, volatility: 1.311530188381 };
export const CRYPTO_MICRO_HORIZONS = [
  {
    years: 1, count: 4246, losses: 2556,
    median: -0.2625935094, low: -0.8344350520, high: 5.3373353315,
    worst: { start: "2022-03", end: "2023-03", value: -0.9999988439 },
    best: { start: "2019-10", end: "2021-03", value: 4783.0557904154 },
  },
  {
    years: 3, count: 3224, losses: 2035,
    median: -0.4542866426, low: -0.9354819828, high: 20.3876131914,
    worst: { start: "2022-03", end: "2025-03", value: -0.9999994259 },
    best: { start: "2019-10", end: "2023-03", value: 12444.8302666103 },
  },
  {
    years: 5, count: 2323, losses: 1446,
    median: -0.5208113684, low: -0.9761628866, high: 24.7522936667,
    worst: { start: "2021-11", end: "2026-11", value: -0.9999991239 },
    best: { start: "2016-04", end: "2021-04", value: 2446.7114242185 },
  },
  {
    years: 10, count: 641, losses: 306,
    median: 0.0940439142, low: -0.9602263429, high: 18.7324317488,
    worst: { start: "2013-11", end: "2023-11", value: -0.9993259973 },
    best: { start: "2014-11", end: "2024-11", value: 283.7771527832 },
  },
] as const;
export const CRYPTO_MICRO_MOMENTS = { annualReturn: 5.489854459717, volatility: 2.019569525630 };
