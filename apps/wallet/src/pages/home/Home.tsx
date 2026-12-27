import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { ArrowDownLeft, ArrowUpRight, ChartLine, ChevronRight, Coins } from "../../shared/components/icons";
import { useSelectedChains } from "../../shared/hooks/useSelectedChains";
import { formatAmount, formatFixed, formatTotalParts, type Currency, type Rates } from "../../shared/data/currency";
import { historyAsset, largestCoins, type Coin } from "../../feat/chain/utils/coins";
import { estimateHistory, seriesChange, type HistoryLeg } from "../../shared/data/market";
import { AssetSection } from "../../feat/chain/components/AssetSection";
import { useWideLayout } from "../../shared/hooks/useWideLayout";
import { ProviderSelect } from "../../shared/components/shell/ProviderSelect";
import { TopBar } from "../../shared/components/shell/TopBar";
import { ActionTile } from "../../shared/components/ui/ActionTile";
import { Card } from "../../shared/components/ui/Card";
import { AsciiRidges } from "../../shared/components/ui/AsciiRidges";
import { OpenAiMark } from "../../shared/components/ui/AiMarks";
import { SkeletonBlock } from "../../shared/components/ui/Skeleton";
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
  /** Opens the AI assistants (MCP) page at /agents. */
  goAiAssistants: () => void;
  /** Opens the coin detail (or full history) screen. */
  onOpenCoin: (coin: Coin, screen?: "coin-detail" | "coin-history") => void;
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
  goAiAssistants,
  onOpenCoin,
}: HomeProps) {
  const wide = useWideLayout();
  // ANT-625 FR2: read-only selection chip (no toggle on Home — Settings is
  // the single place). Links to the Chains group in Settings.
  const sel = useSelectedChains();
  const coins = d.coins;
  // Home is a summary: the five largest rows, the rest behind the heading's
  // chevron.
  const topCoins = useMemo(() => largestCoins(coins, 5), [coins]);
  const totalValue = d.totalValue;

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
            coins={coins}
            rates={d.rates}
            loading={d.busy && d.balanceIdr === null}
          />
        </SectionHead>
        {/* Balance + actions are one block: no rail between them. */}
        <QuickActions onSend={goSend} onReceive={goReceive} onSwap={goSwap} onInsight={goInsight} />
        <div className="px-6 pb-6">
          <Pressable
            className="group w-full text-left"
            onPress={goAiAssistants}
            accessibilityLabel="Ask ChatGPT about your balances and risk profile — open AI assistants"
          >
            <Card className="announcement-card relative isolate flex items-center gap-3 overflow-hidden border-accent/40 p-4 transition duration-200 ease-out group-hover:border-accent group-hover:brightness-110 group-active:scale-[0.99] motion-reduce:transition-none motion-reduce:group-active:scale-100">
              <AsciiRidges
                color="#87ee83"
                exposure={0.8}
                gain={3}
                elementSize={12}
                opacity={1}
                layers={8}
                detail={3}
                hasCursorInteraction={false}
                containerOpacity={0.6}
                veil={false}
              />
              <div aria-hidden className="pointer-events-none absolute inset-0 z-0 bg-black/55" />
              <div className="relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-background/50 text-foreground">
                <OpenAiMark className="h-5 w-5" />
              </div>
              <div className="relative z-10 flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-sans text-sm font-semibold text-foreground">
                  Ask ChatGPT about your balances, risk profile and asset classes
                </span>
                <span className="font-sans text-xs leading-5 text-foreground/85">
                  Connect PeridotID&apos;s MCP to your AI agent for balances, risk profile, asset classes and payment requests.
                </span>
              </div>
              <ChevronRight size={18} className="relative z-10 shrink-0 text-foreground/80" />
            </Card>
          </Pressable>

        </div>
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

// Hero balance: fiat + crypto total from calcTotal, no card, no chart. The
// integer leg scales with the container's own width and the formatted length
// (`--balance-units`), so a long total shrinks instead of overflowing. Below
// it, today's move of the same holdings (24h price history, cash flat).
function TotalBalanceSection({
  currency,
  totalValue,
  coins,
  rates,
  loading,
}: {
  currency: Currency;
  totalValue: number;
  coins: Coin[];
  rates: Rates | null;
  loading: boolean;
}) {
  const { prefix, int, frac, suffix } = formatTotalParts(totalValue, currency);
  const tail = `${frac}${suffix}`;
  const units = Math.max(1, prefix.length + int.length + tail.length * 0.55);
  const legs = useMemo<HistoryLeg[]>(() => {
    const fx = rates?.idrPerUsd ?? 16000;
    const list: HistoryLeg[] = coins.map((c) => {
      const units = Number(c.raw) / 10 ** c.decimals;
      return { id: historyAsset(c), units, valueUsd: c.priceUsd === undefined ? 0 : units * c.priceUsd };
    });
    const coinsUsd = list.reduce((sum, l) => sum + l.valueUsd, 0);
    const cashUsd = Math.max(0, totalValue / (currency === "USD" ? 1 : fx) - coinsUsd);
    if (cashUsd > 0) list.push({ id: null, units: 0, valueUsd: cashUsd });
    return list;
  }, [coins, currency, rates?.idrPerUsd, totalValue]);
  const [pnl, setPnl] = useState<{ change: number; pct: number } | null>(null);
  useEffect(() => {
    let alive = true;
    if (loading) return;
    setPnl(null);
    void estimateHistory(legs, 1).then((points) => {
      if (alive) setPnl(seriesChange(points));
    }).catch(() => { if (alive) setPnl(null); });
    return () => { alive = false; };
  }, [legs, loading]);
  const tone = pnl === null || pnl.change === 0
    ? "text-muted-foreground"
    : pnl.change < 0 ? "text-danger" : "text-success";
  return (
    <div className="balance-card flex flex-col gap-1">
      {/* No visible title: one h1 per screen still required, so it stays
          screen-reader-only. */}
      <h1 className="sr-only">Total Balance</h1>
      {loading ? (
        <div role="status" aria-label="Loading total balance">
          <SkeletonBlock className="h-16 w-40" />
        </div>
      ) : (
        <>
          <div
            className="balance-mega flex flex-row items-baseline whitespace-nowrap"
            style={{ "--balance-units": units } as CSSProperties}
            aria-label={`${prefix}${int}${tail}`}
          >
            <span className="font-sans font-semibold text-foreground">{prefix}{int}</span>
            <span className="balance-mega-tail font-sans font-semibold text-muted-foreground">{tail}</span>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-2 font-sans text-sm">
            <span className={`font-medium tabular-nums ${tone}`}>
              {pnl === null
                ? "—"
                : `${pnl.change > 0 ? "+" : ""}${formatAmount(pnl.change, currency)} (${pnl.pct > 0 ? "+" : ""}${formatFixed(pnl.pct, 2)}%)`}
            </span>
            <span className="text-muted-foreground">Today</span>
          </div>
        </>
      )}
    </div>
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
