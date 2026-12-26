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
            accessibilityLabel="Ask ChatGPT about your risk profile — open AI assistants"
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
                  Ask ChatGPT about your risk profile and asset classes
                </span>
                <span className="font-sans text-xs leading-5 text-foreground/85">
                  Connect PeridotID&apos;s MCP to your AI agent for risk profile, asset classes and payment requests.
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

function OpenAiMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
    </svg>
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
