import type { ExploreScope, ExploreAsset, ExploreDetail } from '@peridotvault/pid-types';
export type { ExploreScope, ExploreAsset, ExplorePage, ExploreDetail } from '@peridotvault/pid-types';
export type ExploreOrder = 'market_cap_desc' | 'volume_desc' | 'trending' | 'losers';
export const EXPLORE_CATEGORIES: Record<Exclude<ExploreScope, 'all'>, string> = {
  stocks: 'tokenized-stock', etfs: 'tokenized-exchange-traded-funds-etfs', xstocks: 'xstocks-ecosystem',
};
export const safeHttps = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; }
};
const finite = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
const nonnegative = (v: unknown) => { const n = finite(v); return n !== null && n >= 0 ? n : null; };
// CoinGecko network id -> the chain name a wallet user recognises.
const CHAIN_LABELS: Record<string, string> = {
  solana: 'Solana', ethereum: 'Ethereum', 'binance-smart-chain': 'BNB Chain', base: 'Base',
  'arbitrum-one': 'Arbitrum', 'optimistic-ethereum': 'Optimism', 'polygon-pos': 'Polygon',
  tron: 'Tron', avalanche: 'Avalanche', 'the-open-network': 'TON', 'near-protocol': 'NEAR',
  sui: 'Sui', aptos: 'Aptos', cardano: 'Cardano', dolomite: 'Dolomite', stellar: 'Stellar',
  'x-layer': 'X Layer', mantle: 'Mantle', hyperliquid: 'Hyperliquid', ink: 'Ink', monad: 'Monad',
  plasma: 'Plasma', starknet: 'Starknet', zksync: 'zkSync', cronos: 'Cronos', sonic: 'Sonic',
  sei: 'Sei', 'sei-v2': 'Sei', 'polygon-zkevm': 'Polygon zkEVM', linea: 'Linea', scroll: 'Scroll',
  'blast': 'Blast', 'mode': 'Mode', 'world-chain': 'World Chain', 'berachain': 'Berachain',
};
// Native L1 coins have no contracts/platforms; name their own chain.
const NATIVE_CHAINS: Record<string, string> = {
  bitcoin: 'Bitcoin', ethereum: 'Ethereum', solana: 'Solana', ripple: 'XRP Ledger', cardano: 'Cardano',
  dogecoin: 'Dogecoin', tron: 'Tron', litecoin: 'Litecoin', 'bitcoin-cash': 'Bitcoin Cash',
  monad: 'Monad', hyperliquid: 'Hyperliquid', binancecoin: 'BNB Chain', 'the-open-network': 'TON',
  'near-protocol': 'NEAR', sui: 'Sui', aptos: 'Aptos', fantom: 'Fantom', 'hedera-hashgraph': 'Hedera',
};
// Chains the wallet knows first; multi-chain assets (e.g. xStocks) prefer Solana.
const CHAIN_PRIORITY = ['solana', 'ethereum', 'binance-smart-chain', 'base', 'arbitrum-one', 'optimistic-ethereum', 'polygon-pos'];

const prettyChain = (key: string): string | null => {
  const label = key.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 40);
  return label || null;
};

/** Primary chain for a CoinGecko coin-list row (`{ id, platforms }`), or null. */
export function primaryChain(row: any): string | null {
  if (!row || typeof row.id !== 'string') return null;
  const platforms = row.platforms && typeof row.platforms === 'object' && !Array.isArray(row.platforms) ? row.platforms : {};
  const keys = Object.keys(platforms).filter((k) => typeof k === 'string' && k.length > 0 && k.length <= 60);
  if (!keys.length) return NATIVE_CHAINS[row.id] ?? null;
  for (const key of CHAIN_PRIORITY) if (keys.includes(key)) return CHAIN_LABELS[key] ?? prettyChain(key);
  return CHAIN_LABELS[keys[0]] ?? prettyChain(keys[0]);
}

export function exploreAsset(row: any, chain: string | null = null): ExploreAsset | null {
  if (!row || typeof row.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,119}$/.test(row.id) || typeof row.name !== 'string' || typeof row.symbol !== 'string') return null;
  return {
    id: row.id, name: row.name.slice(0, 200), symbol: row.symbol.slice(0, 30), image: safeHttps(row.image),
    priceUsd: nonnegative(row.current_price), marketCapUsd: nonnegative(row.market_cap), volumeUsd24h: nonnegative(row.total_volume),
    change24h: finite(row.price_change_percentage_24h_in_currency ?? row.price_change_percentage_24h), change7d: finite(row.price_change_percentage_7d_in_currency),
    rank: nonnegative(row.market_cap_rank), updatedAt: typeof row.last_updated === 'string' && Number.isFinite(Date.parse(row.last_updated)) ? row.last_updated : null,
    sparkline: Array.isArray(row.sparkline_in_7d?.price) ? row.sparkline_in_7d.price.filter((n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0).slice(-168) : [],
    chain: typeof chain === 'string' && chain.length > 0 ? chain.slice(0, 40) : null,
  };
}
function exploreDecimals(row: any): number | null {
  const platforms = row?.detail_platforms && typeof row.detail_platforms === "object" ? row.detail_platforms : {};
  const solana = platforms.solana;
  if (solana && Number.isInteger(solana.decimal_place) && solana.decimal_place >= 0 && solana.decimal_place <= 18) return solana.decimal_place;
  for (const item of Object.values(platforms) as any[]) {
    if (item && Number.isInteger(item.decimal_place) && item.decimal_place >= 0 && item.decimal_place <= 18) return item.decimal_place;
  }
  return null;
}

export function exploreDetail(row: any, id: string): ExploreDetail {
  if (!row || row.id !== id || typeof row.name !== 'string' || typeof row.symbol !== 'string' || !Array.isArray(row.categories)) throw new Error('Invalid market metadata');
  const categories: string[] = row.categories.filter((v: unknown) => typeof v === 'string').slice(0, 50);
  const labels = categories.join(' ').toLowerCase();
  const isXstock = /xstocks/.test(labels);
  const instrument = /tokenized.*(?:etf|exchange.traded.fund)/.test(labels) ? 'tokenized-etf' : /tokenized.*stock/.test(labels) || isXstock ? 'tokenized-stock' : 'crypto';
  const detailPlatforms = row.detail_platforms && typeof row.detail_platforms === 'object' ? row.detail_platforms : {};
  const contractDecimals = (network: string): number | null => {
    const place = detailPlatforms[network]?.decimal_place;
    return Number.isInteger(place) && place >= 0 && place <= 36 ? place : null;
  };
  return {
    id, name: row.name.slice(0, 200), symbol: row.symbol.slice(0, 30), image: safeHttps(row.image), decimals: exploreDecimals(row), categories, isXstock, instrument,
    contracts: Object.entries(row.platforms ?? {}).filter(([network, address]) => network && typeof address === 'string' && address.length > 0 && address.length <= 128).slice(0, 50).map(([network, address]) => ({ network, address: address as string, decimals: contractDecimals(network) })),
    website: safeHttps(row.links?.homepage?.[0]), coingeckoUrl: `https://www.coingecko.com/en/coins/${encodeURIComponent(id)}`,
    priceUsd: nonnegative(row.market_data?.current_price?.usd), marketCapUsd: nonnegative(row.market_data?.market_cap?.usd), volumeUsd24h: nonnegative(row.market_data?.total_volume?.usd),
    change24h: finite(row.market_data?.price_change_percentage_24h), change7d: finite(row.market_data?.price_change_percentage_7d),
    description: typeof row.description?.en === 'string' ? row.description.en.replace(/<[^>]*>/g, '').slice(0, 1600) : '',
    fetchedAt: Date.now(), stale: false,
  };
}

export function xstockMetadata(raw: any, coin: ExploreDetail): ExploreDetail['issuer'] {
  if (!raw || typeof raw.symbol !== 'string' || typeof raw.name !== 'string') return undefined;
  if (typeof raw.coingeckoId === 'string' && raw.coingeckoId !== coin.id) return undefined;
  const networks: Record<string, string> = { solana: 'solana', ethereum: 'ethereum', arbitrum: 'arbitrum-one', optimism: 'optimistic-ethereum', bnb: 'binance-smart-chain' };
  const matched = Array.isArray(raw.deployments) && raw.deployments.some((d: any) => {
    if (typeof d.network !== 'string' || typeof d.address !== 'string') return false;
    const network = networks[d.network.toLowerCase()];
    return coin.contracts.some((c) => c.network === network && (network === 'solana' ? c.address === d.address : c.address.toLowerCase() === d.address.toLowerCase()));
  });
  const verifiedBy = raw.coingeckoId === coin.id ? 'coingecko-id' : matched ? 'contract' : null;
  if (!verifiedBy) return undefined;
  const text = (v: unknown) => typeof v === 'string' && v.length <= 100 ? v : null;
  return { name: raw.name.slice(0, 200), symbol: raw.symbol.slice(0, 30), underlyingSymbol: text(raw.underlying?.symbol),
    isin: text(raw.isin), currency: text(raw.underlying?.currency), tradingHalted: typeof raw.isTradingHalted === 'boolean' ? raw.isTradingHalted : null,
    source: 'https://docs.xstocks.fi/apis/openapi/assets', verifiedBy };
}
