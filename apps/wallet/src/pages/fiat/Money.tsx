import { useCallback, useEffect, useRef, useState } from "react";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { Label } from "../../shared/components/ui/Label";
import { UIButton } from "../../shared/components/ui/UIButton";
import { usePeridot } from "../../shared/app/AppContext";
import { cachedRead, peekCached } from "../../shared/data/apiCache";
import type { FiatItem, FiatLedgerItem } from "../../shared/data/fiat";
import { FiatAccountActions } from "../../feat/fiat/components/FiatAccountActions";
import { FiatSection } from "../../feat/fiat/components/FiatSection";
import { FiatRow } from "../../feat/fiat/components/FiatRow";
import { LedgerRow } from "../../feat/fiat/components/LedgerRow";
import { useFiatHistory } from "../../feat/fiat/hooks/useFiatHistory";
import { useRevalidate } from "../../shared/hooks/useRevalidate";
import { selectFiatItems, selectLedgerItems } from "../../feat/fiat/utils/history";

// Money tab: the fiat (IDR) rail on its own — tokens live on Home. Balance +
// actions from the ledger API, then pending DOKU intents and ledger rows
// interleaved by recency.
export function Money({
  goSend,
  goTopup,
  onSelectFiat,
  onSelectLedger,
  active = true,
}: {
  goSend: () => void;
  goTopup: () => void;
  onSelectFiat: (item: FiatItem) => void;
  onSelectLedger: (item: FiatLedgerItem) => void;
  /** False while another tab is shown; the page stays mounted. */
  active?: boolean;
}) {
  const { peridot } = usePeridot();
  const history = useFiatHistory(peridot);
  const historyReload = useRef(history.reload);
  historyReload.current = history.reload;
  const [balanceIdr, setBalanceIdr] = useState<string | null>(() => {
    const cached = peekCached<{ balanceIdr: string }>("fiat.balance");
    return cached?.balanceIdr ?? null;
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const v = await cachedRead("fiat.balance", { ttlMs: 10_000, tier: "device", staleOnError: true }, () => peridot.fiat.balance());
      if ("statusCode" in v) throw new Error("Balance is temporarily unavailable.");
      setBalanceIdr(v.balanceIdr);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setBalanceIdr(null);
      setError(
        /401|Unauthorized/i.test(msg)
          ? "Session expired — log in again."
          : /503|disabled|frozen|unavailable/i.test(msg)
            ? "Balance is temporarily unavailable."
            : msg,
      );
    } finally {
      setBusy(false);
    }
  }, [peridot]);

  useEffect(() => {
    void load();
  }, [load]);

  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      void load();
      historyReload.current();
    }
    wasActive.current = active;
  }, [active, load]);
  useRevalidate(() => {
    if (!active) return;
    void load();
    historyReload.current();
  });

  const rows = [
    ...selectFiatItems(history.deposits).map((item) => ({ kind: "fiat" as const, item })),
    ...selectLedgerItems(history.entries).map((item) => ({ kind: "ledger" as const, item })),
  ].sort((a, b) => (a.item.createdAt > b.item.createdAt ? -1 : 1));

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-4">
          <h1 className="text-xl font-semibold text-foreground">Money</h1>
        </SectionHead>
      </Section>

      <FiatSection balanceIdr={balanceIdr} balanceError={error} busy={busy} onRetry={load} />
      <FiatAccountActions onSend={goSend} onTopup={goTopup} />

      <Section>
        <SectionHead className="py-3">
          <Label>Rupiah activity</Label>
        </SectionHead>

        {(history.error || (history.busy && rows.length === 0)) && (
          <div className="flex flex-col gap-2 px-6 py-3">
            {history.error && <p role="alert" className="font-sans text-sm text-foreground">{history.error}</p>}
            {history.error ? (
              <div className="self-start"><UIButton title="Retry" onPress={history.reload} /></div>
            ) : (
              <p role="status" className="text-xs text-muted-foreground">Loading…</p>
            )}
          </div>
        )}

        <div className="flex flex-col">
          {rows.map((row) =>
            row.kind === "fiat" ? (
              <FiatRow key={row.item.tx.id} item={row.item} onSelect={onSelectFiat} />
            ) : (
              <LedgerRow key={row.item.tx.id} item={row.item} onSelect={onSelectLedger} />
            ),
          )}
        </div>

        {rows.length === 0 && !history.busy && !history.error && (
          <p className="px-6 py-3 text-xs text-muted-foreground">No Rupiah activity yet — top up to get started.</p>
        )}
      </Section>
    </div>
  );
}
