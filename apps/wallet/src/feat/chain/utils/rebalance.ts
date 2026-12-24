// Profile-based rebalance planning. Pure functions so the Insight sheet, the
// Swap deep-link and tests share one deterministic plan: current allocation is
// evaluated by bucket, then split into token-level sell→buy legs. Evidence and
// catalog filtering stay in Asset Classification; this module only plans.
import type { Coin } from './coins.ts';
import { BUCKETS, PROFILES, bucketOf, driftTolerancePts, profileOfLevel, type Bucket, type ProfileKey } from './insight.ts';
import { classifyStandard, type StandardKey } from './assetStandards.ts';

export interface RebalanceCatalogAsset {
  key: string;
  symbol: string;
  name: string;
  classification: StandardKey | null;
  rank?: number | null;
  marketCapUsd?: number | null;
  imageUrl?: string | null;
}

export interface RebalanceToken {
  /** Stable UI identity: coin key for held tokens, catalog key otherwise. */
  key: string;
  symbol: string;
  name: string;
  bucket: Bucket;
  classKey: StandardKey | null;
  held: boolean;
  rank?: number | null;
  marketCapUsd?: number | null;
  imageUrl?: string | null;
}

export interface RebalanceSellToken extends RebalanceToken {
  decimals: number;
  coinKey: string;
  coinName: string;
  units: number;
  valueUsd: number;
  priceUsd: number;
}

export interface RebalanceMove {
  id: string;
  fromBucket: Bucket;
  toBucket: Bucket;
  sell: RebalanceSellToken;
  /** Amount of the sell token to swap, in human units. */
  sellAmount: number;
  buy: RebalanceToken;
  buyCandidates: RebalanceToken[];
  notionalUsd: number;
  fromDeltaPts: number;
  toDeltaPts: number;
}

export interface RebalancePlan {
  moves: RebalanceMove[];
  estimatedMoveUsd: number;
  driftPts: number;
  profiles: ProfileKey;
  warnings: string[];
}

const BUCKET_BY_STANDARD: Record<StandardKey, Bucket | null> = {
  cryptoLarge: 'Crypto',
  cryptoMid: 'Crypto',
  cryptoSmall: 'Crypto',
  cryptoMicro: 'Crypto',
  cryptoEtf: 'Crypto ETFs',
  stable: 'Stablecoins',
  gold: 'Gold',
  equityLarge: 'Stocks',
  equityMid: 'Stocks',
  equitySmall: 'Stocks',
  etf: 'Equity ETFs',
  leveraged: null,
  cash: null,
};

/** Asset class → allocation bucket, reused by Blueprint targets. */
export function bucketOfStandard(key: StandardKey | null): Bucket | null {
  return key ? BUCKET_BY_STANDARD[key] : null;
}

const CLASS_PREFERENCE: Record<ProfileKey, Partial<Record<StandardKey, number>>> = {
  conservative: { stable: 0, gold: 1, etf: 2, equityLarge: 3, equityMid: 4, equitySmall: 5 },
  balanced: { cryptoLarge: 0, cryptoEtf: 1, stable: 2, gold: 3, etf: 4, equityLarge: 5, equityMid: 6, equitySmall: 7 },
  aggressive: { cryptoLarge: 0, cryptoEtf: 1, cryptoMid: 2, cryptoSmall: 3, cryptoMicro: 4, equityLarge: 5, equityMid: 6, equitySmall: 7, etf: 8, gold: 9, stable: 10 },
};

const FALLBACK_BUY: Partial<Record<Bucket, { symbol: string; name: string; classification: StandardKey }>> = {
  Crypto: { symbol: 'SOL', name: 'Solana', classification: 'cryptoLarge' },
  'Crypto ETFs': { symbol: 'CMC20', name: 'CoinMarketCap 20 Index DTF', classification: 'cryptoEtf' },
  Stablecoins: { symbol: 'USDC', name: 'USD Coin', classification: 'stable' },
  Gold: { symbol: 'PAXG', name: 'PAX Gold', classification: 'gold' },
  Stocks: { symbol: 'AAPLX', name: 'Apple xStock', classification: 'equityLarge' },
  'Equity ETFs': { symbol: 'SPYX', name: 'S&P 500 xStock', classification: 'etf' },
};

const usdValue = (coin: Coin): number | null => {
  if (coin.priceUsd === undefined || !Number.isFinite(coin.priceUsd)) return null;
  const units = Number(coin.raw) / 10 ** coin.decimals;
  const value = units * coin.priceUsd;
  return Number.isFinite(value) && value > 0 ? value : null;
};

const heldToken = (coin: Coin, bucket: Bucket, value: number): RebalanceSellToken => ({
  key: coin.key,
  coinKey: coin.key,
  coinName: coin.name,
  decimals: coin.decimals,
  symbol: coin.symbol,
  name: coin.name,
  bucket,
  classKey: classifyStandard({ ...coin, marketCapUsd: coin.market?.marketCapUsd, stale: coin.market?.stale }),
  held: true,
  units: Number(coin.raw) / 10 ** coin.decimals,
  valueUsd: value,
  priceUsd: coin.priceUsd!,
  imageUrl: coin.image ?? null,
  rank: null,
  marketCapUsd: coin.market?.marketCapUsd ?? null,
});

const candidateRank = (token: RebalanceToken, profile: ProfileKey): number => {
  const preference = token.classKey ? CLASS_PREFERENCE[profile][token.classKey] : undefined;
  const pref = preference ?? 99;
  const rank = token.rank ?? 1_000_000;
  return pref * 1_000_000 + (token.held ? 0 : 1) * 500_000 + Math.min(rank, 499_999);
};

/** Catalog + held token candidates for one bucket, ordered for the profile. */
export function bucketCandidates(input: {
  bucket: Bucket;
  coins: Coin[];
  catalog: readonly RebalanceCatalogAsset[];
  profile: ProfileKey;
}): RebalanceToken[] {
  const { bucket, coins, catalog, profile } = input;
  const out = new Map<string, RebalanceToken>();
  // Identity is coin.key / asset.key, never the ticker: tokenized S&P 500
  // assets include several different tokens sharing SPY-like symbols.
  for (const coin of coins) {
    const value = usdValue(coin);
    if (value === null || bucketOf(coin) !== bucket) continue;
    const token = heldToken(coin, bucket, value);
    if (token.classKey === null) continue;
    out.set(coin.key, token);
  }
  for (const asset of catalog) {
    if (!asset.classification || BUCKET_BY_STANDARD[asset.classification] !== bucket) continue;
    if (out.has(asset.key)) continue;
    const token: RebalanceToken = {
      key: asset.key,
      symbol: asset.symbol.toUpperCase(),
      name: asset.name,
      bucket,
      classKey: asset.classification,
      held: false,
      rank: asset.rank ?? null,
      marketCapUsd: asset.marketCapUsd ?? null,
      imageUrl: asset.imageUrl ?? null,
    };
    out.set(asset.key, token);
  }
  const tokens = [...out.values()].sort((a, b) => candidateRank(a, profile) - candidateRank(b, profile));
  if (tokens.length === 0) {
    const fallback = FALLBACK_BUY[bucket];
    if (fallback) {
      tokens.push({
        key: `fallback:${fallback.symbol}`,
        symbol: fallback.symbol,
        name: fallback.name,
        bucket,
        classKey: fallback.classification,
        held: false,
        rank: null,
        marketCapUsd: null,
        imageUrl: null,
      });
    }
  }
  return tokens;
}

/**
 * Build a deterministic token-level plan. Multiple holdings in an over-weight
 * bucket can produce several trim legs; each leg is paired with the largest
 * remaining under-weight bucket and its best candidate token.
 */
export function buildRebalancePlan(input: {
  coins: Coin[];
  totalUsd: number;
  cashUsd?: number;
  level: number;
  catalog: readonly RebalanceCatalogAsset[];
  /** Explicit bucket shares (fractions) from a manual Blueprint; overrides the profile preset. */
  targetShares?: Partial<Record<Bucket, number>>;
}): RebalancePlan {
  const { coins, totalUsd, cashUsd = 0, level, catalog } = input;
  const profile = profileOfLevel(level);
  const preset = PROFILES[profile].target;
  const warnings: string[] = [];
  if (!(totalUsd > 0)) return { moves: [], estimatedMoveUsd: 0, driftPts: 0, profiles: profile, warnings };

  const bucketValues = Object.fromEntries(BUCKETS.map((bucket) => [bucket, 0])) as Record<Bucket, number>;
  for (const coin of coins) {
    const value = usdValue(coin);
    if (value === null) continue;
    bucketValues[bucketOf(coin)] += value;
  }
  bucketValues.Stablecoins += Math.max(0, cashUsd);

  const shares = Object.fromEntries(
    BUCKETS.map((bucket) => [bucket, bucketValues[bucket] / totalUsd]),
  ) as Record<Bucket, number>;
  const targetShares = Object.fromEntries(
    BUCKETS.map((bucket) => [bucket, input.targetShares?.[bucket] ?? preset[bucket] / 100]),
  ) as Record<Bucket, number>;
  const targetPct = Object.fromEntries(
    BUCKETS.map((bucket) => [bucket, targetShares[bucket] * 100]),
  ) as Record<Bucket, number>;
  const driftPts = Math.round(
    BUCKETS.reduce((sum, bucket) => sum + Math.abs(shares[bucket] - targetShares[bucket]), 0) * 50,
  );

  const overBuckets = BUCKETS.filter(
    (bucket) => (shares[bucket] - targetShares[bucket]) * 100 > driftTolerancePts(targetPct[bucket]),
  ).sort((a, b) => (shares[b] - targetShares[b]) - (shares[a] - targetShares[a]));
  const underBuckets = BUCKETS.filter(
    (bucket) => (targetShares[bucket] - shares[bucket]) * 100 > driftTolerancePts(targetPct[bucket]),
  )
    .map((bucket) => ({
      bucket,
      deficitUsd: Math.max(0, (targetShares[bucket] - shares[bucket]) * totalUsd),
      candidates: bucketCandidates({ bucket, coins, catalog, profile }),
    }))
    .filter((entry) => entry.deficitUsd > 0)
    .sort((a, b) => b.deficitUsd - a.deficitUsd);

  const moves: RebalanceMove[] = [];
  const remainingDeficit = underBuckets.map((entry) => ({ ...entry }));
  let deficitIndex = 0;

  for (const fromBucket of overBuckets) {
    const excessUsd = Math.max(0, (shares[fromBucket] - targetShares[fromBucket]) * totalUsd);
    if (excessUsd <= 0) continue;
    const sells = coins
      .map((coin) => ({ coin, value: usdValue(coin), bucket: bucketOf(coin) }))
      .filter((row): row is { coin: Coin; value: number; bucket: Bucket } => row.value !== null && row.bucket === fromBucket)
      .sort((a, b) => b.value - a.value);
    if (sells.length === 0) {
      warnings.push(`${fromBucket} is overweight but has no tradable token to trim (cash/fiat).`);
      continue;
    }
    let remainingExcess = excessUsd;
    for (const row of sells) {
      if (remainingExcess <= 0.01) break;
      let available = row.value;
      while (available > 0.01 && remainingExcess > 0.01) {
        while (remainingDeficit[deficitIndex] && remainingDeficit[deficitIndex].deficitUsd <= 0.01) deficitIndex += 1;
        const destination = remainingDeficit[deficitIndex];
        if (!destination) break;
        const buy = destination.candidates[0];
        if (!buy) {
          warnings.push(`No candidate token for ${destination.bucket}.`);
          deficitIndex += 1;
          continue;
        }
        const notionalUsd = Math.min(available, remainingExcess, destination.deficitUsd);
        const sell = heldToken(row.coin, fromBucket, row.value);
        moves.push({
          id: `${fromBucket}>${destination.bucket}:${sell.coinKey}:${buy.key}:${moves.length}`,
          fromBucket,
          toBucket: destination.bucket,
          sell,
          sellAmount: notionalUsd / sell.priceUsd,
          buy,
          buyCandidates: destination.candidates,
          notionalUsd,
          fromDeltaPts: Math.round((shares[fromBucket] - targetShares[fromBucket]) * 100),
          toDeltaPts: Math.round((shares[destination.bucket] - targetShares[destination.bucket]) * 100),
        });
        available -= notionalUsd;
        remainingExcess -= notionalUsd;
        destination.deficitUsd -= notionalUsd;
        if (destination.deficitUsd <= 0.01) deficitIndex += 1;
      }
    }
  }

  return {
    moves,
    estimatedMoveUsd: moves.reduce((sum, move) => sum + move.notionalUsd, 0),
    driftPts,
    profiles: profile,
    warnings,
  };
}
