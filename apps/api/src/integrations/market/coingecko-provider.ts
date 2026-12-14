import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { newestActiveWindow, PRO_HOST, WINDOW_STEP_MS, type MarketProvider, type ProviderQuote, type ProviderTrade, type ProviderTradePage } from "./market-provider";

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
        const usd = number(a?.price_usd);
        if (!a || usd === undefined || usd <= 0 || !mints.includes(`solana:${a.address}`)) continue;
        result.push({ asset: `solana:${a.address}`, address: a.address, priceUsd: usd, name: typeof a.name === "string" ? a.name : undefined, symbol: typeof a.symbol === "string" ? a.symbol : undefined, image: typeof a.image_url === "string" ? a.image_url : undefined, marketCapUsd: number(a.market_cap_usd), fdvUsd: number(a.fdv_usd), volumeUsd24h: number(a.volume_usd?.h24), liquidityUsd: number(a.total_reserve_in_usd), marketIndexed: true, source: "coingecko-onchain", observedAt: Date.now(), stale: false });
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
    if (!COINS[asset]) return this.onchainHistory(asset, from, to);
    const json = await this.json(`https://api.coingecko.com/api/v3/coins/${COINS[asset]}/market_chart/range?vs_currency=usd&from=${Math.floor(from / 1000)}&to=${Math.floor(to / 1000)}`);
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
    if (!key || !target) throw new Error("Unsupported historical asset");
    const { timeframe, aggregate } = historyWindow(to - from);
    const res = await fetch(
      `${PRO_HOST}/onchain/networks/${target.network}/tokens/${target.address}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=1000&currency=usd&token=base`,
      { signal: AbortSignal.timeout(8000), headers: { "x-cg-pro-api-key": key } },
    );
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
    if (!points.length) throw new Error("Empty price history");
    return points;
  }
}
