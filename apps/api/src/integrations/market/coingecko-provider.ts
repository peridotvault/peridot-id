import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { MarketProvider, ProviderQuote } from "./market-provider";

const COINS: Record<string, string> = { "coin:sol": "solana", "coin:usdc": "usd-coin", "coin:eth": "ethereum", "coin:bnb": "binancecoin", "coin:mon": "monad" };
const number = (v: unknown): number | undefined => v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v);

@Injectable()
export class CoinGeckoProvider implements MarketProvider {
  readonly name = "coingecko";
  private active = 0;
  private waiters: Array<() => void> = [];
  private retryAt = 0;
  constructor(private readonly config: ConfigService) {}

  private async json(url: string, cg = true): Promise<any> {
    if (Date.now() < this.retryAt) throw new Error("Market provider cooling down");
    if (this.active >= 3) {
      if (this.waiters.length >= 60) throw new Error("Market provider busy");
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    } else this.active++;
    try {
      if (Date.now() < this.retryAt) throw new Error("Market provider cooling down");
      const key = this.config.get<string>("COINGECKO_DEMO_API_KEY");
      const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: cg && key ? { "x-cg-demo-api-key": key } : {} });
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
    if (mints.length) {
      const json = await this.json(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/multi/${mints.map((a) => a.slice(7)).join(",")}`, false);
      if (!Array.isArray(json?.data)) throw new Error("Invalid market response");
      for (const item of json.data) {
        const a = item?.attributes;
        const usd = number(a?.price_usd);
        if (!a || usd === undefined || usd <= 0 || !mints.includes(`solana:${a.address}`)) continue;
        result.push({ asset: `solana:${a.address}`, address: a.address, priceUsd: usd, name: typeof a.name === "string" ? a.name : undefined, symbol: typeof a.symbol === "string" ? a.symbol : undefined, image: typeof a.image_url === "string" ? a.image_url : undefined, marketCapUsd: number(a.market_cap_usd), fdvUsd: number(a.fdv_usd), volumeUsd24h: number(a.volume_usd?.h24), source: "geckoterminal", observedAt: Date.now(), stale: false });
      }
    }
    return result;
  }
  async history(asset: string, from: number, to: number): Promise<[number, number][]> {
    if (!COINS[asset]) throw new Error("Unsupported historical asset");
    const json = await this.json(`https://api.coingecko.com/api/v3/coins/${COINS[asset]}/market_chart/range?vs_currency=usd&from=${Math.floor(from / 1000)}&to=${Math.floor(to / 1000)}`);
    if (!Array.isArray(json?.prices)) throw new Error("Invalid price history");
    const points = json.prices.filter((p: unknown): p is [number, number] => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0 && p[0] >= from && p[0] <= to);
    if (!points.length) throw new Error("Empty price history");
    return points.sort((a: number[], b: number[]) => a[0] - b[0]);
  }
}
