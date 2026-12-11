export interface ProviderQuote {
  asset: string; priceUsd: number; priceIdr?: number; name?: string; symbol?: string;
  image?: string; address?: string; marketCapUsd?: number; fdvUsd?: number; volumeUsd24h?: number;
  /** Pool liquidity (USD) behind the quoted price. */
  liquidityUsd?: number;
  /** True when the source indexes this token's market (absence of data is then meaningful). */
  marketIndexed?: boolean;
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
}
export interface MarketProvider {
  quotes(assets: string[]): Promise<ProviderQuote[]>;
  history(asset: string, from: number, to: number): Promise<[number, number][]>;
  /** DEX trades executed by one wallet address on one chain (onchain provider). */
  walletTrades(address: string, chain: string): Promise<ProviderTrade[]>;
  readonly name: string;
}
export const MARKET_PROVIDER = Symbol("MARKET_PROVIDER");
