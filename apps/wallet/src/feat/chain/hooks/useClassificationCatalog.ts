import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiBaseUrl } from '../../../shared/app/config';
import { cachedRead, peekCached } from '../../../shared/data/apiCache';
import { historyAsset, type Coin } from '../utils/coins';
import { ASSET_STANDARDS, classifyStandard, type StandardKey } from '../utils/assetStandards';

export interface CatalogAsset {
  key: string; symbol: string; name: string; classification: StandardKey | null;
  rank?: number | null; marketCapUsd?: number | null; imageUrl?: string | null;
}

const CATALOG_KEY = 'insight.classification-catalog.v1';

function mergeCatalog(registered: CatalogAsset[], coins: Coin[]): CatalogAsset[] {
  const merged = new Map(registered.map((a) => [a.key, a]));
  for (const coin of coins) {
    const key = historyAsset(coin) ?? coin.key;
    merged.set(key, { key, symbol: coin.symbol, name: coin.name,
      classification: classifyStandard({ ...coin, marketCapUsd: coin.market?.marketCapUsd, stale: coin.market?.stale }),
      rank: null, marketCapUsd: coin.market?.marketCapUsd ?? null, imageUrl: coin.image ?? null });
  }
  return [...merged.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export function useClassificationCatalog(coins: Coin[]) {
  const seen = peekCached<CatalogAsset[]>(CATALOG_KEY);
  const coinsRef = useRef(coins);
  coinsRef.current = coins;
  // Effect key: content identity of the coins (Home hands over a new array on
  // every load), not the array reference.
  const coinKey = useMemo(
    () => coins.map((c) => `${historyAsset(c) ?? c.key}:${c.symbol}:${c.name}:${c.image ?? ''}:${c.market?.marketCapUsd ?? ''}`).join('|'),
    [coins],
  );
  const [assets, setAssets] = useState<CatalogAsset[]>(() => (seen ? mergeCatalog(seen, coins) : []));
  const [loading, setLoading] = useState(!seen);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    let alive = true;
    if (!peekCached<CatalogAsset[]>(CATALOG_KEY)) setLoading(true);
    setError(false);
    cachedRead(CATALOG_KEY, { ttlMs: 300_000, tier: 'device', staleOnError: true }, async () => {
      const res = await fetch(`${apiBaseUrl()}/v1/insight/classification`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error('Classification catalog unavailable');
      const data: { assets?: unknown } = await res.json();
      if (!Array.isArray(data.assets)) throw new Error('Classification catalog unavailable');
      return (data.assets as {
        key?: string; symbol?: string; name?: string; classKey?: string | null;
        rank?: number | null; marketCapUsd?: number | null; imageUrl?: string | null;
      }[])
        .filter((a) => typeof a.key === 'string' && typeof a.symbol === 'string' && typeof a.name === 'string')
        .map((a) => ({
          key: a.key!,
          symbol: a.symbol!,
          name: a.name!,
          classification: typeof a.classKey === 'string' && Object.hasOwn(ASSET_STANDARDS, a.classKey)
            ? a.classKey as StandardKey : null,
          rank: typeof a.rank === 'number' ? a.rank : null,
          marketCapUsd: typeof a.marketCapUsd === 'number' ? a.marketCapUsd : null,
          imageUrl: typeof a.imageUrl === 'string' ? a.imageUrl : null,
        }));
    }).then((registered) => {
      if (!alive) return;
      setAssets(mergeCatalog(registered, coinsRef.current));
    }).catch(() => { if (alive) setError(true); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coinKey, attempt]);
  return { assets, loading, error, retry };
}
