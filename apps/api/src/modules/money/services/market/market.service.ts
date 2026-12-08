import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { MARKET_PROVIDER, type MarketProvider } from "../../../../integrations/market/market-provider";
import { MarketRepository } from "../../repositories/market/market.repository";
import type { MarketHistory, MarketQuote } from "../../schemas/market/market.dto";

const QUOTE_TTL = 300_000;
@Injectable()
export class MarketService {
  private memory = new Map<string, { at: number; value: unknown }>();
  private inflight = new Map<string, Promise<unknown>>();
  private quoteQueue = new Map<string, { resolve: () => void; reject: (e: unknown) => void }>();
  private retryAt = new Map<string, number>();
  constructor(private readonly repo: MarketRepository, @Inject(MARKET_PROVIDER) private readonly provider: MarketProvider) {}
  private remember(key: string, value: unknown, at: number) {
    if (this.memory.size >= 1000) this.memory.delete(this.memory.keys().next().value!);
    this.memory.set(key, { at, value });
  }
  private async read(key: string) {
    const hit = this.memory.get(key);
    if (hit) return hit;
    const stored = await this.repo.get(key);
    if (stored) this.remember(key, stored.value, stored.at);
    return stored;
  }
  private refresh<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    if (Date.now() < (this.retryAt.get(key) ?? 0)) return Promise.reject(new ServiceUnavailableException("Market data temporarily unavailable"));
    const promise = fn().catch(() => {
      if (this.retryAt.size >= 1000) this.retryAt.delete(this.retryAt.keys().next().value!);
      this.retryAt.set(key, Date.now() + 60_000);
      throw new ServiceUnavailableException("Market data temporarily unavailable");
    }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }
  private refreshQuote(asset: string): Promise<void> {
    return this.refresh(`quote:${asset}`, () => new Promise<void>((resolve, reject) => {
      const first = this.quoteQueue.size === 0;
      this.quoteQueue.set(asset, { resolve, reject });
      if (first) setTimeout(() => {
        const queue = this.quoteQueue;
        this.quoteQueue = new Map();
        const assets = [...queue.keys()];
        const chunks: string[][] = [];
        for (const group of [assets.filter((a) => a.startsWith("coin:")), assets.filter((a) => !a.startsWith("coin:"))]) {
          for (let i = 0; i < group.length; i += 30) chunks.push(group.slice(i, i + 30));
        }
        for (const chunk of chunks) {
          void this.provider.quotes(chunk).then(async (quotes) => {
            for (const a of chunk) {
              const quote = quotes.find((q) => q.asset === a);
              if (!quote) { queue.get(a)!.reject(new Error("Quote unavailable")); continue; }
              try {
                const now = Date.now();
                await this.repo.put(`quote:${a}`, quote, now);
                this.remember(`quote:${a}`, quote, now);
                queue.get(a)!.resolve();
              } catch (error) { queue.get(a)!.reject(error); }
            }
          }).catch((error) => { for (const a of chunk) queue.get(a)!.reject(error); });
        }
      }, 10);
    }));
  }
  async quotes(assets: string[]): Promise<{ quotes: MarketQuote[]; missing: string[] }> {
    const unique = [...new Set(assets)];
    const hits = await Promise.all(unique.map((a) => this.read(`quote:${a}`)));
    const due = unique.filter((_, i) => !hits[i] || Date.now() - hits[i]!.at >= QUOTE_TTL);
    if (due.length) {
      const update = Promise.allSettled(due.map((asset) => this.refreshQuote(asset)));
      // Existing users get their last quote immediately; cold misses wait once.
      if (hits.every(Boolean)) void update.catch(() => undefined);
      else await update.catch(() => undefined);
    }
    const quotes: MarketQuote[] = [];
    for (const asset of unique) {
      const hit = await this.read(`quote:${asset}`);
      if (hit) { const q = hit.value as MarketQuote; quotes.push({ ...q, stale: Date.now() - q.observedAt >= QUOTE_TTL }); }
    }
    if (!quotes.length) throw new ServiceUnavailableException("Market data temporarily unavailable");
    return { quotes, missing: unique.filter((a) => !quotes.some((q) => q.asset === a)) };
  }
  async history(asset: string, days: number): Promise<MarketHistory> {
    const resolution = days <= 1 ? 300_000 : days <= 90 ? 3_600_000 : 86_400_000;
    const key = `history:${asset}:${days}`;
    const ttl = days <= 7 ? 900_000 : 21_600_000;
    const hit = await this.read(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value as unknown as MarketHistory;
    const update = this.refresh(key, async () => {
      const now = Date.now();
      const start = now - days * 86_400_000;
      const stored = await this.repo.points(asset, resolution, start, now);
      // Backfill missing start; otherwise refresh only a tail with correction overlap.
      const covered = stored.length > 1 && stored[0][0] <= start + resolution * 2;
      const from = covered ? Math.max(start, stored[stored.length - 1][0] - resolution * 2) : start;
      const fresh = await this.provider.history(asset, from, now);
      await this.repo.savePoints(asset, resolution, this.provider.name, fresh);
      const prices = await this.repo.points(asset, resolution, start, now);
      const value: MarketHistory = { asset, prices, source: this.provider.name, observedAt: now, stale: false, resolution };
      await this.repo.put(key, value, now);
      this.remember(key, value, now);
      return value;
    });
    if (hit) { void update.catch(() => undefined); return { ...(hit.value as unknown as MarketHistory), stale: true }; }
    return update;
  }
}
