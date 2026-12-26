// Public market reads use the Peridot API; provider IDs and credentials stay server-side.
// The wallet persists individual quotes and history windows in IndexedDB.

import { getQuotes, peekQuote, priceHistory, peekPriceHistory, type Quote } from "./marketApi.ts";
import type { Currency, Rates } from "./currency.ts";

export interface TokenMarket {
  name?: string;
  symbol?: string;
  image?: string;
  /** Contract address as CoinGecko reports it (the mint, for Solana). */
  address?: string;
  /** USD per whole token. */
  priceUsd?: number;
  observedAt?: number;
  stale?: boolean;
  source?: string;
  /** USD market cap / fully diluted valuation (pool-derived, Token details). */
  marketCapUsd?: number;
  fdvUsd?: number;
  /** USD traded over the last 24h. */
  volumeUsd24h?: number;
  /** Pool liquidity (USD) behind the price. */
  liquidityUsd?: number;
  /** True when the source indexes markets, so missing data means "no market". */
  marketIndexed?: boolean;
  /** The source maps this contract to a CoinGecko coin (legitimacy signal). */
  verified?: boolean;
}

function toTokenMarket(quote: Quote): TokenMarket {
  const priceUsd = typeof quote.priceUsd === "number" && Number.isFinite(quote.priceUsd) && quote.priceUsd > 0 ? quote.priceUsd : undefined;
  return {
    name: quote.name,
    symbol: quote.symbol,
    image: quote.image,
    address: quote.address,
    ...(priceUsd === undefined ? {} : { priceUsd }),
    observedAt: quote.observedAt,
    stale: quote.stale,
    source: quote.source,
    marketCapUsd: quote.marketCapUsd,
    fdvUsd: quote.fdvUsd,
    volumeUsd24h: quote.volumeUsd24h,
    liquidityUsd: quote.liquidityUsd,
    marketIndexed: quote.marketIndexed,
    verified: quote.verified,
  };
}

/** Sync seed from cached quotes: a remounted Home paints priced rows at once. */
export function peekTokenMarket(mints: string[]): Map<string, TokenMarket> {
  const out = new Map<string, TokenMarket>();
  for (const mint of new Set(mints)) {
    if (!mint) continue;
    const quote = peekQuote(`solana:${mint}`);
    if (quote) out.set(mint, toTokenMarket(quote));
  }
  return out;
}

/** Only requested assets are returned; freshness is tracked independently per mint. */
export async function getTokenMarket(mints: string[]): Promise<Map<string, TokenMarket>> {
  const quotes = await getQuotes(mints.map((m) => `solana:${m}`));
  const out = new Map<string, TokenMarket>();
  for (const [asset, quote] of quotes) out.set(asset.slice(7), toTokenMarket(quote));
  return out;
}

// --- portfolio history (Total Balance graph) --------------------------------

/** Price charts expose up to one year; portfolio All uses locally recorded snapshots. */
export type HistoryRange = "1D" | "1W" | "1M" | "1Y" | "ALL";
export const HISTORY_RANGES: readonly HistoryRange[] = ["1D", "1W", "1M", "1Y", "ALL"];

/** Human label of a range, for the change line ("+2.31% Today"). */
export const RANGE_TEXT: Record<HistoryRange, string> = {
  "1D": "Today",
  "1W": "This week",
  "1M": "This month",
  "1Y": "This year",
  ALL: "Available history",
};

const RANGE_DAYS: Record<HistoryRange, string> = {
  "1D": "1",
  "1W": "7",
  "1M": "30",
  "1Y": "365",
  ALL: "365",
};

/** One coin's share of the series: units of the coin priced by its history. */
export interface HistoryLeg {
  /** CoinGecko id, or null when the coin has no historical source. */
  id: string | null;
  units: number;
  /** Constant contribution when there is no history (fiat balance, unpriced tokens). */
  valueUsd: number;
}

/** One point of the Total Balance graph: USD value at a timestamp. */
export interface HistoryPoint {
  t: number;
  value: number;
}

/** Cached chart is visible before revalidation finishes. */
export function peekHistory(id: string, range: HistoryRange): [number, number][] | null {
  return peekPriceHistory(id, Number(RANGE_DAYS[range]));
}
export function getPriceHistory(id: string, range: HistoryRange): Promise<[number, number][] | null> {
  return priceHistory(id, Number(RANGE_DAYS[range]));
}
export function getPriceHistoryDays(id: string, days: number): Promise<[number, number][] | null> {
  return priceHistory(id, Math.min(365, Math.max(1, Math.round(days))));
}

/** Nearest price at time `t` (both sorted); null when the series is empty. */
function priceAt(points: [number, number][], t: number): number | null {
  if (points.length === 0 || t < points[0][0] || t > points[points.length - 1][0]) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < t) lo = mid + 1;
    else hi = mid;
  }
  const after = points[lo];
  const before = points[Math.max(0, lo - 1)];
  return Math.abs(after[0] - t) <= Math.abs(t - before[0]) ? after[1] : before[1];
}

/**
 * Scenario valuation at fixed holdings (used by Insight, never the balance-history chart): each leg's units × its price history, on the
 * densest series' timeline. A coin with no history contributes its current
 * value flat, so the line still ends where the balance card ends.
 */
export function buildHistorySeries(legs: HistoryLeg[], series: Map<string, [number, number][]>): HistoryPoint[] {
  const priced = legs.filter((l) => l.id !== null && (series.get(l.id)?.length ?? 0) > 1);
  const flat = legs
    .filter((l) => !priced.includes(l))
    .reduce((sum, l) => sum + (Number.isFinite(l.valueUsd) ? l.valueUsd : 0), 0);
  const grid = priced
    .map((l) => series.get(l.id as string) as [number, number][])
    .sort((a, b) => b.length - a.length)[0];
  if (!grid) return [];
  return grid.filter(([t]) => priced.every((leg) => {
    const points = series.get(leg.id!)!;
    return t >= points[0][0] && t <= points[points.length - 1][0];
  })).map(([t]) => {
    let value = flat;
    for (const leg of priced) {
      const price = priceAt(series.get(leg.id as string) as [number, number][], t);
      if (price !== null && Number.isFinite(leg.units)) value += leg.units * price;
    }
    return { t, value };
  });
}

/**
 * Estimated USD series of fixed holdings: current units × each coin's own price
 * history, on the densest leg's timeline. Price rows live in IndexedDB, so the
 * estimate still renders offline.
 */
export async function estimateHistory(legs: HistoryLeg[], days: number): Promise<HistoryPoint[]> {
  const ids = [...new Set(legs.map((l) => l.id).filter((id): id is string => id !== null))];
  if (!ids.length) return [];
  const pairs = await Promise.all(ids.map(async (id) => [id, await getPriceHistoryDays(id, days)] as const));
  return buildHistorySeries(legs, new Map(pairs.filter((p): p is [string, [number, number][]] => p[1] !== null)));
}

/** First-to-last move of a series (Home "Today" PnL); null when unavailable. */
export function seriesChange(points: HistoryPoint[]): { change: number; pct: number } | null {
  if (points.length < 2) return null;
  const first = points[0].value;
  const last = points[points.length - 1].value;
  if (!Number.isFinite(first) || !Number.isFinite(last) || first <= 0) return null;
  const change = last - first;
  return { change, pct: (change / first) * 100 };
}

/**
 * Tick step of the total chart: one point per bucket, whatever granularity the
 * provider returned (CoinGecko gives 5 min, hourly or daily).
 */
export const RANGE_STEP: Record<HistoryRange, number> = {
  "1D": 600_000,
  "1W": 3_600_000,
  "1M": 14_400_000,
  "1Y": 259_200_000,
  ALL: 259_200_000,
};

/** One point per fixed bucket, last value wins, ascending. */
export function stepSeries(points: HistoryPoint[], step: number): HistoryPoint[] {
  const buckets = new Map<number, number>();
  for (const p of points) if (Number.isFinite(p.value)) buckets.set(Math.floor(p.t / step) * step, p.value);
  return [...buckets].map(([t, value]) => ({ t, value })).sort((a, b) => a.t - b.t);
}

/**
 * Home's total chart on one uniform grid: observed device snapshots overwrite
 * the estimate in their own bucket (both USD).
 */
export function mergePortfolioHistory(estimated: HistoryPoint[], observed: HistoryPoint[], step: number): HistoryPoint[] {
  const grid = new Map(stepSeries(estimated, step).map((p) => [p.t, p.value]));
  for (const p of stepSeries(observed, step)) grid.set(p.t, p.value);
  return [...grid].map(([t, value]) => ({ t, value })).sort((a, b) => a.t - b.t);
}

/** USD → display currency (rates null falls back to the IDR default). */
export function priceInCurrency(usd: number, currency: Currency, rates: Rates | null): number {
  if (!Number.isFinite(usd)) return 0;
  return currency === "USD" ? usd : usd * (rates?.idrPerUsd ?? NaN);
}
