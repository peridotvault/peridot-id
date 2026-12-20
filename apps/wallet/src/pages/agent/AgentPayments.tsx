// Agent payment inbox: every payment request owned by the signed-in PID,
// newest first with pending requests on top. Works without a live assistant
// grant — the user can always inspect requests after disconnecting a client.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentPaymentPage, AgentPaymentSummary } from "@peridotvault/pid-types";
import { usePeridot } from "../../shared/app/AppContext";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { ListRow } from "../../shared/components/ui/ListRow";
import { Retry } from "../../shared/components/ui/Retry";
import { SkeletonBlock, SkeletonRow, SkeletonStatus } from "../../shared/components/ui/Skeleton";
import { UIButton } from "../../shared/components/ui/UIButton";
import { fmtDate } from "../../shared/data/format";
import { PaymentStatusChip } from "../../feat/agent/components/PaymentStatusChip";
import { listAgentPayments, toAgentPaymentFailure } from "../../feat/agent/utils/agentPaymentsApi";
import { loadAssetMetadata } from "../../feat/agent/utils/agentAssetCatalog";
import {
  agentPaymentErrorMessage,
  describeAsset,
  formatAssetAmount,
  inboxOrder,
  isAgentPaymentExpired,
  purposeSummary,
  type AssetMetadata,
} from "../../feat/agent/utils/agentPaymentsModel";

export function AgentPayments({
  onDone,
  onOpenReview,
}: {
  onDone: () => void;
  onOpenReview: (id: string) => void;
}) {
  const { peridot } = usePeridot();
  const [items, setItems] = useState<AgentPaymentSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [meta, setMeta] = useState<AssetMetadata>({ chains: [], tokens: [] });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyPage = useCallback((page: AgentPaymentPage, append: boolean) => {
    const rows = Array.isArray(page.items) ? page.items : [];
    setItems((prev) => inboxOrder(append ? [...prev, ...rows] : rows));
    setNextCursor(typeof page.nextCursor === "string" && page.nextCursor ? page.nextCursor : null);
  }, []);

  const loadMetaFor = useCallback(
    async (rows: AgentPaymentSummary[]) => {
      const assets = rows.flatMap((r) => [r.source.asset, r.destination.asset, r.amounts.feeAsset]);
      const next = await loadAssetMetadata(peridot, assets);
      setMeta((prev) => {
        // Dedupe by chain + mint: loadMore re-requests the same chain's token
        // list, which used to append duplicate rows on every page.
        const seen = new Set<string>();
        const tokens = [...prev.tokens, ...next.tokens].filter((t) => {
          const key = `${t.chainNamespace}:${t.chainReference}:${t.mint}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return {
          chains: next.chains.length ? next.chains : prev.chains,
          tokens: tokens.length || !prev.tokens.length ? tokens : prev.tokens,
        };
      });
    },
    [peridot],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await listAgentPayments(peridot);
      applyPage(page, false);
      await loadMetaFor(page.items ?? []);
    } catch (e) {
      setError(agentPaymentErrorMessage(toAgentPaymentFailure(e)));
    } finally {
      setLoading(false);
    }
  }, [peridot, applyPage, loadMetaFor]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await listAgentPayments(peridot, nextCursor);
      applyPage(page, true);
      await loadMetaFor(page.items ?? []);
    } catch (e) {
      setError(agentPaymentErrorMessage(toAgentPaymentFailure(e)));
    } finally {
      setLoadingMore(false);
    }
  };

  const nowMs = Date.now();
  const rows = useMemo(
    () =>
      items.map((item) => ({
        item,
        source: describeAsset(item.source.asset, meta),
        destination: describeAsset(item.destination.asset, meta),
        expired: isAgentPaymentExpired(item, nowMs),
      })),
    [items, meta, nowMs],
  );

  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="pb-0 pt-0">
          <PushHeader onBack={onDone} title="Payment requests" />
        </SectionHead>
      </Section>

      {loading && (
        <SkeletonStatus label="Loading payment requests" className="flex flex-col">
          <Section>
            {[0, 1, 2].map((i) => (
              <SkeletonRow key={i} />
            ))}
          </Section>
          <Section>
            <SectionHead>
              <SkeletonBlock className="h-3 w-2/3" />
            </SectionHead>
          </Section>
        </SkeletonStatus>
      )}

      {!loading && error && (
        <Section>
          <SectionHead className="flex flex-col gap-1">
            <p role="alert" className="font-sans text-sm text-danger">
              {error}
            </p>
            <Retry onPress={() => void load()} label="Retry loading payment requests" />
          </SectionHead>
        </Section>
      )}

      {!loading && !error && rows.length === 0 && (
        <Section>
          <SectionHead className="flex flex-col gap-1">
            <p className="font-sans text-sm text-muted-foreground">
              No payment requests yet. When an assistant you&apos;ve connected asks you to review a payment, it appears here.
            </p>
          </SectionHead>
        </Section>
      )}

      {!loading && rows.length > 0 && (
        <Section>
          <div className="flex flex-col">
            {rows.map(({ item, source, destination, expired }) => (
              <ListRow
                key={item.id}
                onPress={() => onOpenReview(item.id)}
                accessibilityLabel={`Review payment request from ${item.clientId}: ${purposeSummary(item.purpose, 60)}`}
                className="items-start"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <PaymentStatusChip status={expired ? "expired" : item.status} />
                    <span className="truncate font-sans text-xs text-muted-foreground">{item.clientId}</span>
                  </div>
                  <span className="line-clamp-2 font-sans text-sm text-foreground">{purposeSummary(item.purpose)}</span>
                  <span className="truncate font-sans text-xs text-muted-foreground">
                    {formatAssetAmount(item.amounts.sourceAmount, source)} → {formatAssetAmount(item.amounts.destinationAmount, destination)}
                  </span>
                  <span className="truncate font-sans text-xs text-muted-foreground">
                    Expires {fmtDate(item.expiresAt)} · Request {item.id.slice(0, 8)}…
                  </span>
                </div>
              </ListRow>
            ))}
          </div>
        </Section>
      )}

      {!loading && nextCursor && (
        <Section>
          <SectionHead>
            <UIButton
              title={loadingMore ? "Loading…" : "Load more"}
              onPress={() => void loadMore()}
              disabled={loadingMore}
            />
          </SectionHead>
        </Section>
      )}
    </div>
  );
}
