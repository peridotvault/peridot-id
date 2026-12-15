import { ANNUAL_BENCHMARKS } from './annualBenchmarks.ts';
import { CRYPTO_BASKET_MONTHLY } from './cryptoBasketMonthly.ts';
import { EQUITY_MID_MONTHLY, LEVERAGED_MONTHLY } from './marketProxiesMonthly.ts';
import {
  CRYPTO_MID_HORIZONS, CRYPTO_MID_MOMENTS,
  CRYPTO_SMALL_HORIZONS, CRYPTO_SMALL_MOMENTS,
  CRYPTO_MICRO_HORIZONS, CRYPTO_MICRO_MOMENTS,
} from './cryptoTiersMonthly.ts';
import type { StandardKey } from './assetStandardTypes.ts';

export const RESEARCH_SOURCES = {
  nyu: { title: 'NYU Stern · Historical asset returns', url: 'https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html' },
  gold: { title: 'Erb & Harvey · The Golden Dilemma (2013)', url: 'https://doi.org/10.3386/w18706' },
  stocks: { title: 'Bessembinder · Do stocks outperform Treasury bills?', url: 'https://wpcarey.asu.edu/department-finance/faculty-research/do-stocks-outperform-treasury-bills' },
  crypto: { title: 'Ammann, Liebi, Burdorf & Stöckl · Survivorship and Delisting Bias', url: 'https://www.sebastianstoeckl.com/publications/wp2022_liebi_survivorship/' },
  stable: { title: 'BIS · Will the real stablecoin please stand up? (2023)', url: 'https://www.bis.org/publications/paper-141-will-real-stablecoin-please-stand-up' },
  leverage: { title: 'SEC/FINRA · Leveraged and inverse ETFs', url: 'https://www.sec.gov/files/investor/pubs/leveragedetfs-alert.htm' },
  failure: { title: 'SEC · Corporate bankruptcy', url: 'https://www.sec.gov/files/investor/pubs/bankrupt.htm' },
  cryptoBasket: { title: 'Yahoo Finance · major crypto monthly histories (26 assets)', url: 'https://finance.yahoo.com/markets/crypto/all/' },
  coingeckoPro: { title: 'CoinGecko Pro · monthly coin history (cap-tier baskets)', url: 'https://www.coingecko.com/en/api' },
  midcap: { title: 'Yahoo Finance · IJH (S&P MidCap 400 ETF) monthly adjusted close', url: 'https://finance.yahoo.com/quote/IJH/history/' },
  leverageYahoo: { title: 'Yahoo Finance · TQQQ / SQQQ / UPRO / SPXU monthly adjusted close', url: 'https://finance.yahoo.com/quote/TQQQ/history/' },
} as const;

export function benchmarkKey(key: string): 'gold' | 'largeEquity' | 'smallEquity' | null {
  if (key === 'gold') return 'gold';
  if (key === 'equityLarge' || key === 'etf') return 'largeEquity';
  if (key === 'equitySmall') return 'smallEquity';
  return null;
}

/** Quantile over value-sorted window objects. */
function summarize(windows: { start: number | string; end: number | string; value: number }[]) {
  const ordered = [...windows].sort((a, b) => a.value - b.value);
  const quantile = (p: number) => {
    const at = (ordered.length - 1) * p;
    const lo = Math.floor(at), hi = Math.ceil(at);
    return ordered[lo].value + (ordered[hi].value - ordered[lo].value) * (at - lo);
  };
  return { median: quantile(0.5), low: quantile(0.1), high: quantile(0.9),
    worst: ordered[0], best: ordered[ordered.length - 1],
    losses: windows.filter((w) => w.value < 0).length, count: windows.length };
}

type MonthlyPoint = { month: string; value: number };
const MONTHLY_PROXIES: Partial<Record<StandardKey, readonly MonthlyPoint[]>> = {
  cryptoLarge: CRYPTO_BASKET_MONTHLY,
  cryptoEtf: CRYPTO_BASKET_MONTHLY,
  equityMid: EQUITY_MID_MONTHLY,
  leveraged: LEVERAGED_MONTHLY,
};

type HorizonView = {
  years: number; count: number; losses: number; median: number; low: number; high: number;
  worst: { start: string; end: string; value: number };
  best: { start: string; end: string; value: number };
};
const PREBUILT_HORIZONS: Partial<Record<StandardKey, readonly HorizonView[]>> = {
  cryptoMid: CRYPTO_MID_HORIZONS,
  cryptoSmall: CRYPTO_SMALL_HORIZONS,
  cryptoMicro: CRYPTO_MICRO_HORIZONS,
};
const MONTHLY_MOMENTS: Partial<Record<StandardKey, { annualReturn: number; volatility: number }>> = {
  cryptoMid: CRYPTO_MID_MOMENTS,
  cryptoSmall: CRYPTO_SMALL_MOMENTS,
  cryptoMicro: CRYPTO_MICRO_MOMENTS,
};

/** Monthly proxy holding-period windows (overlapping rolling months). */
function monthlyHorizonEvidence(points: readonly MonthlyPoint[], years: number) {
  const months = years * 12;
  if (points.length <= months) return null;
  const windows = Array.from({ length: points.length - months }, (_, i) => ({
    start: points[i].month,
    end: points[i + months].month,
    value: points[i + months].value / points[i].value - 1,
  }));
  return summarize(windows);
}

/** Monthly log-return moments, annualised. */
function monthlyMoments(points: readonly MonthlyPoint[]) {
  if (points.length < 13) return null;
  const returns: number[] = [];
  for (let i = 1; i < points.length; i++) returns.push(Math.log(points[i].value / points[i - 1].value));
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  if (!Number.isFinite(mean) || !Number.isFinite(variance)) return null;
  const volatility = Math.sqrt(variance * 12);
  const annualLogMean = mean * 12;
  return { annualReturn: Math.exp(annualLogMean + (volatility ** 2) / 2) - 1, volatility };
}

export function horizonEvidence(key: StandardKey, years: number) {
  if (!Number.isInteger(years) || years < 1 || years > 10) return null;
  const prebuilt = PREBUILT_HORIZONS[key]?.find((h) => h.years === years);
  if (prebuilt) {
    const { years: _years, ...view } = prebuilt;
    return view;
  }
  const proxy = MONTHLY_PROXIES[key];
  if (proxy) return monthlyHorizonEvidence(proxy, years);
  const benchmark = benchmarkKey(key);
  if (!benchmark) return null;
  const windows = Array.from({ length: ANNUAL_BENCHMARKS.length - years + 1 }, (_, i) => ({
    start: ANNUAL_BENCHMARKS[i].year,
    end: ANNUAL_BENCHMARKS[i + years - 1].year,
    value: ANNUAL_BENCHMARKS.slice(i, i + years).reduce((v, row) => v * (1 + row[benchmark]), 1) - 1,
  }));
  return summarize(windows);
}

export function benchmarkMoments(key: string) {
  const built = MONTHLY_MOMENTS[key as StandardKey];
  if (built) return built;
  const proxy = MONTHLY_PROXIES[key as StandardKey];
  if (proxy) return monthlyMoments(proxy);
  const benchmark = benchmarkKey(key);
  if (!benchmark) return null;
  const values = ANNUAL_BENCHMARKS.map((r) => r[benchmark]);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const volatility = Math.sqrt(values.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (values.length - 1));
  return { annualReturn: mean, volatility };
}

export function benchmarkPortfolioVolatility(positions: { key: string; weight: number }[]) {
  const weights = new Map<'gold' | 'largeEquity' | 'smallEquity', number>();
  let monthlyVol = 0;
  let monthlyWeight = 0;
  for (const position of positions) {
    const built = MONTHLY_MOMENTS[position.key as StandardKey];
    if (built) {
      monthlyWeight += position.weight;
      monthlyVol += position.weight * built.volatility;
      continue;
    }
    const proxy = MONTHLY_PROXIES[position.key as StandardKey];
    if (proxy) {
      const moments = monthlyMoments(proxy);
      if (moments) {
        monthlyWeight += position.weight;
        monthlyVol += position.weight * moments.volatility;
      }
      continue;
    }
    const key = benchmarkKey(position.key);
    if (key) weights.set(key, (weights.get(key) ?? 0) + position.weight);
  }
  let annualVol = 0;
  if (weights.size > 0) {
    const returns = ANNUAL_BENCHMARKS.map((row) => [...weights].reduce((sum, [key, weight]) => sum + weight * row[key], 0));
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    annualVol = Math.sqrt(returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1));
  }
  if (monthlyWeight > 0) {
    // Mixed monthly/annual proxies: no shared covariance series exists, so
    // combine weighted volatilities (same-proxy weights add linearly).
    return annualVol + monthlyVol;
  }
  if (weights.size === 0) return 0;
  return annualVol;
}

export function classResearch(key: StandardKey) {
  if (key === 'cash') return { note: 'Nominal cash is a zero-yield baseline, not a historical investment distribution. Inflation, FX and custody risks are outside this baseline.', sources: [] };
  if (key === 'stable') return { note: 'Holding a stablecoin does not generate yield. Depegging and redemption losses can still occur. A 0% yield assumption is not a zero-loss return distribution; no 1–10Y loss probabilities are calibrated here.', sources: [RESEARCH_SOURCES.stable] };
  if (key === 'gold') return { note: 'Gold can lose value over a year and over a decade. Entry price and holding period matter. These are historical USD spot-gold outcomes, excluding custody costs and token issuer failures.', sources: [RESEARCH_SOURCES.nyu, RESEARCH_SOURCES.gold] };
  if (key === 'cryptoLarge') return { note: 'Equal-weight, monthly-rebalanced basket of 26 major crypto assets (Yahoo Finance monthly closes, 2014-10 to 2026-11; constituents enter as data starts). Includes faded assets such as EOS, XLM, LTC, BCH and ETC, but excludes coins without data and all delisted tokens. Limited proxy, not a forecast or failure probability.', sources: [RESEARCH_SOURCES.cryptoBasket, RESEARCH_SOURCES.crypto] };
  if (key === 'cryptoEtf') return { note: 'Uses the same equal-weight major-crypto basket as a proxy for a top-20 crypto index fund: an ETF-style basket of crypto exposures, not an equity ETF. The CMC20 token itself has only about one year of history, so its older class windows are proxied by the basket; no delisting-adjusted index dataset is available.', sources: [RESEARCH_SOURCES.cryptoBasket, RESEARCH_SOURCES.crypto] };
  if (key === 'cryptoMid' || key === 'cryptoSmall' || key === 'cryptoMicro') return { note: 'Pooled individual-coin monthly holding-period windows for a current cap-band sample (CoinGecko Pro daily history, 2013-2026), with curated faded/failed coins included. Coins whose history stops or with no provider data are not delisting-completed; this is a limited evidence view, not a forecast or failure probability. Higher tiers show wider short-horizon dispersion and heavier long-horizon losses.', sources: [RESEARCH_SOURCES.coingeckoPro, RESEARCH_SOURCES.crypto] };
  if (key === 'equityMid') return { note: 'S&P MidCap 400 ETF (IJH) monthly adjusted close, 2000-06 to 2026-11, as a US mid-cap total-return proxy. An index fund is not the return distribution of one company; US mid-cap is not every market definition. Nominal USD, before tax and custody.', sources: [RESEARCH_SOURCES.midcap, RESEARCH_SOURCES.stocks] };
  if (key === 'leveraged') return { note: 'Equal-weight, monthly-rebalanced basket of TQQQ, SQQQ, UPRO and SPXU monthly adjusted closes since 2010-03. Daily-reset leveraged and inverse funds are path dependent; long and inverse funds are both included, and pooling them is illustrative category evidence, not a buy-and-hold forecast.', sources: [RESEARCH_SOURCES.leverage, RESEARCH_SOURCES.leverageYahoo] };
  if (key.startsWith('crypto')) return { note: 'Market cap alone cannot establish a reliable 1–10Y return distribution. A survivor-only sample omits failed and delisted coins. No class return estimate or failure probability is supplied without a point-in-time, delisting-adjusted dataset. Total loss of an individual token is a possible stress outcome.', sources: [RESEARCH_SOURCES.crypto] };
  return { note: `${key === 'equitySmall' ? 'US bottom-decile equity portfolio proxy; not a global small-cap forecast. ' : 'US S&P 500 total-return proxy with dividends; not every stock or ETF tracks this benchmark. '}An index distribution is not the return distribution of an individual company. Bankruptcy can wipe out a shareholder even if the market later recovers. Leveraged/inverse funds need a separate daily-reset model and are excluded from the simulation.`, sources: [RESEARCH_SOURCES.nyu, RESEARCH_SOURCES.stocks, RESEARCH_SOURCES.failure, RESEARCH_SOURCES.leverage] };
}
