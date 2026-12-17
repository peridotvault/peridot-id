import { useEffect, useMemo, useRef, useState } from "react";
import type { RegistryToken } from "@peridotvault/pid-types";
import { Section, SectionHead } from "../../../shared/components/ui/Section";
import { PushHeader } from "../../../shared/components/ui/PushHeader";
import { Card } from "../../../shared/components/ui/Card";
import { NumberField } from "../../../shared/components/ui/NumberField";
import { TextField } from "../../../shared/components/ui/TextField";
import { BottomSheet } from "../../../shared/components/ui/BottomSheet";
import { ListRow } from "../../../shared/components/ui/ListRow";
import { Pressable } from "../../../shared/components/ui/Pressable";
import { UIButton } from "../../../shared/components/ui/UIButton";
import { toast } from "../../../shared/components/ui/Toast";
import { usePeridot } from "../../../shared/app/AppContext";
import { getCachedChains } from "../../../shared/data/selectedChains";
import { getNetworkMode } from "../../../shared/data/networkMode";
import {
  EVM_NATIVE_TOKEN,
  SUPPORTED_EVM_SWAP_REFERENCES,
  requestEvmSwapQuote,
  type EvmSwapQuote,
} from "../../../shared/data/swap";
import { notifyWalletMutated } from "../../../shared/data/walletRefresh";
import { cn } from "../../../shared/styles/cn";
import { CoinIcon, type CoinBadge } from "./CoinHoldings";
import { ProviderTabs } from "./ProviderTabs";
import { ArrowDownUp, ChevronDown } from "../../../shared/components/icons";
import { fromUnits } from "../utils/units";
import { displayUnits } from "../utils/swapTokens";
import { evmSwapCatalog, hasPositiveRaw, type EvmSwapToken } from "../utils/evmSwapTokens";
import { swapWithEvmWallet, waitForEvmTransaction } from "../utils/externalSend";
import type { SendProvider } from "../utils/sendProviders";
import type { Coin } from "../utils/coins";

const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function TokenButton({
  token,
  label,
  onPress,
  badge,
}: {
  token: EvmSwapToken | null;
  label: string;
  onPress: () => void;
  badge?: CoinBadge;
}) {
  return (
    <Pressable onPress={onPress} accessibilityLabel={token ? `${label}, ${token.symbol}` : label} className="shrink-0 rounded-xl">
      <div className="flex h-11 items-center gap-2 rounded-xl border border-border bg-elevated px-3 hover:bg-hover">
        {token && <CoinIcon symbol={token.symbol} image={token.image} className="h-7 w-7" badge={badge} />}
        <span className="font-sans text-base font-semibold text-foreground">{token?.symbol ?? "Select token"}</span>
        <ChevronDown size={18} aria-hidden="true" className="text-muted-foreground" />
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

export function EvmSwap({
  provider,
  coins,
  providers,
  activeKey,
  onSelectProvider,
  onDone,
}: {
  provider: SendProvider;
  coins: Coin[];
  providers: SendProvider[];
  activeKey: string;
  onSelectProvider: (key: string) => void;
  onDone: () => void;
}) {
  const { peridot } = usePeridot();
  const network = getNetworkMode();
  const chains = useMemo(
    () =>
      (getCachedChains() ?? [])
        .filter(
          (c) =>
            c.namespace === "eip155"
            && c.isTestnet === (network === "testnet")
            && SUPPORTED_EVM_SWAP_REFERENCES.has(c.reference),
        )
        .sort((a, b) => (a.reference === "56" ? -1 : b.reference === "56" ? 1 : a.name.localeCompare(b.name))),
    [network],
  );
  const [chainRef, setChainRef] = useState("");
  const chain = chains.find((c) => c.reference === chainRef) ?? chains[0] ?? null;
  const chainBadge: CoinBadge | undefined = chain
    ? { label: chain.name, image: chain.logoUrl ?? undefined }
    : undefined;
  const [registry, setRegistry] = useState<RegistryToken[]>([]);
  const [sellAddress, setSellAddress] = useState("");
  const [buyAddress, setBuyAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<EvmSwapQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<"sell" | "buy" | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const gen = useRef(0);

  useEffect(() => {
    if (chain && chain.reference !== chainRef) setChainRef(chain.reference);
  }, [chain, chainRef]);

  useEffect(() => {
    if (!chain) {
      setRegistry([]);
      return;
    }
    let alive = true;
    peridot
      .get<RegistryToken[]>(`/v1/tokens?namespace=eip155&reference=${encodeURIComponent(chain.reference)}`)
      .then((res) => {
        if (alive && res.ok && Array.isArray(res.data)) setRegistry(res.data as RegistryToken[]);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [peridot, chain]);

  useEffect(() => {
    setSellAddress("");
    setBuyAddress("");
    setAmount("");
    setQuote(null);
    setError(null);
    setPicker(null);
    setPickerOpen(false);
  }, [chain?.reference]);

  const catalog = useMemo(
    () => (chain ? evmSwapCatalog(coins, provider.match, chain, registry) : []),
    [coins, provider, chain, registry],
  );
  const sellTokens = useMemo(() => catalog.filter(hasPositiveRaw), [catalog]);
  const sell =
    catalog.find((t) => t.address === sellAddress && hasPositiveRaw(t))
    ?? sellTokens[0]
    ?? null;
  const buyOptions = useMemo(
    () => catalog.filter((t) => t.address !== sell?.address),
    [catalog, sell?.address],
  );
  const buy =
    buyOptions.find((t) => t.address === buyAddress)
    ?? buyOptions.find((t) => t.symbol === "USDT")
    ?? buyOptions.find((t) => t.symbol === "USDC")
    ?? buyOptions[0]
    ?? null;
  const pickerOptions = picker === "sell" ? sellTokens : buyOptions;

  useEffect(() => {
    const current = ++gen.current;
    setQuote(null);
    setError(null);
    if (!chain || !sell || !buy || !amount || !provider.address) {
      setQuoting(false);
      return;
    }
    let base: bigint;
    try {
      base = BigInt(fromUnits(amount, sell.decimals));
      if (base <= 0n) {
        setQuoting(false);
        return;
      }
      if (base > BigInt(sell.raw || "0")) {
        setError("Insufficient balance");
        setQuoting(false);
        return;
      }
    } catch {
      setQuoting(false);
      return;
    }
    setQuoting(true);
    const timer = setTimeout(() => {
      requestEvmSwapQuote(peridot, {
        chainReference: chain.reference,
        tokenIn: sell.address,
        tokenOut: buy.address,
        amountIn: base.toString(),
        slippageBps: 100,
        owner: provider.address!,
      })
        .then((q) => {
          if (current === gen.current) {
            setQuote(q);
            setQuoting(false);
          }
        })
        .catch((e) => {
          if (current !== gen.current) return;
          setError(e instanceof Error ? e.message : "Swap quote unavailable");
          setQuoting(false);
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [chain, sell, buy, amount, provider.address, peridot]);

  const chooseToken = (token: EvmSwapToken) => {
    if (picker === "sell") {
      setSellAddress(token.address);
      if (buyAddress === token.address) setBuyAddress("");
    } else {
      setBuyAddress(token.address);
    }
    setAmount("");
    setPickerOpen(false);
  };

  const flip = () => {
    if (!sell || !buy || !hasPositiveRaw(buy)) return;
    setSellAddress(buy.address);
    setBuyAddress(sell.address);
    setAmount("");
  };

  const confirm = async () => {
    if (!quote || !sell || !buy || !chain || !provider.address) return;
    const rpcUrl = chain.rpcUrls?.[0];
    if (!rpcUrl) {
      setError("This chain has no RPC URL configured.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const hash = await swapWithEvmWallet({
        chainReference: chain.reference,
        rpcUrl,
        providerCode: provider.providerCode,
        from: provider.address,
        tokenIn: quote.tokenIn,
        tokenOut: quote.tokenOut,
        amountIn: quote.amountIn,
        routerAddress: quote.routerAddress,
        data: quote.data,
        transactionValue: quote.transactionValue,
      });
      const evm = { reference: chain.reference, address: provider.address };
      notifyWalletMutated([], evm);
      setQuote(null);
      setAmount("");
      onDone();
      toast.success("Swap submitted", { description: `Receiving ${buy.symbol} on ${chain.name}` });
      void waitForEvmTransaction(rpcUrl, hash, 60_000).then((ok) => {
        if (ok) notifyWalletMutated([], evm);
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Swap failed");
    } finally {
      setBusy(false);
    }
  };

  const filteredPicker = pickerOptions.filter((token) => {
    const q = query.trim().toLowerCase();
    return !q || `${token.symbol} ${token.name} ${token.address}`.toLowerCase().includes(q);
  });

  if (!chain) {
    return (
      <div className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="pt-0 pb-0">
            <PushHeader onBack={onDone} title="Swap" />
          </SectionHead>
        </Section>
        <Section>
          <SectionHead className="pt-0">
            <p className="font-sans text-sm text-muted-foreground">
              {network === "testnet"
                ? "EVM swaps are not available on testnets yet."
                : "No supported EVM chain is registered."}
            </p>
          </SectionHead>
        </Section>
      </div>
    );
  }

  const canSwap = Boolean(sell && buy && provider.address);
  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="flex flex-col gap-4 pt-0 pb-4">
          <PushHeader onBack={onDone} title="Swap" />
          {providers.length > 1 && (
            <ProviderTabs providers={providers} activeKey={activeKey} onSelect={onSelectProvider} a11yPrefix="Swap from" />
          )}
          <div className="flex flex-wrap gap-1.5">
            {chains.map((c) => (
              <Pressable
                key={c.reference}
                onPress={() => {
                  if (c.reference !== chain.reference) setChainRef(c.reference);
                }}
                accessibilityLabel={`Use ${c.name}`}
                accessibilityState={{ selected: c.reference === chain.reference }}
                className="rounded-md"
              >
                <span
                  className={cn(
                    "flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-sans text-xs font-medium",
                    c.reference === chain.reference
                      ? "border-border bg-elevated text-foreground"
                      : "border-line text-muted-foreground hover:bg-hover",
                  )}
                >
                  {c.name}
                </span>
              </Pressable>
            ))}
          </div>
        </SectionHead>
      </Section>

      <Section>
        <SectionHead className="flex flex-col gap-2 pb-6">
          <Card className="relative flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
            <span className="font-sans text-sm font-medium text-muted-foreground">Sell</span>
            <div className="flex items-center gap-3">
              <NumberField
                aria-label={`Sell amount (${sell?.symbol ?? ""})`}
                value={amount}
                onChangeText={setAmount}
                decimals={sell?.decimals ?? 18}
                placeholder="0"
                editable={canSwap}
                className="min-w-0 flex-1 border-0 bg-transparent px-0 py-0 text-4xl font-medium leading-[1.2] tabular-nums"
              />
              <TokenButton
                token={sell}
                label="Select token to sell"
                badge={chainBadge}
                onPress={() => {
                  setPicker("sell");
                  setPickerOpen(true);
                  setQuery("");
                }}
              />
            </div>
            <span className="min-w-0 truncate font-sans text-xs tabular-nums text-muted-foreground">
              Balance: {sell?.balance ?? "0"} {sell?.symbol ?? ""} · {chain.name} · {provider.label}
              {provider.address ? ` · ${shortAddress(provider.address)}` : ""}
            </span>
          </Card>

          <div className="relative z-10 -my-3 flex justify-center">
            <Pressable
              onPress={flip}
              accessibilityLabel="Switch sell and buy tokens"
              accessibilityState={{ disabled: !buy || !hasPositiveRaw(buy) }}
              className="rounded-xl"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border-4 border-background bg-elevated hover:bg-hover">
                <ArrowDownUp size={18} aria-hidden="true" className="text-foreground" />
              </div>
            </Pressable>
          </div>

          <Card className="relative flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
            <span className="font-sans text-sm font-medium text-muted-foreground">Buy</span>
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate font-sans text-4xl font-medium leading-[1.2] tabular-nums text-foreground">
                {quoting ? "…" : quote && buy ? displayUnits(quote.amountOut, buy.decimals) : "0"}
              </span>
              <TokenButton
                token={buy}
                label="Select token to buy"
                badge={chainBadge}
                onPress={() => {
                  setPicker("buy");
                  setPickerOpen(true);
                  setQuery("");
                }}
              />
            </div>
            <span className="min-w-0 truncate font-sans text-xs tabular-nums text-muted-foreground">
              Balance: {buy?.balance ?? "0"} {buy?.symbol ?? ""} · {chain.name}
            </span>
          </Card>

          {quoting && <p className="mt-2 font-sans text-xs text-muted-foreground">Fetching quote…</p>}
          {error && <p role="alert" className="mt-2 font-sans text-sm text-danger">{error}</p>}

          {quote && sell && buy && (
            <Card className="mt-2 flex flex-col gap-2 rounded-xl p-4">
              <SummaryRow
                label={`Fee (${quote.feeBps / 100}%)`}
                value={`${displayUnits(quote.feeAmount, sell.decimals)} ${sell.symbol}`}
              />
              <SummaryRow
                label="Minimum received"
                value={`${displayUnits(quote.minOut, buy.decimals)} ${buy.symbol}`}
              />
              {quote.routeLabels.length > 0 && (
                <SummaryRow label="Route" value={quote.routeLabels.join(" · ")} />
              )}
              <p className="font-sans text-xs text-muted-foreground">
                Network gas is paid by {provider.label} when it signs.
              </p>
            </Card>
          )}

          <div className="mt-2 flex flex-col">
            <UIButton
              title={busy ? "Waiting for wallet…" : "Review & Swap"}
              variant="primary"
              disabled={busy || quoting || !quote || !canSwap}
              className="min-h-12 rounded-xl"
              onPress={() => void confirm()}
            />
          </div>
        </SectionHead>
      </Section>

      <BottomSheet visible={pickerOpen} title={picker === "sell" ? "Select token to sell" : "Select token to buy"} onClose={() => setPickerOpen(false)}>
        <TextField
          aria-label="Search tokens"
          value={query}
          onChangeText={setQuery}
          placeholder="Search token or contract"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <p className="pb-2 pl-1 font-sans text-xs text-muted-foreground">
          Trading on {chain.name} — only {chain.nativeSymbol} and {chain.name} tokens are listed.
        </p>
        <div className="-mx-6 flex flex-col">
          {filteredPicker.length === 0 ? (
            <p className="px-6 py-3 font-sans text-sm text-muted-foreground">
              {query.trim() ? `No token matches “${query.trim()}”.` : "No token available."}
            </p>
          ) : (
            filteredPicker.map((token) => (
              <ListRow
                key={token.address}
                onPress={() => chooseToken(token)}
                accessibilityLabel={`Select ${token.symbol}`}
              >
                <CoinIcon symbol={token.symbol} image={token.image} badge={chainBadge} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-sans text-sm font-medium text-foreground">{token.symbol}</span>
                  <span className="truncate font-sans text-xs text-muted-foreground">
                    {token.name} · {token.address === EVM_NATIVE_TOKEN ? "Native" : shortAddress(token.address)}
                  </span>
                </div>
                {hasPositiveRaw(token) ? (
                  <span className="shrink-0 font-sans text-sm tabular-nums text-muted-foreground">{token.balance}</span>
                ) : null}
              </ListRow>
            ))
          )}
        </div>
      </BottomSheet>
    </div>
  );

}
