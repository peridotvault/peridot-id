// One coin's History feed, loaded: Solana receipts (SDK history) plus the EVM
// index rows per linked wallet. Both the coin screen and the full History screen
// read this, so the two cannot disagree about which movements exist.
import { useEffect, useMemo, useState } from "react";
import type { usePeridot } from "../../../shared/app/AppContext";
import { cachedRead } from "../../../shared/data/apiCache";
import { getCachedChains } from "../../../shared/data/selectedChains";
import { SOL_COIN_KEY, contractOf, type Coin } from "../utils/coins";
import { useChainHistory } from "./useChainHistory";
import { transfersOf } from "../utils/purchases";
import {
  activityRefs,
  savedCoin,
  syncActivity,
  tradesOfCoin,
  transfersOfCoin,
  type CoinTrade,
  type CoinTransfer,
} from "../utils/activity";
import { historyLines, type HistoryLine } from "../utils/coinHistory";
import type { BuyLot } from "../utils/costBasis";

/**
 * EVM activity feed for one coin: every linked EVM wallet, indexed chains only.
 * Saved rows first (device storage, survives reload and logout), then one sync
 * round per wallet+chain: the newest page plus one chunk further back while the
 * past is unfinished.
 */
function useEvmActivity(
  peridot: ReturnType<typeof usePeridot>["peridot"],
  coinKey: string,
): { trades: CoinTrade[]; transfers: CoinTransfer[] } {
  const [activity, setActivity] = useState<{ trades: CoinTrade[]; transfers: CoinTransfer[] }>({ trades: [], transfers: [] });
  useEffect(() => {
    if (!coinKey.startsWith("evm:")) {
      setActivity({ trades: [], transfers: [] });
      return;
    }
    const chains = getCachedChains() ?? [];
    let alive = true;
    void (async () => {
      const saved = await savedCoin(coinKey, chains);
      if (alive) setActivity(saved);
      const linked = await cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () =>
        peridot.auth.wallets(),
      ).catch(() => []);
      const addresses = (Array.isArray(linked) ? linked : [])
        .filter((w) => w.namespace === "evm")
        .map((w) => w.address);
      if (!addresses.length) return;
      const results = await Promise.all(
        addresses.flatMap((address) => activityRefs(chains).map((chain) => syncActivity(address, chain).catch(() => null))),
      );
      if (!alive) return;
      const trades = results.flatMap((r) => r?.trades ?? []);
      const transfers = results.flatMap((r) => r?.transfers ?? []);
      setActivity({ trades: tradesOfCoin(trades, coinKey), transfers: transfersOfCoin(transfers, coinKey) });
    })();
    return () => {
      alive = false;
    };
  }, [coinKey, peridot]);
  return activity;
}

/**
 * Everything the two History screens paint, plus the Solana transfers raw (the
 * share card marks their times on the chart). `error` is Solana history's own.
 */
export function useCoinHistory(
  peridot: ReturnType<typeof usePeridot>["peridot"],
  coin: Coin,
): {
  lines: HistoryLine[];
  transfers: ReturnType<typeof transfersOf>;
  buys: BuyLot[];
  busy: boolean;
  error: string | null;
} {
  const { items: txs, busy, error } = useChainHistory(peridot);
  const asset = coin.key === SOL_COIN_KEY ? "SOL" : contractOf(coin.key);
  const transfers = useMemo(() => (asset ? transfersOf(txs, asset) : []), [txs, asset]);
  const { trades: evmTrades, transfers: evmTransfers } = useEvmActivity(peridot, coin.key);
  const lines = useMemo(
    () => historyLines(coin, transfers, evmTrades, evmTransfers),
    [coin, transfers, evmTrades, evmTransfers],
  );
  // Buys price the entry; with no recorded buy, what arrived is the basis.
  const buys = useMemo<BuyLot[]>(() => {
    const solUnits = (amount: string) => Number(amount) / 10 ** coin.decimals;
    const sol = transfers
      .filter((t) => t.direction === "in" && t.trade !== null)
      .map((t) => ({ at: t.at, units: solUnits(t.amount) }));
    const evm = evmTrades.filter((t) => t.side === "buy").map((t) => ({ at: t.at, units: Number(t.amount) }));
    if (sol.length + evm.length > 0) return [...sol, ...evm];
    return [
      ...transfers.filter((t) => t.direction === "in").map((t) => ({ at: t.at, units: solUnits(t.amount) })),
      ...evmTransfers.filter((t) => t.direction === "in").map((t) => ({ at: t.at, units: Number(t.amount) })),
    ];
  }, [transfers, evmTrades, evmTransfers, coin.decimals]);
  return { lines, transfers, buys, busy, error };
}
