import { useEffect, useMemo, useRef, useState } from "react";
import { BottomSheet } from "../../../shared/components/ui/BottomSheet";
import { NumberField } from "../../../shared/components/ui/NumberField";
import { UIButton } from "../../../shared/components/ui/UIButton";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { Label } from "../../../shared/components/ui/Label";
import { usePeridot } from "../../../shared/app/AppContext";
import {
  EVM_NATIVE_TOKEN,
  requestEvmSwapQuote,
  requestSwapQuote,
  SOL_MINT,
  type EvmSwapQuote,
  type SwapQuote,
  swapProviderBrand,
} from "../../../shared/data/swap";
import { cachedRead, peekCached } from "../../../shared/data/apiCache";
import { fromUnits } from "../utils/units";
import { SOL_COIN_KEY, shortMint, type Coin, type InsightSnapshot } from "../utils/coins";
import { bestProviderForMint, buildSendProviders, type SendProvider } from "../utils/sendProviders";
import { StackedLogo, CoinIcon } from "./CoinHoldings";
import { ProviderTabs } from "./ProviderTabs";
import { SwapBrandBadge, SwapRouteBadges } from "./SwapFields";
import { swapWithEvmWallet, swapWithPhantom, waitForEvmTransaction, waitForSignature } from "../utils/externalSend";
import { toast } from "../../../shared/components/ui/Toast";
import { notifyWalletMutated } from "../../../shared/data/walletRefresh";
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

function evmPayTokensFor(coins: Coin[], provider: SendProvider, chainReference: string): PayToken[] {
  const out = new Map<string, PayToken>();
  const prefix = `eip155:${chainReference}`;
  for (const coin of coins) {
    for (const h of coin.holdings) {
      if (!provider.match(h)) continue;
      if (h.mint !== prefix && !h.mint.startsWith(`${prefix}:`)) continue;
      const address = h.mint === prefix ? EVM_NATIVE_TOKEN : h.mint.slice(prefix.length + 1).toLowerCase();
      if (address !== EVM_NATIVE_TOKEN && !/^0x[0-9a-f]{40}$/.test(address)) continue;
      try {
        if (BigInt(h.raw) <= 0n) continue;
      } catch {
        continue;
      }
      if (!out.has(address)) out.set(address, {
        mint: address,
        symbol: (coin.symbol || (address === EVM_NATIVE_TOKEN ? coin.symbol : address.slice(0, 6))).toUpperCase(),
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

function solanaRpcUrl(): string[] | null {
  const testnet = getNetworkMode() === "testnet";
  const chain = (getCachedChains() ?? []).find((c) => c.namespace === "solana" && c.isTestnet === testnet);
  return chain?.rpcUrls?.length ? chain.rpcUrls : null;
}

export interface BuyDrawerEvmTarget {
  chainReference: string;
  chainName: string;
  tokenAddress: string;
  decimals: number;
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
  evmTargets,
  initialPayMint,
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
  /** EVM chains/contracts that can receive the same token (Explore buys). */
  evmTargets?: BuyDrawerEvmTarget[];
  /** Exact source mint to preselect (never a ticker lookup). */
  initialPayMint?: string | null;
  initialAmount?: string | null;
}) {
  const { peridot } = usePeridot();
  // The parent owns the receive token identity: only metadata for this exact
  // mint is used; a ticker collision can never substitute another asset.
  const chosenOutput = outputMint ? outputChoices?.find((token) => token.mint === outputMint) : undefined;
  const outMint = outputMint;
  const outSymbol = chosenOutput?.symbol ?? outputSymbol;
  const outName = chosenOutput?.name ?? outputName;
  const outDecimalsBase = chosenOutput?.decimals ?? outputDecimals;
  const outImage = chosenOutput?.image ?? outputImage;
  const outPriceUsd = chosenOutput ? chosenOutput.priceUsd ?? null : outputPriceUsd;
  const [wallets, setWallets] = useState<LinkedWallet[]>([]);
  const [smartAddress, setSmartAddress] = useState<string | null>(null);
  const [providerKey, setProviderKey] = useState("");
  const [currency, setCurrency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(null);
  const [payMint, setPayMint] = useState("");
  const [evmChainRef, setEvmChainRef] = useState("");
  const [buyAmount, setBuyAmount] = useState("");
  const [fiatView, setFiatView] = useState(false);
  const [fiatText, setFiatText] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [evmQuote, setEvmQuote] = useState<EvmSwapQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gen = useRef(0);

  const cachedCoins = useMemo(() => heldCoins.length > 0 ? heldCoins : peekCached<InsightSnapshot>("insight.snapshot")?.coins ?? [], [heldCoins]);
  const selectedEvmTarget = evmTargets?.find((target) => target.chainReference === evmChainRef) ?? evmTargets?.[0] ?? null;
  const providerChoices = useMemo(() => {
    return buildSendProviders(cachedCoins, wallets)
      .filter((p) => p.kind === "evm"
        ? Boolean(evmTargets?.length)
        : (p.kind === "peridot" || p.kind === "solana") && Boolean(outputMint))
      .map((p) => ({
        provider: p,
        pay: p.kind === "evm"
          ? (selectedEvmTarget ? evmPayTokensFor(cachedCoins, p, selectedEvmTarget.chainReference) : [])
          : payTokensFor(cachedCoins, p),
      }))
      .filter((c) => c.provider.kind === "evm" ? true : c.pay.length > 0);
  }, [cachedCoins, wallets, outputMint, evmTargets, selectedEvmTarget?.chainReference]);
  const active = providerChoices.find((c) => c.provider.key === providerKey) ?? providerChoices[0] ?? null;
  const provider = active?.provider ?? null;
  const isEvm = provider?.kind === "evm";
  const options = active?.pay ?? [];
  const walletAddress = provider?.address ?? smartAddress;
  const owner = provider?.kind === "solana" ? provider.address ?? null : null;
  const pay = options.find((o) => o.mint === payMint)
    ?? options.find((o) => o.mint === (isEvm ? EVM_NATIVE_TOKEN : SOL_MINT))
    ?? options[0]
    ?? null;
  const outDecimals = isEvm ? (selectedEvmTarget?.decimals ?? outDecimalsBase) : outDecimalsBase;
  const hasTarget = isEvm ? Boolean(selectedEvmTarget) : Boolean(outMint);
  const outputChainRow = isEvm
    ? (selectedEvmTarget ? (getCachedChains() ?? []).find((c) => c.namespace === "eip155" && c.reference === selectedEvmTarget.chainReference) : undefined)
    : (getCachedChains() ?? []).find((c) => c.namespace === "solana" && c.isTestnet === (getNetworkMode() === "testnet"));
  const outputBadge = isEvm
    ? (selectedEvmTarget ? { label: selectedEvmTarget.chainName, image: outputChainRow?.logoUrl ?? undefined } : undefined)
    : { label: outputChainRow?.name ?? "Solana", image: outputChainRow?.logoUrl ?? undefined };

  // Same display-currency fallback Home/Insight use when FX is not yet loaded.
  const fx = currency === "USD" ? 1 : rates?.idrPerUsd ?? 16000;
  const outputPrice = outPriceUsd === null ? null : outPriceUsd * fx;
  const payPrice = pay?.priceUsd === undefined ? null : pay.priceUsd * fx;
  // Without both USD prices we cannot convert an output-token amount into a
  // pay-token amount; let the user enter the pay amount directly instead of
  // locking every unpriced Explore token out of trading.
  const directPay = !(outputPrice !== null && outputPrice > 0 && payPrice !== null && payPrice > 0);
  const directHuman = directPay ? parseAmountInput(buyAmount) : null;
  const buyValue = fiatView && !directPay
    ? parseAmountInput(fiatText)
    : directPay ? null : (outputPrice === null ? null : parseAmountInput(buyAmount) * outputPrice);
  const payHuman = directPay
    ? (directHuman !== null && Number.isFinite(directHuman) && directHuman > 0 ? directHuman : null)
    : (buyValue !== null && payPrice !== null && payPrice > 0 && buyValue > 0 ? buyValue / payPrice : null);
  const payBase = pay && payHuman !== null && payHuman > 0 ? fromUnits(humanForUnits(payHuman, pay.decimals), pay.decimals) : null;

  const tokenFromValue = (value: number) => {
    if (outputPrice === null || outputPrice <= 0 || value <= 0) return "";
    return humanForUnits(value / outputPrice, Math.min(outDecimals, 9));
  };
  const tokenFromFiat = (text: string) => tokenFromValue(parseAmountInput(text));
  const switchUnit = () => {
    if (directPay) return;
    if (!fiatView) {
      const digits = currency === "IDR" ? 0 : 6;
      setFiatText(buyValue === null || buyValue <= 0 ? "" : String(Number(buyValue.toFixed(digits))));
    }
    setFiatView((v) => !v);
    document.getElementById("buy-amount")?.focus();
  };
  const otherReading = directPay
    ? pay?.symbol ?? "—"
    : fiatView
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
    cachedRead("wallet.activation", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.wallet.activation())
      .then((act) => {
        if (!alive) return;
        if (act && typeof act === "object" && "smartAccountAddress" in act && typeof act.smartAccountAddress === "string") {
          setSmartAddress(act.smartAccountAddress);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [peridot, visible]);

  const evmTargetSig = evmTargets?.map((target) => `${target.chainReference}:${target.tokenAddress}:${target.decimals}`).join(",") ?? "";
  useEffect(() => {
    if (!visible || !evmTargets?.length) return;
    setEvmChainRef((prev) => {
      if (evmTargets.some((target) => target.chainReference === prev)) return prev;
      const hasBalance = (target: BuyDrawerEvmTarget) => cachedCoins.some((coin) =>
        coin.holdings.some((h) => provider?.match(h) && h.mint.startsWith(`eip155:${target.chainReference}`) && (() => {
          try { return BigInt(h.raw) > 0n; } catch { return false; }
        })()),
      );
      return (evmTargets.find(hasBalance) ?? evmTargets[0]).chainReference;
    });
  }, [visible, evmTargetSig, provider?.key, cachedCoins]);

  // Preselect the provider tab that actually holds the requested pay token:
  // a rebalance row's left token lives in one wallet/smart account, which is
  // often not the default (largest-value) tab. Without this the drawer fell
  // back to the default wallet's pay token and swapped the wrong direction.
  useEffect(() => {
    if (!visible || !initialPayMint) return;
    if (options.some((o) => o.mint === initialPayMint)) return;
    const key = bestProviderForMint(providerChoices, initialPayMint);
    if (key && key !== providerKey) setProviderKey(key);
  }, [visible, initialPayMint, options, providerChoices, providerKey]);

  // Applied per pair+amount, not once per mount: a different rebalance row
  // (or the same row after its target changes) must re-seed pay and amount.
  const appliedInitial = useRef<string | null>(null);
  const initialSig = `${initialPayMint ?? ""}|${initialAmount ?? ""}`;
  useEffect(() => {
    if (!visible) {
      appliedInitial.current = null;
      return;
    }
    if (appliedInitial.current === initialSig) return;
    if (initialPayMint) {
      const match = options.find((o) => o.mint === initialPayMint);
      if (!match) return; // provider auto-switch above has not landed yet
      setPayMint(match.mint);
    } else if (!pay) {
      return;
    }
    if (initialAmount) setBuyAmount(initialAmount);
    appliedInitial.current = initialSig;
  }, [visible, initialSig, initialPayMint, initialAmount, options, pay]);

  useEffect(() => {
    if (!visible) {
      setBuyAmount("");
      setFiatText("");
      setFiatView(false);
      setQuote(null);
      setEvmQuote(null);
      setError(null);
      setReviewing(false);
      setEvmChainRef("");
      setPayMint("");
    }
  }, [visible]);

  useEffect(() => {
    const current = ++gen.current;
    setQuote(null);
    setEvmQuote(null);
    setReviewing(false);
    setError(null);
    if (!visible || !pay || !payBase) { setQuoting(false); return; }
    const evmPath = provider?.kind === "evm";
    if (evmPath ? !selectedEvmTarget || !provider?.address : !outMint) { setQuoting(false); return; }
    let baseBig: bigint;
    let quoteBase: string;
    try {
      baseBig = BigInt(payBase);
      if (baseBig <= 0n) { setQuoting(false); return; }
      if (baseBig > BigInt(pay.raw)) { setError("Insufficient balance"); setQuoting(false); return; }
      if (evmPath) {
        quoteBase = baseBig.toString();
      } else {
        const maxPay = spendableBaseUnits(pay.raw, {
          isSol: pay.mint === SOL_MINT,
          reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS,
        });
        if (maxPay <= 0n) { setError("Balance is too small to cover swap fees"); setQuoting(false); return; }
        quoteBase = (baseBig > maxPay ? maxPay : baseBig).toString();
      }
    } catch {
      setQuoting(false);
      return;
    }
    setQuoting(true);
    const timer = setTimeout(() => {
      const request = evmPath
        ? requestEvmSwapQuote(peridot, {
            chainReference: selectedEvmTarget!.chainReference,
            tokenIn: pay.mint,
            tokenOut: selectedEvmTarget!.tokenAddress,
            amountIn: quoteBase,
            slippageBps: 100,
            owner: provider!.address!,
          }).then((q) => { if (current === gen.current) { setEvmQuote(q); setQuoting(false); } })
        : requestSwapQuote(peridot, {
            inputMint: pay.mint,
            outputMint: outMint,
            amount: quoteBase,
            slippageBps: 100,
            ...(owner ? { owner } : {}),
          }).then((q) => { if (current === gen.current) { setQuote(q); setQuoting(false); } });
      request.catch((e) => {
        if (current !== gen.current) return;
        const message = e instanceof Error ? e.message : "Swap quote unavailable";
        setError(/no swap route|unexpected error|swap quote unavailable/i.test(message) ? "This token pair isn't available to swap yet." : message);
        setQuoting(false);
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [
    visible, pay?.mint, pay?.raw, payBase, outMint, owner, peridot,
    provider?.kind, provider?.address, selectedEvmTarget?.chainReference, selectedEvmTarget?.tokenAddress,
  ]);

  const review = isEvm
    ? (evmQuote ? {
        outAmount: evmQuote.amountOut,
        minOut: evmQuote.minOut,
        feeBps: evmQuote.feeBps,
        feeAmount: evmQuote.feeAmount,
        feeMint: evmQuote.feeToken,
        priceImpactPct: null as string | null,
        provider: evmQuote.provider,
        routeLabels: evmQuote.routeLabels,
      } : null)
    : (quote ? {
        outAmount: quote.outAmount,
        minOut: quote.minOut,
        feeBps: quote.feeBps,
        feeAmount: quote.feeAmount,
        feeMint: quote.feeMint,
        priceImpactPct: quote.priceImpactPct,
        provider: quote.provider,
        routeLabels: quote.routeLabels,
      } : null);
  const feeDecimals = review ? (review.feeMint === pay?.mint ? pay?.decimals ?? 0 : outDecimals) : 0;
  const feeSymbol = review ? (review.feeMint === pay?.mint ? pay?.symbol ?? "" : outSymbol) : "";

  const confirm = async () => {
    if (!review) return;
    setBusy(true);
    setError(null);
    try {
      if (provider?.kind === "evm" && evmQuote && selectedEvmTarget && provider.address) {
        const chain = (getCachedChains() ?? []).find((c) => c.namespace === "eip155" && c.reference === selectedEvmTarget.chainReference);
        const rpcUrl = chain?.rpcUrls?.[0];
        if (!rpcUrl) throw new Error("This chain has no RPC URL configured.");
        const address = provider.address;
        const hash = await swapWithEvmWallet({
          chainReference: selectedEvmTarget.chainReference,
          rpcUrl,
          providerCode: provider.providerCode,
          from: address,
          tokenIn: evmQuote.tokenIn,
          tokenOut: evmQuote.tokenOut,
          amountIn: evmQuote.amountIn,
          routerAddress: evmQuote.routerAddress,
          data: evmQuote.data,
          transactionValue: evmQuote.transactionValue,
        });
        const evm = { reference: selectedEvmTarget.chainReference, address };
        notifyWalletMutated([], evm);
        setEvmQuote(null);
        setQuote(null);
        setReviewing(false);
        onClose();
        toast.success("Swap submitted", { description: `Receiving ${outSymbol} on ${selectedEvmTarget.chainName}` });
        void waitForEvmTransaction(rpcUrl, hash, 60_000).then((ok) => {
          if (ok) notifyWalletMutated([], evm);
        });
      } else if (provider?.kind === "solana" && provider.address && quote) {
        const rpcUrl = solanaRpcUrl();
        if (!rpcUrl) throw new Error("Solana RPC is unavailable.");
        const address = provider.address;
        const signature = await swapWithPhantom({ rpcUrl, from: address, calls: quote.calls, lookupTables: quote.lookupTables });
        notifyWalletMutated([address]);
        onClose();
        toast.success("Swap submitted", { description: `Receiving ${outSymbol} in ${provider.label}` });
        // Refresh once more after the external wallet transaction confirms.
        void waitForSignature(rpcUrl, signature).then((ok) => {
          if (ok) notifyWalletMutated([address]);
        });
      } else if (quote) {
        const res = await peridot.wallet.executeBatch({ calls: quote.calls, quoteId: quote.quoteId });
        notifyWalletMutated([]);
        onClose();
        toast.success(res.status === "confirmed" ? "Swap confirmed" : "Swap submitted");
      }
      setQuote(null);
      setReviewing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Swap failed");
    } finally {
      setBusy(false);
    }
  };

  const footer = !hasTarget ? undefined : reviewing ? (
    <div className="flex flex-col gap-2">
      <UIButton title={busy ? (provider?.kind === "peridot" ? "Waiting for passkey…" : "Waiting for wallet…") : mode === "swap" ? "Approve & swap" : "Approve & buy"} variant="primary" disabled={busy} onPress={() => void confirm()} />
      <UIButton title="Cancel" onPress={() => setReviewing(false)} disabled={busy} />
    </div>
  ) : (
    <UIButton
      title={quoting ? "Loading quote…" : "Review"}
      variant="primary"
      disabled={!review || quoting || busy}
      onPress={() => setReviewing(true)}
    />
  );

  return (
    <BottomSheet
      visible={visible}
      title={mode === "swap" ? "Swap" : `Buy ${outName}`}
      onClose={onClose}
      onBack={reviewing ? () => { if (!busy) setReviewing(false); } : undefined}
      backLabel={mode === "swap" ? "Back to Swap" : "Back to Buy"}
      closeDisabled={busy}
      footer={visible ? footer : undefined}
    >
      {!hasTarget ? (
        <p className="font-sans text-sm text-muted-foreground">Buy is not available for this token on a supported chain yet.</p>
      ) : reviewing && review && pay ? (
        <>
          <h2 id="buy-review" tabIndex={-1} className="text-xl font-semibold text-foreground">Review purchase</h2>
          <p className="text-xs text-muted-foreground">
            Buy {displayUnits(review.outAmount, outDecimals)} {outSymbol} with {payHuman ? `${displayUnits(humanForUnits(payHuman, pay.decimals), 0)} ${pay.symbol}` : pay.symbol}. Nothing is signed until you approve below.
          </p>
          <p className="break-all font-sans text-[11px] text-muted-foreground">
            Receive token: {outName} ({outSymbol}) · {isEvm ? selectedEvmTarget?.tokenAddress : outMint}{isEvm && selectedEvmTarget ? ` on ${selectedEvmTarget.chainName}` : ""}
          </p>
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-elevated p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Receive</span>
              <span className="font-sans text-sm text-foreground">{displayUnits(review.outAmount, outDecimals)} {outSymbol}</span>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Fee ({review.feeBps / 100}%)</span>
              <span className="font-sans text-sm text-foreground">{displayUnits(review.feeAmount, feeDecimals)} {feeSymbol}</span>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Min received</span>
              <span className="font-sans text-sm text-foreground">{displayUnits(review.minOut, outDecimals)} {outSymbol}</span>
            </div>
            {review.priceImpactPct && (
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-sans text-sm text-muted-foreground">Price impact</span>
                <span className="font-sans text-sm text-foreground">{review.priceImpactPct}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="font-sans text-sm text-muted-foreground">Provider</span>
              <SwapBrandBadge brand={swapProviderBrand(review.provider)} />
            </div>
            {review.routeLabels.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="font-sans text-xs text-muted-foreground">Route</span>
                <SwapRouteBadges labels={review.routeLabels} />
              </div>
            )}
          </div>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </>
      ) : providerChoices.length === 0 ? (
        <p className="font-sans text-sm text-muted-foreground">
          {isEvm ? "No linked EVM wallet is available to pay from." : "No Solana balance available to pay from."}
        </p>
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
              {provider?.label}{isEvm && selectedEvmTarget ? ` · ${selectedEvmTarget.chainName}` : ""}{walletAddress ? ` · ${shortMint(walletAddress)}` : ""}
            </span>
            {isEvm && evmTargets && evmTargets.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {evmTargets.map((target) => (
                  <Pressable
                    key={target.chainReference}
                    onPress={() => {
                      setEvmChainRef(target.chainReference);
                      setPayMint("");
                    }}
                    accessibilityLabel={`Use ${target.chainName}`}
                    accessibilityState={{ selected: selectedEvmTarget?.chainReference === target.chainReference }}
                    className="rounded-md"
                  >
                    <span className={`flex items-center rounded-md border px-2.5 py-1 font-sans text-xs font-medium ${selectedEvmTarget?.chainReference === target.chainReference ? "border-border bg-elevated text-foreground" : "border-line text-muted-foreground hover:bg-hover"}`}>
                      {target.chainName}
                    </span>
                  </Pressable>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 focus-within:border-foreground">
            <span className="font-sans text-sm text-muted-foreground">
              {directPay ? `Pay with ${pay?.symbol ?? ""}` : mode === "swap" ? "Receive" : "Buy"}
            </span>
            <label htmlFor="buy-amount" className="flex cursor-text items-baseline gap-2">
              {fiatView && !directPay && currency === "USD" && (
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
                aria-label={directPay ? `Amount (${pay?.symbol ?? ""})` : fiatView ? `Amount (${currency})` : `Amount (${outSymbol})`}
                value={fiatView && !directPay ? fiatText : buyAmount}
                onChangeText={fiatView && !directPay
                  ? (text) => { setFiatText(text); setBuyAmount(tokenFromFiat(text)); }
                  : setBuyAmount}
                decimals={directPay ? Math.min(pay?.decimals ?? 18, 9) : fiatView ? (currency === "IDR" ? 0 : 6) : Math.min(outDecimals, 9)}
                className="w-auto min-w-0 field-sizing-content border-0 bg-transparent px-0 py-0 font-sans text-5xl font-semibold leading-none tabular-nums outline-none! [--placeholder:var(--color-foreground)]"
              />
              <span className="font-sans text-5xl font-semibold leading-none text-muted-foreground">
                {directPay ? pay?.symbol : fiatView ? (currency === "IDR" ? "IDR" : "") : outSymbol}
              </span>
            </label>
            {!directPay ? (
              <Pressable onPress={switchUnit} className="self-start" accessibilityLabel={`Switch to ${fiatView ? outSymbol : currency}`}>
                <span className="flex items-center gap-1 font-sans text-sm tabular-nums text-muted-foreground hover:text-foreground">
                  {otherReading}
                  <ArrowDownUp className="size-4" aria-hidden />
                </span>
              </Pressable>
            ) : (
              <span className="font-sans text-xs text-muted-foreground">Price unavailable — enter the amount to pay.</span>
            )}
            <div className="flex items-center gap-3">
              <CoinIcon symbol={outSymbol} image={outImage} badge={outputBadge} />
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
                  const maxPay = isEvm
                    ? BigInt(pay.raw)
                    : spendableBaseUnits(pay.raw, {
                        isSol: pay.mint === SOL_MINT,
                        reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS,
                      });
                  if (maxPay <= 0n) return;
                  if (directPay) {
                    setBuyAmount(humanForUnits(Number(maxPay) / 10 ** pay.decimals, pay.decimals));
                    setFiatText("");
                    return;
                  }
                  const fullValue = payPrice === null ? null : payPrice * (Number(maxPay) / 10 ** pay.decimals);
                  if (fullValue === null) return;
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
                {quoting ? "Quoting…" : review ? `${displayUnits(review.outAmount, outDecimals)} ${outSymbol}` : "—"}
              </span>
            </div>
            {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          </div>
        </>
      ) : (
        <p className="font-sans text-sm text-muted-foreground">
          {isEvm ? `No EVM balance available on ${selectedEvmTarget?.chainName ?? "this chain"} to pay from.` : "No balance available to pay from."}
        </p>
      )}
    </BottomSheet>
  );
}
