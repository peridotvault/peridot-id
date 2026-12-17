export type ExploreScope = 'all' | 'stocks' | 'etfs' | 'xstocks';
export interface ExploreAsset {
  id: string; symbol: string; name: string; image: string | null;
  priceUsd: number | null; marketCapUsd: number | null; volumeUsd24h: number | null;
  change24h: number | null; change7d: number | null; rank: number | null;
  updatedAt: string | null; sparkline: number[]; chain: string | null;
}
export interface ExplorePage {
  items: ExploreAsset[]; page: number; hasMore: boolean; fetchedAt: number; stale: boolean;
}
export interface ExploreDetail {
  id: string; name: string; symbol: string; image: string | null; decimals: number | null; categories: string[];
  isXstock: boolean; instrument: 'tokenized-stock' | 'tokenized-etf' | 'crypto';
  contracts: { network: string; address: string; decimals?: number | null }[];
  website: string | null; coingeckoUrl: string; priceUsd: number | null;
  marketCapUsd: number | null; volumeUsd24h: number | null;
  change24h: number | null; change7d: number | null; description: string;
  fetchedAt: number; stale: boolean;
  issuer?: { name: string; symbol: string; underlyingSymbol: string | null; isin: string | null; currency: string | null; tradingHalted: boolean | null; source: string; verifiedBy: 'coingecko-id' | 'contract' };
}

export type RwaAssetType = 'stock' | 'commodity' | 'etf';
/** One underlying asset (a stock, ETF or commodity) with CoinGecko's aggregated tokenized market data. */
export interface RwaMarket {
  id: string; symbol: string; name: string; assetType: RwaAssetType; image: string | null;
  priceUsd: number | null; marketCapUsd: number | null; volumeUsd24h: number | null;
  change24h: number | null; sparkline: number[]; updatedAt: string | null;
}
export interface RwaMarketPage {
  items: RwaMarket[]; page: number; hasMore: boolean; fetchedAt: number; stale: boolean;
}
/** One issuer's token tracking an RWA. */
export interface RwaIssuerToken {
  id: string; symbol: string; name: string; image: string | null;
  issuerId: string | null; issuerName: string | null;
  priceUsd: number | null; marketCapUsd: number | null; volumeUsd24h: number | null;
  chain: string | null; solanaMint: string | null;
}
export interface SolanaPool {
  address: string; name: string; dex: string | null;
  liquidityUsd: number | null; volumeUsd24h: number | null;
  buys24h: number | null; sells24h: number | null; change24h: number | null;
}
export interface SolanaTokenMarket {
  mint: string; holders: number | null; top10Share: number | null; gtScore: number | null;
  mintAuthority: boolean | null; freezeAuthority: boolean | null;
  pools: SolanaPool[]; fetchedAt: number; stale: boolean;
}
export interface RwaDetail {
  id: string; symbol: string; name: string; assetType: RwaAssetType; image: string | null;
  priceUsd: number | null; marketCapUsd: number | null; volumeUsd24h: number | null; change24h: number | null;
  tokens: RwaIssuerToken[]; solanaMarkets: SolanaTokenMarket[];
  fetchedAt: number; stale: boolean;
}
