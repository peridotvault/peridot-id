import { useEffect, useState } from "react";
import { contractOf, historyId, shortMint, type Coin } from "../../feat/chain/utils/coins";
import { CoinIcon, HoldingRow } from "../../feat/chain/components/CoinHoldings";
import { useCopyAddress } from "../../feat/chain/hooks/useCopyAddress";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { DetailRow } from "../../shared/components/ui/DetailRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Sparkline } from "../../shared/components/ui/Sparkline";
import { Check, Copy } from "../../shared/components/icons";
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
  priceInCurrency,
  RANGE_TEXT,
  type HistoryPoint,
  type HistoryRange,
} from "../../shared/data/market";

/**
 * Coin detail: the market (price, move over the selected range, chart with its
 * range tabs — same block as Home's total), then "Your Balance" (one row per
 * wallet + chain since a coin can live in more than one place), then the
 * reference detail blocks (token, market). SPL mints have no CoinGecko
 * history, so the chart is empty and the move is unknown; the price still
 * renders. Rows the coin has no data for drop instead of showing zeros.
 */
export function CoinDetail({ coin, onDone }: { coin: Coin; onDone: () => void }) {
  const [currency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(null);
  // Non-fatal: without rates the page shows token amounts and em-dashes.
  useEffect(() => {
    getRates().then(setRates).catch(() => setRates(null));
  }, []);

  const [range, setRange] = useState<HistoryRange>("1D");
  const id = historyId(coin.key);
  const [series, setSeries] = useState<HistoryPoint[] | null>(null);
  useEffect(() => {
    if (id === null) return;
    let alive = true;
    setSeries(null);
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

  // Reference rows: what the wallet can state about the token itself, the
  // market behind its price, and the trust facts. Native coins have no contract
  // and no pool data, so those rows drop instead of showing zeros.
  const contract = contractOf(coin.key);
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
        <SectionHead>
          <PushHeader
            onBack={onDone}
            title={
              <span className="flex items-center gap-3">
                <CoinIcon symbol={coin.symbol} image={coin.image} />
                {coin.name}
              </span>
            }
            subtitle={`${coin.amount} ${coin.symbol}`}
          />
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <span className="font-mono text-3xl text-foreground">
              {price === null ? "—" : formatAmount(price, currency)}
            </span>
            <span className="flex flex-wrap items-baseline gap-2">
              <span className={`font-mono text-sm ${tone}`}>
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
          />
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-3">
          <SectionTitle>Your Balance</SectionTitle>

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
                <span className="font-mono text-base font-medium text-foreground">
                  {value === null ? "—" : formatAmount(value, currency)}
                </span>
                <span className="font-mono text-xs text-muted-foreground">{coin.amount}</span>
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
        <SectionHead className="pb-1">
          <SectionTitle>Token details</SectionTitle>
        </SectionHead>
        <div className="flex flex-col pb-2">
          <DetailRow
            label="Contract address"
            value={
              contract === null ? (
                "No contract"
              ) : (
                <Pressable onPress={() => copy("contract", contract)} accessibilityLabel="Copy contract address">
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono">{shortMint(contract)}</span>
                    {isCopied("contract") ? (
                      <Check size={14} className="text-success" />
                    ) : (
                      <Copy size={14} className="text-muted-foreground" />
                    )}
                  </span>
                </Pressable>
              )
            }
          />
          <DetailRow label="Token decimals" value={coin.decimals} />
          <DetailRow label="Token standard" value={contract === null ? "Native coin" : "SPL token"} />
        </div>
      </Section>

      {filled.length > 0 && (
        <Section>
          <SectionHead className="pb-1">
            <SectionTitle>Market details</SectionTitle>
          </SectionHead>
          <div className="flex flex-col pb-2">
            {filled.map(([label, rowValue]) => (
              <DetailRow key={label} label={label} value={rowValue} />
            ))}
          </div>
        </Section>
      )}

    </div>
  );
}
