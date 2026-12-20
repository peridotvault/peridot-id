import { useEffect, useRef, useState } from "react";
import { coinSlug, contractOf, historyAsset, shortMint, SOL_COIN_KEY, type Coin } from "../../feat/chain/utils/coins";
import { BuyDrawer } from "../../feat/chain/components/BuyDrawer";
import { SOL_MINT, SUPPORTED_EVM_SWAP_REFERENCES } from "../../shared/data/swap";
import { CoinIcon, HoldingRow } from "../../feat/chain/components/CoinHoldings";
import { useCopyAddress } from "../../feat/chain/hooks/useCopyAddress";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Section, SectionHead, SectionTitle } from "../../shared/components/ui/Section";
import { DetailRow } from "../../shared/components/ui/DetailRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Sparkline } from "../../shared/components/ui/Sparkline";
import { ActionTile } from "../../shared/components/ui/ActionTile";
import { UIButton } from "../../shared/components/ui/UIButton";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { usePeridot } from "../../shared/app/AppContext";
import { useNetworkMode } from "../../shared/hooks/useNetworkMode";
import { apiBaseUrl } from "../../shared/app/config";
import { getCachedChains, refreshRegistryChains } from "../../shared/data/selectedChains";
import { useCoinHistory } from "../../feat/chain/hooks/useCoinHistory";
import { HistoryDetail, HistoryRow } from "../../feat/chain/components/CoinHistoryRows";
import type { HistoryLine } from "../../feat/chain/utils/coinHistory";
import type { LinkedWallet } from "@peridotvault/pid-types";
import { cachedRead, peekCached } from "../../shared/data/apiCache";
import { SendDrawer } from "../../feat/chain/components/SendDrawer";
import { ListRow } from "../../shared/components/ui/ListRow";
import { StackedLogo } from "../../feat/chain/components/CoinHoldings";
import { buildSendProviders, sendCandidatesFor, type SendProvider, type SendToken } from "../../feat/chain/utils/sendProviders";
import { ArrowDownLeft, ArrowUpRight, Check, ChevronDown, ChevronRight, Copy, Link2 } from "../../shared/components/icons";
import { coinPath } from "../../shared/app/routes";
import { toast } from "../../shared/components/ui/Toast";
import { play } from "../../shared/sfx/player";
import { Popover } from "@peridotvault/pid-ui";
import { exploreDetail, exploreNetworkLabel, NETWORK_PRIORITY } from "../../shared/data/explore";
import type { Chain, ExploreDetail } from "@peridotvault/pid-types";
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
  getTokenMarket,
  peekHistory,
  priceInCurrency,
  RANGE_TEXT,
  type HistoryPoint,
  type HistoryRange,
  type TokenMarket,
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
  heldCoins = [],
}: {
  coin: Coin;
  onDone: () => void;
  goSend: () => void;
  goReceive: () => void;
  /** Opens the full History screen (this block previews the five newest). */
  goHistory: () => void;
  heldCoins?: Coin[];
}) {
  const { mode } = useNetworkMode();
  const [currency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(null);
  // Explore-only tokens carry no onchain key: their metadata (all-chain
  // contracts, instrument type) comes from the CoinGecko detail endpoint.
  const exploreId = coin.key.startsWith("explore:") ? coin.key.slice("explore:".length) : null;
  const [marketDetail, setMarketDetail] = useState<ExploreDetail | null>(null);
  const [marketDetailError, setMarketDetailError] = useState(false);
  const [chainLogos, setChainLogos] = useState<Record<string, string>>({});
  useEffect(() => {
    if (exploreId === null) { setMarketDetail(null); setMarketDetailError(false); return; }
    let alive = true;
    setMarketDetailError(false);
    exploreDetail(exploreId)
      .then((detail) => { if (alive) setMarketDetail(detail); })
      .catch(() => { if (alive) setMarketDetailError(true); });
    return () => { alive = false; };
  }, [exploreId, mode]);
  useEffect(() => {
    if (exploreId === null) return;
    let alive = true;
    const collect = (rows: Chain[]) => {
      const logos: Record<string, string> = {};
      for (const [network, target] of Object.entries(NETWORK_CHAIN_REF)) {
        const matches = rows.filter((row) => row.namespace === target.namespace && (!target.reference || row.reference === target.reference));
        const row = matches.find((r) => !r.isTestnet && r.logoUrl) ?? matches.find((r) => r.logoUrl);
        if (row?.logoUrl) logos[network] = row.logoUrl;
      }
      return logos;
    };
    const cached = getCachedChains();
    if (cached) setChainLogos(collect(cached));
    refreshRegistryChains(apiBaseUrl()).then((rows) => { if (alive) setChainLogos(collect(rows)); }).catch(() => {});
    return () => { alive = false; };
  }, [exploreId, mode]);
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

  // Self-heal a coin opened before the market read finished (cold reload /
  // shared link): fetch its market metadata here instead of trusting only the
  // payload that was passed in.
  const marketMints = (() => {
    const raw = [
      ...coin.holdings.map((h) => h.mint),
      coin.key.startsWith("solana:") ? coin.key.slice(7) : "",
    ];
    const out = new Set<string>();
    for (const m of raw) {
      const mint = m === SOL_COIN_KEY || m === "solana:SOL" ? SOL_MINT : m;
      if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) out.add(mint);
    }
    return [...out];
  })();
  const [meta, setMeta] = useState<TokenMarket | null>(null);
  useEffect(() => {
    if (coin.key.startsWith("explore:")) return;
    if (coin.market && coin.image && coin.priceUsd !== undefined) return;
    if (marketMints.length === 0) return;
    let alive = true;
    getTokenMarket(marketMints)
      .then((map) => {
        if (!alive) return;
        const quote = map.get(marketMints[0]) ?? [...map.values()][0];
        if (quote) setMeta(quote);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coin.key, coin.market, coin.image, coin.priceUsd, marketMints.join(",")]);
  const marketQuote = coin.market ?? meta ?? undefined;
  const displayImage = coin.image ?? meta?.image;
  const displayName = coin.name && coin.name !== coin.symbol ? coin.name : (meta?.name ?? coin.name);
  const priceUsd = coin.priceUsd ?? marketQuote?.priceUsd;

  const price = priceUsd === undefined ? null : priceInCurrency(priceUsd, currency, rates);
  const value = price === null ? null : price * (Number(coin.raw) / 10 ** coin.decimals);
  const hasBalance = coin.holdings.length > 0 && Number(coin.raw) > 0;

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
  const { lines: historyLines, busy: historyBusy, error: historyError } = useCoinHistory(peridot, coin);
  const [detail, setDetail] = useState<HistoryLine | null>(null);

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

  // Share copies this token's detail URL on PeridotID.
  const copyTokenLink = async () => {
    const url = `${window.location.origin}${coinPath(coinSlug(coin.key))}`;
    try {
      await navigator.clipboard.writeText(url);
      play("copied");
      toast.success("Link copied", { duration: 2000 });
    } catch {
      /* clipboard unavailable */
    }
  };

  // Reference rows: what the wallet can state about the token itself, the
  // market behind its price, and the trust facts. Native coins have no contract
  // and no pool data, so those rows drop instead of showing zeros.
  // Contract from the CoinGecko market record (same feed that prices the row);
  // the coin key is the fallback. Natives have none, so the row hides.
  const contract = marketQuote?.address ?? contractOf(coin.key);
  const contracts = [...(marketDetail?.contracts ?? [])].sort((a, b) => {
    const rank = (network: string) => {
      const i = NETWORK_PRIORITY.indexOf(network);
      return i === -1 ? NETWORK_PRIORITY.length : i;
    };
    return rank(a.network) - rank(b.network) || exploreNetworkLabel(a.network).localeCompare(exploreNetworkLabel(b.network));
  });

  const [buyOpen, setBuyOpen] = useState(false);
  const detailLoading = exploreId !== null && marketDetail === null && !marketDetailError;
  const solanaMint = contracts.find((c) => c.network === "solana")?.address
    ?? contractOf(coin.key)
    ?? (coin.key === SOL_COIN_KEY ? SOL_MINT : null);
  const cachedChainRows = getCachedChains() ?? [];
  const evmChainName = (network: string, reference: string) =>
    cachedChainRows.find((row) => row.namespace === "eip155" && row.reference === reference && !row.isTestnet)?.name
    ?? exploreNetworkLabel(network);
  const evmContracts = contracts.flatMap((c) => {
    const ref = NETWORK_CHAIN_REF[c.network];
    if (!ref || ref.namespace !== "eip155" || !ref.reference || !SUPPORTED_EVM_SWAP_REFERENCES.has(ref.reference)) return [];
    if (!/^0x[0-9a-fA-F]{40}$/.test(c.address)) return [];
    return [{
      chainReference: ref.reference,
      chainName: evmChainName(c.network, ref.reference),
      tokenAddress: c.address.toLowerCase(),
      decimals: c.decimals ?? (marketDetail?.decimals && marketDetail.decimals > 0 ? marketDetail.decimals : 18),
    }];
  });
  const evmTargets = evmContracts.length > 0
    ? evmContracts
    : coin.holdings.flatMap((holding) => {
        const match = /^eip155:(\d+)(?::(0x[0-9a-fA-F]{40}))?$/.exec(holding.mint);
        if (!match) return [];
        const reference = match[1];
        const tokenAddress = match[2]?.toLowerCase();
        if (!tokenAddress || !SUPPORTED_EVM_SWAP_REFERENCES.has(reference)) return [];
        return [{
          chainReference: reference,
          chainName: evmChainName("", reference),
          tokenAddress,
          decimals: holding.decimals,
        }];
      });
  const { copy, isCopied } = useCopyAddress();
  const m = marketQuote;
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
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 pb-0">
          <PushHeader
            onBack={onDone}
            title={
              <span className="flex items-center gap-3">
                <CoinIcon symbol={coin.symbol} image={displayImage} />
                {displayName}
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
          <div className={`grid gap-2 ${hasBalance ? "grid-cols-3" : "grid-cols-2"}`}>
            {hasBalance && <ActionTile icon={ArrowUpRight} label="Send" onPress={openSend} />}
            <ActionTile icon={ArrowDownLeft} label="Receive" onPress={goReceive} />
            <ActionTile icon={Link2} label="Copy link" onPress={() => void copyTokenLink()} />
          </div>
        </SectionHead>
      </Section>

      {hasBalance && <Section>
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
              <CoinIcon symbol={coin.symbol} image={displayImage} />
              <span className="min-w-0 truncate py-3 font-sans text-base font-semibold text-foreground">{displayName}</span>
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
      </Section>}

      {(hasBalance || filled.length > 0 || contracts.length > 0) && <Section>
        <SectionTitle>Token details</SectionTitle>
        <div className="flex flex-col pb-2">
          {/* Native coins have no contract, so the row is absent — never a
              "No contract" placeholder. */}
          {!hasBalance && contracts.length > 0 && (
            <DetailRow label="Contracts" value={<ContractCell contracts={contracts} chainLogos={chainLogos} />} />
          )}
          {hasBalance && contract !== null && (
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
          {hasBalance && <DetailRow label="Token standard" value={contract === null ? "Native coin" : coin.key.startsWith("solana:") ? "SPL token" : "ERC-20"} />}
          {hasBalance && <DetailRow label="Token decimals" value={coin.decimals} />}
          {/* Market rows ride along: they describe the same token, and a second
              section only repeated the heading. */}
          {filled.map(([label, rowValue]) => (
            <DetailRow key={label} label={label} value={rowValue} />
          ))}
        </div>
      </Section>}

      {(historyBusy || historyError !== null || historyLines.length > 0) && (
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
          ) : historyLines.length > 0 ? (
            <div className="flex flex-col pb-2">
              {historyLines.slice(0, 5).map((line) => (
                <HistoryRow key={line.id} line={line} onOpen={setDetail} />
              ))}
            </div>
          ) : null}
        </Section>
      )}

      <div className="sticky bottom-0 z-20 mt-auto border-t border-line bg-background px-6 py-4">
        <UIButton
          title={detailLoading ? "Loading…" : `Buy ${coin.symbol.toUpperCase()}`}
          variant="primary"
          className="w-full"
          disabled={detailLoading}
          onPress={() => setBuyOpen(true)}
        />
      </div>

      <BuyDrawer
        visible={buyOpen}
        onClose={() => setBuyOpen(false)}
        heldCoins={heldCoins}
        outputMint={solanaMint ?? ""}
        evmTargets={evmTargets}
        outputSymbol={coin.symbol.toUpperCase()}
        outputName={displayName}
        outputDecimals={marketDetail?.decimals && marketDetail.decimals > 0 ? marketDetail.decimals : (solanaMint ? 9 : 18)}
        outputImage={displayImage}
        outputPriceUsd={priceUsd ?? null}
      />

      <HistoryDetail line={detail} coin={coin} onClose={() => setDetail(null)} />

      <BottomSheet visible={pickOpen} title={`Send ${displayName}`} onClose={() => setPickOpen(false)}>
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


/** CoinGecko platform id → registry chain row for its logo. */
const NETWORK_CHAIN_REF: Record<string, { namespace: string; reference?: string }> = {
  solana: { namespace: "solana" },
  ethereum: { namespace: "eip155", reference: "1" },
  "binance-smart-chain": { namespace: "eip155", reference: "56" },
  base: { namespace: "eip155", reference: "8453" },
  "arbitrum-one": { namespace: "eip155", reference: "42161" },
  "optimistic-ethereum": { namespace: "eip155", reference: "10" },
  "polygon-pos": { namespace: "eip155", reference: "137" },
  avalanche: { namespace: "eip155", reference: "43114" },
  monad: { namespace: "eip155", reference: "143" },
  ink: { namespace: "eip155", reference: "57073" },
  mantle: { namespace: "eip155", reference: "5000" },
  cronos: { namespace: "eip155", reference: "25" },
  plasma: { namespace: "eip155", reference: "9745" },
};

const shortAddress = (address: string) => address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;

function ChainBadge({ network, logos }: { network: string; logos: Record<string, string> }) {
  const [failed, setFailed] = useState(false);
  const label = exploreNetworkLabel(network);
  const src = logos[network];
  if (src && !failed) {
    return <img src={src} alt="" onError={() => setFailed(true)} className="h-5 w-5 shrink-0 rounded-full object-cover" />;
  }
  return (
    <span aria-hidden="true" className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-elevated font-sans text-xs text-muted-foreground">
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** Contract row for an Explore-only token: primary chain inline, all chains in a popover. */
function ContractCell({ contracts, chainLogos }: { contracts: NonNullable<ExploreDetail["contracts"]>; chainLogos: Record<string, string> }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const { copy, isCopied } = useCopyAddress();
  const primary = contracts[0];
  if (!primary) return null;
  return <>
    <span ref={anchor} className="inline-flex">
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityLabel="Show contract addresses for all chains"
        accessibilityState={{ expanded: open }}
        className="rounded-md"
      >
        <span className="flex items-center gap-1 text-sm text-foreground">
          <span>{exploreNetworkLabel(primary.network)}</span>
          <span className="font-sans text-xs text-muted-foreground">{shortAddress(primary.address)}</span>
          {contracts.length > 1 && <span className="font-sans text-xs text-muted-foreground">+{contracts.length - 1}</span>}
          <ChevronDown size={14} className="text-muted-foreground" aria-hidden />
        </span>
      </Pressable>
    </span>
    <Popover
      open={open}
      onClose={() => { setOpen(false); anchor.current?.querySelector("button")?.focus(); }}
      anchor={anchor}
      label="Contract addresses"
      role="region"
      className="max-w-[min(24rem,calc(100vw-1rem))] gap-1 p-2 text-xs leading-5"
    >
      <span className="px-2 pt-2 font-sans text-sm font-semibold text-foreground">Contract addresses</span>
      <div className="flex flex-col">
        {contracts.map((item) => {
          const key = `${item.network}:${item.address}`;
          const copied = isCopied(key);
          return (
            <Pressable
              key={key}
              onPress={() => void copy(key, item.address)}
              accessibilityLabel={`Copy ${exploreNetworkLabel(item.network)} contract address`}
              className="w-full text-left"
            >
              <div className="flex w-full items-center gap-2 rounded-md px-2 py-2 hover:bg-hover">
                <ChainBadge network={item.network} logos={chainLogos} />
                <span className="shrink-0 font-sans text-xs text-foreground">{exploreNetworkLabel(item.network)}</span>
                <span className="min-w-0 flex-1 select-text truncate text-right font-sans text-xs text-muted-foreground">{shortAddress(item.address)}</span>
                {copied
                  ? <Check size={14} className="shrink-0 text-success" aria-hidden />
                  : <Copy size={14} className="shrink-0 text-muted-foreground" aria-hidden />}
              </div>
            </Pressable>
          );
        })}
      </div>
    </Popover>
  </>;
}
