import { useEffect, useMemo, useRef, useState } from "react";
import type { ExploreAsset, LinkedWallet, RegistryToken } from "@peridotvault/pid-types";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { Card } from "../../shared/components/ui/Card";
import { NumberField } from "../../shared/components/ui/NumberField";
import { TextField } from "../../shared/components/ui/TextField";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { ListRow } from "../../shared/components/ui/ListRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { UIButton } from "../../shared/components/ui/UIButton";
import { CoinIcon, type CoinBadge } from "../../feat/chain/components/CoinHoldings";
import { EvmSwap } from "../../feat/chain/components/EvmSwap";
import { ProviderTabs } from "../../feat/chain/components/ProviderTabs";
import { ArrowDownUp, ChevronDown, LoaderCircle } from "../../shared/components/icons";
import { toast } from "../../shared/components/ui/Toast";
import { cn } from "../../shared/styles/cn";
import { usePeridot } from "../../shared/app/AppContext";
import { cachedRead, peekCached } from "../../shared/data/apiCache";
import { requestSwapQuote, SOL_MINT, USDC_MINT, type SwapQuote } from "../../shared/data/swap";
import { getCachedChains } from "../../shared/data/selectedChains";
import { getNetworkMode } from "../../shared/data/networkMode";
import { exploreDetail, explorePage, swapMarketTokens, type MarketSwapToken } from "../../shared/data/explore";
import { fromUnits } from "../../feat/chain/utils/units";
import { spendableBaseUnits, baseUnitsToHuman, SOL_SWAP_FEE_RESERVE_LAMPORTS } from "../../shared/data/balanceReserve";
import {
  displayUnits,
  sellableSwapTokens,
  sortSwapOptions,
  swapCatalog,
  swapTokensFor,
  type SwapToken,
} from "../../feat/chain/utils/swapTokens";
import { buildSendProviders, type SendProvider } from "../../feat/chain/utils/sendProviders";
import { swapWithPhantom, waitForSignature } from "../../feat/chain/utils/externalSend";
import { notifyWalletMutated } from "../../shared/data/walletRefresh";
import { shortMint, type InsightSnapshot } from "../../feat/chain/utils/coins";

const NO_SOLANA_ACCOUNT = "You don't have a Solana account to swap from.";
const PERCENT_STEPS = [25, 50, 75] as const;
const quoteCache = new Map<string, { at: number; quote: SwapQuote }>();
const SOLANA_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function solanaRpcUrl(): string[] | null {
  const testnet = getNetworkMode() === "testnet";
  const chain = (getCachedChains() ?? []).find((c) => c.namespace === "solana" && c.isTestnet === testnet);
  return chain?.rpcUrls?.length ? chain.rpcUrls : null;
}

function hasPositiveBalance(token: SwapToken): boolean {
  try {
    return BigInt(token.raw) > 0n;
  } catch {
    return false;
  }
}

function TokenButton({
  token,
  label,
  onPress,
  muted,
  badge,
}: {
  token: SwapToken | null;
  label: string;
  onPress: () => void;
  muted?: boolean;
  badge?: CoinBadge;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={token ? `${label}, ${token.symbol}` : label}
      accessibilityState={{ disabled: muted }}
      className="shrink-0 rounded-xl"
    >
      <div
        className={cn(
          "flex h-11 items-center gap-2 rounded-xl border px-3",
          muted
            ? "border-line bg-card text-muted-foreground"
            : token
              ? "border-border bg-elevated hover:bg-hover"
              : "border-transparent bg-accent text-accent-foreground hover:bg-accent/90",
        )}
      >
        {token && (
          <CoinIcon symbol={token.symbol} image={token.image} className={cn("h-7 w-7", muted && "opacity-60")} badge={badge} />
        )}
        <span className="font-sans text-base font-semibold">{token?.symbol ?? "Select token"}</span>
        <ChevronDown
          size={18}
          aria-hidden="true"
          className={muted || token ? "text-muted-foreground" : "text-accent-foreground"}
        />
      </div>
    </Pressable>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="font-sans text-sm text-muted-foreground">{label}</span>
      <span className="text-right font-sans text-sm tabular-nums text-foreground">{value}</span>
    </div>
  );
}

export function Swap({
  onDone,
  snapshot,
  initialSellMint,
  initialBuyMint,
  initialAmount,
}: {
  onDone: () => void;
  /** Home's loaded portfolio — the same rows the wallet paints. */
  snapshot: InsightSnapshot | null;
  /** Optional preselected pair (rebalance rows): exact SPL mints. */
  initialSellMint?: string | null;
  initialBuyMint?: string | null;
  /** Optional grouped sell amount (human units), e.g. from a rebalance move. */
  initialAmount?: string | null;
}) {
  const { peridot } = usePeridot();
  const coins = useMemo(() => snapshot?.coins ?? [], [snapshot]);
  const loading = snapshot === null || (!snapshot.complete && !snapshot.settled);
  const solanaChainRow = (getCachedChains() ?? []).find(
    (c) => c.namespace === "solana" && c.isTestnet === (getNetworkMode() === "testnet"),
  );
  const solanaBadge: CoinBadge = {
    label: solanaChainRow?.name ?? "Solana",
    image: solanaChainRow?.logoUrl ?? undefined,
  };

  const [wallets, setWallets] = useState<LinkedWallet[]>(
    () => peekCached<LinkedWallet[]>("auth.wallets") ?? [],
  );
  const [registry, setRegistry] = useState<RegistryToken[]>([]);
  const [extraTokens, setExtraTokens] = useState<SwapToken[]>([]);
  const [marketTokens, setMarketTokens] = useState<MarketSwapToken[]>([]);

  useEffect(() => {
    let alive = true;
    cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () =>
      peridot.auth.wallets(),
    )
      .then((res) => {
        if (alive) setWallets(Array.isArray(res) ? (res as LinkedWallet[]) : []);
      })
      .catch(() => {});
    peridot.wallet
      .tokensRegistry()
      .then((rows) => {
        if (alive) setRegistry(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {});
    swapMarketTokens()
      .then((res) => {
        if (alive) setMarketTokens(Array.isArray(res.items) ? res.items : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [peridot]);

  // Swap runs from one provider: smart account or a linked external wallet
  // (Phantom Solana / MetaMask or Phantom EVM). EVM providers need a positive
  // EVM leg; Solana providers need a positive Solana leg.
  const providerChoices = useMemo(() => {
    const hasPositive = (raw: string) => {
      try { return BigInt(raw) > 0n; } catch { return false; }
    };
    return buildSendProviders(coins, wallets)
      .filter((p) => p.kind === "peridot" || p.kind === "solana" || p.kind === "evm")
      .map((p) => ({
        provider: p,
        sellable: p.kind === "evm"
          ? coins.some((coin) => coin.holdings.some((h) => p.match(h) && h.mint.startsWith("eip155:") && hasPositive(h.raw)))
          : sellableSwapTokens(swapTokensFor(coins, p.match)).length > 0,
      }))
      .filter((choice) => choice.sellable);
  }, [coins, wallets]);

  const [providerKey, setProviderKey] = useState("");
  const active = providerChoices.find((c) => c.provider.key === providerKey) ?? providerChoices[0] ?? null;
  const provider: SendProvider | null = active?.provider ?? null;
  const sellable = active?.sellable ?? [];

  // Full token universe: curated Solana registry + SOL/USDC/USDT + portfolio
  // legs. Balances come from the selected provider's holdings.
  const catalog = useMemo(() => {
    const base = swapCatalog(coins, registry);
    const seen = new Set(base.map((t) => t.mint));
    return [...base, ...extraTokens.filter((t) => !seen.has(t.mint))];
  }, [coins, registry, extraTokens]);
  const held = useMemo(() => {
    if (!provider) return new Map<string, SwapToken>();
    return new Map(swapTokensFor(coins, provider.match).map((t) => [t.mint, t]));
  }, [coins, provider]);
  const catalogWithHeld = useMemo(() => {
    const marketImages = new Map(marketTokens.map((m) => [m.mint, m.image ?? undefined]));
    return catalog.map((t) => {
      const h = held.get(t.mint) ?? t;
      const image = h.image ?? marketImages.get(h.mint);
      return image ? { ...h, image } : h;
    });
  }, [catalog, held, marketTokens]);
  const sellOptions = useMemo(() => sortSwapOptions(catalogWithHeld), [catalogWithHeld]);

  const [sellMint, setSellMint] = useState("");
  const [buyMint, setBuyMint] = useState("");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<"sell" | "buy" | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [marketResults, setMarketResults] = useState<ExploreAsset[]>([]);
  const [searchingMarket, setSearchingMarket] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const gen = useRef(0);

  const sell =
    sellOptions.find((t) => t.mint === sellMint && hasPositiveBalance(t)) ??
    catalogWithHeld.find((t) => t.mint === sellMint) ??
    sellOptions.find((t) => t.mint === SOL_MINT) ??
    sellOptions[0] ??
    null;
  const buyOptions = useMemo(
    () => sortSwapOptions(catalogWithHeld.filter((t) => t.mint !== sell?.mint)),
    [catalogWithHeld, sell?.mint],
  );
  const buy =
    buyOptions.find((t) => t.mint === buyMint) ??
    buyOptions.find((t) => t.mint === USDC_MINT) ??
    buyOptions.find((t) => t.mint === SOL_MINT) ??
    buyOptions[0] ??
    null;
  const canSwap = !loading && !!active;
  const canFlip = canSwap && !!buy && hasPositiveBalance(
    catalogWithHeld.find((t) => t.mint === buy.mint) ?? { raw: "0" } as SwapToken,
  );
  const owner = provider?.kind === "solana" ? (provider.address ?? null) : null;

  // Rebalance deep-link: preselect the pair once the catalogs know both
  // tokens. If a target is not tradeable in this flow yet, keep the defaults.
  const appliedInitial = useRef(false);
  useEffect(() => {
    if (appliedInitial.current) return;
    if (!initialSellMint && !initialBuyMint) {
      appliedInitial.current = true;
      return;
    }
    const sellToken = initialSellMint
      ? sellOptions.find((t) => t.mint === initialSellMint && hasPositiveBalance(t))
      : null;
    const buyToken = initialBuyMint
      ? buyOptions.find((t) => t.mint === initialBuyMint)
      : null;
    if (sellToken) setSellMint(sellToken.mint);
    if (buyToken) setBuyMint(buyToken.mint);
    if (initialAmount && sellToken) setAmount(initialAmount);
    if ((initialSellMint && !sellToken) || (initialBuyMint && !buyToken)) return;
    appliedInitial.current = true;
  }, [initialSellMint, initialBuyMint, initialAmount, sellOptions, buyOptions]);

  const pickerOptions = picker === "sell" ? sellOptions : buyOptions;
  // One merged list: held/registry tokens first, then CoinGecko's top Solana
  // tokens, then live market search hits — deduped by mint and ticker.
  const pickerRows = useMemo(() => {
    type Row = {
      key: string;
      id: string;
      symbol: string;
      name: string;
      image?: string;
      balance?: string;
      token?: SwapToken;
      market?: { id: string; mint?: string; symbol: string; name: string; image?: string | null };
    };
    const q = query.trim().toLowerCase();
    const matches = (symbol: string, name: string, mint?: string) =>
      !q ||
      symbol.toLowerCase().includes(q) ||
      name.toLowerCase().includes(q) ||
      (mint?.toLowerCase().includes(q) ?? false);
    const seenMints = new Set(pickerOptions.map((t) => t.mint));
    const seenMarketIds = new Set(marketTokens.map((m) => m.id));
    const rows: Row[] = [];
    for (const t of pickerOptions) {
      if (!matches(t.symbol, t.name, t.mint)) continue;
      rows.push({
        key: `t:${t.mint}`,
        id: t.mint,
        symbol: t.symbol,
        name: t.name,
        image: t.image,
        balance: t.balance,
        token: t,
      });
    }
    let added = 0;
    for (const m of marketTokens) {
      if (seenMints.has(m.mint)) continue;
      if (!matches(m.symbol, m.name, m.mint)) continue;
      rows.push({
        key: `m:${m.mint}`,
        id: m.id,
        symbol: m.symbol.toUpperCase(),
        name: m.name,
        image: m.image ?? undefined,
        market: m,
      });
      seenMints.add(m.mint);
      added++;
      if (added >= (q ? 30 : 60)) break;
    }
    for (const a of marketResults) {
      if (!q || seenMarketIds.has(a.id)) continue;
      rows.push({
        key: `s:${a.id}`,
        id: a.id,
        symbol: a.symbol.toUpperCase(),
        name: a.name,
        image: a.image ?? undefined,
        market: a,
      });
      seenMarketIds.add(a.id);
    }
    return rows;
  }, [pickerOptions, marketTokens, marketResults, query]);

  useEffect(() => {
    if (!pickerOpen) {
      setMarketResults([]);
      setSearchingMarket(false);
      return;
    }
    const q = query.trim();
    if (q.length < 2) {
      setMarketResults([]);
      setSearchingMarket(false);
      return;
    }
    let alive = true;
    setSearchingMarket(true);
    const timer = setTimeout(() => {
      explorePage("all", 1, "market_cap_desc", q)
        .then((page) => {
          if (alive) {
            setMarketResults(page.items.slice(0, 12));
            setSearchingMarket(false);
          }
        })
        .catch(() => {
          if (alive) {
            setMarketResults([]);
            setSearchingMarket(false);
          }
        });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [pickerOpen, query]);

  useEffect(() => {
    const current = ++gen.current;
    setQuote(null);
    setError(null);
    if (!canSwap || !sell || !buy || !amount) {
      setQuoting(false);
      return;
    }
    let base: bigint;
    try {
      const units = fromUnits(amount, sell.decimals);
      base = BigInt(units);
      if (base <= 0n) {
        setQuoting(false);
        return;
      }
      const available = hasPositiveBalance(sell)
        ? spendableBaseUnits(sell.raw, {
            isSol: sell.mint === SOL_MINT,
            reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS,
          })
        : 0n;
      if (base > available) {
        setError(BigInt(sell.raw) >= base ? "Leave a little SOL for swap fees" : "Insufficient balance");
        setQuoting(false);
        return;
      }
    } catch {
      setQuoting(false);
      return;
    }
    const cacheKey = `${getNetworkMode()}:${owner ?? ""}:${sell.mint}:${buy.mint}:${base.toString()}`;
    const hit = quoteCache.get(cacheKey);
    if (hit && Date.now() - hit.at < 15_000) {
      setQuote(hit.quote);
      setQuoting(false);
      return;
    }
    setQuoting(true);
    const timer = setTimeout(() => {
      requestSwapQuote(peridot, {
        inputMint: sell.mint,
        outputMint: buy.mint,
        amount: base.toString(),
        slippageBps: 100,
        ...(owner ? { owner } : {}),
      })
        .then((q) => {
          quoteCache.set(cacheKey, { at: Date.now(), quote: q });
          if (quoteCache.size > 50) quoteCache.delete(quoteCache.keys().next().value!);
          if (current === gen.current) {
            setQuote(q);
            setQuoting(false);
          }
        })
        .catch((e) => {
          if (current === gen.current) {
            setError(e instanceof Error ? e.message : "Swap quote unavailable");
            setQuoting(false);
          }
        });
    }, 600);
    return () => clearTimeout(timer);
  }, [canSwap, sell?.mint, sell?.decimals, sell?.raw, buy?.mint, amount, owner, peridot]);

  const pickMarketToken = async (asset: { id: string; symbol: string; name: string; image?: string | null; mint?: string }) => {
    if (resolvingId) return;
    setResolvingId(asset.id);
    try {
      const detail = await exploreDetail(asset.id);
      const contract = detail.contracts.find((c) => c.network === "solana");
      const mint = contract && SOLANA_PUBKEY.test(contract.address) ? contract.address : asset.mint;
      if (!mint || !SOLANA_PUBKEY.test(mint)) {
        toast.error("This token is not available on Solana.");
        return;
      }
      if (typeof detail.decimals !== "number") {
        toast.error("Token metadata is unavailable.");
        return;
      }
      const token: SwapToken = {
        mint,
        symbol: asset.symbol.toUpperCase(),
        name: asset.name,
        decimals: detail.decimals,
        raw: "0",
        balance: "0",
        image: asset.image ?? detail.image ?? undefined,
      };
      setExtraTokens((prev) => (prev.some((t) => t.mint === token.mint) ? prev : [...prev, token]));
      chooseToken(token);
      setQuery("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Token lookup failed");
    } finally {
      setResolvingId(null);
    }
  };

  const notifyUnavailable = () => toast.error(NO_SOLANA_ACCOUNT);

  const selectProvider = (key: string) => {
    if (key === provider?.key) return;
    setProviderKey(key);
    setSellMint("");
    setBuyMint("");
    setAmount("");
  };

  const openPicker = (side: "sell" | "buy") => {
    if (!canSwap) {
      notifyUnavailable();
      return;
    }
    setPicker(side);
    setQuery("");
    setPickerOpen(true);
  };

  const closePicker = () => setPickerOpen(false);

  const chooseToken = (token: SwapToken) => {
    if (picker === "sell") {
      setSellMint(token.mint);
      if (buyMint === token.mint) setBuyMint("");
    } else {
      setBuyMint(token.mint);
    }
    setAmount("");
    setPickerOpen(false);
  };

  const setPercent = (percent: number) => {
    if (!canSwap) {
      notifyUnavailable();
      return;
    }
    if (!sell || !hasPositiveBalance(sell)) return;
    const spendable = spendableBaseUnits(sell.raw, {
      isSol: sell.mint === SOL_MINT,
      reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS,
    });
    const raw = percent >= 100 ? spendable : (spendable * BigInt(percent)) / 100n;
    setAmount(baseUnitsToHuman(raw.toString(), sell.decimals));
  };

  const flip = () => {
    if (!canSwap) {
      notifyUnavailable();
      return;
    }
    if (!sell || !buy || !canFlip) return;
    setSellMint(buy.mint);
    setBuyMint(sell.mint);
    setAmount("");
  };

  const confirm = async () => {
    if (!quote || !provider || !sell || !buy) return;
    setBusy(true);
    setError(null);
    try {
      if (provider.kind === "solana" && provider.address) {
        const rpcUrl = solanaRpcUrl();
        if (!rpcUrl) throw new Error("Solana RPC is unavailable.");
        const address = provider.address;
        const signature = await swapWithPhantom({ rpcUrl, from: address, calls: quote.calls, lookupTables: quote.lookupTables });
        notifyWalletMutated([address]);
        setQuote(null);
        setAmount("");
        onDone();
        toast.success("Swap submitted", { description: `Receiving ${buy.symbol}` });
        void waitForSignature(rpcUrl, signature).then((ok) => {
          if (ok) notifyWalletMutated([address]);
        });
      } else {
        const res = await peridot.wallet.executeBatch({ calls: quote.calls, quoteId: quote.quoteId });
        notifyWalletMutated([]);
        setQuote(null);
        setAmount("");
        onDone();
        toast.success(res.status === "confirmed" ? "Swap confirmed" : "Swap submitted");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Swap failed");
    } finally {
      setBusy(false);
    }
  };

  if (provider?.kind === "evm") {
    return (
      <EvmSwap
        provider={provider}
        coins={coins}
        providers={providerChoices.map((choice) => choice.provider)}
        activeKey={provider.key}
        onSelectProvider={selectProvider}
        onDone={onDone}
      />
    );
  }

  const feeDecimals = quote ? (quote.feeMint === quote.outputMint ? (buy?.decimals ?? 0) : (sell?.decimals ?? 0)) : 0;
  const feeSymbol = quote ? (quote.feeMint === quote.outputMint ? (buy?.symbol ?? "") : (sell?.symbol ?? "")) : "";

  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="flex flex-col gap-4 pt-0 pb-4">
          <PushHeader onBack={onDone} title="Swap" />
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-2 pb-6">
          <>
              <Card className="relative flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                <span className="font-sans text-sm font-medium text-muted-foreground">Sell</span>
                <div className="flex items-center gap-3">
                  <NumberField
                    aria-label={`Sell amount (${sell?.symbol ?? ""})`}
                    value={amount}
                    onChangeText={setAmount}
                    decimals={sell?.decimals ?? 9}
                    placeholder="0"
                    editable={canSwap}
                    className={cn(
                      "min-w-0 flex-1 border-0 bg-transparent px-0 py-0 text-4xl font-medium leading-[1.2] tabular-nums",
                      !canSwap && "text-muted-foreground",
                    )}
                  />
                  <TokenButton
                    token={sell}
                    label="Select token to sell"
                    onPress={() => openPicker("sell")}
                    muted={!canSwap}
                    badge={solanaBadge}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate font-sans text-xs tabular-nums text-muted-foreground">
                    Balance: {sell?.balance ?? "0"} {sell?.symbol}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {PERCENT_STEPS.map((p) => (
                      <Pressable
                        key={p}
                        onPress={() => setPercent(p)}
                        accessibilityLabel={`Sell ${p}%`}
                        accessibilityState={{ disabled: !canSwap }}
                        className="rounded-md"
                      >
                        <span
                          className={cn(
                            "flex items-center rounded-md border px-2 py-1 font-sans text-xs font-medium",
                            canSwap
                              ? "border-border bg-elevated text-foreground hover:bg-hover"
                              : "border-line bg-card text-muted-foreground",
                          )}
                        >
                          {p}%
                        </span>
                      </Pressable>
                    ))}
                    <Pressable
                      onPress={() => setPercent(100)}
                      accessibilityLabel="Use maximum balance"
                      accessibilityState={{ disabled: !canSwap }}
                      className="rounded-md"
                    >
                      <span
                        className={cn(
                          "flex items-center rounded-md border px-2 py-1 font-sans text-xs font-medium",
                          canSwap
                            ? "border-border bg-elevated text-foreground hover:bg-hover"
                            : "border-line bg-card text-muted-foreground",
                        )}
                      >
                        Max
                      </span>
                    </Pressable>
                  </div>
                </div>
              </Card>

              <div className="relative z-10 -my-3 flex justify-center">
                <Pressable
                  onPress={flip}
                  accessibilityLabel="Switch sell and buy tokens"
                  accessibilityState={{ disabled: !canFlip }}
                  className="rounded-xl"
                >
                  <div
                    className={cn(
                      "flex h-10 w-10 items-center justify-center rounded-xl border-4 border-background",
                      canFlip ? "bg-elevated hover:bg-hover" : "bg-card",
                    )}
                  >
                    <ArrowDownUp
                      size={18}
                      className={canFlip ? "text-foreground" : "text-muted-foreground"}
                    />
                  </div>
                </Pressable>
              </div>

              <Card className="relative flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                <span className="font-sans text-sm font-medium text-muted-foreground">Buy</span>
                <div className="flex items-center gap-3">
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate font-sans text-4xl font-medium leading-[1.2] tabular-nums",
                      canSwap ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {quoting ? "…" : quote && buy ? displayUnits(quote.outAmount, buy.decimals) : "0"}
                  </span>
                  <TokenButton
                    token={buy}
                    label="Select token to buy"
                    onPress={() => openPicker("buy")}
                    muted={!canSwap}
                    badge={solanaBadge}
                  />
                </div>
                <span className="font-sans text-xs tabular-nums text-muted-foreground">
                  Balance: {buy?.balance ?? "0"} {buy?.symbol}
                </span>
              </Card>

              {quoting && (
                <p className="mt-2 font-sans text-xs text-muted-foreground">Fetching quote…</p>
              )}
              {error && (
                <p role="alert" className="mt-2 font-sans text-sm text-danger">
                  {error}
                </p>
              )}

              {quote && sell && buy && (
                <Card className="mt-2 flex flex-col gap-2 rounded-xl p-4">
                  <SummaryRow
                    label="Fee"
                    value={`${displayUnits(quote.feeAmount, feeDecimals)} ${feeSymbol} (${quote.feeBps / 100}%)`}
                  />
                  <SummaryRow
                    label="Minimum received"
                    value={`${displayUnits(quote.minOut, buy.decimals)} ${buy.symbol}`}
                  />
                  {quote.priceImpactPct && <SummaryRow label="Price impact" value={quote.priceImpactPct} />}
                  {quote.routeLabels.length > 0 && (
                    <SummaryRow label="Route" value={quote.routeLabels.join(" · ")} />
                  )}
                  <p className="font-sans text-xs text-muted-foreground">
                    {provider?.kind === "solana"
                      ? "Network fee is paid by your wallet when it signs."
                      : "Network fee is shown at passkey approval."}
                  </p>
                </Card>
              )}

              {/* A disabled button ignores pointer events, so the click lands on
                  this wrapper and surfaces the toast instead of a dead control. */}
              <div
                className={cn("mt-2 flex flex-col", !canSwap && "cursor-pointer")}
                onClick={!canSwap ? notifyUnavailable : undefined}
              >
                <UIButton
                  title={busy ? (provider?.kind === "solana" ? "Waiting for wallet…" : "Waiting for passkey…") : "Review & Swap"}
                  variant="primary"
                  disabled={busy || quoting || !quote}
                  className="min-h-12 rounded-xl"
                  onPress={() => void confirm()}
                />
              </div>
          </>
        </SectionHead>
      </Section>

      <BottomSheet
        visible={pickerOpen}
        title={picker === "sell" ? "Select token to sell" : "Select token to buy"}
        onClose={closePicker}
      >
        {providerChoices.length > 0 && (
          <ProviderTabs
            providers={providerChoices.map((c) => c.provider)}
            activeKey={provider?.key}
            onSelect={selectProvider}
            a11yPrefix="Swap from"
          />
        )}
        <div className="flex items-center gap-2">
          <TextField
            aria-label="Search tokens"
            value={query}
            onChangeText={setQuery}
            placeholder="Search tokens"
            autoCapitalize="none"
            autoCorrect={false}
            className="min-w-0 flex-1"
          />
          <label htmlFor="solana-swap-chain" className="sr-only">Chain</label>
          <div className="relative shrink-0">
            <select
              id="solana-swap-chain"
              aria-label="Chain"
              value={solanaChainRow?.reference ?? "solana"}
              onChange={() => {}}
              className="h-12 appearance-none rounded-md border border-border bg-elevated pl-3 pr-8 font-sans text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value={solanaChainRow?.reference ?? "solana"}>{solanaBadge.label}</option>
            </select>
            <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          </div>
        </div>
        <p className="pb-2 pl-1 font-sans text-xs text-muted-foreground">
          Trading on {solanaBadge.label} — only Solana tokens are listed.
        </p>
        <div className="-mx-5 flex flex-col">
          {pickerRows.length === 0 ? (
            <p className="px-5 py-3 font-sans text-sm text-muted-foreground">
              {query.trim() ? `No token matches “${query.trim()}”.` : "No token available."}
            </p>
          ) : (
            pickerRows.map((row) => (
              <ListRow
                key={row.key}
                onPress={() => {
                  if (row.token) chooseToken(row.token);
                  else if (row.market) void pickMarketToken(row.market);
                }}
                accessibilityLabel={`Select ${row.symbol}`}
              >
                <CoinIcon symbol={row.symbol} image={row.image} badge={solanaBadge} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-sans text-sm font-medium text-foreground">{row.symbol}</span>
                  <span className="truncate font-sans text-xs text-muted-foreground">
                    {row.name}{(row.token?.mint ?? row.market?.mint) ? ` · ${shortMint(row.token?.mint ?? row.market?.mint ?? "")}` : ""}
                  </span>
                </div>
                {row.market && resolvingId === row.market.id ? (
                  <LoaderCircle size={16} aria-hidden="true" className="animate-spin text-muted-foreground" />
                ) : row.balance !== undefined ? (
                  <span className="shrink-0 font-sans text-sm tabular-nums text-muted-foreground">
                    {row.balance}
                  </span>
                ) : null}
              </ListRow>
            ))
          )}
          {searchingMarket && query.trim().length >= 2 && (
            <p className="px-5 py-3 font-sans text-xs text-muted-foreground">Searching more tokens…</p>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
