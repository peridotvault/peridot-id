import type { ExploreQuery } from '../../schemas/market/market.dto';
import type { ExplorePage, ExploreDetail } from '../../../../integrations/market/explore-provider';
import { BadRequestException, Inject, Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { TRANSFER_PROVIDER, type TransferProvider } from "../../../../integrations/chain/onchain-transfers-provider";
import { NFT_PROVIDER, TOKEN_PROVIDER, type NftProvider, type TokenProvider } from "../../../../integrations/chain/token-provider";
import { MARKET_PROVIDER, type MarketProvider, type ProviderQuote } from "../../../../integrations/market/market-provider";
import { JupiterTokenProvider } from "../../../../integrations/market/jupiter-token-provider";
import { MarketRepository } from "../../repositories/market/market.repository";
import type { MarketHistory, MarketQuote, MarketWalletNft, MarketWalletToken, MarketWalletTradePage, MarketWalletTransferPage } from "../../schemas/market/market.dto";
import type { RwaDetail, RwaMarketPage, SolanaTokenMarket } from "@peridotvault/pid-types";

const QUOTE_TTL = 300_000;
const TRADES_TTL = 60_000;
@Injectable()
export class MarketService {
  private memory = new Map<string, { at: number; value: unknown }>();
  private inflight = new Map<string, Promise<unknown>>();
  private quoteQueue = new Map<string, { resolve: () => void; reject: (e: unknown) => void }>();
  private retryAt = new Map<string, number>();
  constructor(
    private readonly repo: MarketRepository,
    @Inject(MARKET_PROVIDER) private readonly provider: MarketProvider,
    @Inject(TRANSFER_PROVIDER) private readonly transfers: TransferProvider,
    @Inject(TOKEN_PROVIDER) private readonly tokens: TokenProvider,
    @Optional() private readonly jupiterTokens?: JupiterTokenProvider,
    @Optional() @Inject(NFT_PROVIDER) private readonly nfts?: NftProvider,
  ) {}
  private async catalogRead<T extends { fetchedAt: number; stale: boolean }>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.read(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value as T;
    try {
      return await this.refresh(key, async () => {
        const value = await load();
        await this.repo.put(key, value, Date.now());
        this.remember(key, value, Date.now());
        return value;
      });
    } catch (error) {
      if (hit && Date.now() - hit.at < 86_400_000) return { ...hit.value as T, stale: true };
      throw error;
    }
  }
  async explore(query: ExploreQuery): Promise<ExplorePage> {
    const q = query.q.trim().toLowerCase();
    if (q && query.scope !== 'all') throw new BadRequestException('Search uses the All category');
    if (!this.provider.explore) throw new ServiceUnavailableException('Explore is unavailable');
    return this.catalogRead(`explore:v1:${query.scope}:${query.order}:${query.page}:${q}`, 300_000,
      () => this.provider.explore!(query.scope, query.page, query.order, q));
  }
  async exploreAsset(id: string): Promise<ExploreDetail> {
    if (!this.provider.exploreDetail) throw new ServiceUnavailableException('Asset metadata unavailable');
    return this.catalogRead(`explore-detail:v2:${id}`, 3_600_000, () => this.provider.exploreDetail!(id));
  }
  async rwaList(page: number): Promise<RwaMarketPage> {
    if (!this.provider.rwaMarkets) throw new ServiceUnavailableException('RWA data unavailable');
    return this.catalogRead(`rwa:v1:list:${page}`, 300_000, () => this.provider.rwaMarkets!(page));
  }
  async rwaDetail(id: string): Promise<RwaDetail> {
    if (!this.provider.rwaDetail) throw new ServiceUnavailableException('RWA data unavailable');
    return this.catalogRead(`rwa:v1:detail:${id}`, 300_000, () => this.provider.rwaDetail!(id));
  }
  async solanaTokenMarket(mint: string): Promise<SolanaTokenMarket> {
    if (!this.provider.solanaTokenMarket) throw new ServiceUnavailableException('Token market unavailable');
    return this.catalogRead(`solana-market:v1:${mint}`, 120_000, () => this.provider.solanaTokenMarket!(mint));
  }
  /** Top Solana tokens (CoinGecko markets + SPL mints) for the swap picker. */
  async swapTokens(): Promise<{ items: { id: string; mint: string; symbol: string; name: string; image: string | null }[]; fetchedAt: number; stale: boolean }> {
    if (!this.provider.solanaTokens) throw new ServiceUnavailableException('Token list unavailable');
    return this.catalogRead('swap-tokens:v1', 300_000, async () => ({
      items: await this.provider.solanaTokens!(),
      fetchedAt: Date.now(),
      stale: false,
    }));
  }
  /** A cached/persisted quote is usable when it identifies/prices the asset, or
   *  is the authoritative "market answered and does not know this mint" marker. */
  private usableQuote(asset: string, q: Partial<ProviderQuote & MarketQuote> | null | undefined): boolean {
    if (!q || q.asset !== asset) return false;
    if (asset.startsWith("solana:")) {
      if (typeof q.address === "string" && q.address && q.address !== asset.slice(7)) return false;
      if (q.marketIndexed === true) return true;
    }
    const name = typeof q.name === "string" ? q.name.trim() : "";
    const symbol = typeof q.symbol === "string" ? q.symbol.trim() : "";
    const priced = typeof q.priceUsd === "number" && Number.isFinite(q.priceUsd) && q.priceUsd > 0;
    return Boolean(name || symbol || priced);
  }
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
            // Solana mints CoinGecko Onchain did not answer (or left unpriced)
            // fall back to the Jupiter token directory for metadata/price.
            const unresolved = chunk.filter((a) => {
              if (!a.startsWith("solana:")) return false;
              const quote = quotes.find((q) => q.asset === a);
              return !quote || quote.verified !== true || quote.priceUsd === null || !quote.name || !quote.symbol || !quote.image;
            });
            const fallback = unresolved.length && this.jupiterTokens
              ? await this.jupiterTokens.quotes(unresolved).catch(() => [] as ProviderQuote[])
              : [];
            const byAsset = new Map(fallback.map((q) => [q.asset, q]));
            for (const a of chunk) {
              const primaryRaw = quotes.find((q) => q.asset === a);
              const primary = primaryRaw && this.usableQuote(a, primaryRaw) ? primaryRaw : undefined;
              const extraRaw = byAsset.get(a);
              const extra = extraRaw && this.usableQuote(a, extraRaw) ? extraRaw : undefined;
              const nonEmpty = (value: unknown) => value !== undefined && value !== null && !(typeof value === "string" && value.trim() === "");
              let quote = primary && extra
                ? {
                    ...extra,
                    ...Object.fromEntries(Object.entries(primary).filter(([, value]) => nonEmpty(value))),
                    priceUsd: primary.priceUsd ?? extra.priceUsd,
                    name: primary.name ?? extra.name,
                    symbol: primary.symbol ?? extra.symbol,
                    image: primary.image ?? extra.image,
                    verified: primary.verified === true || extra.verified === true,
                  } as ProviderQuote
                : primary ?? extra;
              if (a.startsWith("solana:")) {
                // CoinGecko Onchain answered this chunk. Absence from its
                // response is meaningful: the market does not index the mint.
                // Keep the calculation meaningful by marking the fallback (or
                // an unidentifiable mint) marketIndexed so spam rules apply.
                if (!quote || !this.usableQuote(a, quote)) {
                  const now = Date.now();
                  quote = {
                    asset: a, address: a.slice(7), priceUsd: null, marketIndexed: true, verified: false,
                    source: "coingecko-onchain", observedAt: now, stale: false,
                  } as ProviderQuote;
                } else {
                  quote = { ...quote, marketIndexed: true };
                }
              } else if (!quote || !this.usableQuote(a, quote)) {
                queue.get(a)!.reject(new Error("Quote unavailable")); continue;
              }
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
    const badHit = unique.map((asset, i) => !!hits[i] && !this.usableQuote(asset, hits[i]!.value as MarketQuote));
    // Old Solana rows predate the authoritative marketIndexed marker (Jupiter
    // fallback stored false); re-read them before serving so spam rules apply.
    const staleShape = unique.map((asset, i) => asset.startsWith("solana:") && !!hits[i] && (hits[i]!.value as MarketQuote).marketIndexed !== true);
    const due = unique.filter((asset, i) => {
      const hit = hits[i];
      if (!hit || badHit[i] || staleShape[i] || Date.now() - hit.at >= QUOTE_TTL) return true;
      // One-time refresh for old SPL quote rows stored before the verified flag
      // existed (otherwise a low-liquidity token stays hidden until TTL).
      return asset.startsWith("solana:") && (hit.value as MarketQuote).verified === undefined;
    });
    if (due.length) {
      const update = Promise.allSettled(due.map((asset) => this.refreshQuote(asset)));
      // Existing users get their last quote immediately; cold or invalid rows wait once.
      if (hits.every(Boolean) && !badHit.some(Boolean) && !staleShape.some(Boolean)) void update.catch(() => undefined);
      else await update.catch(() => undefined);
    }
    const quotes: MarketQuote[] = [];
    for (const asset of unique) {
      const hit = await this.read(`quote:${asset}`);
      if (hit && this.usableQuote(asset, hit.value as MarketQuote)) {
        const q = hit.value as MarketQuote;
        quotes.push({ ...q, stale: Date.now() - q.observedAt >= QUOTE_TTL });
      }
    }
    if (!quotes.length) throw new ServiceUnavailableException("Market data temporarily unavailable");
    return { quotes, missing: unique.filter((a) => !quotes.some((q) => q.asset === a)) };
  }
  /**
   * One wallet's DEX trades on one chain, newest active window first. `before`
   * walks backwards through the address's past (30-day windows, newest first);
   * the caller stores what it gets, so a long history fills over several opens.
   * Failures degrade to an unknown page, never to a finished one.
   */
  async walletTrades(address: string, chain: string, before?: number): Promise<MarketWalletTradePage> {
    const key = `trades:${chain}:${address.toLowerCase()}:${before ?? 0}`;
    const hit = this.memory.get(key);
    if (hit && Date.now() - hit.at < TRADES_TTL) return hit.value as MarketWalletTradePage;
    const value = await this.refresh(key, async () => {
      try {
        return await this.provider.walletTrades(address.toLowerCase(), chain, before);
      } catch {
        // Unknown, not finished: the client keeps walking back on the next open.
        return { trades: [], complete: false } as MarketWalletTradePage;
      }
    });
    this.remember(key, value, Date.now());
    return value;
  }
  /**
   * One wallet's plain token transfers on one chain, from the onchain index.
   * A transfer is not a trade, so it is read from the transfers feed instead of
   * the DEX one. `before` walks backwards through the address's past; the
   * caller stores what it gets, so a long history is filled over several opens.
   * Failures degrade to an empty page: an unavailable index must not break the
   * coin screen.
   */
  async walletTransfers(address: string, chain: string, before?: number): Promise<MarketWalletTransferPage> {
    if (!this.transfers.chains.includes(chain)) return { transfers: [], complete: true };
    const key = `transfers:${chain}:${address.toLowerCase()}:${before ?? 0}`;
    const hit = this.memory.get(key);
    if (hit && Date.now() - hit.at < TRADES_TTL) return hit.value as MarketWalletTransferPage;
    const value = await this.refresh(key, async () => {
      try {
        const page = await this.transfers.transfers(address.toLowerCase(), chain, before);
        return { transfers: page.rows, complete: page.complete } as MarketWalletTransferPage;
      } catch {
        // Unknown, not finished: the client keeps walking back on the next open.
        return { transfers: [], complete: false } as MarketWalletTransferPage;
      }
    });
    this.remember(key, value, Date.now());
    return value;
  }
  /**
   * ERC-20 balances of one wallet on one chain, priced when the provider indexes
   * the token. Home lists a held token as its own coin row, which is the only
   * way its transfer history has a page.
   */
  async walletTokens(address: string, chain: string): Promise<MarketWalletToken[]> {
    if (!this.tokens.chains.includes(chain)) return [];
    const key = `tokens:${chain}:${address.toLowerCase()}`;
    const hit = this.memory.get(key);
    if (hit && Date.now() - hit.at < TRADES_TTL) return hit.value as MarketWalletToken[];
    const value = await this.refresh(key, async () => {
      try {
        return await this.tokens.tokens(address.toLowerCase(), chain);
      } catch {
        return [] as MarketWalletToken[];
      }
    });
    this.remember(key, value, Date.now());
    return value;
  }
  /** ERC-721 / ERC-1155 collectibles of one EVM wallet on one indexed chain. */
  async walletNfts(address: string, chain: string): Promise<MarketWalletNft[]> {
    if (!this.nfts || !this.nfts.chains.includes(chain)) return [];
    const key = `nfts:${chain}:${address.toLowerCase()}`;
    const hit = this.memory.get(key);
    if (hit && Date.now() - hit.at < TRADES_TTL) return hit.value as MarketWalletNft[];
    const value = await this.refresh(key, async () => {
      try {
        const rows = await this.nfts!.nfts(address.toLowerCase(), chain);
        return rows.map((n) => ({ chain, ...n }));
      } catch {
        return [] as MarketWalletNft[];
      }
    });
    this.remember(key, value, Date.now());
    return value;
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
