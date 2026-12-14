import { useEffect, useMemo, useRef, useState } from "react";
import { contractOf, historyAsset, shortMint, SOL_IMAGE, type Coin } from "../../feat/chain/utils/coins";
import { CoinIcon, HoldingRow } from "../../feat/chain/components/CoinHoldings";
import { useCopyAddress } from "../../feat/chain/hooks/useCopyAddress";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { DetailRow } from "../../shared/components/ui/DetailRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Sparkline } from "../../shared/components/ui/Sparkline";
import { ActionTile } from "../../shared/components/ui/ActionTile";
import { BottomSheet, SheetSection } from "../../shared/components/ui/BottomSheet";
import { UIButton } from "../../shared/components/ui/UIButton";
import { usePeridot } from "../../shared/app/AppContext";
import { useChainHistory } from "../../feat/chain/hooks/useChainHistory";
import { transfersOf } from "../../feat/chain/utils/purchases";
import { activityRefs, coinIdLabel, savedCoin, syncActivity, tradesOfCoin, transfersOfCoin, EVM_EXPLORERS, type CoinTrade, type CoinTransfer } from "../../feat/chain/utils/activity";
import { CHAIN_NAMES, NATIVE_IMAGES } from "../../feat/chain/utils/evmAssets";
import { cachedRead } from "../../shared/data/apiCache";
import { getCachedChains } from "../../shared/data/selectedChains";
import { fmtDay, fmtDayTime } from "../../shared/data/format";
import { solanaExplorerTxUrl } from "../../shared/data/networkMode";
import { openExternalUrl } from "../../shared/app/openExternal";
import { ListRow, RowTile } from "../../shared/components/ui/ListRow";
import { ArrowDownLeft, ArrowDownUp, ArrowUpRight, Check, ChevronRight, Copy, Share } from "../../shared/components/icons";
import {
  formatAmount,
  formatCompact,
  formatFixed,
  getCurrency,
  getRates,
  type Currency,
  type Rates,
} from "../../shared/data/currency";
import {
  getPriceHistory,
  peekHistory,
  priceInCurrency,
  RANGE_TEXT,
  type HistoryPoint,
  type HistoryRange,
} from "../../shared/data/market";

/**
 * Coin detail: the market (price, move over the selected range, chart with its
 * range tabs — same block as Home's total), then "Your Balance" (one row per
 * wallet + chain since a coin can live in more than one place), then the
 * reference detail blocks (token, market), then "History" — this token's own
 * movements, newest first, with in labelled Buy and out labelled Sell (the
 * wallet has no trade execution, so a transfer is the only evidence it has).
 * SPL mints have no CoinGecko
 * history, so the chart is empty and the move is unknown; the price still
 * renders. Rows the coin has no data for drop instead of showing zeros.
 */
export function CoinDetail({
  coin,
  onDone,
  goSend,
  goReceive,
}: {
  coin: Coin;
  onDone: () => void;
  goSend: () => void;
  goReceive: () => void;
}) {
  const [currency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(null);
  // Non-fatal: without rates the page shows token amounts and em-dashes.
  useEffect(() => {
    getRates().then(setRates).catch(() => setRates(null));
  }, []);

  const [range, setRange] = useState<HistoryRange>("1D");
  const id = historyAsset(coin);
  const [series, setSeries] = useState<HistoryPoint[] | null>(null);
  useEffect(() => {
    if (id === null) return;
    let alive = true;
    setSeries(peekHistory(id, range)?.map(([t, value]) => ({ t, value })) ?? null);
    getPriceHistory(id, range).then((points) => {
      if (alive) setSeries(points === null ? [] : points.map(([t, value]) => ({ t, value })));
    });
    return () => {
      alive = false;
    };
  }, [id, range]);

  const price = coin.priceUsd === undefined ? null : priceInCurrency(coin.priceUsd, currency, rates);
  const value = price === null ? null : price * (Number(coin.raw) / 10 ** coin.decimals);

  // The selected range's move: last point against the first of the same series.
  const first = series?.[0]?.value;
  const last = series?.[series.length - 1]?.value;
  const deltaUsd = first === undefined || last === undefined ? null : last - first;
  const deltaPct = first === undefined || deltaUsd === null || first <= 0 ? null : (deltaUsd / first) * 100;
  const delta = deltaUsd === null ? null : priceInCurrency(deltaUsd, currency, rates);
  const tone = delta === null ? "text-muted-foreground" : delta < 0 ? "text-danger" : "text-success";

  // On-chain movements: a paired leg is a trade (buys/sells), a lone leg is a
  // transfer. Receipt prices are not execution costs.
  const { peridot } = usePeridot();
  const { items: txs, busy: historyBusy, error: historyError } = useChainHistory(peridot);
  const asset = coin.key === "solana:SOL" ? "SOL" : contractOf(coin.key);
  const transfers = useMemo(() => asset ? transfersOf(txs, asset) : [], [txs, asset]);
  const { trades: evmTrades, transfers: evmTransfers } = useEvmActivity(peridot, coin.key);
  // One feed per token: Solana transfers and EVM activity, newest first. An EVM
  // swap also moves the token, so a transfer already shown as a trade is dropped.
  // Every row opens the same drawer; only the chain's explorer differs.
  const historyLines = useMemo<HistoryLine[]>(() => {
    const traded = new Set(evmTrades.map((t) => t.txHash));
    return [
      ...transfers.map((t) => historyLine(t, coin)),
      ...evmTrades.map((t) => evmTradeLine(t, coin)),
      ...evmTransfers
        .filter((t) => !traded.has(t.txHash))
        .map((t) => evmTransferLine(t, coin.symbol, coin.image)),
    ].sort((a, b) => b.at - a.at);
  }, [transfers, evmTrades, evmTransfers, coin]);
  const [detail, setDetail] = useState<HistoryLine | null>(null);

  // Share opens the card preview; the PNG is drawn by drawShareCard below.
  // Chart and percentage describe market price, not investment performance.
  const [shareOpen, setShareOpen] = useState(false);

  const shareData: ShareCardData = {
    name: coin.name,
    symbol: coin.symbol,
    image: coin.image,
    valueText: price === null ? "—" : formatAmount(price, currency),
    amountText: `${coin.amount} ${coin.symbol}`,
    pctText: deltaPct === null ? "—" : `${deltaPct >= 0 ? "+" : ""}${formatFixed(deltaPct, 2)}%`,
    rangeLabel: range,
    up: deltaPct === null ? null : deltaPct >= 0,
    points: series ?? [],
    sinceText: null,
    marks: transfers.map((t) => ({ t: t.at, buy: t.direction === "in" })),
  };

  // Reference rows: what the wallet can state about the token itself, the
  // market behind its price, and the trust facts. Native coins have no contract
  // and no pool data, so those rows drop instead of showing zeros.
  // Contract from the CoinGecko market record (same feed that prices the row);
  // the coin key is the fallback. Natives have none, so the row hides.
  const contract = coin.market?.address ?? contractOf(coin.key);
  const { copy, isCopied } = useCopyAddress();
  const m = coin.market;
  const toDisplay = (usd: number) => priceInCurrency(usd, currency, rates);
  const volumeRatio =
    m?.marketCapUsd !== undefined && m.volumeUsd24h !== undefined && m.marketCapUsd > 0
      ? (m.volumeUsd24h / m.marketCapUsd) * 100
      : null;
  const marketRows: Array<[string, string | null]> =
    m === undefined
      ? []
      : [
          ["Market cap", m.marketCapUsd === undefined ? null : formatCompact(toDisplay(m.marketCapUsd), currency)],
          ["Total volume (24h)", m.volumeUsd24h === undefined ? null : formatCompact(toDisplay(m.volumeUsd24h), currency)],
          ["Volume / market cap", volumeRatio === null ? null : `${formatFixed(volumeRatio, 2)}%`],
          ["Fully diluted", m.fdvUsd === undefined ? null : formatCompact(toDisplay(m.fdvUsd), currency)],
        ];
  const filled = marketRows.filter((row): row is [string, string] => row[1] !== null);

  return (
    <div className="flex flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 pb-0">
          <PushHeader
            onBack={onDone}
            title={
              <span className="flex items-center gap-3">
                <CoinIcon symbol={coin.symbol} image={coin.image} />
                {coin.name}
              </span>
            }
          />
        </SectionHead>
      </Section>

      <Section className="border-t-0">
        <SectionHead className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <span className="font-sans text-3xl text-foreground">
              {price === null ? "—" : formatAmount(price, currency)}
            </span>
            <span className="flex flex-wrap items-baseline gap-2">
              <span className={`font-sans text-sm ${tone}`}>
                {delta === null || deltaPct === null
                  ? "—"
                  : `${delta >= 0 ? "+" : ""}${formatAmount(delta, currency)} (${deltaPct >= 0 ? "+" : ""}${formatFixed(deltaPct, 2)}%)`}
              </span>
              <span className="font-sans text-xs text-muted-foreground">{RANGE_TEXT[range]}</span>
            </span>
          </div>
          <Sparkline
            points={id === null ? [] : series}
            range={range}
            onRange={setRange}
            currency={currency}
            rates={rates}
            plotClass="h-52 -mx-6"
          />
          <div className="grid grid-cols-3 gap-2">
            <ActionTile icon={ArrowUpRight} label="Send" onPress={goSend} />
            <ActionTile icon={ArrowDownLeft} label="Receive" onPress={goReceive} />
            <ActionTile icon={Share} label="Share" onPress={() => setShareOpen(true)} />
          </div>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Your Balance</SectionTitle>
        <SectionHead className="flex flex-col gap-3 pt-0">

          {/* Table columns live on the container; each row is a subgrid so it
              is also a real box (the rail is measured against the row, not a
              stretched cell). Column 1 is 36px — the token icon and the rail
              centre (18px) — column 3 the allocation, column 4 sizes to the
              widest balance. */}
          <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_5rem_auto] items-center gap-x-3">
            <div className="relative col-span-full grid grid-cols-subgrid items-center">
              <span aria-hidden className="absolute bottom-0 left-[18px] top-[calc(50%+1.125rem)] w-px bg-line" />
              <CoinIcon symbol={coin.symbol} image={coin.image} />
              <span className="min-w-0 truncate py-3 font-sans text-base font-semibold text-foreground">{coin.name}</span>
              <span aria-hidden />
              <div className="flex flex-col items-end gap-0.5 py-3">
                <span className="font-sans text-base font-medium text-foreground">
                  {value === null ? "—" : formatAmount(value, currency)}
                </span>
                <span className="font-sans text-xs text-muted-foreground">{coin.amount}</span>
              </div>
            </div>

            <div className="relative col-span-full grid grid-cols-subgrid items-center gap-x-3 py-3">
              <span aria-hidden className="absolute inset-y-0 left-[18px] w-px bg-line" />
              <span aria-hidden />
              <span className="font-sans text-xs font-medium text-muted-foreground">Wallets</span>
              <span className="text-center font-sans text-xs font-medium text-muted-foreground">Allocations</span>
              <span className="text-right font-sans text-xs font-medium text-muted-foreground">Balances</span>
            </div>

            {coin.holdings.map((holding, i) => (
              <HoldingRow
                key={holding.key}
                holding={holding}
                currency={currency}
                rates={rates}
                last={i === coin.holdings.length - 1}
              />
            ))}
          </div>
        </SectionHead>
      </Section>

      <Section>
        <SectionTitle>Token details</SectionTitle>
        <div className="flex flex-col pb-2">
          {/* Native coins have no contract, so the row is absent — never a
              "No contract" placeholder. */}
          {contract !== null && (
            <DetailRow
              label="Contract address"
              value={
                <Pressable onPress={() => copy("contract", contract)} accessibilityLabel="Copy contract address">
                  <span className="flex items-center gap-1.5">
                    <span className="font-sans" title={contract}>
                      {shortMint(contract)}
                    </span>
                    {isCopied("contract") ? (
                      <Check size={14} className="text-success" />
                    ) : (
                      <Copy size={14} className="text-muted-foreground" />
                    )}
                  </span>
                </Pressable>
              }
            />
          )}
          <DetailRow label="Token decimals" value={coin.decimals} />
          <DetailRow label="Token standard" value={contract === null ? "Native coin" : "SPL token"} />
        </div>
      </Section>

      {filled.length > 0 && (
        <Section>
          <SectionTitle>Market details</SectionTitle>
          <div className="flex flex-col pb-2">
            {filled.map(([label, rowValue]) => (
              <DetailRow key={label} label={label} value={rowValue} />
            ))}
          </div>
        </Section>
      )}

      <Section>
        <SectionTitle>History</SectionTitle>
        {historyError !== null && (
          <p role="alert" className="px-6 pb-3 text-xs text-danger">{historyError}</p>
        )}
        {historyBusy && historyLines.length === 0 ? (
          <p role="status" className="px-6 pb-3 text-xs text-muted-foreground">Loading…</p>
        ) : historyLines.length === 0 ? (
          <p className="px-6 pb-3 text-xs text-muted-foreground">No trades or transfers for this token yet.</p>
        ) : (
          <div className="flex flex-col pb-2">
            {historyLines.map((line) => (
              <HistoryRow key={line.id} line={line} onOpen={setDetail} />
            ))}
          </div>
        )}
      </Section>

      <HistoryDetail line={detail} coin={coin} onClose={() => setDetail(null)} />

      <ShareCardModal visible={shareOpen} data={shareData} onClose={() => setShareOpen(false)} />
    </div>
  );
}

/** One History movement, already split into the slots a row and its drawer paint. */
type HistoryLine = {
  id: string;
  at: number;
  incoming: boolean;
  /** What the CoinGecko feed called it: "Trade" or "Transfer". */
  kind: "Trade" | "Transfer";
  /** Chain it happened on ("Solana", "BNB Chain"). */
  network: string;
  /** Token amount with its symbol ("1.5 SOL"). */
  amount: string;
  /** Drawer headline: "To 0xsS…PU9h", "From 5tzF…uAai9", "SOL → USDC". */
  title: string;
  /** Drawer details block: what moved, and the DEX that settled a trade. */
  details: { label: string; value: string; symbol?: string; image?: string }[];
  /** Block-explorer link; null when the chain has none or the hash is missing. */
  explorer: { label: string; url: string } | null;
};

/** One side of a movement, as the drawer prints it. */
type Leg = { amount: string; symbol: string; image?: string };

const legValue = (leg: Leg) => `${leg.amount} ${leg.symbol}`;

/** Solana leg: the gas coin by ticker (with its mark), any other mint shortened. */
function solanaLeg(asset: string, amount: string): Leg {
  return asset === "SOL" ? { amount, symbol: "SOL", image: SOL_IMAGE } : { amount, symbol: shortMint(asset) };
}

/** Counterparty as the drawer's headline ("To 0x5bab…6000"). */
const shortAddr = (v: string) => (v.length > 20 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v);

/** "uniswap_v3" → "Uniswap V3": the index's DEX id as a name. */
const dexLabel = (dex: string) => dex.replace(/_/g, " ").replace(/(^|\s)\w/g, (c) => c.toUpperCase());

function transferTitle(incoming: boolean, counterparty: string | null | undefined, side: string): string {
  return counterparty ? `${incoming ? "From" : "To"} ${shortAddr(counterparty)}` : side;
}

/** One Solana movement: a paired leg is a trade, a lone leg a transfer. */
function historyLine(t: ReturnType<typeof transfersOf>[number], coin: Coin): HistoryLine {
  const incoming = t.direction === "in";
  const own: Leg = {
    amount: formatFixed(Number(t.amount) / 10 ** coin.decimals, 4),
    symbol: coin.symbol,
    image: coin.image,
  };
  const side = t.trade === null ? (incoming ? "Received" : "Sent") : incoming ? "Buy" : "Sell";
  const details: HistoryLine["details"] = [];
  let title = transferTitle(incoming, t.tx.counterparty, side);
  if (t.trade !== null) {
    // The paired leg is the counter side of the same transaction: what was paid
    // for the token on a buy, what was received for it on a sell.
    const counter = solanaLeg(t.trade.asset, formatFixed(Number(t.trade.amount) / 10 ** t.trade.decimals, 4));
    const paid = incoming ? counter : own;
    const received = incoming ? own : counter;
    title = `${paid.symbol} → ${received.symbol}`;
    details.push(
      { label: "Paid", value: legValue(paid), symbol: paid.symbol, image: paid.image },
      { label: "Received", value: legValue(received), symbol: received.symbol, image: received.image },
    );
  } else {
    details.push({ label: incoming ? "Received" : "Sent", value: legValue(own), symbol: own.symbol, image: own.image });
  }
  return {
    id: t.id,
    at: t.at,
    incoming,
    kind: t.trade === null ? "Transfer" : "Trade",
    network: t.tx.chain,
    amount: legValue(own),
    title,
    details,
    explorer:
      t.tx.txHash === null
        ? null
        : { label: "View on Solana Explorer", url: solanaExplorerTxUrl(t.tx.txHash, t.tx.network) },
  };
}

/** One EVM trade line: the pair, both legs, the DEX when the index named it, explorer. */
function evmTradeLine(t: CoinTrade, coin: Coin): HistoryLine {
  const own: Leg = { amount: formatFixed(Number(t.amount), 4), symbol: coin.symbol, image: coin.image };
  const counter: Leg = {
    amount: formatFixed(Number(t.counterAmount), 4),
    symbol: coinIdLabel(t.counterAsset, coin.symbol),
    image: NATIVE_IMAGES[t.counterAsset],
  };
  const incoming = t.side === "buy";
  const paid = incoming ? counter : own;
  const received = incoming ? own : counter;
  return {
    id: t.id,
    at: t.at,
    incoming,
    kind: "Trade",
    network: CHAIN_NAMES[t.chain] ?? t.chain,
    amount: legValue(own),
    title: `${paid.symbol} → ${received.symbol}`,
    details: [
      // Rows saved before the index reported the pool have no `dex`.
      ...(t.dex ? [{ label: "Provider", value: dexLabel(t.dex) }] : []),
      { label: "Paid", value: legValue(paid), symbol: paid.symbol, image: paid.image },
      { label: "Received", value: legValue(received), symbol: received.symbol, image: received.image },
    ],
    explorer: evmExplorer(t.chain, t.txHash),
  };
}

/** One EVM transfer line (deposit or withdrawal, no paired leg). */
function evmTransferLine(t: CoinTransfer, symbol: string, image?: string): HistoryLine {
  const incoming = t.direction === "in";
  const own: Leg = { amount: formatFixed(Number(t.amount), 4), symbol, image };
  const side = incoming ? "Received" : "Sent";
  return {
    id: t.id,
    at: t.at,
    incoming,
    kind: "Transfer",
    network: CHAIN_NAMES[t.chain] ?? t.chain,
    amount: legValue(own),
    title: transferTitle(incoming, t.counterparty, side),
    details: [{ label: side, value: legValue(own), symbol, image }],
    explorer: evmExplorer(t.chain, t.txHash),
  };
}

function evmExplorer(chain: string, txHash: string): HistoryLine["explorer"] {
  const meta = EVM_EXPLORERS[chain];
  return meta === undefined ? null : { label: `View on ${meta.explorer}`, url: `${meta.txUrl}${txHash}` };
}

/**
 * One History row, on the wallet's one list row (same shape as Activity):
 * direction tile + the drawer's own headline + day, signed amount on the right.
 * The row and the drawer say the same thing ("BNB → 0x55d3…7955", "To 0x5bab…").
 */
function HistoryRow({ line, onOpen }: { line: HistoryLine; onOpen: (line: HistoryLine) => void }) {
  // Trade reads as the Swap action's own mark (the wallet has no trade entry of
  // its own); a transfer keeps the in/out arrow. Only the amount is coloured.
  const Icon = line.kind === "Trade" ? ArrowDownUp : line.incoming ? ArrowDownLeft : ArrowUpRight;
  return (
    <ListRow onPress={() => onOpen(line)}>
      <RowTile>
        <Icon size={16} className="text-muted-foreground" />
      </RowTile>
      <div className="flex flex-1 flex-col gap-0.5">
        <span className="truncate font-sans text-base font-semibold text-foreground">{line.title}</span>
        <span className="font-sans text-xs text-muted-foreground">{fmtDay(line.at)}</span>
      </div>
      <span className={`font-sans text-sm font-medium ${line.incoming ? "text-success" : "text-danger"}`}>
        {line.incoming ? "+" : "-"}{line.amount}
      </span>
      <ChevronRight size={16} className="text-muted-foreground" />
    </ListRow>
  );
}

/**
 * The movement's drawer: the token's mark, a one-line headline (who it went to,
 * or the pair), the facts, then the amount block and the chain's explorer link.
 */
function HistoryDetail({ line, coin, onClose }: { line: HistoryLine | null; coin: Coin; onClose: () => void }) {
  return (
    <BottomSheet visible={line !== null} title="Transaction" onClose={onClose}>
      {line === null ? null : (
        <>
          {/* Two blocks, not three: the token mark stands alone, then the
              headline and the facts read as one group (title 16px from its
              rows, 24px from the mark above). */}
          <div className="flex flex-col gap-6">
            <CoinIcon symbol={coin.symbol} image={coin.image} className="h-14 w-14 text-lg" />
            <div className="flex flex-col gap-4">
              <span className="font-sans text-lg font-semibold text-foreground">{line.title}</span>
              <div className="flex flex-col gap-3">
                <SheetField label="Date" value={fmtDayTime(line.at)} />
                {/* Every row here is settled: Solana history keeps confirmed rows
                    only, and the EVM feeds are read from the chain index. */}
                <SheetField label="Status" value="Success" />
                <SheetField label="Network" value={line.network} />
                <SheetField label="Type" value={line.kind} />
              </div>
            </div>
          </div>
          <SheetSection>
            <span className="font-sans text-lg font-semibold text-foreground">
              {line.kind === "Trade" ? "Trade Details" : "Transfer Details"}
            </span>
            {line.details.map((detail) => (
              <SheetAmountRow key={detail.label} {...detail} />
            ))}
          </SheetSection>
          {line.explorer === null ? null : <ExplorerButton explorer={line.explorer} />}
        </>
      )}
    </BottomSheet>
  );
}

/**
 * Drawer key/value line. Larger than `DetailRow` on purpose: a sheet is read
 * one row at a time, so label/value sit at 14/16 instead of 12/14, and the
 * padding comes from the sheet (DetailRow's `px-6 py-3` would double it).
 */
function SheetField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <span className="select-text text-right font-sans text-base text-foreground">{value}</span>
    </div>
  );
}

/** Amount line of the details block: label, amount, then the token's mark. */
function SheetAmountRow({ label, value, symbol, image }: HistoryLine["details"][number]) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="select-text truncate font-sans text-base text-foreground">{value}</span>
        {symbol === undefined ? null : <CoinIcon symbol={symbol} image={image} className="h-7 w-7 text-xs" />}
      </span>
    </div>
  );
}

function ExplorerButton({ explorer }: { explorer: NonNullable<HistoryLine["explorer"]> }) {
  return (
    <UIButton
      title={explorer.label}
      variant="primary"
      onPress={() => {
        openExternalUrl(explorer.url).catch(() => undefined);
      }}
    />
  );
}

/**
 * EVM activity feed for one coin: every linked EVM wallet, indexed chains only.
 * Route-private (assembly of auth + market reads), so it stays in this screen.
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
    // Saved rows first (device storage, survives reload and logout), then one
    // sync round per wallet+chain: the newest page plus one chunk further back
    // while the past is unfinished.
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

/** Everything the share card draws — plain values, so the canvas never reads React state. */
type ShareCardData = {
  name: string;
  symbol: string;
  image?: string;
  /** Holding value in the display currency — the card's headline. */
  valueText: string;
  /** Balance line under it ("12.5 SOL"). */
  amountText: string;
  pctText: string;
  rangeLabel: string;
  up: boolean | null;
  /** Series already scaled to the holding's value; the card only needs its shape. */
  points: HistoryPoint[];
  /** Optional supporting text; no inferred cost basis is shown. */
  sinceText: string | null;
  /** Transfer times: incoming green, outgoing red. */
  marks: { t: number; buy: boolean }[];
};

const CARD_W = 1080; // 4:5, Instagram portrait
const CARD_H = 1350;

function loadImage(src: string | undefined): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    // Remote token logos either come back CORS-clean or are dropped (a tainted
    // canvas cannot produce the PNG); the monogram stands in.
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function drawShareCard(canvas: HTMLCanvasElement, d: ShareCardData) {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return;
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  await document.fonts.ready;
  const [coinImg, brand] = await Promise.all([loadImage(d.image), loadImage("/logo/logo-text.svg")]);

  const PAD = 112;
  const RIGHT = CARD_W - PAD;
  const accent = d.up === null ? "#a0a0a0" : d.up ? "#87e08b" : "#ff5f57";

  ctx.fillStyle = "#151515";
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.beginPath();
  ctx.roundRect(40, 40, CARD_W - 80, CARD_H - 80, 56);
  ctx.fillStyle = "#1e1e1e";
  ctx.fill();
  ctx.strokeStyle = "#ffffff14";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Token identity: logo (or monogram), name, symbol, range.
  ctx.save();
  ctx.beginPath();
  ctx.arc(PAD + 48, 160, 48, 0, Math.PI * 2);
  ctx.clip();
  if (coinImg) {
    ctx.drawImage(coinImg, PAD, 112, 96, 96);
  } else {
    ctx.fillStyle = "#252525";
    ctx.fillRect(PAD, 112, 96, 96);
    ctx.fillStyle = "#a0a0a0";
    ctx.font = "700 44px Manrope, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.symbol.slice(0, 1).toUpperCase(), PAD + 48, 162);
  }
  ctx.restore();

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = "#ededed";
  ctx.font = "600 46px Manrope, sans-serif";
  ctx.fillText(d.name, PAD + 124, 172);
  ctx.fillStyle = "#a0a0a0";
  ctx.font = "600 30px Manrope, sans-serif";
  ctx.fillText(d.symbol, PAD + 124, 218);
  ctx.textAlign = "right";
  ctx.fillText(d.rangeLabel, RIGHT, 172);

  // Headline is the holding's value: long IDR figures shrink to fit the panel.
  ctx.textAlign = "left";
  ctx.fillStyle = "#ededed";
  let size = 92;
  const MAX_W = RIGHT - PAD;
  do {
    ctx.font = `600 ${size}px Manrope, sans-serif`;
    size -= 6;
  } while (size > 40 && ctx.measureText(d.valueText).width > MAX_W);
  ctx.fillText(d.valueText, PAD, 372);
  ctx.fillStyle = "#a0a0a0";
  ctx.font = "600 30px Manrope, sans-serif";
  ctx.fillText(d.amountText, PAD, 432);
  ctx.fillStyle = accent;
  ctx.font = "600 40px Manrope, sans-serif";
  ctx.fillText(d.pctText, PAD, 500);
  if (d.sinceText !== null) {
    ctx.fillStyle = "#a0a0a0";
    ctx.font = "600 30px Manrope, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(d.sinceText, RIGHT, 500);
    ctx.textAlign = "left";
  }

  // Chart: same series the screen shows, normalized into the plot box.
  const PTS = d.points;
  const TOP = 560;
  const BOTTOM = 1010;
  const HEADROOM = 40;
  if (PTS.length < 2) {
    ctx.beginPath();
    ctx.moveTo(PAD, (TOP + BOTTOM) / 2);
    ctx.lineTo(RIGHT, (TOP + BOTTOM) / 2);
    ctx.strokeStyle = "#ffffff20";
    ctx.setLineDash([12, 14]);
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    const values = PTS.map((p) => p.value);
    const min = Math.min(...values);
    const span = Math.max(...values) - min || 1;
    const x = (i: number) => PAD + (i / (PTS.length - 1)) * (RIGHT - PAD);
    const y = (v: number) => BOTTOM - ((v - min) / span) * (BOTTOM - TOP - HEADROOM);

    const fill = ctx.createLinearGradient(0, TOP, 0, BOTTOM);
    fill.addColorStop(0, "rgba(135,224,139,0.30)");
    fill.addColorStop(1, "rgba(135,224,139,0)");
    ctx.beginPath();
    ctx.moveTo(PAD, BOTTOM);
    PTS.forEach((p, i) => ctx.lineTo(x(i), y(p.value)));
    ctx.lineTo(RIGHT, BOTTOM);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();

    ctx.beginPath();
    PTS.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p.value)) : ctx.lineTo(x(i), y(p.value))));
    ctx.strokeStyle = "#87e08b";
    ctx.lineWidth = 6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x(PTS.length - 1), y(PTS[PTS.length - 1].value), 11, 0, Math.PI * 2);
    ctx.fillStyle = "#87e08b";
    ctx.fill();

    // Trade markers sit on the line at their own time, so "bought here, sold
    // there" reads against the chart. Outside the visible range → no dot.
    const t0 = PTS[0].t;
    const t1 = PTS[PTS.length - 1].t;
    if (t1 > t0) {
      for (const mk of d.marks) {
        if (mk.t < t0 || mk.t > t1) continue;
        const idx = ((mk.t - t0) / (t1 - t0)) * (PTS.length - 1);
        const i0 = Math.min(Math.floor(idx), PTS.length - 1);
        const i1 = Math.min(i0 + 1, PTS.length - 1);
        const value = PTS[i0].value + (PTS[i1].value - PTS[i0].value) * (idx - i0);
        ctx.beginPath();
        ctx.arc(PAD + (idx / (PTS.length - 1)) * (RIGHT - PAD), y(value), 12, 0, Math.PI * 2);
        ctx.fillStyle = mk.buy ? "#87e08b" : "#ff5f57";
        ctx.fill();
        ctx.strokeStyle = "#1e1e1e";
        ctx.lineWidth = 4;
        ctx.stroke();
      }
    }
  }

  // Brand frame: the PeridotID lockup sits in its own band, never floating.
  const FOOT_Y = 1084;
  const FOOT_H = 136;
  ctx.beginPath();
  ctx.roundRect(PAD, FOOT_Y, RIGHT - PAD, FOOT_H, 32);
  ctx.fillStyle = "#252525";
  ctx.fill();
  if (brand && brand.height > 0) {
    const h = 46;
    ctx.drawImage(brand, PAD + 40, FOOT_Y + (FOOT_H - h) / 2, (brand.width / brand.height) * h, h);
  } else {
    ctx.fillStyle = "#ededed";
    ctx.font = "600 34px Manrope, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("PeridotID", PAD + 40, FOOT_Y + FOOT_H / 2);
  }
  ctx.fillStyle = "#a0a0a0";
  ctx.font = "600 26px Manrope, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText("peridot.id", RIGHT - 40, FOOT_Y + FOOT_H / 2);
}

function ShareCardModal({
  visible,
  data,
  onClose,
}: {
  visible: boolean;
  data: ShareCardData;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Redraw on each open: the series of the previously shared coin may differ.
  useEffect(() => {
    if (visible && canvasRef.current !== null) void drawShareCard(canvasRef.current, data);
  }, [visible, data]);

  const download = () => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    canvas.toBlob((blob) => {
      if (blob === null) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${data.symbol}-peridotid.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  };

  return (
    <BottomSheet visible={visible} title={`Share ${data.name}`} onClose={onClose}>
      <canvas
        ref={canvasRef}
        aria-label={`${data.name} share card`}
        className="mx-auto h-auto w-full max-w-[320px] rounded-lg"
      />
      <UIButton title="Download PNG" variant="primary" onPress={download} />
    </BottomSheet>
  );
}
