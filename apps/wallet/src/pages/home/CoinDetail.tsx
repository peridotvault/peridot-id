import { useCallback, useEffect, useRef, useState } from "react";
import { contractOf, historyAsset, shortMint, type Coin } from "../../feat/chain/utils/coins";
import { CoinIcon, HoldingRow } from "../../feat/chain/components/CoinHoldings";
import { useCopyAddress } from "../../feat/chain/hooks/useCopyAddress";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { DetailRow } from "../../shared/components/ui/DetailRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Sparkline } from "../../shared/components/ui/Sparkline";
import { ActionTile } from "../../shared/components/ui/ActionTile";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { UIButton } from "../../shared/components/ui/UIButton";
import { usePeridot } from "../../shared/app/AppContext";
import { useCoinHistory } from "../../feat/chain/hooks/useCoinHistory";
import { HistoryDetail, HistoryRow } from "../../feat/chain/components/CoinHistoryRows";
import type { HistoryLine } from "../../feat/chain/utils/coinHistory";
import { averageEntry } from "../../feat/chain/utils/costBasis";
import type { LinkedWallet } from "@peridotvault/pid-types";
import { cachedRead, peekCached } from "../../shared/data/apiCache";
import { SendDrawer } from "../../feat/chain/components/SendDrawer";
import { ListRow } from "../../shared/components/ui/ListRow";
import { StackedLogo } from "../../feat/chain/components/CoinHoldings";
import { buildSendProviders, sendCandidatesFor, type SendProvider, type SendToken } from "../../feat/chain/utils/sendProviders";
import { fmtDay } from "../../shared/data/format";
import { ArrowDownLeft, ArrowUpRight, Check, ChevronRight, Copy, Share } from "../../shared/components/icons";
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
 * reference detail block (token identity plus the market behind its price), then
 * "History" — the five newest of
 * this token's own movements; the block's heading opens the full History screen
 * (one section per month).
 * SPL mints have no CoinGecko
 * history, so the chart is empty and the move is unknown; the price still
 * renders. Rows the coin has no data for drop instead of showing zeros.
 */
export function CoinDetail({
  coin,
  onDone,
  goSend,
  goReceive,
  goHistory,
}: {
  coin: Coin;
  onDone: () => void;
  goSend: () => void;
  goReceive: () => void;
  /** Opens the full History screen (this block previews the five newest). */
  goHistory: () => void;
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
  // transfer. Receipt prices are not execution costs. The feed is shared with
  // the full History screen; this block previews its five newest rows.
  const { peridot } = usePeridot();
  const { lines: historyLines, transfers, buys, busy: historyBusy, error: historyError } = useCoinHistory(peridot, coin);
  const [detail, setDetail] = useState<HistoryLine | null>(null);

  // Average entry price: each buy valued by the token's own daily history at
  // the time it happened (365 days back, cached in IndexedDB).
  const [entryUsd, setEntryUsd] = useState<number | null>(null);
  useEffect(() => {
    if (id === null || buys.length === 0) {
      setEntryUsd(null);
      // The card shows "—" for entry/PnL; name the missing half so a blank
      // reading is one console line away from its cause, not a guess.
      console.warn("[pnl] no basis for", coin.key, id === null ? "no price history id" : "no recorded buy");
      return;
    }
    let alive = true;
    const take = (points: [number, number][] | null) => {
      if (!alive) return;
      if (points === null || points.length === 0) console.warn("[pnl] no price history for", id);
      setEntryUsd(points === null || points.length === 0 ? null : averageEntry(buys, points));
    };
    const cached = peekHistory(id, "1Y");
    if (cached !== null) take(cached);
    getPriceHistory(id, "1Y").then((points) => take(points));
    return () => {
      alive = false;
    };
  }, [id, buys]);

  // Share opens the card preview; the PNG is drawn by drawShareCard below.
  const [shareOpen, setShareOpen] = useState(false);

  // Send: the same drawer the /send page opens, for this coin only. A coin held
  // in more than one provider/chain asks which leg first.
  const [wallets, setWallets] = useState<LinkedWallet[]>(() => peekCached<LinkedWallet[]>("auth.wallets") ?? []);
  useEffect(() => {
    let alive = true;
    cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.auth.wallets())
      .then((res) => {
        if (alive) setWallets(Array.isArray(res) ? (res as LinkedWallet[]) : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [peridot]);
  const sendCandidates = sendCandidatesFor(coin, buildSendProviders([coin], wallets));
  const [pickOpen, setPickOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [sendPicked, setSendPicked] = useState<{ provider: SendProvider; token: SendToken } | null>(null);
  const [sendResult, setSendResult] = useState<string | null>(null);
  const openSend = () => {
    setSendResult(null);
    if (sendCandidates.length === 0) {
      goSend();
      return;
    }
    if (sendCandidates.length === 1) {
      setSendPicked(sendCandidates[0]);
      setSendOpen(true);
      return;
    }
    setPickOpen(true);
  };
  const pickSend = (candidate: { provider: SendProvider; token: SendToken }) => {
    setPickOpen(false);
    setSendPicked(candidate);
    setSendOpen(true);
  };
  // The card needs the token logo, the lockup and the font faces. Fetch them
  // with the screen, so tapping Share paints on the first frame.
  useEffect(() => {
    void loadImage("/logo/logo-text.svg");
    void loadImage(coin.image);
    void document.fonts.ready;
  }, [coin.image]);

  // Headline is the holding's move against its average entry; Entry/Current
  // are the per-token prices behind it.
  const entryPrice = entryUsd === null ? null : priceInCurrency(entryUsd, currency, rates);
  const pnlPct =
    entryUsd === null || entryUsd <= 0 || coin.priceUsd === undefined
      ? null
      : ((coin.priceUsd - entryUsd) / entryUsd) * 100;
  const shareData: ShareCardData = {
    name: coin.name,
    symbol: coin.symbol,
    image: coin.image,
    pctText: pnlPct === null ? "—" : `${pnlPct >= 0 ? "+" : ""}${formatFixed(pnlPct, 2)}%`,
    entryText: entryPrice === null ? "—" : formatAmount(entryPrice, currency),
    currentText: price === null ? "—" : formatAmount(price, currency),
    dateLabel: fmtDay(Date.now()),
    up: pnlPct === null ? null : pnlPct >= 0,
    points: series ?? [],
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
          ["Fully diluted", m.fdvUsd === undefined ? null : formatCompact(toDisplay(m.fdvUsd), currency)],
          ["Volume (24h)", m.volumeUsd24h === undefined ? null : formatCompact(toDisplay(m.volumeUsd24h), currency)],
          ["Volume / market cap", volumeRatio === null ? null : `${formatFixed(volumeRatio, 2)}%`],
          ["Liquidity", m.liquidityUsd === undefined ? null : formatCompact(toDisplay(m.liquidityUsd), currency)],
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
            <ActionTile icon={ArrowUpRight} label="Send" onPress={openSend} />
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
          <DetailRow label="Token standard" value={contract === null ? "Native coin" : coin.key.startsWith("solana:") ? "SPL token" : "ERC-20"} />
          <DetailRow label="Token decimals" value={coin.decimals} />
          {/* Market rows ride along: they describe the same token, and a second
              section only repeated the heading. */}
          {filled.map(([label, rowValue]) => (
            <DetailRow key={label} label={label} value={rowValue} />
          ))}
        </div>
      </Section>

      <Section>
        <SectionTitle>
          {historyLines.length > 0 ? (
            <Pressable onPress={goHistory} accessibilityLabel="Show all history">
              <span className="flex items-center gap-1">
                History
                <ChevronRight size={18} className="text-muted-foreground" />
              </span>
            </Pressable>
          ) : (
            "History"
          )}
        </SectionTitle>
        {historyError !== null && (
          <p role="alert" className="px-6 pb-3 text-xs text-danger">{historyError}</p>
        )}
        {historyBusy && historyLines.length === 0 ? (
          <p role="status" className="px-6 pb-3 text-xs text-muted-foreground">Loading…</p>
        ) : historyLines.length === 0 ? (
          <p className="px-6 pb-3 text-xs text-muted-foreground">No trades or transfers for this token yet.</p>
        ) : (
          <div className="flex flex-col pb-2">
            {historyLines.slice(0, 5).map((line) => (
              <HistoryRow key={line.id} line={line} onOpen={setDetail} />
            ))}
          </div>
        )}
      </Section>

      <HistoryDetail line={detail} coin={coin} onClose={() => setDetail(null)} />

      <ShareCardModal visible={shareOpen} data={shareData} onClose={() => setShareOpen(false)} />

      <BottomSheet visible={pickOpen} title={`Send ${coin.name}`} onClose={() => setPickOpen(false)}>
        {sendCandidates.map(({ provider, token }) => {
          const legValue = token.priceUsd === undefined ? null : priceInCurrency(token.priceUsd, currency, rates) * (Number(token.raw) / 10 ** token.decimals);
          return (
            <ListRow
              key={token.key}
              onPress={() => pickSend({ provider, token })}
              accessibilityLabel={`Send from ${provider.label} ${token.chain}`}
            >
              <StackedLogo base={{ label: token.symbol, image: token.image }} badge={{ label: token.chain, image: token.chainImage }} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-sans text-base font-semibold text-foreground">{provider.label}</span>
                <span className="truncate font-sans text-xs text-muted-foreground">{token.chain}</span>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                <span className="font-sans text-base font-medium tabular-nums text-foreground">
                  {legValue === null ? "—" : formatAmount(legValue, currency)}
                </span>
                <span className="font-sans text-xs tabular-nums text-muted-foreground">{token.amount}</span>
              </div>
            </ListRow>
          );
        })}
      </BottomSheet>

      <SendDrawer
        visible={sendOpen}
        token={sendPicked?.token ?? null}
        provider={sendPicked?.provider ?? null}
        currency={currency}
        rates={rates}
        onClose={() => setSendOpen(false)}
        onResult={setSendResult}
      />
      {sendResult && !sendOpen && (
        <SectionHead className="py-3">
          <span role="status" className="select-text whitespace-pre-wrap font-sans text-sm text-foreground">{sendResult}</span>
        </SectionHead>
      )}
    </div>
  );
}

/** Everything the share card draws — plain values, so the canvas never reads React state. */
type ShareCardData = {
  name: string;
  symbol: string;
  image?: string;
  /** Holding PnL percentage — the card's headline. */
  pctText: string;
  /** Per-token prices behind the PnL. */
  entryText: string;
  currentText: string;
  /** Today's date, top right. */
  dateLabel: string;
  up: boolean | null;
  /** Series already scaled to the holding's value; the card only needs its shape. */
  points: HistoryPoint[];
  /** Transfer times: incoming green, outgoing red. */
  marks: { t: number; buy: boolean }[];
};

const CARD_W = 1080; // 4:5, Instagram portrait
const CARD_H = 1350;

// One decode per URL per session: the card drawer redraws on every open, and
// refetching the token logo each time made the preview sit blank for a beat.
const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadImage(src: string | undefined): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  const cached = imageCache.get(src);
  if (cached !== undefined) return cached;
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    // Remote token logos either come back CORS-clean or are dropped (a tainted
    // canvas cannot produce the PNG); the monogram stands in.
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  imageCache.set(src, pending);
  return pending;
}

const drawSeq = new WeakMap<HTMLCanvasElement, number>();

async function drawShareCard(canvas: HTMLCanvasElement, d: ShareCardData) {
  const seq = (drawSeq.get(canvas) ?? 0) + 1;
  drawSeq.set(canvas, seq);
  await document.fonts.ready;
  const [coinImg, brand] = await Promise.all([loadImage(d.image), loadImage("/logo/logo-text.svg")]);
  if (drawSeq.get(canvas) !== seq) return;
  // Paint off-screen and blit at the end: a redraw (data refresh, hot reload)
  // must never blank the preview that is already on screen.
  const out = document.createElement("canvas");
  out.width = CARD_W;
  out.height = CARD_H;
  const ctx = out.getContext("2d");
  if (ctx === null) return;

  // Content padding inside the panel: 48px from its edge (x 36 -> 84). The
  // footer uses the same PAD/RIGHT, so both stay on one column.
  const PAD = 84;
  const RIGHT = CARD_W - PAD;
  const accent = d.up === null ? "#a0a0a0" : d.up ? "#87e08b" : "#ff5f57";

  // Two containers: the outer frame is solid peridot green (no border — the
  // fill is the frame), holding one dark content panel; the band under the
  // panel is the frame's own green, taller than the side insets.
  ctx.fillStyle = "#151515";
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.beginPath();
  ctx.roundRect(16, 16, CARD_W - 32, CARD_H - 32, 52);
  ctx.fillStyle = "#87e08b";
  ctx.fill();
  // One inner container (the content panel) inside the frame: token, price and
  // chart live there. The band under it is the frame's own fill — taller than
  // the side insets, so the lockup and the address breathe inside the frame.
  ctx.beginPath();
  ctx.roundRect(36, 36, CARD_W - 72, 1186, 36);
  ctx.fillStyle = "#151515";
  ctx.fill();

  // Token identity: logo (or monogram), name, symbol, range.
  ctx.save();
  ctx.beginPath();
  ctx.arc(PAD + 48, 160, 48, 0, Math.PI * 2);
  ctx.clip();
  if (coinImg) {
    ctx.drawImage(coinImg, PAD, 112, 96, 96);
  } else {
    ctx.fillStyle = "#3a3a3a";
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
  // Today's date sits right at the top of the header, flush with the logo top.
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(d.dateLabel, RIGHT, 112);
  ctx.textBaseline = "alphabetic";

  // Headline is the holding's PnL percentage, in the PnL's own colour. It sits
  // centred between the header and the Entry/Current row, so the gap above and
  // below it are the same measured box, not font guesses.
  const HEADER_BOTTOM = 218;
  const LABEL_BASELINE = 492;
  const MAX_W = RIGHT - PAD;
  ctx.textAlign = "left";
  ctx.fillStyle = accent;
  ctx.font = "700 132px Manrope, sans-serif";
  const head = ctx.measureText(d.pctText);
  ctx.font = "600 26px Manrope, sans-serif";
  const lowerTop = LABEL_BASELINE - ctx.measureText("Entry").actualBoundingBoxAscent;
  const gap = Math.max(0, (lowerTop - HEADER_BOTTOM - (head.actualBoundingBoxAscent + head.actualBoundingBoxDescent)) / 2);
  ctx.font = "700 132px Manrope, sans-serif";
  ctx.fillText(d.pctText, PAD, HEADER_BOTTOM + gap + head.actualBoundingBoxAscent);

  // Entry and Current per-token prices, two columns under the PnL.
  const HALF = MAX_W / 2;
  for (const [label, text, x] of [
    ["Entry", d.entryText, PAD],
    ["Current", d.currentText, PAD + HALF],
  ] as const) {
    ctx.fillStyle = "#a0a0a0";
    ctx.font = "600 26px Manrope, sans-serif";
    ctx.fillText(label, x, LABEL_BASELINE);
    ctx.fillStyle = "#ededed";
    let s = 44;
    do {
      ctx.font = `600 ${s}px Manrope, sans-serif`;
      s -= 4;
    } while (s > 22 && ctx.measureText(text).width > HALF - 24);
    ctx.fillText(text, x, 544);
  }

  // Chart: same series the screen shows, normalized into the plot box.
  const PTS = d.points;
  const TOP = 560;
  const BOTTOM = 1170;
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

    ctx.beginPath();
    PTS.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p.value)) : ctx.lineTo(x(i), y(p.value))));
    ctx.strokeStyle = accent;
    ctx.lineWidth = 6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x(PTS.length - 1), y(PTS[PTS.length - 1].value), 11, 0, Math.PI * 2);
    ctx.fillStyle = accent;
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
        ctx.strokeStyle = "#151515";
        ctx.lineWidth = 4;
        ctx.stroke();
      }
    }
  }

  // Footer on the frame's green fill: lockup left, address right, both in the
  // app's ink and inset with the same content padding as everything in the
  // panel above (PAD..RIGHT), so all content shares one column. The lockup SVG
  // is a white wordmark, so it is flattened to a silhouette (brightness 0) to
  // sit on the light frame.
  const FOOT_Y = 1278;
  const LOGO_H = 58;
  const EDGE_L = PAD;
  const EDGE_R = RIGHT;
  ctx.fillStyle = "#151515";
  if (brand && brand.height > 0) {
    ctx.save();
    ctx.filter = "brightness(0)";
    ctx.drawImage(brand, EDGE_L, FOOT_Y - LOGO_H / 2, (brand.width / brand.height) * LOGO_H, LOGO_H);
    ctx.restore();
  } else {
    ctx.font = "600 34px Manrope, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("PeridotID", EDGE_L, FOOT_Y);
  }
  ctx.font = "600 28px Manrope, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText("https://peridot.id", EDGE_R, FOOT_Y);

  canvas.width = CARD_W;
  canvas.height = CARD_H;
  canvas.getContext("2d")?.drawImage(out, 0, 0);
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;
  // The sheet's dialog mounts its body a render after `visible` flips on, so an
  // effect keyed on `visible` ran while the canvas did not exist yet (the card
  // stayed blank until some unrelated rerender). A callback ref draws the
  // moment the node attaches — once per open, never on a passing rerender.
  const attachCanvas = useCallback((node: HTMLCanvasElement | null) => {
    canvasRef.current = node;
    if (node !== null) void drawShareCard(node, dataRef.current);
  }, []);
  // Repaint while the sheet is open when the card's inputs change (price tick,
  // switch coin, hot reload). The off-screen paint keeps the old card visible.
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
        ref={attachCanvas}
        aria-label={`${data.name} share card`}
        className="mx-auto h-auto w-full max-w-[320px] rounded-lg"
      />
      <UIButton title="Download PNG" variant="primary" onPress={download} />
    </BottomSheet>
  );
}
