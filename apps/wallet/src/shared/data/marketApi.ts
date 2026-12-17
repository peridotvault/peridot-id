import { create } from "zustand";
import { API_BASE_URL } from "../app/config.ts";
import { cachedRead, peekCached } from "./apiCache.ts";

export interface Quote {
  asset: string; /** Null = metadata-only quote for a held token without a price. */
  priceUsd: number | null; priceIdr?: number; name?: string; symbol?: string;
  image?: string; address?: string; marketCapUsd?: number; fdvUsd?: number; volumeUsd24h?: number;
  liquidityUsd?: number; marketIndexed?: boolean; verified?: boolean;
  source: string; observedAt: number; stale: boolean;
}
export interface PriceHistory {
  asset: string; prices: [number, number][]; source: string; observedAt: number; stale: boolean; resolution: number;
}
// Zustand owns reactive freshness; Dexie owns durable data, without duplicating arrays in UI state.
export const useMarketStatus = create<{ stale: boolean; updatedAt: number | null }>(() => ({ stale: false, updatedAt: null }));
const statuses = new Map<string, { stale: boolean; at: number }>();
function record(key: string, stale: boolean, at: number) {
  statuses.set(key, { stale, at });
  const values = [...statuses.values()];
  useMarketStatus.setState({ stale: values.some((v) => v.stale), updatedAt: Math.min(...values.map((v) => v.at)) });
}
const aliases: Record<string, string> = { solana: "coin:sol", "usd-coin": "coin:usdc", ethereum: "coin:eth", binancecoin: "coin:bnb", monad: "coin:mon" };
export const marketAsset = (id: string) => aliases[id] ?? id;
async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE_URL}/v1/market/${path}`, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Market HTTP ${res.status}`);
  return res.json() as Promise<T>;
}
let queued = new Map<string, { resolve: (q: Quote) => void; reject: (e: unknown) => void }[]>();
function requestQuote(asset: string): Promise<Quote> {
  return new Promise((resolve, reject) => {
    const first = queued.size === 0;
    queued.set(asset, [...(queued.get(asset) ?? []), { resolve, reject }]);
    if (first) setTimeout(() => {
      const batch = queued;
      queued = new Map();
      const assets = [...batch.keys()];
      for (let i = 0; i < assets.length; i += 30) {
        const chunk = assets.slice(i, i + 30);
        void get<{ quotes: Quote[] }>(`quotes?assets=${encodeURIComponent(chunk.join(","))}`).then((result) => {
          if (!Array.isArray(result.quotes)) throw new Error("Invalid quotes");
          for (const a of chunk) {
            const q = result.quotes.find((q) => {
              if (q.asset !== a || !Number.isFinite(q.observedAt)) return false;
              const priced = typeof q.priceUsd === "number" && Number.isFinite(q.priceUsd) && q.priceUsd > 0;
              const named = (typeof q.name === "string" && q.name.length > 0) || (typeof q.symbol === "string" && q.symbol.length > 0);
              // A market-indexed quote with no metadata/price is the provider's
              // "no market behind this mint" answer; keep it so the spam rule runs.
              return priced || named || q.marketIndexed === true;
            });
            for (const waiter of batch.get(a) ?? []) q ? waiter.resolve(q) : waiter.reject(new Error("Quote unavailable"));
          }
        }).catch((e) => { for (const a of chunk) for (const waiter of batch.get(a) ?? []) waiter.reject(e); });
      }
    }, 10);
  });
}
/** Last cached quote for painting before a revalidation finishes (no fetch). */
export function peekQuote(asset: string): Quote | null {
  return peekCached<Quote>(`market.quote:v2:${marketAsset(asset)}`) ?? null;
}
export async function getQuotes(assets: string[]): Promise<Map<string, Quote>> {
  const pairs = await Promise.all([...new Set(assets.map(marketAsset))].map(async (asset) => {
    try {
      const q = await cachedRead<Quote>(`market.quote:v2:${asset}`, { ttlMs: 300_000, tier: "local", staleOnError: true, shouldCache: (q: Quote) => !q.stale }, () => requestQuote(asset));
      const stale = q.stale || Date.now() - q.observedAt >= 300_000;
      record(asset, stale, q.observedAt);
      return [asset, { ...q, stale }] as const;
    } catch { record(asset, true, Date.now()); return null; }
  }));
  return new Map(pairs.filter((p): p is NonNullable<typeof p> => p !== null));
}
export function peekPriceHistory(id: string, days: number): [number, number][] | null {
  return peekCached<PriceHistory>(`market.history:${marketAsset(id)}:${days}`)?.prices ?? null;
}
export async function priceHistory(id: string, days: number): Promise<[number, number][] | null> {
  const asset = marketAsset(id);
  const ttl = days <= 7 ? 900_000 : 21_600_000;
  try {
    const h = await cachedRead<PriceHistory>(`market.history:${asset}:${days}`, { ttlMs: ttl, tier: "local", staleOnError: true, shouldCache: (h: PriceHistory) => !h.stale }, async () => {
      const h = await get<PriceHistory>(`history?asset=${encodeURIComponent(asset)}&days=${days}`);
      if (!Array.isArray(h.prices) || !h.prices.length || !Number.isFinite(h.observedAt) || h.prices.some((p) => !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || p[1] <= 0)) throw new Error("Invalid history");
      return h;
    });
    record(`history:${asset}:${days}`, h.stale || Date.now() - h.observedAt >= ttl, h.observedAt);
    return h.prices;
  } catch { record(`history:${asset}:${days}`, true, Date.now()); return null; }
}
