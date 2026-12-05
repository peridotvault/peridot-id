// Per-mint market data for the Home token list: name, symbol, logo and USD
// price for ANY Solana mint, not only the curated registry. Source is
// CoinGecko's onchain API (GeckoTerminal), keyless — one call per 30 mints,
// cached 60s. A failed lookup only costs metadata: the row still renders from
// the on-chain balance.

import type { Currency, Rates } from "./currency";

export interface TokenMarket {
  name?: string;
  symbol?: string;
  image?: string;
  /** USD per whole token. */
  priceUsd: number;
  /** USD market cap / fully diluted valuation (pool-derived, Token details). */
  marketCapUsd?: number;
  fdvUsd?: number;
  /** USD traded over the last 24h. */
  volumeUsd24h?: number;
}

function num(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

const TTL_MS = 60_000;
const MAX_PER_CALL = 30;
const ENDPOINT = "https://api.geckoterminal.com/api/v2/networks/solana/tokens/multi";

let cache = new Map<string, TokenMarket>();
let fetchedAt = 0;
let inflight: Promise<Map<string, TokenMarket>> | null = null;

async function fetchMints(mints: string[]): Promise<Map<string, TokenMarket>> {
  const out = new Map<string, TokenMarket>();
  const chunks: string[][] = [];
  for (let i = 0; i < mints.length; i += MAX_PER_CALL) chunks.push(mints.slice(i, i + MAX_PER_CALL));
  await Promise.allSettled(
    chunks.map(async (chunk) => {
      const res = await fetch(`${ENDPOINT}/${chunk.join(",")}`, { headers: { accept: "application/json" } });
      if (!res.ok) return;
      const json = (await res.json()) as { data?: { attributes?: Record<string, unknown> }[] };
      for (const item of json.data ?? []) {
        const a = item.attributes;
        const address = typeof a?.address === "string" ? a.address : null;
        if (!a || !address) continue;
        const price = Number(a.price_usd);
        const volume = a.volume_usd as Record<string, unknown> | undefined;
        out.set(address, {
          name: typeof a.name === "string" ? a.name : undefined,
          symbol: typeof a.symbol === "string" ? a.symbol : undefined,
          image: typeof a.image_url === "string" ? a.image_url : undefined,
          priceUsd: Number.isFinite(price) ? price : 0,
          marketCapUsd: num(a.market_cap_usd),
          fdvUsd: num(a.fdv_usd),
          volumeUsd24h: num(volume?.h24),
        });
      }
    }),
  );
  return out;
}

/** Market data for these mints (missing ones fetched, cache refilled on TTL). */
export function getTokenMarket(mints: string[]): Promise<Map<string, TokenMarket>> {
  const stale = Date.now() - fetchedAt >= TTL_MS;
  const targets = (stale ? mints : mints.filter((m) => !cache.has(m))).slice(0, 60);
  if (targets.length === 0) return Promise.resolve(cache);
  if (inflight) return inflight;
  inflight = fetchMints(targets)
    .then((found) => {
      if (stale) cache = new Map();
      for (const [mint, data] of found) cache.set(mint, data);
      fetchedAt = Date.now();
      return cache;
    })
    .catch(() => cache)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

// --- portfolio history (Total Balance graph) --------------------------------

/** Range tabs above the graph; `ALL` = CoinGecko's max, rendered as "All". */
export type HistoryRange = "1D" | "1W" | "1M" | "1Y" | "ALL";
export const HISTORY_RANGES: readonly HistoryRange[] = ["1D", "1W", "1M", "1Y", "ALL"];

/** Human label of a range, for the change line ("+2.31% Today"). */
export const RANGE_TEXT: Record<HistoryRange, string> = {
  "1D": "Today",
  "1W": "This week",
  "1M": "This month",
  "1Y": "This year",
  ALL: "All time",
};

const RANGE_DAYS: Record<HistoryRange, string> = {
  "1D": "1",
  "1W": "7",
  "1M": "30",
  "1Y": "365",
  ALL: "max",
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

const HISTORY_TTL_MS = 5 * 60_000;
const historyCache = new Map<string, { at: number; points: [number, number][] }>();

/**
 * [ms, usd] series for one CoinGecko id. Keyless public endpoint (a Pro key
 * must never ship to the browser); a failed call keeps the last known series.
 */
export async function getPriceHistory(id: string, range: HistoryRange): Promise<[number, number][] | null> {
  return fetchHistory(id, RANGE_DAYS[range], `${id}:${range}`);
}

/**
 * Same series with an explicit day window — the forecast chart needs the real
 * slice of a horizon (e.g. 6 months of a 1Y window), which the fixed ranges
 * above cannot express. Clamped to 365 days: the keyless public endpoint only
 * serves a year of history, and a shorter real leg simply means the forecast
 * fills more of the chart.
 */
export async function getPriceHistoryDays(id: string, days: number): Promise<[number, number][] | null> {
  const clamped = Math.min(365, Math.max(1, Math.round(days)));
  return fetchHistory(id, String(clamped), `${id}:${clamped}d`);
}

async function fetchHistory(
  id: string,
  days: string,
  key: string,
): Promise<[number, number][] | null> {
  const hit = historyCache.get(key);
  if (hit && Date.now() - hit.at < HISTORY_TTL_MS) return hit.points;
  const res = await fetch(
    `https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}`,
  ).catch(() => null);
  const json = res?.ok ? ((await res.json().catch(() => null)) as { prices?: unknown } | null) : null;
  const raw = Array.isArray(json?.prices) ? json.prices : null;
  if (!raw) return hit?.points ?? null;
  const points = raw.filter(
    (p): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
  );
  historyCache.set(key, { at: Date.now(), points });
  return points;
}

/** Nearest price at time `t` (both sorted); null when the series is empty. */
function priceAt(points: [number, number][], t: number): number | null {
  if (points.length === 0) return null;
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
 * Portfolio value over time: each leg's units × its price history, on the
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
  return grid.map(([t]) => {
    let value = flat;
    for (const leg of priced) {
      const price = priceAt(series.get(leg.id as string) as [number, number][], t);
      if (price !== null && Number.isFinite(leg.units)) value += leg.units * price;
    }
    return { t, value };
  });
}

/** USD → display currency (rates null falls back to the IDR default). */
export function priceInCurrency(usd: number, currency: Currency, rates: Rates | null): number {
  if (!Number.isFinite(usd)) return 0;
  return currency === "USD" ? usd : usd * (rates?.idrPerUsd ?? 16000);
}
