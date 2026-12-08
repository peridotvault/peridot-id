import { useCallback, useEffect, useState, useRef } from "react";
import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import type { WalletTransaction } from "@peridotvault/pid-types";
import { clearApiCache, isCacheScopeChange } from "../../../shared/data/apiCache";
import { endNetworkTransition, subscribeNetworkMode } from "../../../shared/data/networkMode";
import {
  filterChainRowsForSelection,
  getSelection,
  isSolanaSelected,
  subscribeSelectedChains,
} from "../../../shared/data/selectedChains";

// Chain half of the activity feed. Tab-agnostic — the screen merges this with
// the fiat half. Re-fetches on network switch like useHomeData.
// ANT-625 strict selection: with a custom selection that excludes Solana the
// RPC history is skipped entirely (no unselected request fires); returned
// rows are filtered to the selected set (AC3) so a re-enabled chain never
// leaks rows from a still-unselected one.
export function useChainHistory(peridot: PeridotClient) {
  const generation = useRef(0);
  const [items, setItems] = useState<WalletTransaction[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    const current = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const sel = getSelection();
      if (!isSolanaSelected(sel)) {
        setItems([]);
        return;
      }
      const cached = await peridot.wallet.cachedHistory();
      if (current !== generation.current) return;
      setItems(filterChainRowsForSelection(cached, sel));
      const chain = await peridot.wallet.history(30, { force });
      if (current !== generation.current) return;
      setItems(filterChainRowsForSelection((Array.isArray(chain) ? chain : []) as WalletTransaction[], sel));
    } catch (e) {
      if (current === generation.current && !isCacheScopeChange(e)) setError(String(e));
      // Non-fatal: keep showing cached local history if the RPC is unreachable.
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, [peridot]);

  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load]);

  // Re-fetch chain history on network switch, then release the signing
  // block. A selection switch does the same via the selection store.
  useEffect(() => {
    return subscribeNetworkMode(() => {
      clearApiCache();
      load().then(endNetworkTransition, endNetworkTransition);
    });
  }, [load]);

  useEffect(() => {
    return subscribeSelectedChains(() => {
      clearApiCache();
      load().then(endNetworkTransition, endNetworkTransition);
    });
  }, [load]);

  return { items, busy, error, reload: () => load(true) };
}
