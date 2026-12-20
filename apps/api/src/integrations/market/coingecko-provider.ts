import { EXPLORE_CATEGORIES, exploreAsset, exploreDetail, primaryChain, safeHttps, xstockMetadata, type ExploreOrder, type ExploreScope, type ExplorePage, type ExploreDetail, type ExploreAsset } from './explore-provider';
import { RWA_ID, SOLANA_MINT, rwaDetail, rwaPage, solanaTokenMarket } from './rwa-provider';
import type { RwaDetail, RwaMarketPage, SolanaTokenMarket } from '@peridotvault/pid-types';
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { newestActiveWindow, PRO_HOST, WINDOW_STEP_MS, type MarketProvider, type ProviderQuote, type SolanaMarketToken, type ProviderTrade, type ProviderTradePage } from "./market-provider";

const COINS: Record<string, string> = { "coin:sol": "solana", "coin:usdc": "usd-coin", "coin:eth": "ethereum", "coin:bnb": "binancecoin", "coin:mon": "monad" };
/**
 * Registry chain reference → CoinGecko Onchain network id. Only mainnets the
 * onchain index actually covers; an unmapped chain has no trade history (and
 * must never be sent upstream as a free-form path).
 */
export const TRADE_NETWORKS: Record<string, string> = { "1": "eth", "56": "bsc", "8453": "base", "42161": "arbitrum" };
export const tradeNetwork = (chain: string): string | null => TRADE_NETWORKS[chain] ?? null;
const number = (v: unknown): number | undefined => v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v);

const DAY = 86_400_000;
/** Trades per page; two pages cover a busy 30-day window, the rest waits. */
const TRADES_PER_PAGE = 50;
const TRADES_PAGES = 2;
/** SPL mint, or chain + contract: an asset the onchain index charts. */
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CONTRACT = /^0x[0-9a-fA-F]{40}$/;

/** Onchain asset → index network + token address, or null (never a free-form path). */
export function onchainHistoryAsset(asset: string): { network: string; address: string } | null {
  if (asset.startsWith("solana:")) {
    const mint = asset.slice(7);
    return MINT.test(mint) ? { network: "solana", address: mint } : null;
  }
  const [namespace, chain, contract, ...rest] = asset.split(":");
  if (namespace !== "eip155" || rest.length > 0 || !CONTRACT.test(contract ?? "")) return null;
  const network = TRADE_NETWORKS[chain];
  return network ? { network, address: contract.toLowerCase() } : null;
}

/** OHLCV shape for a span: 5-minute points for a day, hours next, then days. */
function historyWindow(span: number): { timeframe: string; aggregate: number } {
  if (span <= 2 * DAY) return { timeframe: "minute", aggregate: 5 };
  if (span <= 90 * DAY) return { timeframe: "hour", aggregate: 1 };
  return { timeframe: "day", aggregate: 1 };
}

@Injectable()
export class CoinGeckoProvider implements MarketProvider {
  readonly name = "coingecko";
  private active = 0;
  private waiters: Array<() => void> = [];
  private retryAt = 0;
  constructor(private readonly config: ConfigService) {}

  private async json(url: string, cg = true, headers: Record<string, string> = {}): Promise<any> {
    if (Date.now() < this.retryAt) throw new Error("Market provider cooling down");
    if (this.active >= 3) {
      if (this.waiters.length >= 60) throw new Error("Market provider busy");
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    } else this.active++;
    try {
      if (Date.now() < this.retryAt) throw new Error("Market provider cooling down");
      const key = this.config.get<string>("COINGECKO_DEMO_API_KEY");
      const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { ...(cg && key ? { "x-cg-demo-api-key": key } : {}), ...headers } });
      if (res.status === 429) {
        const seconds = Number(res.headers.get("retry-after"));
        this.retryAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) : 60) * 1000;
      }
      if (!res.ok) throw new Error(`Market provider HTTP ${res.status}`);
      return await res.json();
    } finally {
      const next = this.waiters.shift();
      if (next) next(); else this.active--;
    }
  }
  private marketJson(path: string): Promise<any> {
    const key = this.config.get<string>('COINGECKO_PRO_API_KEY');
    return key ? this.json(`${PRO_HOST}/${path}`, false, { 'x-cg-pro-api-key': key })
      : this.json(`https://api.coingecko.com/api/v3/${path}`);
  }
  private searches = new Map<string, { at: number; ids: string[] }>();
  private chainsCache: { at: number; map: Map<string, string>; solana: Map<string, string> } | null = null;
  private chainsInflight: Promise<{ map: Map<string, string>; solana: Map<string, string> }> | null = null;
  private chainsFailedAt = 0;

  /** CoinGecko coin id -> primary chain label + Solana mint; cached, never fatal. */
  private coinList(): Promise<{ map: Map<string, string>; solana: Map<string, string> }> {
    if (this.chainsCache && Date.now() - this.chainsCache.at < 6 * 3_600_000) return Promise.resolve(this.chainsCache);
    if (this.chainsInflight) return this.chainsInflight;
    if (Date.now() - this.chainsFailedAt < 60_000) {
      return Promise.resolve(this.chainsCache ?? { map: new Map(), solana: new Map() });
    }
    this.chainsInflight = this.loadChains().finally(() => { this.chainsInflight = null; });
    return this.chainsInflight;
  }

  private coinChains(): Promise<Map<string, string>> {
    return this.coinList().then((c) => c.map);
  }

  private async loadChains(): Promise<{ map: Map<string, string>; solana: Map<string, string> }> {
    try {
      const list = await this.marketJson('coins/list?include_platform=true');
      if (!Array.isArray(list)) throw new Error('Invalid coin list');
      const map = new Map<string, string>();
      const solana = new Map<string, string>();
      for (const row of list) {
        if (typeof row?.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,119}$/.test(row.id)) continue;
        const chain = primaryChain(row);
        if (chain) map.set(row.id, chain);
        const mint = row?.platforms?.solana;
        if (typeof mint === 'string' && MINT.test(mint)) solana.set(row.id, mint);
      }
      this.chainsCache = { at: Date.now(), map, solana };
      return this.chainsCache;
    } catch {
      this.chainsFailedAt = Date.now();
      return this.chainsCache ?? { map: new Map(), solana: new Map() };
    }
  }

  /** Top Solana tokens by market cap, each with its SPL mint (CoinGecko list + markets). */
  async solanaTokens(): Promise<SolanaMarketToken[]> {
    const params = new URLSearchParams({
      vs_currency: 'usd',
      order: 'market_cap_desc',
      per_page: '100',
      page: '1',
      sparkline: 'false',
    });
    const raw = await this.marketJson(`coins/markets?${params}`);
    if (!Array.isArray(raw)) throw new Error('Invalid market page');
    const { solana } = await this.coinList();
    const items: SolanaMarketToken[] = [];
    for (const row of raw) {
      if (typeof row?.id !== 'string') continue;
      const mint = solana.get(row.id);
      if (!mint || typeof row.symbol !== 'string' || typeof row.name !== 'string') continue;
      items.push({
        id: row.id,
        mint,
        symbol: row.symbol.slice(0, 30),
        name: row.name.slice(0, 200),
        image: safeHttps(row.image),
      });
    }
    return items;
  }

  private assetsOf(raw: any[], chains: Map<string, string>): ExploreAsset[] {
    const items: ExploreAsset[] = [];
    for (const row of raw) {
      const asset = exploreAsset(row, typeof row?.id === 'string' ? chains.get(row.id) ?? null : null);
      if (asset) items.push(asset);
    }
    return items;
  }

  private async trending(): Promise<ExplorePage> {
    const response = await this.marketJson('search/trending');
    const ids = (Array.isArray(response?.coins) ? response.coins : [])
      .map((c: any) => c?.item?.id)
      .filter((id: unknown) => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,119}$/.test(id))
      .slice(0, 15);
    if (!ids.length) return { items: [], page: 1, hasMore: false, fetchedAt: Date.now(), stale: false };
    const params = new URLSearchParams({ vs_currency: 'usd', ids: ids.join(','), per_page: String(ids.length), sparkline: 'true', price_change_percentage: '24h,7d' });
    const raw = await this.marketJson(`coins/markets?${params}`);
    if (!Array.isArray(raw)) throw new Error('Invalid trending page');
    const byId = new Map(raw.map((row: any) => [row.id, row]));
    const ordered: any[] = [];
    for (const id of ids) if (byId.has(id)) ordered.push(byId.get(id));
    return { items: this.assetsOf(ordered, await this.coinChains()), page: 1, hasMore: false, fetchedAt: Date.now(), stale: false };
  }

  private async losers(): Promise<ExplorePage> {
    const params = new URLSearchParams({ vs_currency: 'usd', order: 'market_cap_desc', per_page: '250', page: '1', sparkline: 'true', price_change_percentage: '24h,7d' });
    const raw = await this.marketJson(`coins/markets?${params}`);
    if (!Array.isArray(raw)) throw new Error('Invalid market page');
    const change = (row: any) => number(row.price_change_percentage_24h_in_currency ?? row.price_change_percentage_24h);
    const ranked = [...raw].sort((a, b) => {
      const x = change(a); const y = change(b);
      if (x === undefined) return y === undefined ? 0 : 1;
      if (y === undefined) return -1;
      return x - y || String(a.id).localeCompare(String(b.id));
    }).slice(0, 5);
    return { items: this.assetsOf(ranked, await this.coinChains()), page: 1, hasMore: false, fetchedAt: Date.now(), stale: false };
  }

  async explore(scope: ExploreScope, page: number, order: ExploreOrder, query: string): Promise<ExplorePage> {
    if (!query && order === 'trending') return this.trending();
    if (!query && order === 'losers') return this.losers();
    const cgOrder = order === 'volume_desc' ? 'volume_desc' : 'market_cap_desc';
    const params = new URLSearchParams({ vs_currency: 'usd', order: cgOrder, per_page: '50', page: String(page), sparkline: 'true', price_change_percentage: '24h,7d' });
    if (scope !== 'all') params.set('category', EXPLORE_CATEGORIES[scope]);
    if (query) {
      let search = this.searches.get(query);
      if (!search || Date.now() - search.at > 300_000) {
        const response = await this.marketJson(`search?query=${encodeURIComponent(query)}`);
        if (!Array.isArray(response.coins)) throw new Error('Invalid search');
        search = { at: Date.now(), ids: response.coins.map((c: any) => c.id).filter((id: unknown) => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,119}$/.test(id)).slice(0, 250) };
        if (this.searches.size >= 50) this.searches.delete(this.searches.keys().next().value!);
        this.searches.set(query, search);
      }
      if (!search.ids.length) return { items: [], page, hasMore: false, fetchedAt: Date.now(), stale: false };
      params.set('ids', search.ids.join(','));
    }
    const raw = await this.marketJson(`coins/markets?${params}`);
    if (!Array.isArray(raw)) throw new Error('Invalid market page');
    return { items: this.assetsOf(raw, await this.coinChains()), page, hasMore: raw.length === 50, fetchedAt: Date.now(), stale: false };
  }
  async exploreDetail(id: string): Promise<ExploreDetail> {
    const raw = await this.marketJson(`coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false`);
    const detail = exploreDetail(raw, id);
    if (detail.isXstock) {
      const symbol = detail.symbol.replace(/x$/i, '').toUpperCase() + 'x';
      if (/^[A-Z0-9.-]{1,20}x$/.test(symbol)) {
        try {
          const response = await fetch(`https://api.xstocks.fi/api/v2/public/assets/${encodeURIComponent(symbol)}`, { signal: AbortSignal.timeout(5000) });
          if (response.ok) detail.issuer = xstockMetadata(await response.json(), detail);
        } catch { /* Keep CoinGecko metadata available when the issuer is offline. */ }
      }
    }
    return detail;
  }
  /** CoinGecko RWA aggregates: one entry per underlying stock, ETF or commodity. */
  async rwaMarkets(page: number): Promise<RwaMarketPage> {
    const raw = await this.marketJson(`rwas/markets?per_page=100&page=${page}&order=market_cap_desc`);
    const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : null;
    if (!items) throw new Error('Invalid RWA page');
    return rwaPage(items, page, 100);
  }
  async rwaDetail(id: string): Promise<RwaDetail> {
    if (!RWA_ID.test(id)) throw new Error('Invalid RWA id');
    const raw = await this.marketJson(`rwas/${id}?tokens=true&tokenized_market_data=true`);
    const base = rwaDetail(raw, id);
    const mints = base.tokens.map((t) => t.solanaMint).filter((m): m is string => m !== null).slice(0, 3);
    const settled = await Promise.allSettled(mints.map((mint) => this.solanaTokenMarket(mint)));
    const solanaMarkets = settled.filter((r): r is PromiseFulfilledResult<SolanaTokenMarket> => r.status === 'fulfilled').map((r) => r.value);
    return { ...base, solanaMarkets };
  }
  async solanaTokenMarket(mint: string): Promise<SolanaTokenMarket> {
    if (!SOLANA_MINT.test(mint)) throw new Error('Invalid Solana mint');
    const [pools, info] = await Promise.all([
      this.marketJson(`onchain/networks/solana/tokens/${mint}/pools?include=base_token,quote_token,dex`),
      this.marketJson(`onchain/networks/solana/tokens/${mint}/info`),
    ]);
    return solanaTokenMarket(mint, pools, info);
  }
  async quotes(assets: string[]): Promise<ProviderQuote[]> {
    const result: ProviderQuote[] = [];
    const native = assets.filter((a) => COINS[a]);
    const mints = assets.filter((a) => a.startsWith("solana:"));
    // Failures remain failures: never stamp a failed lookup as a fresh quote.
    if (native.length) {
      const json = await this.json(`https://api.coingecko.com/api/v3/simple/price?ids=${native.map((a) => COINS[a]).join(",")}&vs_currencies=usd,idr&include_market_cap=true&include_24hr_vol=true&include_last_updated_at=true`);
      for (const asset of native) {
        const q = json[COINS[asset]];
        const usd = number(q?.usd);
        if (usd === undefined || usd <= 0) continue;
        const observedAt = number(q.last_updated_at);
        result.push({ asset, priceUsd: usd, priceIdr: number(q.idr), marketCapUsd: number(q.usd_market_cap), volumeUsd24h: number(q.usd_24h_vol), source: this.name, observedAt: observedAt ? observedAt * 1000 : Date.now(), stale: false });
      }
    }
    // SPL mints: the same onchain index that prices ERC-20 holdings, so one
    // provider answers every token (no second host, no second rate budget).
    if (mints.length) {
      const key = this.config.get<string>("COINGECKO_PRO_API_KEY");
      if (!key) throw new Error("CoinGecko Onchain is not configured");
      const json = await this.json(
        `${PRO_HOST}/onchain/networks/solana/tokens/multi/${mints.map((a) => a.slice(7)).join(",")}`,
        false,
        { "x-cg-pro-api-key": key },
      );
      if (!Array.isArray(json?.data)) throw new Error("Invalid market response");
      for (const item of json.data) {
        const a = item?.attributes;
        if (!a || !mints.includes(`solana:${a.address}`)) continue;
        const usd = number(a.price_usd);
        const priceUsd = usd !== undefined && usd > 0 ? usd : null;
        const name = typeof a.name === "string" && a.name.trim() ? a.name : undefined;
        const symbol = typeof a.symbol === "string" && a.symbol.trim() ? a.symbol : undefined;
        const image = typeof a.image_url === "string" && a.image_url.trim() ? a.image_url : undefined;
        // A token the onchain index knows but cannot price is still useful as
        // metadata (name/symbol/logo); never drop it just because price is null.
        if (priceUsd === null && !name && !symbol) continue;
        result.push({
          asset: `solana:${a.address}`, address: a.address, priceUsd, name, symbol, image,
          marketCapUsd: number(a.market_cap_usd), fdvUsd: number(a.fdv_usd), volumeUsd24h: number(a.volume_usd?.h24),
          liquidityUsd: number(a.total_reserve_in_usd), marketIndexed: true,
          verified: typeof a.coingecko_coin_id === "string" && a.coingecko_coin_id.length > 0,
          source: "coingecko-onchain", observedAt: Date.now(), stale: false,
        });
      }
    }
    return result;
  }
  /**
   * Wallet trade history (CoinGecko Onchain, Pro host). DEX swaps only: a plain
   * transfer or a CEX withdrawal is not a trade and never appears here.
   *
   * The endpoint answers an explicit window only (max 30 days, `from` and `to`
   * together; without them, the last 7 days), so a dormant wallet needs a walk:
   * 30-day windows newest first, `before` (the client's oldest stored trade)
   * anchoring the next step back. An empty lookback is the finished past.
   */
  async walletTrades(address: string, chain: string, before?: number): Promise<ProviderTradePage> {
    const network = tradeNetwork(chain);
    if (!network) return { trades: [], complete: true };
    const who = address.toLowerCase();
    const ceiling = before && before > 0 ? before : Date.now();
    const end = await newestActiveWindow(async (windowEnd) => {
      const probe = await this.tradePage(network, who, windowEnd - WINDOW_STEP_MS, windowEnd, 1, null);
      return probe.rows.length > 0;
    }, ceiling);
    if (end === null) return { trades: [], complete: true };
    const trades: ProviderTrade[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < TRADES_PAGES; page++) {
      const read = await this.tradePage(network, who, end - WINDOW_STEP_MS, end, TRADES_PER_PAGE, cursor);
      for (const row of read.rows) {
        const a = row?.attributes;
        if (!a || (a.kind !== "buy" && a.kind !== "sell")) continue;
        const at = typeof a.block_timestamp === "string" ? a.block_timestamp : null;
        if (!at || typeof a.tx_hash !== "string") continue;
        trades.push({
          id: String(row.id ?? `${a.tx_hash}:${a.kind}`),
          chain,
          txHash: a.tx_hash,
          at,
          kind: a.kind,
          fromToken: String(a.from_token_address ?? "").toLowerCase(),
          fromAmount: String(a.from_token_amount ?? ""),
          toToken: String(a.to_token_address ?? "").toLowerCase(),
          toAmount: String(a.to_token_amount ?? ""),
          valueUsd: number(a.volume_in_usd) ?? null,
          dex: typeof a.pool_dex === "string" && a.pool_dex !== "" ? a.pool_dex : null,
        });
      }
      cursor = read.cursor;
      if (!cursor) break;
    }
    // Rows found: the past is not finished, the next open steps one window back.
    return { trades, complete: false };
  }
  /** One page of trades inside one window; a quiet window reads as empty. */
  private async tradePage(network: string, address: string, from: number, to: number, perPage: number, cursor: string | null): Promise<{ rows: any[]; cursor: string | null }> {
    const key = this.config.get<string>("COINGECKO_PRO_API_KEY");
    if (!key) throw new Error("CoinGecko Onchain is not configured");
    const query = new URLSearchParams({
      per_page: String(perPage),
      from: String(Math.max(0, Math.floor(from / 1000))),
      to: String(Math.floor(to / 1000)),
    });
    if (cursor) query.set("cursor", cursor);
    const res = await fetch(`${PRO_HOST}/onchain/networks/${network}/wallets/${encodeURIComponent(address)}/trades?${query}`, {
      signal: AbortSignal.timeout(8000),
      headers: { "x-cg-pro-api-key": key },
    });
    if (!res.ok) throw new Error(`Onchain provider HTTP ${res.status}`);
    const json = await res.json();
    const next = json?.meta?.next_cursor;
    return { rows: Array.isArray(json?.data) ? json.data : [], cursor: typeof next === "string" && next ? next : null };
  }
  async history(asset: string, from: number, to: number): Promise<[number, number][]> {
    const coinId = COINS[asset] ?? (/^[a-z0-9][a-z0-9._-]{0,119}$/.test(asset) ? asset : null);
    if (!coinId) return this.onchainHistory(asset, from, to);
    const json = await this.marketJson(`coins/${encodeURIComponent(coinId)}/market_chart/range?vs_currency=usd&from=${Math.floor(from / 1000)}&to=${Math.floor(to / 1000)}`);
    if (!Array.isArray(json?.prices)) throw new Error("Invalid price history");
    const points = json.prices.filter((p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0 && p[0] >= from && p[0] <= to);
    if (!points.length) throw new Error("Empty price history");
    return points.sort((a: number[], b: number[]) => a[0] - b[0]);
  }
  /**
   * Token price history from the same onchain index that prices the row. Day,
   * hour and minute candles are indexed to `limit` points back from now, so the
   * window picks the candle size; close price is the point value.
   */
  private async onchainHistory(asset: string, from: number, to: number): Promise<[number, number][]> {
    const key = this.config.get<string>("COINGECKO_PRO_API_KEY");
    const target = onchainHistoryAsset(asset);
    if (!target) throw new Error("Unsupported historical asset");
    // No Pro key: token legs stay flat (coin ids still chart via market_chart).
    if (!key) return [];
    const { timeframe, aggregate } = historyWindow(to - from);
    const res = await fetch(
      `${PRO_HOST}/onchain/networks/${target.network}/tokens/${target.address}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=1000&currency=usd&token=base`,
      { signal: AbortSignal.timeout(8000), headers: { "x-cg-pro-api-key": key } },
    );
    // An unindexed/sparse token is no data, not an outage: the chart stays flat
    // instead of surfacing a 503 (matches the no-key behavior in the docs).
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Onchain history HTTP ${res.status}`);
    const json = await res.json();
    const rows: unknown = json?.data?.attributes?.ohlcv_list;
    if (!Array.isArray(rows)) throw new Error("Invalid onchain history");
    const points = rows
      .filter((r): r is number[] => Array.isArray(r) && Number.isFinite(Number(r[0])) && Number(r[4]) > 0)
      // Candles carry seconds; every other history source here is milliseconds.
      .map((r): [number, number] => [Number(r[0]) * 1000, Number(r[4])])
      .filter(([at]) => at >= from && at <= to)
      .sort((a, b) => a[0] - b[0]);
    return points;
  }
}
