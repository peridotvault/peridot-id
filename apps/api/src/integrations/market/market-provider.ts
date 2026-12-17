import type { ExploreOrder, ExploreScope, ExplorePage, ExploreDetail } from './explore-provider';
import type { RwaDetail, RwaMarketPage, SolanaTokenMarket } from '@peridotvault/pid-types';
export interface ProviderQuote {
  asset: string; /** Null = metadata-only row (held token the source cannot price). */
  priceUsd: number | null; priceIdr?: number; name?: string; symbol?: string;
  image?: string; address?: string; marketCapUsd?: number; fdvUsd?: number; volumeUsd24h?: number;
  /** Pool liquidity (USD) behind the quoted price. */
  liquidityUsd?: number;
  /** True when the source indexes this token's market (absence of data is then meaningful). */
  marketIndexed?: boolean;
  /** Provider maps this contract to a known coin / verified token. */
  verified?: boolean;
  source: string; observedAt: number; stale: boolean;
}
export interface ProviderTrade {
  id: string;
  /** Registry chain reference the trade settled on ("8453"), never a host name. */
  chain: string;
  txHash: string;
  /** ISO timestamp from the chain. */
  at: string;
  kind: "buy" | "sell";
  /** Token contract (or the network's wrapped-native address) as the provider reports it. */
  fromToken: string;
  /** Decimal units, exactly as the provider reports them (not base units). */
  fromAmount: string;
  toToken: string;
  toAmount: string;
  valueUsd: number | null;
  /** Pool's DEX identifier as the provider reports it ("uniswap_v3"); null when absent. */
  dex: string | null;
}
export interface ProviderTradePage {
  trades: ProviderTrade[];
  /** False = older trades still exist behind the window this read stopped at. */
  complete: boolean;
}

/** CoinGecko Pro host: the onchain endpoints and the keyed key header live here. */
export const PRO_HOST = "https://pro-api.coingecko.com/api/v3";

/**
 * The onchain wallet endpoints answer one explicit window only: at most 30
 * days, `from` and `to` always together, and the last 7 days when neither is
 * sent. A wallet whose last movement is older than that therefore reads as
 * empty, so every feed walks back 30 days at a time from a `before` ceiling.
 */
export const WINDOW_STEP_MS = 30 * 86_400_000;
/** Windows a call is willing to walk before calling the past empty (2 years). */
export const WINDOW_LOOKBACK = 24;
/** Windows probed at once: a dormant wallet must not cost 24 round-trips. */
export const WINDOW_BATCH = 6;

/**
 * Newest window `probe` reports as non-empty, walking back from `ceiling` in
 * batches of six. Null means the whole lookback is empty: the past is finished.
 */
export async function newestActiveWindow(probe: (end: number) => Promise<boolean>, ceiling: number): Promise<number | null> {
  for (let offset = 0; offset < WINDOW_LOOKBACK; offset += WINDOW_BATCH) {
    const ends = Array.from(
      { length: Math.min(WINDOW_BATCH, WINDOW_LOOKBACK - offset) },
      (_, k) => ceiling - (offset + k) * WINDOW_STEP_MS,
    );
    const hits = await Promise.all(ends.map(async (end) => ({ end, hit: await probe(end) })));
    const hit = hits.find((h) => h.hit);
    if (hit) return hit.end;
  }
  return null;
}

/** Top Solana token from CoinGecko markets joined with its SPL mint. */
export interface SolanaMarketToken {
  id: string;
  mint: string;
  symbol: string;
  name: string;
  image: string | null;
}

export interface MarketProvider {
  solanaTokens?(): Promise<SolanaMarketToken[]>;
  explore?(scope: ExploreScope, page: number, order: ExploreOrder, query: string): Promise<ExplorePage>;
  exploreDetail?(id: string): Promise<ExploreDetail>;
  /** Tokenized real world assets: CoinGecko's /rwas/* aggregates across issuers. */
  rwaMarkets?(page: number): Promise<RwaMarketPage>;
  rwaDetail?(id: string): Promise<RwaDetail>;
  /** Solana pools and holder distribution for one SPL mint (CoinGecko Onchain). */
  solanaTokenMarket?(mint: string): Promise<SolanaTokenMarket>;
  quotes(assets: string[]): Promise<ProviderQuote[]>;
  history(asset: string, from: number, to: number): Promise<[number, number][]>;
  /**
   * DEX trades of one wallet on one chain, newest active window first, or the
   * window before `before` (ms epoch) when walking further back.
   */
  walletTrades(address: string, chain: string, before?: number): Promise<ProviderTradePage>;
  readonly name: string;
}
export const MARKET_PROVIDER = Symbol("MARKET_PROVIDER");
