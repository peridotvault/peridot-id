import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExploreAsset, ExploreScope } from '@peridotvault/pid-types';
import { explorePage, type ExploreOrder } from '../../../shared/data/explore';
import { mergeExplore } from '../utils/feed';
export function useExploreFeed(scope: ExploreScope, order: ExploreOrder, q = '') {
  const key = `${scope}:${order}:${q}`;
  const [state, setState] = useState({ key, items: [] as ExploreAsset[], page: 0, hasMore: false, loading: true, error: false, stale: false });
  const generation = useRef(0);
  const pending = useRef(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const current = ++generation.current;
    pending.current = true;
    setState({ key, items: [], page: 0, hasMore: false, loading: true, error: false, stale: false });
    explorePage(scope, 1, order, q).then((data) => {
      if (current === generation.current) setState({ key, items: data.items, page: 1, hasMore: data.hasMore, loading: false, error: false, stale: data.stale || Date.now() - data.fetchedAt >= 300_000 });
    }).catch(() => { if (current === generation.current) setState((s) => ({ ...s, loading: false, error: true })); })
      .finally(() => { if (current === generation.current) pending.current = false; });
    return () => { generation.current++; };
  }, [key, scope, order, q, attempt]);
  const more = useCallback(async () => {
    if (pending.current || state.key !== key || !state.hasMore) return;
    pending.current = true;
    const current = generation.current;
    setState((s) => ({ ...s, loading: true, error: false }));
    try {
      const data = await explorePage(scope, state.page + 1, order, q);
      if (current === generation.current) setState((s) => ({ ...s, items: mergeExplore(s.items, data.items), page: data.page, hasMore: data.hasMore && data.page < 1000, loading: false, error: false, stale: s.stale || data.stale || Date.now() - data.fetchedAt >= 300_000 }));
    } catch { if (current === generation.current) setState((s) => ({ ...s, loading: false, error: true })); }
    finally { if (current === generation.current) pending.current = false; }
  }, [state.key, state.page, state.hasMore, key, scope, order, q]);
  return { ...state, items: state.key === key ? state.items : [], loading: state.key !== key || state.loading, more,
    retry: () => state.page > 0 ? void more() : setAttempt((n) => n + 1) };
}
