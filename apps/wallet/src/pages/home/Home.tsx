import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { ArrowDownLeft, ArrowUpRight, ChartLine, Coins } from "../../shared/components/icons";
import { useSelectedChains } from "../../shared/hooks/useSelectedChains";
import { formatTotalParts, type Currency, type Rates } from "../../shared/data/currency";
import { portfolioHistory } from "../../shared/data/portfolio";
import { coinSlug, historyAsset, historyId, largestCoins, type Coin } from "../../feat/chain/utils/coins";
import { exploreDetail } from "../../shared/data/explore";
import { exploreCoinFromDetail } from "../../feat/explore/utils/coin";
import { AssetSection } from "../../feat/chain/components/AssetSection";
import { getAssetSource } from "../../shared/data/assetSource";
import {
  estimateHistory,
  mergePortfolioHistory,
  priceInCurrency,
  RANGE_STEP,
  type HistoryPoint,
  type HistoryLeg,
  type HistoryRange,
} from "../../shared/data/market";
import { useWideLayout } from "../../shared/hooks/useWideLayout";
import { ProviderSelect } from "../../shared/components/shell/ProviderSelect";
import { TopBar } from "../../shared/components/shell/TopBar";
import { Card } from "../../shared/components/ui/Card";
import { ActionTile } from "../../shared/components/ui/ActionTile";
import { SkeletonBlock } from "../../shared/components/ui/Skeleton";
import { Sparkline } from "../../shared/components/ui/Sparkline";
import type { PortfolioData } from "../../feat/chain/hooks/usePortfolioData";

interface HomeProps {
  /** Portfolio data loaded above the tabs so /insight works without Home. */
  data: PortfolioData;
  goSend: () => void;
  goReceive: () => void;
  goSwap: () => void;
  goInsight: () => void;
  /** Opens the all-tokens screen (Home lists the five largest rows). */
  goTokens: () => void;
  goPasskeys: () => void;
  /** "+ Add Provider" in the source picker (desktop mount; the phone header
   *  carries the same picker). */
  goAddProvider: () => void;
  /** Opens the coin detail (or full history) screen. */
  onOpenCoin: (coin: Coin, screen?: "coin-detail" | "coin-history") => void;
  /** Coin slug from a shared /token/<slug> link, cleared once opened. */
  pendingCoinSlug: string | null;
  pendingCoinScreen: "coin-detail" | "coin-history";
  onCoinOpened: () => void;
}

export function Home({
  data: d,
  goSend,
  goReceive,
  goSwap,
  goInsight,
  goTokens,
  goPasskeys,
  goAddProvider,
  onOpenCoin,
  pendingCoinSlug,
  pendingCoinScreen,
  onCoinOpened,
}: HomeProps) {
  const wide = useWideLayout();
  // ANT-625 FR2: read-only selection chip (no toggle on Home — Settings is
  // the single place). Links to the Chains group in Settings.
  const sel = useSelectedChains();
  const coins = d.coins;
  // Home is a summary: the five largest rows, the rest behind the heading's
  // chevron (the chart, total and snapshot still use every coin).
  const topCoins = useMemo(() => largestCoins(coins, 5), [coins]);
  // A shared /token/<slug> link opens its coin as soon as the balances that
  // prove it exists are loaded; the slug is cleared so Back does not reopen it.
  const attemptedSlug = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingCoinSlug) return;
    const hit = coins.find((c) => coinSlug(c.key) === pendingCoinSlug);
    if (hit) {
      onCoinOpened();
      onOpenCoin(hit, pendingCoinScreen);
      return;
    }
    // Wait for the portfolio read to settle: a held coin must resolve from the
    // wallet's own balances, not fall through to the explore metadata early.
    if (!d.settled) return;
    if (attemptedSlug.current === pendingCoinSlug) return;
    attemptedSlug.current = pendingCoinSlug;
    exploreDetail(pendingCoinSlug)
      .then((detail) => {
        onCoinOpened();
        onOpenCoin(exploreCoinFromDetail(detail), pendingCoinScreen);
      })
      .catch(() => { onCoinOpened(); });
  }, [coins, d.settled, onCoinOpened, onOpenCoin, pendingCoinScreen, pendingCoinSlug]);
  const totalValue = d.totalValue;
  const marketStale = !!d.rates?.stale || [...d.market.values()].some((q) => q.stale);
  const snapshotScope = d.pid ? JSON.stringify([d.pid, getAssetSource(), sel]) : null;
  const canRecord = d.complete && !d.busy && !d.error && !d.balanceError && d.balanceIdr !== null && d.rates !== null && !marketStale && coins.every((c) => c.priceUsd !== undefined);
  // Chart legs: the same shape Insight uses — current holdings priced by their
  // own history, plus the fiat ledger as a flat leg so the line ends where the
  // balance card ends.
  const chartLegs = useMemo<HistoryLeg[]>(() => {
    const fx = d.rates?.idrPerUsd ?? 16000;
    const list: HistoryLeg[] = coins.map((c) => {
      const units = Number(c.raw) / 10 ** c.decimals;
      return { id: historyAsset(c), units, valueUsd: c.priceUsd === undefined ? 0 : units * c.priceUsd };
    });
    const coinsUsd = list.reduce((sum, l) => sum + l.valueUsd, 0);
    const cashUsd = Math.max(0, totalValue / (d.currency === "USD" ? 1 : fx) - coinsUsd);
    if (cashUsd > 0) list.push({ id: null, units: 0, valueUsd: cashUsd });
    return list;
  }, [coins, d.currency, d.rates?.idrPerUsd, totalValue]);

  return (
    <div className="flex flex-col">
      <TopBar showSource onAddProvider={goAddProvider} />
      <Section className="border-t-0">
        <SectionHead className="pb-7">
          {/* Desktop has no phone header — the same picker sits here, above
              the balance, and both mount points share one store. */}
          {wide && (
            <div className="pb-5">
              <ProviderSelect onAddProvider={goAddProvider} />
            </div>
          )}
          <TotalBalanceSection
            currency={d.currency}
            totalValue={totalValue}
            loading={d.busy && d.balanceIdr === null}
            scope={snapshotScope}
            record={canRecord}
            rates={d.rates}
            legs={chartLegs}
          />
        </SectionHead>
        {/* Balance + actions are one block: no rail between them. */}
        <QuickActions onSend={goSend} onReceive={goReceive} onSwap={goSwap} onInsight={goInsight} />
      </Section>

      {d.error && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">{d.error}</p>
          </SectionHead>
        </Section>
      )}

      {d.activated && d.passkeys.length === 0 && !d.busy && (
        <Pressable className="w-full text-left" onPress={goPasskeys} accessibilityLabel="Add a passkey in Security">
          <Section className="bg-secondary">
            <SectionHead className="py-3">
              <span className="font-sans text-sm text-foreground">No passkey — add one in Security to authorize withdrawals.</span>
            </SectionHead>
          </Section>
        </Pressable>
      )}

      {/* ANT-625 FR6: the selection has no smart-account row — defined empty
          state, never an infinite spinner (load() always settles; the
          signing-block failsafe in the store is the ceiling, not the path).
          The notice renders inside the Tokens section, under its heading. */}
      <AssetSection
        coins={topCoins}
        onShowAll={goTokens}
        nfts={d.nfts}
        busy={d.busy}
        currency={d.currency}
        rates={d.rates}
        onOpenCoin={onOpenCoin}
        notice={
          d.emptySelection && !d.busy ? (
            <div className="flex flex-col gap-2">
              <span className="font-sans text-sm font-semibold text-foreground">No {sel.label} account yet</span>
              <span className="font-sans text-sm leading-5 text-muted-foreground">
                This selection has no smart-account row — fund it from your receive address, or change the chains you show in Settings.
              </span>
              <Pressable onPress={goReceive} accessibilityLabel="Show receive addresses">
                <div className="flex items-center gap-1 self-start border-b border-foreground py-1">
                  <span className="font-sans text-sm font-medium text-foreground">Show receive addresses</span>
                </div>
              </Pressable>
            </div>
          ) : d.mainnetIdle && !d.busy ? (
            <div className="flex flex-col gap-2">
              <span className="font-sans text-sm font-semibold text-foreground">Mainnet isn&apos;t live yet</span>
              <span className="font-sans text-sm leading-5 text-muted-foreground">
                PeridotID&apos;s program and contracts aren&apos;t deployed on mainnet, so there is no mainnet
                smart account to show. Link Phantom or MetaMask in Profile → Connected accounts to see
                your own mainnet balance, or turn on Testnet in Settings → Chains for your existing
                addresses and tokens.
              </span>
            </div>
          ) : undefined
        }
      />
    </div>
  );
}

// New top section: portfolio total (fiat + crypto). Reuses the same
// calcTotal value as the card — no new fetch, no new logic. Integer leg is
// 5xl, the 2-decimal leg rides smaller + muted on the same baseline.
function TotalBalanceSection({
  currency,
  totalValue,
  loading,
  scope,
  record,
  rates,
  legs,
}: {
  currency: Currency;
  totalValue: number;
  loading: boolean;
  scope: string | null;
  record: boolean;
  rates: Rates | null;
  legs: HistoryLeg[];
}) {
  const { prefix, int, frac, suffix } = formatTotalParts(totalValue, currency);
  const [range, setRange] = useState<HistoryRange>("1D");
  const [series, setSeries] = useState<HistoryPoint[] | null>(null);
  useEffect(() => {
    let alive = true;
    if (!scope) { setSeries([]); return; }
    const fx = rates?.idrPerUsd;
    const value = record && fx ? { usd: currency === "USD" ? totalValue : totalValue / fx, idr: currency === "IDR" ? totalValue : totalValue * fx } : undefined;
    const days = { "1D": 1, "1W": 7, "1M": 30, "1Y": 365, ALL: 365 }[range];
    const step = RANGE_STEP[range];
    const start = Date.now() - days * 86_400_000;
    void portfolioHistory(scope, value).then(async (rows) => {
      if (!alive) return;
      const observed = rows.filter((r) => r.at >= start).map((r) => ({ t: r.at, value: r.usd }));
      // Snapshots only exist from the first visit; price history (IndexedDB,
      // so offline too) fills the earlier span at current holdings.
      const covered = observed.length > 0 && observed[0].t <= start + step;
      const estimate = covered ? [] : await estimateHistory(legs, days);
      if (!alive) return;
      // USD in, like every other chart: Sparkline converts to the display
      // currency for the tooltip (converting here too would square the rate).
      setSeries(mergePortfolioHistory(estimate, observed, step));
    });
    return () => { alive = false; };
  }, [scope, record, totalValue, currency, rates?.idrPerUsd, range, legs]);

  return (
    <Card className="flex flex-col gap-3 p-4">
      {/* No visible title: one h1 per screen still required, so it stays
          screen-reader-only. */}
      <h1 className="sr-only">Total Balance</h1>
      {loading ? (
        <div role="status" aria-label="Loading total balance">
          <SkeletonBlock className="h-9 w-40" />
        </div>
      ) : (
        <div className="flex flex-row items-baseline" aria-label={`${prefix}${int}${frac}${suffix}`}>
          <span className="font-sans text-3xl text-foreground">{prefix}{int}</span>
          <span className="font-sans text-2xl text-muted-foreground">{frac}{suffix}</span>
        </div>
      )}
      <Sparkline points={series} range={range} onRange={setRange} currency={currency} rates={rates} />
    </Card>
  );
}

function QuickActions({
  onSend,
  onReceive,
  onSwap,
  onInsight,
}: {
  onSend: () => void;
  onReceive: () => void;
  onSwap: () => void;
  onInsight: () => void;
}) {
  return (
    <div className="grid grid-cols-4 gap-2 px-6 pb-6">
      <ActionTile icon={ArrowUpRight} label="Send" onPress={onSend} />
      <ActionTile icon={ArrowDownLeft} label="Receive" onPress={onReceive} />
      <ActionTile icon={Coins} label="Swap" onPress={onSwap} />
      <ActionTile icon={ChartLine} label="Insight" onPress={onInsight} />
    </div>
  );
}
