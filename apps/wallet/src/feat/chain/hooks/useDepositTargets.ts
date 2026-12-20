import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ApiError, ChainAccount, LinkedWallet } from "@peridotvault/pid-types";
import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import { buildDepositTargets } from "../utils/depositTargets";
import { ensureChainRows } from "../utils/chainRows";
import { apiBaseUrl } from "../../../shared/app/config";
import { cachedRead, isCacheScopeChange, peekCached } from "../../../shared/data/apiCache";
import {
  endNetworkTransition,
  getNetworkMode,
  isSolanaAvailable,
  refreshSolanaAvailability,
  subscribeNetworkMode,
} from "../../../shared/data/networkMode";
import {
  filterChainAccountsForNetwork,
  filterChainAccountsForSelection,
  getCachedChains,
  getChainsVersion,
  getSelection,
  refreshRegistryChains,
  subscribeSelectedChains,
} from "../../../shared/data/selectedChains";

// ANT-74 + ANT-78: Solana deposit targets render only when a Solana program
// exists for the current selection. Testnet always shows them; mainnet shows
// them only when GET /v1/chains/solana-availability reports available===true
// (fail closed). EVM rows always pass through. Refresh runs on mount/mode
// change (store dedupes in-flight + 30s TTL); the targets list re-filters
// when the cached flag resolves via the store subscription.
// ANT-625 strict selection: chain accounts are filtered to the selected set
// first (EVM deposit-target filtering only in v1 — no EVM RPC fan-out, OQ3).
// All-mode returns every row (byte-identical to today).
// Rows come from the ensure call (POST), not the read: a chain registered in
// the dashboard after this wallet was provisioned only gets its row then.
export function useDepositTargets(peridot: PeridotClient) {
  // Seed from the same shared cache keys Home uses, so opening Receive again
  // paints the address cards immediately while the background re-read runs.
  const cachedAccounts = peekCached<ChainAccount[]>("wallet.me");
  const cachedWallets = peekCached<LinkedWallet[]>("auth.wallets");
  const seeded = useRef(Array.isArray(cachedAccounts) || Array.isArray(cachedWallets));
  const [accounts, setAccounts] = useState<ChainAccount[]>(() =>
    Array.isArray(cachedAccounts)
      ? filterChainAccountsForSelection(filterChainAccountsForNetwork(cachedAccounts, getNetworkMode()), getSelection())
      : [],
  );
  // Linked external wallets: their own addresses receive on every network,
  // mainnet included (no PeridotID contract needed).
  const [wallets, setWallets] = useState<LinkedWallet[]>(() => (Array.isArray(cachedWallets) ? cachedWallets : []));
  const [loading, setLoading] = useState(!seeded.current);
  const [error, setError] = useState<string | null>(null);
  const mode = useSyncExternalStore(subscribeNetworkMode, getNetworkMode, getNetworkMode);
  const solanaAvailable = useSyncExternalStore(
    subscribeNetworkMode,
    isSolanaAvailable,
    isSolanaAvailable,
  );
  // Registry rows label the cards (name/symbol); re-render when they land.
  const chainsVersion = useSyncExternalStore(
    subscribeSelectedChains,
    getChainsVersion,
    getChainsVersion,
  );
  const selectionKey = useRef<string | null>(null);
  const generation = useRef(0);
  const retries = useRef(0);
  const [retry, setRetry] = useState(0);

  const load = useCallback(async () => {
    const current = ++generation.current;
    selectionKey.current = JSON.stringify(getSelection());
    if (!seeded.current) setLoading(true);
    setError(null);
    try {
      const [acc, linked] = await Promise.all([
        cachedRead("wallet.me", { ttlMs: 10_000, tier: "device", staleOnError: true }, () => ensureChainRows(peridot)),
        cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.auth.wallets()).catch(
          () => peekCached<LinkedWallet[]>("auth.wallets") ?? [],
        ),
      ]);
      if (current !== generation.current) return;
      retries.current = 0;
      setWallets(Array.isArray(linked) ? linked : []);
      if ("statusCode" in acc) {
        const e = acc as ApiError;
        setAccounts([]);
        // Smart-account setup failure is not fatal when linked wallets exist.
        if (!Array.isArray(linked) || linked.length === 0) {
          setError(Array.isArray(e.message) ? e.message.join(" ") : e.message);
        }
        return;
      }
      const seen = filterChainAccountsForNetwork(acc as ChainAccount[], getNetworkMode());
      setAccounts(filterChainAccountsForSelection(seen, getSelection()));
    } catch (e) {
      if (current !== generation.current) return;
      if (isCacheScopeChange(e)) {
        // A clear/selection/network switch moved the cache generation under
        // this read: not an error and never a reason to blank the list. Retry
        // against the new scope (bounded) instead of surfacing it.
        retries.current += 1;
        if (retries.current <= 2) setRetry((n) => n + 1);
        return;
      }
      setAccounts([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current === generation.current) {
        seeded.current = true;
        setLoading(false);
        endNetworkTransition();
      }
    }
  }, [peridot]);

  useEffect(() => {
    // Labels only — failure keeps the built-in fallback table.
    void refreshRegistryChains(apiBaseUrl()).catch(() => undefined);
  }, [mode]);

  useEffect(() => {
    // Retry on every screen load: fail-closed refresh re-runs when the
    // hook remounts; the store TTL + in-flight dedup prevent storms.
    if (mode === "mainnet") void refreshSolanaAvailability();
  }, [mode]);

  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load, solanaAvailable, retry]);

  // Re-filter on selection switch (same signing-block release as a network
  // switch — idempotent when no switch is in flight). Registry refreshes also
  // notify, so only a real selection change triggers another ensure call.
  useEffect(() => {
    return subscribeSelectedChains(() => {
      if (JSON.stringify(getSelection()) === selectionKey.current) {
        endNetworkTransition();
        return;
      }
      void load();
    });
  }, [load]);

  const targets = useMemo(() => {
    const visible = solanaAvailable
      ? accounts
      : accounts.filter((a) => a.chainNamespace !== "solana");
    // Same network only: the card must never mix mainnet and testnet logos.
    const chains = filterChainAccountsForNetwork(getCachedChains() ?? [], mode);
    return buildDepositTargets(visible, chains, wallets);
    // chainsVersion is a render trigger: getCachedChains() is not reactive.
  }, [accounts, wallets, solanaAvailable, chainsVersion, mode]);

  return { targets, reload: load, loading, error };
}
