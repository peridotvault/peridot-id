import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Chain } from "@peridotvault/pid-types";
import { apiBaseUrl } from "../app/config";
import { beginNetworkTransition, getNetworkMode, subscribeNetworkMode } from "../data/networkMode";
import {
  applyChainToggle,
  dismissSelectionNotice,
  filterChainAccountsForNetwork,
  getCachedChains,
  getChainsVersion,
  getSelection,
  getSelectionNotice,
  refreshRegistryChains,
  selectionLabelFor,
  setSelectionAll,
  setSelectionCustom,
  subscribeSelectedChains,
  type SelectedChains,
} from "../data/selectedChains";

// Reactive view over the selectedChains store. Screens and feat hooks
// subscribe here; shared/ never imports pages/ or feat/ (AGENTS.md).
// Registry rows come from GET /v1/chains (30s TTL + in-flight dedup in the
// store); failures surface as chainsError with a retry (AC9 fail-closed —
// the last-known selection keeps rendering cached data, never a silent
// All-switch). Sanitizing against fresh rows drops unknown refs (AC8).
// Mutating calls open the network transition window (signing stays blocked
// under the same failsafe as a network switch); data hooks reload on the
// store subscription and close the window via endNetworkTransition().
export function useSelectedChains(): {
  selection: SelectedChains;
  chains: Chain[];
  chainsError: string | null;
  label: string;
  notice: string | null;
  setAll: () => void;
  setCustom: (chains: { namespace: string; reference: string }[]) => void;
  toggle: (namespace: string, reference: string) => void;
  retryChains: () => void;
  dismissNotice: () => void;
} {
  const selection = useSyncExternalStore(subscribeSelectedChains, getSelection, getSelection);
  const notice = useSyncExternalStore(subscribeSelectedChains, getSelectionNotice, getSelectionNotice);
  // Re-render when the registry list itself resolves (independent of the
  // selection/notice snapshots above).
  useSyncExternalStore(subscribeSelectedChains, getChainsVersion, getChainsVersion);
  const mode = useSyncExternalStore(subscribeNetworkMode, getNetworkMode, getNetworkMode);
  const [chainsError, setChainsError] = useState<string | null>(null);
  // One registry can hold both networks (local dev); only the booted mode's
  // rows are pickable, so a mainnet wallet never sees a test chain.
  const chains = filterChainAccountsForNetwork(getCachedChains() ?? [], mode);
  const label = selectionLabelFor(selection, chains);

  const load = useCallback(async (): Promise<void> => {
    try {
      await refreshRegistryChains(apiBaseUrl());
      setChainsError(null);
    } catch (e) {
      setChainsError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }, [mode]);

  useEffect(() => {
    load().catch(() => {
      // chainsError state carries the failure — the last-known selection
      // keeps rendering (AC9); the next mount retries.
    });
  }, [load]);

  const retryChains = useCallback(() => {
    load().catch(() => undefined);
  }, [load]);

  const setAll = useCallback(() => {
    if (setSelectionAll()) beginNetworkTransition();
  }, []);

  const setCustom = useCallback((chains: { namespace: string; reference: string }[]) => {
    if (setSelectionCustom(chains)) beginNetworkTransition();
  }, []);

  const toggle = useCallback(
    (namespace: string, reference: string) => {
      if (applyChainToggle(namespace, reference, apiBaseUrl(), chains)) beginNetworkTransition();
    },
    [chains],
  );

  return {
    selection,
    chains,
    chainsError,
    label,
    notice,
    setAll,
    setCustom,
    toggle,
    retryChains,
    dismissNotice: dismissSelectionNotice,
  };
}
