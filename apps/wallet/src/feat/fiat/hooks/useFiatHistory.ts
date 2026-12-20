import { useCallback, useEffect, useRef, useState } from "react";
import type { FiatDepositView, FiatLedgerEntry, PeridotClient } from "@peridotvault/pid-sdk-js";
import { pendingDeposit } from "../utils/history";
import { cachedRead, cachedIdentity, peekCached } from "../../../shared/data/apiCache";
import { invalidateFiatCache } from "../../../shared/data/fiatCache";

type Feed = { rows: FiatLedgerEntry[]; nextCursor: string | null };
const merge = (older: FiatLedgerEntry[], newer: FiatLedgerEntry[]) => [...new Map([...older, ...newer].map((r) => [r.id, r])).values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
export function useFiatHistory(peridot: PeridotClient) {
  const initialPid = cachedIdentity();
  const initialFeed = initialPid ? peekCached<Feed>(`fiat.activity:${initialPid}`) : null;
  const initialDeposits = initialPid ? peekCached<FiatDepositView[]>(`fiat.deposits:${initialPid}`) : null;
  const nextCursorInit = initialFeed?.nextCursor ?? null;
  const [deposits, setDeposits] = useState<FiatDepositView[]>(() => initialDeposits ?? []);
  const [entries, setEntries] = useState<FiatLedgerEntry[]>(() => initialFeed?.rows ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(nextCursorInit);
  const generation = useRef(0);
  const loaded = useRef<FiatLedgerEntry[]>(initialFeed?.rows ?? []);
  const owner = useRef<string | null>(initialPid);
  const load = useCallback(async (before?: string) => {
    const current = ++generation.current;
    setBusy(true); setError(null);
    try {
      // Offline keeps the saved feed: the identity falls back to the one this
      // device already verified, which is what keys the cached rows.
      const identity = await peridot.identity.me().catch(() => null);
      const pid = identity && !("statusCode" in identity) ? identity.pid : cachedIdentity();
      if (!pid) throw new Error("Sign in to load activity");
      if (current !== generation.current) return;
      if (owner.current !== pid) {
        owner.current = pid; loaded.current = []; setEntries([]); setDeposits([]); setNextCursor(null);
      }
      const key = `fiat.activity:${pid}`;
      const depositKey = `fiat.deposits:${pid}`;
      const cached = peekCached<Feed>(key);
      if (current !== generation.current) return;
      if (cached && !before) { loaded.current = merge(loaded.current, cached.rows); setEntries(loaded.current); setNextCursor(cached.nextCursor); }
      const oldDeposits = peekCached<FiatDepositView[]>(depositKey);
      if (oldDeposits) setDeposits(oldDeposits);
      const feed = await cachedRead<Feed>(before ? `${key}:${before}` : key, { ttlMs: 10_000, tier: "device", staleOnError: true }, async () => {
        const page = await peridot.fiat.activity(before);
        return { ...page, rows: merge(cached?.rows ?? [], page.rows) };
      });
      if (current !== generation.current) return;
      loaded.current = merge(loaded.current, feed.rows);
      setEntries(loaded.current); setNextCursor(feed.nextCursor);
      if (before) return;
      const view = await cachedRead(depositKey, { ttlMs: 10_000, tier: "device", staleOnError: true }, () => peridot.fiat.deposits());
      if (current !== generation.current) return;
      setDeposits(view);
      const healed = await Promise.all(view.filter(pendingDeposit).slice(0, 3).map((x) => peridot.fiat.syncTransaction(x.id).catch(() => null)));
      if (current !== generation.current) return;
      if (healed.some(Boolean)) {
        const updates = new Map(healed.filter((x) => x !== null).map((x) => [x.id, x]));
        setDeposits(view.map((x) => updates.get(x.id) ?? x));
        // A healed deposit credited the ledger: drop balance, activity (all
        // cursor pages) and deposits in the wallet cache, not just two keys.
        invalidateFiatCache();
        const fresh = await peridot.fiat.activity();
        if (current === generation.current) { loaded.current = merge(loaded.current, fresh.rows); setEntries(loaded.current); }
      }
    } catch { if (current === generation.current) setError("Could not refresh activity. Saved entries are still shown."); }
    finally { if (current === generation.current) setBusy(false); }
  }, [peridot]);
  useEffect(() => { void load(); return () => { generation.current++; }; }, [load]);
  return { deposits, entries, busy, error, reload: () => load(), hasMore: nextCursor !== null, loadMore: () => nextCursor ? load(nextCursor) : Promise.resolve() };
}
