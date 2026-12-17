// Fallback metadata for Solana mints CoinGecko Onchain does not price/index:
// the Jupiter token directory returns symbol/name/icon/price for any SPL mint.
// CoinGecko remains primary; this only fills mints it did not answer.
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { ProviderQuote } from "./market-provider";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TTL_MS = 300_000;
const CHUNK = 25;

interface JupiterToken {
  id?: unknown;
  symbol?: unknown;
  name?: unknown;
  icon?: unknown;
  usdPrice?: unknown;
  isVerified?: unknown;
  tags?: unknown;
  decimals?: unknown;
}

@Injectable()
export class JupiterTokenProvider {
  private readonly cache = new Map<string, { at: number; quote: ProviderQuote | null }>();
  constructor(private readonly config: ConfigService) {}

  private async fetchMints(mints: string[]): Promise<Map<string, JupiterToken>> {
    const key = this.config.get<string>("JUPITER_API_KEY");
    const host = key ? "https://api.jup.ag" : "https://lite-api.jup.ag";
    const url = `${host}/tokens/v2/search?query=${encodeURIComponent(mints.join(","))}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json", ...(key ? { "x-api-key": key } : {}) },
    });
    if (!res.ok) throw new Error(`Jupiter tokens HTTP ${res.status}`);
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) throw new Error("Invalid Jupiter token response");
    const found = new Map<string, JupiterToken>();
    for (const item of raw as JupiterToken[]) {
      if (typeof item?.id === "string" && mints.includes(item.id)) found.set(item.id, item);
    }
    return found;
  }

  private quoteOf(mint: string, token: JupiterToken | undefined): ProviderQuote | null {
    if (!token || typeof token.symbol !== "string" || typeof token.name !== "string") return null;
    const name = token.name.trim().slice(0, 200);
    const symbol = token.symbol.trim().slice(0, 30);
    // A mint Jupiter cannot name is not a token listing — never persist a
    // blank placeholder as metadata (a held token with no identity is noise).
    if (!name && !symbol) return null;
    const price = typeof token.usdPrice === "number" && Number.isFinite(token.usdPrice) && token.usdPrice > 0 ? token.usdPrice : null;
    const tags = Array.isArray(token.tags) ? token.tags.filter((t): t is string => typeof t === "string") : [];
    return {
      asset: `solana:${mint}`,
      address: mint,
      priceUsd: price,
      name: name || symbol,
      symbol: symbol || name,
      image: typeof token.icon === "string" && /^https:\/\//.test(token.icon) ? token.icon : undefined,
      // Not a market index on its own: once CoinGecko Onchain has answered
      // without indexing the mint, MarketService marks the final quote
      // marketIndexed so the spam calculation decides visibility.
      marketIndexed: false,
      verified: token.isVerified === true || tags.includes("verified") || tags.includes("moonshot-verified"),
      source: "jupiter-token",
      observedAt: Date.now(),
      stale: false,
    };
  }

  /** Quotes for the requested Solana assets that Jupiter can identify. */
  async quotes(assets: string[]): Promise<ProviderQuote[]> {
    const mints = [...new Set(assets.filter((a) => a.startsWith("solana:")).map((a) => a.slice(7)))].filter((m) => MINT.test(m));
    if (mints.length === 0) return [];
    const pending = mints.filter((m) => {
      const hit = this.cache.get(m);
      return !hit || Date.now() - hit.at >= TTL_MS;
    });
    for (let i = 0; i < pending.length; i += CHUNK) {
      const chunk = pending.slice(i, i + CHUNK);
      try {
        const found = await this.fetchMints(chunk);
        const now = Date.now();
        for (const mint of chunk) this.cache.set(mint, { at: now, quote: this.quoteOf(mint, found.get(mint)) });
        if (this.cache.size > 500) {
          for (const [key, entry] of this.cache) if (now - entry.at >= TTL_MS) this.cache.delete(key);
          while (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value as string);
        }
      } catch {
        // Leave uncached so the next quote read retries; CoinGecko result stays usable.
      }
    }
    return mints.map((m) => this.cache.get(m)?.quote ?? null).filter((q): q is ProviderQuote => q !== null);
  }
}
