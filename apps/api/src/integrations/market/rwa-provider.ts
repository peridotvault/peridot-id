import type { RwaAssetType, RwaDetail, RwaIssuerToken, RwaMarket, SolanaPool, SolanaTokenMarket } from '@peridotvault/pid-types';
import { primaryChain, safeHttps } from './explore-provider';

/** RWA ids are CoinGecko slugs, the same shape as coin ids; an id goes into an upstream path. */
export const RWA_ID = /^[a-z0-9][a-z0-9._-]{0,119}$/;
export const SOLANA_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ASSET_TYPES: ReadonlySet<string> = new Set(['stock', 'commodity', 'etf']);

const finite = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
const nonnegative = (v: unknown): number | null => { const n = finite(v); return n !== null && n >= 0 ? n : null; };
const text = (v: unknown, max = 200): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
const isoOrNull = (v: unknown): string | null => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;
const numberOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const boolOrNull = (v: unknown): boolean | null => v === 'yes' ? true : v === 'no' ? false : null;

function marketData(raw: any) {
  const m = raw?.tokenized_market_data && typeof raw.tokenized_market_data === 'object' ? raw.tokenized_market_data : {};
  return {
    priceUsd: nonnegative(m.current_price),
    marketCapUsd: nonnegative(m.market_cap),
    volumeUsd24h: nonnegative(m.total_volume),
    change24h: finite(m.price_change_percentage_24h),
    updatedAt: isoOrNull(m.last_updated),
  };
}

function sparkline(raw: any): number[] {
  const prices = raw?.tokenized_market_data?.sparkline_in_7d?.price;
  return Array.isArray(prices)
    ? prices.filter((n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0).slice(-168)
    : [];
}

export function rwaMarket(row: any): RwaMarket | null {
  if (!row || typeof row.id !== 'string' || !RWA_ID.test(row.id)) return null;
  const symbol = text(row.symbol, 30);
  const name = text(row.name, 200);
  const assetType = typeof row.asset_type === 'string' && ASSET_TYPES.has(row.asset_type) ? row.asset_type as RwaAssetType : null;
  if (!symbol || !name || !assetType) return null;
  return {
    id: row.id, symbol, name, assetType, image: safeHttps(row.image),
    ...marketData(row), sparkline: sparkline(row),
  };
}

export function rwaPage(raw: any[], page: number, perPage: number) {
  const items = Array.isArray(raw) ? raw.map(rwaMarket).filter((x): x is RwaMarket => x !== null) : [];
  return { items, page, hasMore: Array.isArray(raw) && raw.length >= perPage, fetchedAt: Date.now(), stale: false };
}

function issuerToken(row: any): RwaIssuerToken | null {
  if (!row || typeof row.id !== 'string' || !RWA_ID.test(row.id)) return null;
  const symbol = text(row.symbol, 30);
  const name = text(row.name, 200);
  if (!symbol || !name) return null;
  const platforms = row.platforms && typeof row.platforms === 'object' && !Array.isArray(row.platforms) ? row.platforms : {};
  const mint = typeof platforms.solana === 'string' && SOLANA_MINT.test(platforms.solana) ? platforms.solana : null;
  return {
    id: row.id, symbol, name, image: safeHttps(row.image),
    issuerId: text(row.issuer_details?.id, 120),
    issuerName: text(row.issuer_details?.name, 200),
    priceUsd: nonnegative(row.current_price ?? row.market_data?.current_price?.usd),
    marketCapUsd: nonnegative(row.market_cap ?? row.market_data?.market_cap?.usd),
    volumeUsd24h: nonnegative(row.total_volume ?? row.market_data?.total_volume?.usd),
    chain: primaryChain({ id: row.id, platforms }),
    solanaMint: mint,
  };
}

export function rwaDetail(raw: any, id: string, solanaMarkets: SolanaTokenMarket[] = []): RwaDetail {
  if (!raw || raw.id !== id) throw new Error('Invalid RWA data');
  const base = rwaMarket(raw);
  if (!base) throw new Error('Invalid RWA data');
  const tokens = Array.isArray(raw.tokens)
    ? raw.tokens.map(issuerToken).filter((t: RwaIssuerToken | null): t is RwaIssuerToken => t !== null).slice(0, 60)
    : [];
  const { sparkline: _sparkline, ...summary } = base;
  return { ...summary, tokens, solanaMarkets, fetchedAt: Date.now(), stale: false };
}

export function solanaPools(raw: any): SolanaPool[] {
  const included = new Map<string, any>();
  for (const item of Array.isArray(raw?.included) ? raw.included : []) {
    if (item && typeof item.id === 'string') included.set(item.id, item);
  }
  const pools: SolanaPool[] = [];
  for (const pool of Array.isArray(raw?.data) ? raw.data : []) {
    const a = pool?.attributes;
    const address = text(a?.address, 64);
    const name = text(a?.name, 120);
    if (!address || !name || !SOLANA_MINT.test(address)) continue;
    const dexId = pool?.relationships?.dex?.data?.id;
    const dexRaw = typeof dexId === 'string' ? included.get(dexId) : undefined;
    const tx = a.transactions?.h24 ?? {};
    pools.push({
      address, name,
      dex: text(dexRaw?.attributes?.name, 80) ?? text(dexId, 80),
      liquidityUsd: nonnegative(numberOrNull(a.reserve_in_usd)),
      volumeUsd24h: nonnegative(numberOrNull(a.volume_usd?.h24)),
      buys24h: nonnegative(tx.buys),
      sells24h: nonnegative(tx.sells),
      change24h: finite(numberOrNull(a.price_change_percentage?.h24)),
    });
  }
  return pools.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)).slice(0, 8);
}

export function solanaTokenMarket(mint: string, poolsRaw: any, infoRaw: any): SolanaTokenMarket {
  if (!SOLANA_MINT.test(mint)) throw new Error('Invalid Solana mint');
  const a = infoRaw?.data?.attributes ?? {};
  const holders = a.holders && typeof a.holders === 'object' ? a.holders : {};
  return {
    mint,
    holders: nonnegative(holders.count),
    top10Share: nonnegative(numberOrNull(holders.distribution_percentage?.top_10)),
    gtScore: nonnegative(numberOrNull(a.gt_score)),
    mintAuthority: boolOrNull(a.mint_authority),
    freezeAuthority: boolOrNull(a.freeze_authority),
    pools: solanaPools(poolsRaw),
    fetchedAt: Date.now(), stale: false,
  };
}
