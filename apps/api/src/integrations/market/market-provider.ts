export interface ProviderQuote {
  asset: string; priceUsd: number; priceIdr?: number; name?: string; symbol?: string;
  image?: string; address?: string; marketCapUsd?: number; fdvUsd?: number; volumeUsd24h?: number;
  source: string; observedAt: number; stale: boolean;
}
export interface MarketProvider {
  quotes(assets: string[]): Promise<ProviderQuote[]>;
  history(asset: string, from: number, to: number): Promise<[number, number][]>;
  readonly name: string;
}
export const MARKET_PROVIDER = Symbol("MARKET_PROVIDER");
