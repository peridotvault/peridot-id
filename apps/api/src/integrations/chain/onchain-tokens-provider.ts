// ERC-20 holdings with prices, from CoinGecko Onchain (Pro host).
//
// The chain index (Blockscout) lists balances but knows no price, so an ERC-20
// row had no USD value. CoinGecko's wallet-balances endpoint answers both at
// once, for every network it indexes. Native coins are skipped: the wallet
// reads those from the chain RPC and prices them from the coin id.
//
// The same index answers "does this token have a market at all" (tokens/multi):
// a contract with no pool, no supply market cap, no volume and no CoinGecko coin
// id is the airdrop/scam drop every wallet collects. Those signals ride along on
// the holding so the wallet can leave the row out.
import type { ProviderToken, TokenProvider } from "./token-provider";
import { PRO_HOST } from "../market/market-provider";
import { tradeNetwork } from "../market/coingecko-provider";
/** Networks the onchain wallet endpoints index (chain reference → network id). */
export const ONCHAIN_WALLET_CHAINS = ["1", "56", "8453", "42161"] as const;

interface TokenInfo {
  address?: string;
  image_url?: string | null;
  coingecko_coin_id?: string | null;
  market_cap_usd?: string | null;
  total_reserve_in_usd?: string | null;
  volume_usd?: { h24?: string | null } | null;
}

interface Balance {
  network?: string;
  /** Contract, or the native placeholder address. */
  address?: string;
  token_type?: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  balance_raw?: string;
  price_usd?: string;
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return v === null || v === undefined || v === "" || !Number.isFinite(n) || n <= 0 ? null : n;
};

/** What tokens/multi says about one contract; absent when it has no pool. */
type MarketMeta = Pick<ProviderToken, "image" | "liquidityUsd" | "volumeUsd24h" | "marketCapUsd" | "verified">;

export class OnchainTokens implements TokenProvider {
  readonly chains = ONCHAIN_WALLET_CHAINS;
  constructor(private readonly apiKey: string) {}

  async tokens(address: string, chain: string): Promise<ProviderToken[]> {
    const network = tradeNetwork(chain);
    if (!network) return [];
    const res = await fetch(
      `${PRO_HOST}/onchain/wallets/${encodeURIComponent(address)}/balances?networks=${network}&per_page=50`,
      { signal: AbortSignal.timeout(8000), headers: { "x-cg-pro-api-key": this.apiKey } },
    );
    if (!res.ok) throw new Error(`Onchain provider HTTP ${res.status}`);
    const json = await res.json();
    const balances: Balance[] = json?.data?.attributes?.balances ?? [];
    const rows: ProviderToken[] = [];
    for (const b of balances) {
      const contract = b.address?.toLowerCase() ?? null;
      const amount = b.balance_raw && /^[0-9]+$/.test(b.balance_raw) ? BigInt(b.balance_raw) : 0n;
      // Undecoded token (no scale): its base units would print a wrong amount.
      const decimals = typeof b.decimals === "number" && Number.isFinite(b.decimals) ? b.decimals : null;
      if (!contract || b.token_type === "native" || amount <= 0n || decimals === null) continue;
      rows.push({
        token: contract,
        symbol: b.symbol ?? null,
        name: b.name ?? null,
        decimals,
        amount: amount.toString(),
        priceUsd: num(b.price_usd),
        image: null,
        liquidityUsd: null,
        volumeUsd24h: null,
        marketCapUsd: null,
        verified: false,
        marketIndexed: false,
      });
    }
    if (rows.length === 0) return rows;
    // One multi-token call fills logo + market signals for the whole list.
    const meta = await this.marketMeta(network, rows.map((r) => r.token));
    return rows.map((r) => ({ ...r, marketIndexed: meta !== null, ...(meta?.get(r.token) ?? {}) }));
  }

  /** Per-contract market data; null means the call failed, not "no market". */
  private async marketMeta(network: string, contracts: string[]): Promise<Map<string, MarketMeta> | null> {
    try {
      const res = await fetch(`${PRO_HOST}/onchain/networks/${network}/tokens/multi/${contracts.join(",")}`, {
        signal: AbortSignal.timeout(8000),
        headers: { "x-cg-pro-api-key": this.apiKey },
      });
      if (!res.ok) return null;
      const json = await res.json();
      const data: Array<{ attributes?: TokenInfo }> = json?.data ?? [];
      return new Map(
        data.flatMap((t) => {
          const contract = t.attributes?.address?.toLowerCase();
          if (!contract) return [];
          const a = t.attributes!;
          return [[contract, {
            image: a.image_url ?? null,
            liquidityUsd: num(a.total_reserve_in_usd),
            volumeUsd24h: num(a.volume_usd?.h24),
            marketCapUsd: num(a.market_cap_usd),
            verified: Boolean(a.coingecko_coin_id),
          }]] as Array<[string, MarketMeta]>;
        }),
      );
    } catch {
      // A missing logo must never fail the holdings read.
      return null;
    }
  }
}
