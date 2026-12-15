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
  contracts: { network: string; address: string }[];
  website: string | null; coingeckoUrl: string; priceUsd: number | null;
  marketCapUsd: number | null; volumeUsd24h: number | null;
  change24h: number | null; change7d: number | null; description: string;
  fetchedAt: number; stale: boolean;
  issuer?: { name: string; symbol: string; underlyingSymbol: string | null; isin: string | null; currency: string | null; tradingHalted: boolean | null; source: string; verifiedBy: 'coingecko-id' | 'contract' };
}
