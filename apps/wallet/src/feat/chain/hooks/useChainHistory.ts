import { useCallback, useEffect, useState, useRef } from "react";
import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import type { WalletTransaction } from "@peridotvault/pid-types";
import { cachedIdentity, clearApiCache, isCacheScopeChange } from "../../../shared/data/apiCache";
import { endNetworkTransition, getNetworkMode } from "../../../shared/data/networkMode";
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
// Last rendered rows survive an overlay closing, so reopening a coin/History
// paints instantly while the SDK revalidates in the background.
const memory = new Map<string, WalletTransaction[]>();
const scopeKey = (): string => `${cachedIdentity() ?? "anon"}:${getNetworkMode()}:${JSON.stringify(getSelection())}`;

export function useChainHistory(peridot: PeridotClient) {
  const generation = useRef(0);
  const [items, setItems] = useState<WalletTransaction[]>(() => memory.get(scopeKey()) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    const current = ++generation.current;
    const key = scopeKey();
    if (!memory.has(key)) setBusy(true);
    setError(null);
    try {
      const sel = getSelection();
      if (!isSolanaSelected(sel)) {
        memory.set(key, []);
        setItems([]);
        return;
      }
      const cached = await peridot.wallet.cachedHistory();
      if (current !== generation.current) return;
      const cachedRows = filterChainRowsForSelection(cached, sel);
      memory.set(key, cachedRows);
      setItems(cachedRows);
      // Cached rows render immediately; only a cold/empty feed shows Loading
      // while the network sync catches up.
      setBusy(cachedRows.length === 0);
      const chain = await peridot.wallet.history(30, { force });
      if (current !== generation.current) return;
      const fresh = filterChainRowsForSelection((Array.isArray(chain) ? chain : []) as WalletTransaction[], sel);
      memory.set(key, fresh);
      setItems(fresh);
    } catch (e) {
      if (current === generation.current && !isCacheScopeChange(e)) setError(String(e));
      // Non-fatal: keep showing cached local history if the RPC is unreachable.
    } finally {
      if (current === generation.current) {
        setBusy(false);
        endNetworkTransition();
      }
    }
  }, [peridot]);

  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load]);

  // A network switch rebuilds the client (new peridot identity), so the load
  // effect above re-runs against the new mode; its finally releases the
  // signing block. A selection switch does the same via the selection store.

  // The store also emits on registry refreshes (TTL/focus); only a real
  // selection change should clear the cache and restart the load — clearing
  // mid-refetch aborts every other screen's read as "Cache scope changed".
  const selectionSnap = useRef(JSON.stringify(getSelection()));
  useEffect(() => {
    return subscribeSelectedChains(() => {
      const next = JSON.stringify(getSelection());
      if (next === selectionSnap.current) return;
      selectionSnap.current = next;
      clearApiCache();
      void load();
    });
  }, [load]);

  return { items, busy, error, reload: () => load(true) };
}
