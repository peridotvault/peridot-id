import { useEffect, useMemo, useRef, useState } from "react";
import { BottomSheet } from "../../../shared/components/ui/BottomSheet";
import { NumberField } from "../../../shared/components/ui/NumberField";
import { UIButton } from "../../../shared/components/ui/UIButton";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { Label } from "../../../shared/components/ui/Label";
import { usePeridot } from "../../../shared/app/AppContext";
import { requestSwapQuote, SOL_MINT, type SwapQuote } from "../../../shared/data/swap";
import { cachedRead, peekCached } from "../../../shared/data/apiCache";
import { fromUnits } from "../utils/units";
import { SOL_COIN_KEY, shortMint, type Coin, type InsightSnapshot } from "../utils/coins";
import { buildSendProviders, type SendProvider } from "../utils/sendProviders";
import { StackedLogo, CoinIcon } from "./CoinHoldings";
import { ProviderTabs } from "./ProviderTabs";
import { swapWithPhantom } from "../utils/externalSend";
import { getCachedChains } from "../../../shared/data/selectedChains";
import { getNetworkMode } from "../../../shared/data/networkMode";
import { formatAmount, getCurrency, getRates, type Currency, type Rates } from "../../../shared/data/currency";
import { parseAmountInput } from "../../../shared/data/numberInput";
import { ArrowDownUp } from "../../../shared/components/icons";
import { spendableBaseUnits, SOL_SWAP_FEE_RESERVE_LAMPORTS } from "../../../shared/data/balanceReserve";
import type { LinkedWallet } from "@peridotvault/pid-types";

interface PayToken {
  mint: string;
  symbol: string;
  decimals: number;
  balance: string;
  raw: string;
  image?: string;
  chain: string;
  chainImage?: string;
  priceUsd?: number;
}

function payTokensFor(coins: Coin[], provider: SendProvider): PayToken[] {
  const out = new Map<string, PayToken>();
  for (const coin of coins) {
    for (const h of coin.holdings) {
      if (!provider.match(h)) continue;
      if (h.mint.startsWith("eip155:")) continue;
      const mint = h.mint === SOL_COIN_KEY || h.mint === "solana:SOL" ? SOL_MINT : h.mint;
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) continue;
      try {
        if (BigInt(h.raw) <= 0n) continue;
      } catch {
        continue;
      }
      if (!out.has(mint)) out.set(mint, {
        mint,
        symbol: coin.symbol.toUpperCase(),
        decimals: h.decimals,
        balance: h.amount,
        raw: h.raw,
        image: coin.image,
        chain: h.chain,
        chainImage: h.chainImage,
        priceUsd: coin.priceUsd,
      });
    }
  }
  return [...out.values()];
}

function displayUnits(raw: string, decimals: number): string {
  try {
    return (Number(raw) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: Math.min(8, Math.max(2, decimals)) });
  } catch {
    return raw;
  }
}

function humanForUnits(value: number, decimals: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  const text = value.toFixed(Math.min(decimals, 12)).replace(/0+$/, "").replace(/\.$/, "");
  return text && text !== "0" ? text : "";
}

function solanaRpcUrl(): string | null {
  const testnet = getNetworkMode() === "testnet";
  const chain = (getCachedChains() ?? []).find((c) => c.namespace === "solana" && c.isTestnet === testnet);
  return chain?.rpcUrls?.[0] ?? null;
}

export interface SwapDrawerToken {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  image?: string;
  priceUsd?: number | null;
}

export function BuyDrawer({
  visible,
  onClose,
  heldCoins,
  outputMint,
  outputSymbol,
  outputName,
  outputDecimals,
  outputImage,
  outputPriceUsd,
  mode = "buy",
  outputChoices,
  initialPaySymbol,
  initialBuySymbol,
  initialAmount,
}: {
  visible: boolean;
  onClose: () => void;
  heldCoins: Coin[];
  outputMint: string;
  outputSymbol: string;
  outputName: string;
  outputDecimals: number;
  outputImage?: string;
  outputPriceUsd: number | null;
  /** Swap mode: selectable receive tokens (held/common Solana tokens). */
  mode?: "buy" | "swap";
  outputChoices?: SwapDrawerToken[];
  initialPaySymbol?: string | null;
  initialBuySymbol?: string | null;
  initialAmount?: string | null;
}) {
  const { peridot } = usePeridot();
  const [chosenOutputMint, setChosenOutputMint] = useState(outputMint);
  const chosenOutput = outputChoices?.find((token) => token.mint === chosenOutputMint)
    ?? outputChoices?.find((token) => token.symbol.toUpperCase() === (initialBuySymbol ?? "").toUpperCase())
    ?? outputChoices?.[0];
  const outMint = chosenOutput?.mint ?? outputMint;
  const outSymbol = chosenOutput?.symbol ?? outputSymbol;
  const outName = chosenOutput?.name ?? outputName;
  const outDecimals = chosenOutput?.decimals ?? outputDecimals;
  const outImage = chosenOutput?.image ?? outputImage;
  const outPriceUsd = chosenOutput ? chosenOutput.priceUsd ?? null : outputPriceUsd;
  const [wallets, setWallets] = useState<LinkedWallet[]>([]);
  const [smartAddress, setSmartAddress] = useState<string | null>(null);
  const [providerKey, setProviderKey] = useState("");
  const [currency, setCurrency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(null);
  const [payMint, setPayMint] = useState("");
  const [buyAmount, setBuyAmount] = useState("");
  const [fiatView, setFiatView] = useState(false);
  const [fiatText, setFiatText] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const gen = useRef(0);

  const cachedCoins = useMemo(() => heldCoins.length > 0 ? heldCoins : peekCached<InsightSnapshot>("insight.snapshot")?.coins ?? [], [heldCoins]);
  const providerChoices = useMemo(() => {
    return buildSendProviders(cachedCoins, wallets)
      .filter((p) => p.kind === "peridot" || p.kind === "solana")
      .map((p) => ({ provider: p, pay: payTokensFor(cachedCoins, p) }))
      .filter((c) => c.pay.length > 0);
  }, [cachedCoins, wallets]);
  const active = providerChoices.find((c) => c.provider.key === providerKey) ?? providerChoices[0] ?? null;
  const provider = active?.provider ?? null;
  const options = active?.pay ?? [];
  const walletAddress = provider?.kind === "solana" && provider.address ? provider.address : smartAddress;
  const owner = provider?.kind === "solana" ? provider.address ?? null : null;
  const pay = options.find((o) => o.mint === payMint) ?? options.find((o) => o.mint === SOL_MINT) ?? options[0] ?? null;

  // Same display-currency fallback Home/Insight use when FX is not yet loaded.
  const fx = currency === "USD" ? 1 : rates?.idrPerUsd ?? 16000;
  const outputPrice = outPriceUsd === null ? null : outPriceUsd * fx;
  const payPrice = pay?.priceUsd === undefined ? null : pay.priceUsd * fx;
  const buyValue = fiatView
    ? parseAmountInput(fiatText)
    : outputPrice === null ? null : parseAmountInput(buyAmount) * outputPrice;
  const payHuman = buyValue !== null && payPrice !== null && payPrice > 0 && buyValue > 0 ? buyValue / payPrice : null;
  const payBase = pay && payHuman !== null && payHuman > 0 ? fromUnits(humanForUnits(payHuman, pay.decimals), pay.decimals) : null;

  const tokenFromValue = (value: number) => {
    if (outputPrice === null || outputPrice <= 0 || value <= 0) return "";
    return humanForUnits(value / outputPrice, Math.min(outDecimals, 9));
  };
  const tokenFromFiat = (text: string) => tokenFromValue(parseAmountInput(text));
  const switchUnit = () => {
    if (!fiatView) {
      const digits = currency === "IDR" ? 0 : 6;
      setFiatText(buyValue === null || buyValue <= 0 ? "" : String(Number(buyValue.toFixed(digits))));
    }
    setFiatView((v) => !v);
    document.getElementById("buy-amount")?.focus();
  };
  const otherReading = fiatView
    ? `${buyAmount || "0"} ${outSymbol}`
    : buyValue === null ? "—" : formatAmount(buyValue, currency);

  useEffect(() => {
    if (!visible) return;
    setCurrency(getCurrency());
    getRates().then(setRates).catch(() => setRates(null));
    let alive = true;
    cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.auth.wallets())
      .then((res) => { if (alive) setWallets(Array.isArray(res) ? (res as LinkedWallet[]) : []); })
      .catch(() => {});
    peridot.wallet.activation()
      .then((act) => {
        if (!alive) return;
        if (act && typeof act === "object" && "smartAccountAddress" in act && typeof act.smartAccountAddress === "string") {
          setSmartAddress(act.smartAccountAddress);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [peridot, visible]);

  useEffect(() => {
    if (!visible) return;
    const match = outputChoices?.find((token) => token.symbol.toUpperCase() === (initialBuySymbol ?? "").toUpperCase())
      ?? outputChoices?.find((token) => token.mint === outputMint)
      ?? outputChoices?.[0];
    if (match) setChosenOutputMint(match.mint);
  }, [visible, initialBuySymbol, outputChoices, outputMint]);

  const appliedInitial = useRef(false);
  useEffect(() => {
    if (!visible) {
      appliedInitial.current = false;
      return;
    }
    if (appliedInitial.current || !pay) return;
    const match = initialPaySymbol
      ? options.find((o) => o.symbol.toUpperCase() === initialPaySymbol.toUpperCase())
      : null;
    if (initialPaySymbol && !match) return;
    if (match) setPayMint(match.mint);
    if (initialAmount) setBuyAmount(initialAmount);
    appliedInitial.current = true;
  }, [visible, initialPaySymbol, initialAmount, options, pay]);

  useEffect(() => {
    if (!visible) {
      setBuyAmount("");
      setFiatText("");
      setFiatView(false);
      setQuote(null);
      setError(null);
      setResult(null);
      setReviewing(false);
    }
  }, [visible]);

  useEffect(() => {
    const current = ++gen.current;
    setQuote(null);
    setReviewing(false);
    setError(null);
    setResult(null);
    if (!visible || !pay || !payBase || !outMint) { setQuoting(false); return; }
    let baseBig: bigint;
    let quoteBase: string;
    try {
      baseBig = BigInt(payBase);
      if (baseBig <= 0n) { setQuoting(false); return; }
      if (baseBig > BigInt(pay.raw)) { setError("Insufficient balance"); setQuoting(false); return; }
      const maxPay = spendableBaseUnits(pay.raw, {
        isSol: pay.mint === SOL_MINT,
        reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS,
      });
      if (maxPay <= 0n) { setError("Balance is too small to cover swap fees"); setQuoting(false); return; }
      quoteBase = (baseBig > maxPay ? maxPay : baseBig).toString();
    } catch {
      setQuoting(false);
      return;
    }
    setQuoting(true);
    const timer = setTimeout(() => {
      requestSwapQuote(peridot, { inputMint: pay.mint, outputMint: outMint, amount: quoteBase, slippageBps: 100, ...(owner ? { owner } : {}) })
        .then((q) => { if (current === gen.current) { setQuote(q); setQuoting(false); } })
        .catch((e) => { if (current === gen.current) { setError(e instanceof Error ? e.message : "Swap quote unavailable"); setQuoting(false); } });
    }, 350);
    return () => clearTimeout(timer);
  }, [visible, pay?.mint, pay?.raw, payBase, outMint, owner, peridot]);

  const feeDecimals = quote ? (quote.feeMint === quote.outputMint ? outDecimals : pay?.decimals ?? 0) : 0;
  const feeSymbol = quote ? (quote.feeMint === quote.outputMint ? outSymbol : pay?.symbol ?? "") : "";

  const confirm = async () => {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      if (provider?.kind === "solana" && provider.address) {
        const rpcUrl = solanaRpcUrl();
        if (!rpcUrl) throw new Error("Solana RPC is unavailable.");
        await swapWithPhantom({ rpcUrl, from: provider.address, calls: quote.calls, lookupTables: quote.lookupTables });
        setResult("Swap submitted");
      } else {
        const res = await peridot.wallet.executeBatch({ calls: quote.calls, quoteId: quote.quoteId });
        setResult(res.status === "confirmed" ? "Swap confirmed" : "Swap submitted");
      }
      setQuote(null);
      setReviewing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Swap failed");
    } finally {
      setBusy(false);
    }
  };

  const footer = !outMint || result ? undefined : reviewing ? (
    <div className="flex flex-col gap-2">
      <UIButton title={busy ? (provider?.kind === "solana" ? "Waiting for wallet…" : "Waiting for passkey…") : mode === "swap" ? "Approve & swap" : "Approve & buy"} variant="primary" disabled={busy} onPress={() => void confirm()} />
      <UIButton title="Cancel" onPress={() => setReviewing(false)} disabled={busy} />
    </div>
  ) : (
    <UIButton
      title={quoting ? "Loading quote…" : "Review"}
      variant="primary"
      disabled={!quote || quoting || busy}
      onPress={() => setReviewing(true)}
    />
  );

  return (
    <BottomSheet visible={visible} title={mode === "swap" ? "Swap" : `Buy ${outName}`} onClose={onClose} closeDisabled={busy} footer={visible ? footer : undefined}>
      {!outMint ? (
        <p className="font-sans text-sm text-muted-foreground">Buy is not available for this token on Solana yet.</p>
      ) : result ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="font-sans text-sm text-foreground">{result}</p>
          <UIButton title="Done" onPress={onClose} />
        </div>
      ) : reviewing && quote && pay ? (
        <>
          <h2 id="buy-review" tabIndex={-1} className="text-xl font-semibold text-foreground">Review purchase</h2>
          <p className="text-xs text-muted-foreground">
            Buy {displayUnits(quote.outAmount, outDecimals)} {outSymbol} with {payHuman ? `${displayUnits(humanForUnits(payHuman, pay.decimals), 0)} ${pay.symbol}` : pay.symbol}. Nothing is signed until you approve below.
          </p>
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-elevated p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Receive</span>
              <span className="font-sans text-sm text-foreground">{displayUnits(quote.outAmount, outDecimals)} {outSymbol}</span>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Fee ({quote.feeBps / 100}%)</span>
              <span className="font-sans text-sm text-foreground">{displayUnits(quote.feeAmount, feeDecimals)} {feeSymbol}</span>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Min received</span>
              <span className="font-sans text-sm text-foreground">{displayUnits(quote.minOut, outDecimals)} {outSymbol}</span>
            </div>
            {quote.priceImpactPct && (
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-sans text-sm text-muted-foreground">Price impact</span>
                <span className="font-sans text-sm text-foreground">{quote.priceImpactPct}</span>
              </div>
            )}
            {quote.routeLabels.length > 0 && (
              <p className="font-sans text-xs text-muted-foreground">Route: {quote.routeLabels.join(" · ")} · network fee shown at passkey approval</p>
            )}
          </div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </>
      ) : providerChoices.length === 0 ? (
        <p className="font-sans text-sm text-muted-foreground">No Solana balance available to pay from.</p>
      ) : pay ? (
        <>
          <div className="flex flex-col gap-2">
            {providerChoices.length > 1 && (
              <ProviderTabs
                providers={providerChoices.map((c) => c.provider)}
                activeKey={provider?.key}
                onSelect={(key) => { setProviderKey(key); setPayMint(""); }}
                a11yPrefix="Buy from"
              />
            )}
            <span className="font-sans text-xs text-muted-foreground">
              {provider?.label}{walletAddress ? ` · ${shortMint(walletAddress)}` : ""}
            </span>
          </div>

          {mode === "swap" && outputChoices && outputChoices.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {outputChoices.map((opt) => (
                <Pressable key={opt.mint} onPress={() => setChosenOutputMint(opt.mint)} className="rounded-md">
                  <span className={`flex items-center gap-1 rounded-md border px-2.5 py-1 font-sans text-xs ${opt.mint === outMint ? "border-border bg-elevated text-foreground" : "border-line text-muted-foreground hover:bg-hover"}`}>
                    {opt.symbol}
                  </span>
                </Pressable>
              ))}
            </div>
          )}
          <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 focus-within:border-foreground">
            <span className="font-sans text-sm text-muted-foreground">{mode === "swap" ? "Receive" : "Buy"}</span>
            <label htmlFor="buy-amount" className="flex cursor-text items-baseline gap-2">
              {fiatView && currency === "USD" && (
                <span className="font-sans text-5xl font-semibold leading-none text-muted-foreground">$</span>
              )}
              <NumberField
                id="buy-amount"
                name="pid-buy-amount"
                autoComplete="off"
                autoCorrect={false}
                data-form-type="other"
                data-1p-ignore
                data-lpignore="true"
                aria-label={fiatView ? `Amount (${currency})` : `Amount (${outSymbol})`}
                value={fiatView ? fiatText : buyAmount}
                onChangeText={fiatView
                  ? (text) => { setFiatText(text); setBuyAmount(tokenFromFiat(text)); }
                  : setBuyAmount}
                decimals={fiatView ? (currency === "IDR" ? 0 : 6) : Math.min(outDecimals, 9)}
                className="w-auto min-w-0 field-sizing-content border-0 bg-transparent px-0 py-0 font-sans text-5xl font-semibold leading-none tabular-nums outline-none! [--placeholder:var(--color-foreground)]"
              />
              <span className="font-sans text-5xl font-semibold leading-none text-muted-foreground">
                {fiatView ? (currency === "IDR" ? "IDR" : "") : outSymbol}
              </span>
            </label>
            <Pressable onPress={switchUnit} className="self-start" accessibilityLabel={`Switch to ${fiatView ? outSymbol : currency}`}>
              <span className="flex items-center gap-1 font-sans text-sm tabular-nums text-muted-foreground hover:text-foreground">
                {otherReading}
                <ArrowDownUp className="size-4" aria-hidden />
              </span>
            </Pressable>
            <div className="flex items-center gap-3">
              <CoinIcon symbol={outSymbol} image={outImage} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-sans text-base font-semibold text-foreground">{outSymbol}</span>
                <span className="truncate font-sans text-xs text-muted-foreground">{outName}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-border bg-elevated p-4">
            <Label>Pay with</Label>
            {options.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {options.map((opt) => (
                  <Pressable key={opt.mint} onPress={() => { setPayMint(opt.mint); }} className="rounded-md">
                    <span className={`flex items-center gap-1 rounded-md border px-2.5 py-1 font-sans text-xs ${pay.mint === opt.mint ? "border-border bg-elevated text-foreground" : "border-line text-muted-foreground hover:bg-hover"}`}>
                      {opt.symbol}
                    </span>
                  </Pressable>
                ))}
              </div>
            )}
            <div className="flex items-center gap-3">
              <StackedLogo base={{ label: pay.symbol, image: pay.image }} badge={{ label: pay.chain, image: pay.chainImage }} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-sans text-base font-semibold text-foreground">
                  {payHuman !== null && payHuman > 0 ? `${displayUnits(humanForUnits(payHuman, pay.decimals), pay.decimals)} ${pay.symbol}` : pay.symbol}
                </span>
                <span className="truncate font-sans text-xs text-muted-foreground">Balance: {pay.balance}</span>
              </div>
              <Pressable
                onPress={() => {
                  const maxPay = spendableBaseUnits(pay.raw, {
                    isSol: pay.mint === SOL_MINT,
                    reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS,
                  });
                  const fullValue = payPrice === null ? null : payPrice * (Number(maxPay) / 10 ** pay.decimals);
                  if (fullValue === null || maxPay <= 0n) return;
                  if (fiatView) {
                    setFiatText(String(Number(fullValue.toFixed(currency === "IDR" ? 0 : 2))));
                    setBuyAmount(tokenFromValue(fullValue));
                  } else {
                    const next = tokenFromValue(fullValue);
                    setBuyAmount(next);
                    setFiatText("");
                  }
                }}
                accessibilityLabel="Use the full balance"
              >
                <div className="rounded-md border border-border px-2.5 py-1 font-sans text-xs font-medium text-foreground hover:bg-hover">Max</div>
              </Pressable>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">You&apos;ll receive</span>
              <span className="font-sans text-sm text-foreground">
                {quoting ? "Quoting…" : quote ? `${displayUnits(quote.outAmount, outDecimals)} ${outSymbol}` : "—"}
              </span>
            </div>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          </div>
        </>
      ) : null}
    </BottomSheet>
  );
}
