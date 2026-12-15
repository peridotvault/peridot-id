// Historical benchmark moments are proxy inputs for illustrative simulations.
// Ordinal risk numbers remain unvalidated product presets, not research ratings.
import { bucketOf } from './insight.ts';
import type { StandardKey } from './assetStandardTypes.ts';
export type { StandardKey } from './assetStandardTypes.ts';

import { benchmarkMoments, benchmarkPortfolioVolatility, horizonEvidence } from './horizonEvidence.ts';

export const ASSET_STANDARDS = {
  cash: { label: 'Cash', annualReturn: 0, volatility: 0, risk: 1 },
  stable: { label: 'Reserve-backed stablecoins', annualReturn: 0, volatility: 0, risk: 3 },
  gold: { label: 'Gold', ...benchmarkMoments('gold')!, risk: 4 },
  equityLarge: { label: 'Large-cap stocks', ...benchmarkMoments('equityLarge')!, risk: 5 },
  equityMid: { label: 'Mid-cap stocks', ...benchmarkMoments('equityMid')!, risk: 6 },
  equitySmall: { label: 'Small / micro-cap stocks', ...benchmarkMoments('equitySmall')!, risk: 7 },
  etf: { label: 'Broad equity ETFs', ...benchmarkMoments('etf')!, risk: 4 },
  // Crypto index tokens (e.g. CMC20): ETF wrapper over crypto exposure, not an
  // equity fund and not a single crypto asset. No class benchmark loaded;
  // simulation uses the holding's own price history.
  cryptoEtf: { label: 'Crypto index ETFs', ...benchmarkMoments('cryptoEtf')!, risk: 8 },
  leveraged: { label: 'Leveraged / inverse ETFs', annualReturn: null, volatility: null, risk: 10 },
  cryptoLarge: { label: 'Large-cap crypto', ...benchmarkMoments('cryptoLarge')!, risk: 8 },
  cryptoMid: { label: 'Mid-cap crypto', ...benchmarkMoments('cryptoMid')!, risk: 9 },
  cryptoSmall: { label: 'Small-cap crypto', ...benchmarkMoments('cryptoSmall')!, risk: 10 },
  cryptoMicro: { label: 'Micro-cap crypto', ...benchmarkMoments('cryptoMicro')!, risk: 10 },
} as const;

export const SORTED_ASSET_STANDARDS = (Object.entries(ASSET_STANDARDS) as [StandardKey, typeof ASSET_STANDARDS[StandardKey]][])
  .sort((a, b) => a[1].risk - b[1].risk || a[1].label.localeCompare(b[1].label));

const RESERVE_STABLES = new Set(['USDC', 'USDT', 'PYUSD', 'FDUSD', 'TUSD', 'USDG', 'EURC']);
const BROAD_ETFS = new Set(['SPYX', 'QQQX', 'VTIX', 'IVVX', 'VOOX', 'VOO', 'SPY', 'QQQ', 'VTI', 'IVV']);

export function classifyStandard(asset: {
  key?: string; symbol?: string; name?: string;
  marketCapUsd?: number; companyMarketCapUsd?: number; stale?: boolean;
}): StandardKey | null {
  const bucket = bucketOf(asset);
  const symbol = (asset.symbol ?? '').toUpperCase();
  if (['TQQQ', 'SQQQ', 'UPRO', 'SPXU', 'SOXL', 'SOXS'].includes(symbol) || /(?:LEVERAGED|INVERSE).*?(?:ETF|FUND)|(?:ETF|FUND).*?(?:LEVERAGED|INVERSE)/.test((asset.name ?? '').toUpperCase())) return 'leveraged';
  if (bucket === 'Stablecoins') return RESERVE_STABLES.has(symbol) ? 'stable' : null;
  if (bucket === 'Gold') return 'gold';
  if (bucket === 'Crypto ETFs') return 'cryptoEtf';
  if (bucket === 'Equity ETFs') return BROAD_ETFS.has(symbol) ? 'etf' : null;
  const cap = bucket === 'Stocks' ? asset.companyMarketCapUsd : asset.marketCapUsd;
  if (asset.stale || cap === undefined || !Number.isFinite(cap) || cap <= 0) return null;
  if (bucket === 'Stocks') return cap >= 10e9 ? 'equityLarge' : cap >= 2e9 ? 'equityMid' : 'equitySmall';
  return cap >= 10e9 ? 'cryptoLarge' : cap >= 1e9 ? 'cryptoMid' : cap >= 100e6 ? 'cryptoSmall' : 'cryptoMicro';
}

export function standardReturn(key: StandardKey, years: number): number | null {
  if (key === 'cash') return 0;
  return horizonEvidence(key, years)?.median ?? null;
}

export function classModel(positions: { key: StandardKey; weight: number }[]) {
  const weight = positions.reduce((sum, p) => sum + p.weight, 0);
  if (!positions.length || Math.abs(weight - 1) > 0.001 || positions.some((p) => !Number.isFinite(p.weight) || p.weight < 0)) return null;
  if (positions.some((p) => p.weight > 0 && ASSET_STANDARDS[p.key].annualReturn === null)) return null;
  const annualReturn = positions.reduce((sum, p) => sum + p.weight * (ASSET_STANDARDS[p.key].annualReturn ?? 0), 0);
  const volatility = benchmarkPortfolioVolatility(positions);
  const risk = Math.max(...positions.filter((p) => p.weight > 0).map((p) => ASSET_STANDARDS[p.key].risk));
  return { annualReturn, volatility, risk };
}

const DAY_MS = 86_400_000;

/**
 * History-implied planning model for portfolios holding a class without a
 * benchmark: annualized drift and volatility from daily closes of the
 * portfolio's own backcast series. A recent-history extrapolation, not a
 * forecast; fewer than 30 daily returns returns null.
 */
export function historyModelFromSeries(series: readonly { t: number; value: number }[]): { annualReturn: number; volatility: number } | null {
  const closes = new Map<number, number>();
  for (const p of series) {
    if (!Number.isFinite(p.t) || !Number.isFinite(p.value) || p.value <= 0) continue;
    closes.set(Math.floor(p.t / DAY_MS), p.value);
  }
  const days = [...closes.entries()].sort((a, b) => a[0] - b[0]);
  const daily: number[] = [];
  for (let i = 1; i < days.length; i++) {
    const dt = days[i][0] - days[i - 1][0];
    if (dt <= 0) continue;
    daily.push(Math.log(days[i][1] / days[i - 1][1]) / dt);
  }
  if (daily.length < 30) return null;
  const mean = daily.reduce((a, b) => a + b, 0) / daily.length;
  const variance = daily.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (daily.length - 1);
  if (!Number.isFinite(mean) || !Number.isFinite(variance)) return null;
  // No validated long-run class return exists for these holdings. A short
  // observed window (with volatility drag) must not be extrapolated into a
  // permanent decline: keep history-implied VOLATILITY only (capped at
  // 150%/yr) and assume zero median log drift. simulateClassModel subtracts
  // volatility²/2, so pass the matching arithmetic annualReturn.
  const volatility = Math.min(Math.sqrt(variance * 365), 1.5);
  const logGrowth = (volatility ** 2) / 2;
  if (!Number.isFinite(logGrowth)) return null;
  const annualReturn = Math.exp(logGrowth) - 1;
  if (!Number.isFinite(annualReturn) || annualReturn <= -1) return null;
  return { annualReturn, volatility };
}

/** Per-class model parameters for held classes: benchmark when loaded, else
 *  history-implied from that class's own backcast series. */
export function resolveClassModels(
  positions: { key: StandardKey; weight: number }[],
  histories: Partial<Record<StandardKey, readonly { t: number; value: number }[]>> = {},
): { key: StandardKey; weight: number; annualReturn: number; volatility: number; source: 'benchmark' | 'history' }[] | null {
  const weight = positions.reduce((sum, p) => sum + p.weight, 0);
  if (!positions.length || Math.abs(weight - 1) > 0.001 || positions.some((p) => !Number.isFinite(p.weight) || p.weight < 0)) return null;
  const out: { key: StandardKey; weight: number; annualReturn: number; volatility: number; source: 'benchmark' | 'history' }[] = [];
  for (const position of positions) {
    if (position.weight === 0) continue;
    // Daily-reset leveraged/inverse products stay outside a buy-and-hold
    // Gaussian model even when their own price history exists.
    if (position.key === 'leveraged') return null;
    const standard = ASSET_STANDARDS[position.key];
    if (standard.annualReturn !== null && standard.volatility !== null) {
      out.push({ key: position.key, weight: position.weight, annualReturn: standard.annualReturn, volatility: standard.volatility, source: 'benchmark' });
      continue;
    }
    const history = historyModelFromSeries(histories[position.key] ?? []);
    if (!history) return null;
    out.push({ key: position.key, weight: position.weight, annualReturn: history.annualReturn, volatility: history.volatility, source: 'history' });
  }
  return out;
}

/** Portfolio model from resolved classes: weighted expected return; portfolio
 *  volatility from the whole backcast when any class is history-implied (so
 *  cross-asset co-movement stays in the number), benchmark covariance otherwise. */
export function portfolioModelFromClasses(
  classes: ReturnType<typeof resolveClassModels>,
  portfolioSeries?: readonly { t: number; value: number }[] | null,
): { annualReturn: number; volatility: number; risk: number } | null {
  if (!classes) return null;
  if (classes.every((c) => c.source === 'benchmark')) return classModel(classes.map(({ key, weight }) => ({ key, weight })));
  // Combine expected LOG drift (log1p(R) - vol²/2) by weight, then convert back
  // with the portfolio's variance/2 so simulate's -vol²/2 cancels exactly.
  // Averaging arithmetic returns and subtracting portfolio variance mixed the
  // two conventions and could plunge a high-volatility class to zero.
  const logDrift = classes.reduce(
    (sum, c) => sum + c.weight * (Math.log1p(c.annualReturn) - (c.volatility ** 2) / 2),
    0,
  );
  const volatility = historyModelFromSeries(portfolioSeries ?? [])?.volatility ??
    Math.min(1.5, classes.reduce((sum, c) => sum + c.weight * c.volatility, 0));
  const risk = Math.max(...classes.filter((c) => c.weight > 0).map((c) => ASSET_STANDARDS[c.key].risk));
  const logGrowth = logDrift + (volatility ** 2) / 2;
  if (!Number.isFinite(logDrift) || !Number.isFinite(volatility) || !Number.isFinite(logGrowth) || logGrowth > 700) return null;
  const annualReturn = Math.exp(logGrowth) - 1;
  if (!Number.isFinite(annualReturn) || annualReturn <= -1) return null;
  return { annualReturn, volatility, risk };
}

export function simulateClassModel(input: {
  total: number; monthly: number; months: number; start: number;
  model: { annualReturn: number; volatility: number } | null;
}) {
  const { model, total, monthly, months, start } = input;
  if (!model || !Number.isFinite(total) || total < 0 || !Number.isFinite(monthly) || monthly < 0 ||
      !Number.isInteger(months) || months < 1 || months > 120 || !Number.isFinite(start) ||
      !Number.isFinite(model.annualReturn) || !Number.isFinite(model.volatility) ||
      model.annualReturn <= -1 || model.volatility < 0) return null;
  if (!Number.isFinite(Math.log1p(model.annualReturn) - model.volatility ** 2 / 2)) return null;
  const paths: { t: number; value: number }[][] = [];
  for (let sample = 0; sample < 256; sample++) {
    let seed = (0x504944 + sample * 7919) >>> 0;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + 1) / 4294967297; };
    let value = total;
    const path = [{ t: start, value }];
    for (let month = 1; month <= months; month++) {
      const z = Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
      value = value * Math.exp((Math.log1p(model.annualReturn) - model.volatility ** 2 / 2) / 12 + model.volatility / Math.sqrt(12) * z) + monthly;
      if (!Number.isFinite(value)) return null;
      path.push({ t: start + month * 365 / 12 * 86_400_000, value });
    }
    paths.push(path);
  }
  const ordered = [...paths].sort((a, b) => a[months].value - b[months].value);
  return { path: ordered[128], band: paths[0].map((p, i) => {
    const values = paths.map((path) => path[i].value).sort((a, b) => a - b);
    return { t: p.t, low: values[25], high: values[230] };
  }) };
}
