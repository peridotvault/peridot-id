import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../../../shared/app/config';
import { cachedRead } from '../../../shared/data/apiCache';
import { historyAsset, type Coin } from '../utils/coins';
import { ASSET_STANDARDS, classifyStandard, type StandardKey } from '../utils/assetStandards';

export interface CatalogAsset {
  key: string; symbol: string; name: string; classification: StandardKey | null;
  rank?: number | null; marketCapUsd?: number | null; imageUrl?: string | null;
}

export function useClassificationCatalog(coins: Coin[]) {
  const [assets, setAssets] = useState<CatalogAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(false);
    cachedRead('insight.classification-catalog.v1', { ttlMs: 300_000, tier: 'device', staleOnError: true }, async () => {
      const res = await fetch(`${API_BASE_URL}/v1/insight/classification`, { signal: AbortSignal.timeout(12000) });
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
      const merged = new Map(registered.map((a) => [a.key, a]));
      for (const coin of coins) {
        const key = historyAsset(coin) ?? coin.key;
        merged.set(key, { key, symbol: coin.symbol, name: coin.name,
          classification: classifyStandard({ ...coin, marketCapUsd: coin.market?.marketCapUsd, stale: coin.market?.stale }),
          rank: null, marketCapUsd: coin.market?.marketCapUsd ?? null, imageUrl: coin.image ?? null });
      }
      setAssets([...merged.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)));
    }).catch(() => { if (alive) setError(true); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [coins, attempt]);
  return { assets, loading, error, retry };
}
