import type { ExploreAsset, ExploreDetail } from '@peridotvault/pid-types';

function unheldCoin(asset: { id: string; symbol: string; name: string; image: string | null; priceUsd: number | null; marketCapUsd: number | null; volumeUsd24h: number | null; observedAt?: number }) {
  return {
    key: `explore:${asset.id}`,
    symbol: asset.symbol,
    name: asset.name,
    image: asset.image ?? undefined,
    amount: '0',
    raw: '0',
    decimals: 0,
    priceUsd: asset.priceUsd ?? undefined,
    market: {
      name: asset.name,
      symbol: asset.symbol,
      image: asset.image ?? undefined,
      priceUsd: asset.priceUsd ?? undefined,
      marketCapUsd: asset.marketCapUsd ?? undefined,
      volumeUsd24h: asset.volumeUsd24h ?? undefined,
      observedAt: asset.observedAt,
    },
    holdings: [],
  };
}

/** Explore rows are not wallet holdings: zero balance, market data attached. */
export function exploreCoin(asset: ExploreAsset) {
  return unheldCoin({ ...asset, observedAt: asset.updatedAt ? Date.parse(asset.updatedAt) : undefined });
}

/** Cold-load /token/<slug> target for an Explore-only token. */
export function exploreCoinFromDetail(detail: ExploreDetail) {
  return unheldCoin({ ...detail, observedAt: detail.fetchedAt });
}
