import type { ExploreScope, ExplorePage, ExploreDetail, RwaMarketPage, RwaDetail } from '@peridotvault/pid-types';
import { API_BASE_URL } from '../app/config.ts';
import { cachedRead } from './apiCache.ts';
async function read<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE_URL}/v1/market/${path}`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Market data is temporarily unavailable');
  return response.json() as Promise<T>;
}
export type ExploreOrder = 'market_cap_desc' | 'volume_desc' | 'trending' | 'losers';
export function explorePage(scope: ExploreScope, page: number, order: ExploreOrder, q: string) {
  const params = new URLSearchParams({ scope, page: String(page), order, q });
  return cachedRead<ExplorePage>(`explore:${params}`, { ttlMs: 300_000, tier: 'device', staleOnError: true }, async () => {
    const result = await read<ExplorePage>(`explore?${params}`);
    if (!Array.isArray(result.items) || result.items.some((r) => typeof r.id !== 'string' || typeof r.name !== 'string')) throw new Error('Invalid market feed');
    return result;
  });
}

export interface MarketSwapToken {
  id: string;
  mint: string;
  symbol: string;
  name: string;
  image: string | null;
}

/** Top Solana tokens from CoinGecko markets joined with their SPL mints. */
export function swapMarketTokens() {
  return cachedRead<{ items: MarketSwapToken[]; fetchedAt: number; stale: boolean }>(
    'market:swap-tokens',
    { ttlMs: 300_000, tier: 'device', staleOnError: true },
    async () => {
      const result = await read<{ items: MarketSwapToken[]; fetchedAt: number; stale: boolean }>('swap-tokens');
      if (!Array.isArray(result.items)) throw new Error('Invalid token list');
      return result;
    },
  );
}

export function exploreDetail(id: string) {
  return cachedRead<ExploreDetail>(`explore-detail:v2:${id}`, { ttlMs: 3_600_000, tier: 'device', staleOnError: true }, async () => {
    const result = await read<ExploreDetail>(`explore/${encodeURIComponent(id)}`);
    if (result.id !== id || !Array.isArray(result.contracts) || !Array.isArray(result.categories)) throw new Error('Invalid asset metadata');
    return result;
  });
}

const NETWORK_LABELS: Record<string, string> = {
  solana: 'Solana', ethereum: 'Ethereum', 'binance-smart-chain': 'BNB Chain', base: 'Base',
  'arbitrum-one': 'Arbitrum', 'optimistic-ethereum': 'Optimism', 'polygon-pos': 'Polygon',
  tron: 'Tron', avalanche: 'Avalanche', 'the-open-network': 'TON', 'near-protocol': 'NEAR',
  sui: 'Sui', aptos: 'Aptos', cardano: 'Cardano', stellar: 'Stellar', 'x-layer': 'X Layer',
  mantle: 'Mantle', hyperliquid: 'Hyperliquid', ink: 'Ink', monad: 'Monad', plasma: 'Plasma',
  starknet: 'Starknet', zksync: 'zkSync', cronos: 'Cronos', sonic: 'Sonic', sei: 'Sei',
  'sei-v2': 'Sei', 'polygon-zkevm': 'Polygon zkEVM', linea: 'Linea', scroll: 'Scroll',
  'world-chain': 'World Chain', berachain: 'Berachain',
};
export const NETWORK_PRIORITY = ['solana', 'ethereum', 'binance-smart-chain', 'base', 'arbitrum-one', 'optimistic-ethereum', 'polygon-pos'];
export function exploreNetworkLabel(network: string): string {
  return NETWORK_LABELS[network] ?? (network.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || network);
}

export function rwaList(page = 1) {
  return cachedRead<RwaMarketPage>(`market.rwa:list:${page}`, { ttlMs: 300_000, tier: 'device', staleOnError: true }, async () => {
    const result = await read<RwaMarketPage>(`rwa?page=${page}`);
    if (!Array.isArray(result.items)) throw new Error('Invalid RWA feed');
    return result;
  });
}

export function rwaDetail(id: string) {
  return cachedRead<RwaDetail>(`market.rwa:detail:${id}`, { ttlMs: 300_000, tier: 'device', staleOnError: true }, async () => {
    const result = await read<RwaDetail>(`rwa/${encodeURIComponent(id)}`);
    if (result.id !== id || !Array.isArray(result.tokens)) throw new Error('Invalid RWA detail');
    return result;
  });
}
