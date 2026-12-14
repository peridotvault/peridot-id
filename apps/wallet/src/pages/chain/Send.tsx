import { confirm } from "@ui-sdk/react/alert-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LinkedWallet } from "@peridotvault/pid-types";
import {
  FeeApprovalDeniedError,
  classifyFeeFailure,
  shortfallMessage,
  type NormalizedFeeQuote,
} from "@peridotvault/pid-sdk-js";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { TextField } from "../../shared/components/ui/TextField";
import { NumberField } from "../../shared/components/ui/NumberField";
import { BottomSheet } from "../../shared/components/ui/BottomSheet";
import { ListRow } from "../../shared/components/ui/ListRow";
import { Pressable } from "../../shared/components/ui/Pressable";
import { ProviderTabs } from "../../feat/chain/components/ProviderTabs";
import { usePeridot } from "../../shared/app/AppContext";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { UIButton } from "../../shared/components/ui/UIButton";
import { Label } from "../../shared/components/ui/Label";
import { cachedRead, peekCached } from "../../shared/data/apiCache";
import { getCachedChains } from "../../shared/data/selectedChains";
import { getNetworkMode, isNetworkSwitching } from "../../shared/data/networkMode";
import { useNetworkMode } from "../../shared/hooks/useNetworkMode";
import { sendDestinationError } from "../../feat/chain/utils/solanaAddress";
import { StackedLogo } from "../../feat/chain/components/CoinHoldings";
import { ArrowDownUp } from "../../shared/components/icons";
import { SkeletonBlock, SkeletonStatus } from "../../shared/components/ui/Skeleton";
import { FeePanel } from "../../feat/chain/components/FeePanel";
import { gateFeeApproval } from "../../feat/chain/utils/feeReview";
import { formatSendReceipt } from "../../feat/chain/utils/sendReceipt";
import { SOL_COIN_KEY, type InsightSnapshot } from "../../feat/chain/utils/coins";
import { buildSendProviders, sendTokensFor, type SendProvider, type SendToken } from "../../feat/chain/utils/sendProviders";
import { couldSignWith, sendWithMetaMask, sendWithPhantom } from "../../feat/chain/utils/externalSend";
import { fromUnits } from "../../feat/chain/utils/units";
import { formatAmount } from "../../shared/data/currency";
import { parseAmountInput } from "../../shared/data/numberInput";
import { priceInCurrency } from "../../shared/data/market";
import {
  FIRST_ACTION_APPROVE_TITLE,
  FIRST_ACTION_REVIEW_NOTICE,
  FIRST_ACTION_SENDING_COPY,
  SETUP_PROGRESS_COPY,
  ensureAccountAndActivate,
  isFirstActionQuote,
  isNotActivatedError,
} from "../../feat/chain/utils/firstAction";
import { useQuoteCountdown } from "../../feat/chain/hooks/useQuoteCountdown";
import { play, startLoop, stopLoop } from "../../shared/sfx/player";
import { toast } from "../../shared/components/ui/Toast";

/** Map API failures to user-facing copy (mirrors FiatTransfer). */
function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // Wallet rejection (EIP-1193 code 4001) reads as one sentence, not a dump.
  if ((e as { code?: number } | null)?.code === 4001 || /user denied|user rejected|declined/i.test(msg)) {
    return "Request cancelled in your wallet.";
  }
  if (/503|disabled|frozen|unavailable/i.test(msg)) {
    return "Sends are temporarily unavailable. Try again later.";
  }
  return msg;
}

/** Taxonomy-first error copy (ANT-557, spec E3); falls back to friendly(). */
function failureCopy(
  e: unknown,
  ctx: { quote: NormalizedFeeQuote | null; asset: string; valueBaseUnits: string | null; balanceBaseUnits: string | null },
): string {
  if (e instanceof FeeApprovalDeniedError) {
    return "Approval cancelled — nothing was signed and no fee was charged.";
  }
  const failure = classifyFeeFailure(e);
  if (failure.code === "INSUFFICIENT_FUNDS" && ctx.quote && ctx.asset === "SOL" && ctx.valueBaseUnits != null && ctx.balanceBaseUnits != null) {
    try {
      return shortfallMessage({
        balanceBaseUnits: ctx.balanceBaseUnits,
        valueBaseUnits: ctx.valueBaseUnits,
        totalFeeBaseUnits: ctx.quote.totalFee,
        decimals: 9,
        symbol: "SOL",
      });
    } catch {
      // Fall through to the generic taxonomy body.
    }
  }
  if (failure.code !== "UNKNOWN") return `${failure.title}: ${failure.body}`;
  return friendly(e);
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Destination error for the picked provider, or null when sendable. */
function destinationError(provider: SendProvider, to: string): string | null {
  if (provider.kind !== "evm") return sendDestinationError(to);
  if (!to.trim()) return "Enter a destination address.";
  return EVM_ADDRESS.test(to.trim()) ? null : "That doesn't look like an EVM address (0x + 40 hex characters).";
}

const isSol = (token: SendToken) => token.mint === SOL_COIN_KEY;

/** The withdraw `asset` for a token: "SOL", or its SPL mint. */
function withdrawAsset(token: SendToken): string {
  return isSol(token) ? "SOL" : token.mint;
}

/** RPC the built Solana transfer points at (same network this wallet is on). */
function solanaRpcUrl(): string | null {
  const testnet = getNetworkMode() === "testnet";
  const chain = (getCachedChains() ?? []).find((c) => c.namespace === "solana" && c.isTestnet === testnet);
  return chain?.rpcUrls?.[0] ?? null;
}

type Phase = "entry" | "quoting" | "review" | "sending" | "activating";

export function Send({
  onDone,
  snapshot,
}: {
  onDone: () => void;
  /** Home's loaded portfolio (the same rows, currency and rates the wallet shows). */
  snapshot: InsightSnapshot | null;
}) {
  const coins = snapshot?.coins ?? null;
  const { peridot } = usePeridot();
  // Block signing while a network switch propagates (ANT-15 req 3) — the
  // request must never land on the wrong chain mid-transition.
  const net = useNetworkMode();
  const currency = snapshot?.currency ?? "IDR";
  const rates = snapshot?.rates ?? null;
  // Cache first: Home already read this list, so the tab row is complete on the
  // first paint instead of flashing the smart account alone.
  const [wallets, setWallets] = useState<LinkedWallet[]>(() => peekCached<LinkedWallet[]>("auth.wallets") ?? []);
  const [walletsReady, setWalletsReady] = useState(() => peekCached<LinkedWallet[]>("auth.wallets") !== null);
  const [providerKey, setProviderKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // The drawer's coin. `open` is separate so the exit animation still has
  // content to paint after the close starts.
  const [picked, setPicked] = useState<SendToken | null>(null);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  // The unit the field takes. Both readings edit the same send: the fiat one
  // is converted to tokens on every keystroke (`tokenFromFiat`).
  const [fiatView, setFiatView] = useState(false);
  const [fiatText, setFiatText] = useState("");
  const [phase, setPhase] = useState<Phase>("entry");
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Non-blocking policy notice (ANT-736 NFR-6): present when the signed
  // fee-policy version trails the active policy by one. The send settled
  // fine — this only says the next quote will use a newer policy.
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);
  // Review-step state: the exact quote the SDK will sign (single-quote
  // continuity — the panel and the ceremony share one quote object).
  const [reviewQuote, setReviewQuote] = useState<NormalizedFeeQuote | null>(null);
  const [reviewValue, setReviewValue] = useState<string | null>(null);
  const [reviewBalance, setReviewBalance] = useState<string | null>(null);
  // First-action (ANT-731 WS4): the first send also sets up the on-chain
  // account — no separate user step. Detected best-effort before quoting
  // (local activation view) and confirmed by the quote envelope (WS1 §7.1).
  const [firstAction, setFirstAction] = useState(false);
  // Pre-lazy backends refuse the submit ("must be activated"); the flow then
  // runs the passkey-signed setup inline and retries exactly once.
  const setupRetriedRef = useRef(false);
  const decisionRef = useRef<((ok: boolean) => void) | null>(null);
  // The catch path runs in the closure of the render that started the send —
  // render state is stale by then, so the error context lives in a ref.
  const reviewRef = useRef<{ quote: NormalizedFeeQuote | null; value: string | null; balance: string | null }>({
    quote: null,
    value: null,
    balance: null,
  });
  // The submit closure outlives the render that opened the drawer, so the coin
  // and the provider it submits for live in refs too.
  const pickedRef = useRef<SendToken | null>(null);
  const providerRef = useRef<SendProvider | null>(null);

  // Live expiry for Approve gating (the panel owns the countdown display;
  // this tick re-renders the gate every second).
  const countdown = useQuoteCountdown(reviewQuote);

  // Linked wallets: the external tabs' addresses (send-from), same cached read
  // Home uses. A failure just means no external tabs.
  useEffect(() => {
    let alive = true;
    cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.auth.wallets())
      .then((res) => {
        if (!alive) return;
        setWallets(Array.isArray(res) ? (res as LinkedWallet[]) : []);
        setWalletsReady(true);
      })
      // A failed read means no external tabs, not a page stuck on the skeleton.
      .catch(() => {
        if (alive) setWalletsReady(true);
      });
    return () => {
      alive = false;
    };
  }, [peridot]);

  const providers = useMemo(() => buildSendProviders(coins ?? [], wallets), [coins, wallets]);
  const provider = providers.find((p) => p.key === providerKey) ?? providers[0];
  const sendable = useMemo(
    () => (provider ? sendTokensFor(coins ?? [], provider.match) : []),
    [coins, provider],
  );
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sendable;
    return sendable.filter((c) => c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q));
  }, [sendable, query]);

  // The submit closure runs from the drawer, which is rendered by a later
  // render than the one that opened it — the signer it must use lives in a ref.
  useEffect(() => {
    providerRef.current = provider ?? null;
  }, [provider]);

  // ANT-341 FR1: move focus to the error on failed submit (SR + keyboard).
  useEffect(() => {
    if (error) document.getElementById("send-error")?.focus?.();
  }, [error]);

  // Focus the review heading when the fee panel appears (SR + keyboard).
  useEffect(() => {
    if (phase === "review") document.getElementById("send-review")?.focus?.();
  }, [phase]);

  // Unmount while a decision is pending = denial (fail closed, nothing signs).
  useEffect(
    () => () => {
      decisionRef.current?.(false);
      decisionRef.current = null;
      stopLoop("send");
    },
    [],
  );

  const ctxForError = () => ({
    quote: reviewRef.current.quote,
    asset: pickedRef.current ? withdrawAsset(pickedRef.current) : "SOL",
    valueBaseUnits: reviewRef.current.value,
    balanceBaseUnits: reviewRef.current.balance,
  });

  const clearReview = () => {
    setReviewQuote(null);
    setReviewValue(null);
    setReviewBalance(null);
    reviewRef.current = { quote: null, value: null, balance: null };
    setFirstAction(false);
    setupRetriedRef.current = false;
  };

  const closeDrawer = () => {
    if (phase === "review") cancelReview();
    decisionRef.current = null;
    stopLoop("send");
    setOpen(false);
    setPhase("entry");
    setAmount("");
    setTo("");
    setFiatView(false);
    setFiatText("");
    clearReview();
  };

  const openToken = (token: SendToken) => {
    setError(null);
    setResult(null);
    setPolicyNotice(null);
    setAmount("");
    setTo("");
    clearReview();
    setPhase("entry");
    setFiatView(false);
    setFiatText("");
    setPicked(token);
    pickedRef.current = token;
    setOpen(true);
  };

  /** Send failures go to the app toast; inline `error` is for field validation. */
  const failed = (copy: string) => {
    setError(null);
    toast.error("Send failed", { description: copy });
  };

  /** External wallets sign their own transfer; nothing here is quoted or sponsored. */
  const sendExternal = async (baseUnits: string) => {
    const coin = pickedRef.current;
    const from = providerRef.current;
    if (!coin || !from?.address) return;
    const symbol = coin.symbol;
    const human = `${amount} ${symbol}`;
    setPhase("sending");
    startLoop("send");
    try {
      const mint = isSol(coin) ? undefined : coin.mint;
      let signature: string;
      if (from.kind === "solana") {
        const rpcUrl = solanaRpcUrl();
        if (!rpcUrl) throw new Error("No Solana RPC for this network — switch network and try again.");
        signature = await sendWithPhantom({ rpcUrl, from: from.address, to: to.trim(), amount: baseUnits, mint });
      } else {
        const [, reference, contract] = (mint ?? "").split(":");
        if (!reference) throw new Error("This token has no chain — reload and try again.");
        signature = await sendWithMetaMask({ reference, from: from.address, to: to.trim(), amount: baseUnits, contract });
      }
      setResult(`Sent ${human} from ${from.label}.\nTransaction: ${signature}`);
      play("sent");
      closeDrawer();
    } catch (e) {
      setPhase("entry");
      failed(friendly(e));
      play("failed");
    } finally {
      stopLoop("send");
    }
  };

  const send = async () => {
    const coin = pickedRef.current;
    const from = providerRef.current;
    if (!coin || !from) return;
    setError(null);
    setResult(null);
    setPolicyNotice(null);
    if (isNetworkSwitching()) {
      setError("Network is switching — wait a moment, then try again.");
      return;
    }
    const destError = destinationError(from, to);
    if (destError) {
      setError(destError);
      return;
    }
    let lamports: string;
    try {
      lamports = fromUnits(amount, coin.decimals);
    } catch {
      setError("Enter an amount greater than 0.");
      return;
    }
    if (BigInt(lamports) <= 0n) {
      setError("Enter an amount greater than 0.");
      return;
    }
    if (BigInt(lamports) > BigInt(coin.raw)) {
      setError(`Amount exceeds your ${from.label} ${coin.symbol} balance.`);
      return;
    }
    if (from.kind !== "peridot") {
      await sendExternal(lamports);
      return;
    }
    const asset = withdrawAsset(coin);
    try {
      setPhase("quoting");
      startLoop("send");
      // Best-effort first-action detection (fail-open: unreadable status
      // takes the normal path; the quote envelope + the setup-and-retry
      // below still cover a first send).
      const first = await peridot.wallet
        .activation()
        .then((act) => !(typeof act === "object" && act !== null && "statusCode" in act) && act.status !== "active")
        .catch(() => false);
      setFirstAction(first);
      // Balance is display-only here (shortfall line + Approve gating); the
      // chain still enforces funds fail-closed at submit time. A token leg has
      // no SOL balance in this view, so the shortfall line stays hidden.
      const balanceBaseUnits = asset === "SOL" ? coin.raw : null;
      const res = await peridot.wallet.withdraw(
        { amount: lamports, asset, to: to.trim() },
        {
          // Pre-approval gate (ANT-557): the SDK fetched the quote and waits.
          // Show it, and resolve true only when the user approves the panel —
          // the passkey ceremony runs after, on this same quote.
          onQuote: async (quote) => {
            stopLoop("send");
            setReviewQuote(quote);
            setReviewValue(lamports);
            setReviewBalance(balanceBaseUnits);
            reviewRef.current = { quote, value: lamports, balance: balanceBaseUnits };
            setPhase("review");
            return new Promise<boolean>((resolve) => {
              decisionRef.current = resolve;
            });
          },
        },
      );
      decisionRef.current = null;
      // ANT-748: the receipt names the SETTLED network + PeridotID service legs
      // separately plus the total (pure 50% policy — no minima/floor math here,
      // just the attested legs). Fees are always lamports, whatever the asset.
      const receipt = formatSendReceipt({
        networkBaseUnits: res.networkFeeLamports,
        serviceBaseUnits: res.protocolFeeLamports,
        decimals: 9,
        symbol: "SOL",
      });
      const receiptCopy =
        `Sent and confirmed on-chain. Network fee ${receipt.networkFee} + ` +
        `service fee ${receipt.serviceFee} = total ${receipt.totalFee}, reimbursed from your balance.\nSignature: ${res.signature}`;
      // NFR-6: signed version one back — the send settled, the next quote
      // just uses a newer policy. Non-blocking notice, never an error.
      if (res.feePolicyWarning) setPolicyNotice(res.feePolicyWarning);
      if (res.status === "confirmed") {
        setResult(receiptCopy);
        play("sent");
      } else {
        // Server already waited ~8s; give it a few more before reporting pending.
        const outcome = await peridot.wallet.waitForConfirmation(res.signature, 6, 1200).catch(() => "pending");
        if (outcome === "confirmed") {
          setResult(receiptCopy);
          play("sent");
        } else if (outcome === "failed") {
          failed("The transaction failed on-chain — the Solana network rejected it. No funds were moved.");
          play("failed");
        } else {
          toast.warning("Transaction not confirmed", {
            description: "Submitted but not yet confirmed. Check your Activity in a moment — no funds were lost.",
          });
          play("pending");
        }
      }
      closeDrawer();
    } catch (e) {
      // ANT-333: friendly server-error mapping instead of a raw dump,
      // taxonomy-first (ANT-557 E3) so each failure class reads correctly.
      decisionRef.current = null;
      // Pre-lazy backend refusing a first send: run the passkey-signed setup
      // inline and retry once — still one flow, no separate user step.
      // (Lazy backends never hit this: the first submit already includes it.)
      if (isNotActivatedError(e) && !setupRetriedRef.current) {
        setupRetriedRef.current = true;
        setPhase("activating");
        setReviewQuote(null);
        reviewRef.current = { quote: null, value: null, balance: null };
        try {
          const setupWarning = await ensureAccountAndActivate(peridot);
          if (setupWarning) setPolicyNotice(setupWarning);
        } catch (setupError) {
          setPhase("entry");
          failed(setupError instanceof Error ? setupError.message : String(setupError));
          play("failed");
          return;
        }
        return send();
      }
      const copy = failureCopy(e, ctxForError());
      setPhase("entry");
      clearReview();
      // A cancelled passkey approval is not a failure — plain info toast.
      if (e instanceof FeeApprovalDeniedError) toast.info(copy);
      else failed(copy);
      play(e instanceof FeeApprovalDeniedError ? "cancelled" : "failed");
    } finally {
      stopLoop("send");
    }
  };

  const approve = () => {
    setError(null);
    setPhase("sending");
    startLoop("send");
    decisionRef.current?.(true);
    decisionRef.current = null;
  };

  const cancelReview = () => {
    decisionRef.current?.(false);
    decisionRef.current = null;
    // The onQuote denial rejects into send()'s catch, which reports the
    // cancellation copy and returns to the form.
  };

  // ANT-333: confirm before abandoning an in-flight send.
  const busy = phase === "quoting" || phase === "sending" || phase === "activating";
  const goBack = async () => {
    if (open) {
      if (busy && !(await confirm({
        title: "A send is in progress",
        description: "Leaving now abandons this send. The transaction may still land on chain.",
        confirmLabel: "Leave",
      }))) return;
      closeDrawer();
      return;
    }
    onDone();
  };

  const gate =
    reviewQuote != null && picked
      ? gateFeeApproval({
          quote: reviewQuote,
          asset: withdrawAsset(picked),
          valueBaseUnits: reviewValue,
          balanceBaseUnits: reviewBalance,
          nowMs: Date.now(),
        })
      : null;
  const approveBlocked = countdown.expired || gate == null || gate.ok === false;
  // First-action comes from the local pre-flight OR the quote envelope (WS1
  // §7.1) — either source shows the inclusion notice, never an extra step.
  const showFirstAction = firstAction || isFirstActionQuote(reviewQuote);
  const approveTitle = countdown.expired ? "Quote expired" : showFirstAction ? FIRST_ACTION_APPROVE_TITLE : "Approve & sign";
  const externalReady = provider?.kind === "peridot" || (provider ? couldSignWith(provider.kind) : false);

  const emptyCopy =
    sendable.length === 0
      ? `${provider?.label ?? "This provider"} holds no tokens in this view — set Home's provider picker to All providers to load them.`
      : `No token matches “${query.trim()}”.`;

  const pickedValue =
    picked && picked.priceUsd !== undefined
      ? priceInCurrency(picked.priceUsd, currency, rates) * (Number(picked.raw) / 10 ** picked.decimals)
      : null;
  // Currency price of one whole token, and what the typed token amount is
  // worth. Null when the market has no quote for this token.
  const price = picked && picked.priceUsd !== undefined ? priceInCurrency(picked.priceUsd, currency, rates) : null;
  const typedValue = price === null ? null : price * parseAmountInput(amount);
  /** Fiat entry → the token amount the chain spends (trailing zeros trimmed). */
  const tokenFromFiat = (text: string) => {
    const value = parseAmountInput(text);
    if (!picked || price === null || price <= 0 || value <= 0) return "";
    const tokens = (value / price).toFixed(Math.min(picked.decimals, 12));
    return tokens.includes(".") ? tokens.replace(/0+$/, "").replace(/\.$/, "") : tokens;
  };
  const switchUnit = () => {
    if (!fiatView) {
      const digits = currency === "IDR" ? 0 : 6;
      setFiatText(typedValue === null || typedValue === 0 ? "" : String(Number(typedValue.toFixed(digits))));
    }
    setFiatView(!fiatView);
    document.getElementById("send-amount")?.focus();
  };
  // The other unit's reading, always shown under the field (0 when empty).
  const otherReading = fiatView
    ? `${amount || "0"} ${picked?.symbol ?? ""}`
    : typedValue === null
      ? "—"
      : formatAmount(typedValue, currency);
  const footer = !open ? undefined : phase === "review" ? (
    <div className="flex flex-col gap-2">
      <UIButton title={approveTitle} onPress={approve} disabled={approveBlocked} variant="primary" />
      <UIButton title="Cancel" onPress={cancelReview} />
    </div>
  ) : phase === "entry" ? (
    <UIButton
      title={provider?.kind === "peridot" ? "Review fees" : `Send with ${provider?.label ?? "wallet"}`}
      onPress={send}
      disabled={!to || !amount || net.switching || !externalReady}
      variant="primary"
    />
  ) : undefined;

  // Skeleton while the portfolio is being read: Home flags the fetch itself
  // (`loading`), because a cached snapshot is non-null long before it is done.
  // A failed read clears the flag, so the page cannot pin on the skeleton.
  if (snapshot === null || snapshot.loading === true || !walletsReady) {
    return (
      <SkeletonStatus label="Loading your tokens" className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="pt-0 flex flex-col gap-4 pb-4">
            <PushHeader onBack={goBack} title="Send" />
            <SkeletonBlock className="h-12" />
            <div className="flex gap-2">
              <SkeletonBlock className="h-9 w-28 rounded-md" />
              <SkeletonBlock className="h-9 w-24 rounded-md" />
            </div>
          </SectionHead>
        </Section>
        <Section>
          <div className="flex flex-col gap-5 px-6 py-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <SkeletonBlock className="h-8 w-8 shrink-0 rounded-full" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <SkeletonBlock className="h-3.5 w-2/3" />
                  <SkeletonBlock className="h-3 w-1/3" />
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  <SkeletonBlock className="h-3.5 w-16" />
                  <SkeletonBlock className="h-3 w-10" />
                </div>
              </div>
            ))}
          </div>
        </Section>
      </SkeletonStatus>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <Section className="border-t-0">
        <SectionHead className="pt-0 flex flex-col gap-4 pb-4">
          <PushHeader onBack={goBack} title="Send" />
          <TextField
            aria-label="Search tokens"
            value={query}
            onChangeText={setQuery}
            placeholder="Search tokens"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <ProviderTabs
            providers={providers}
            activeKey={provider?.key}
            onSelect={setProviderKey}
            a11yPrefix="Send from"
          />
        </SectionHead>
      </Section>

      <Section>
        {visible.length === 0 ? (
          <p className="px-6 py-4 text-xs text-muted-foreground">{emptyCopy}</p>
        ) : (
          visible.map((token) => {
            // Same right column as Home's token rows: value above, units below.
            const price = token.priceUsd === undefined ? null : priceInCurrency(token.priceUsd, currency, rates);
            const value = price === null ? null : price * (Number(token.raw) / 10 ** token.decimals);
            return (
              <ListRow key={token.key} onPress={() => openToken(token)} accessibilityLabel={`Send ${token.name}`}>
                <StackedLogo base={{ label: token.symbol, image: token.image }} badge={{ label: token.chain, image: token.chainImage }} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-sans text-base font-semibold text-foreground">{token.name}</span>
                  <span className="truncate font-sans text-xs text-muted-foreground">{token.symbol}</span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="font-sans text-base font-medium tabular-nums text-foreground">
                    {value === null ? "—" : formatAmount(value, currency)}
                  </span>
                  <span className="font-sans text-xs tabular-nums text-muted-foreground">{token.amount}</span>
                </div>
              </ListRow>
            );
          })
        )}
      </Section>

      {(error || result || policyNotice || net.switching) && !open && (
        <Section>
          <SectionHead className="py-3 flex flex-col gap-2">
            {error && <p role="alert" tabIndex={-1} id="send-error" className="text-sm text-danger">{error}</p>}
            {result && <span role="status" className="select-text whitespace-pre-wrap font-sans text-sm text-foreground">{result}</span>}
            {policyNotice && <p role="status" className="text-xs text-muted-foreground">Note: {policyNotice}</p>}
            {net.switching && <p className="text-xs text-muted-foreground">Network is switching — sending is paused until balances reload.</p>}
          </SectionHead>
        </Section>
      )}

      <BottomSheet
        visible={open}
        title={picked ? `Send ${picked.symbol}` : "Send"}
        onClose={closeDrawer}
        closeDisabled={busy}
        footer={footer}
      >
        {picked && provider && (
          <>
            {phase === "entry" && (
              <>
                {/* Amount + token, one bordered block: the number is the screen's
                    subject, the row under it says what is being spent. */}
                {/* Focus lives on the card, not the bare input (same pattern as
                    the login email row): the field keeps no outline of its own. */}
                <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 focus-within:border-foreground">
                  <span className="font-sans text-sm text-muted-foreground">You&apos;re sending</span>
                  {/* One editable number with its unit inside the field:
                      `0.5 ETH` / `$2.35`. The small line below is the switch —
                      same value, other unit, never reset. */}
                  <label htmlFor="send-amount" className="flex cursor-text items-baseline gap-2">
                    {fiatView && currency === "USD" && (
                      <span className="font-sans text-5xl font-semibold leading-none text-muted-foreground">$</span>
                    )}
                    <NumberField
                      id="send-amount"
                      name="pid-send-amount"
                      autoComplete="off"
                      autoCorrect={false}
                      data-form-type="other"
                      data-1p-ignore
                      data-lpignore="true"
                      aria-label={fiatView ? `Amount (${currency})` : `Amount (${picked.symbol})`}
                      value={fiatView ? fiatText : amount}
                      onChangeText={
                        fiatView
                          ? (text) => {
                              setFiatText(text);
                              setAmount(tokenFromFiat(text));
                            }
                          : setAmount
                      }
                      decimals={fiatView ? (currency === "IDR" ? 0 : 6) : Math.min(picked.decimals, 9)}
                      className="w-auto min-w-0 field-sizing-content border-0 bg-transparent px-0 py-0 font-sans text-5xl font-semibold leading-none tabular-nums outline-none! [--placeholder:var(--color-foreground)]"
                    />
                    <span className="font-sans text-5xl font-semibold leading-none text-muted-foreground">
                      {fiatView ? (currency === "IDR" ? "IDR" : "") : picked.symbol}
                    </span>
                  </label>
                  {/* The other unit's reading; tapping it (text + arrows) swaps
                      the unit, keeping the amount. */}
                  <Pressable
                    onPress={switchUnit}
                    className="self-start"
                    accessibilityLabel={`Switch to ${fiatView ? picked.symbol : currency}`}
                  >
                    <span className="flex items-center gap-1 font-sans text-sm tabular-nums text-muted-foreground hover:text-foreground">
                      {otherReading}
                      <ArrowDownUp className="size-4" aria-hidden />
                    </span>
                  </Pressable>
                  <div className="flex items-center gap-3">
                    <StackedLogo base={{ label: picked.symbol, image: picked.image }} badge={{ label: picked.chain, image: picked.chainImage }} />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-sans text-base font-semibold text-foreground">{picked.symbol}</span>
                      <span className="truncate font-sans text-xs text-muted-foreground">
                        Balance: {picked.amount}
                        {pickedValue === null ? "" : ` (${formatAmount(pickedValue, currency)})`}
                      </span>
                    </div>
                    <Pressable
                      onPress={() => {
                        setAmount(picked.amount);
                        setFiatView(false);
                      }}
                      accessibilityLabel="Use the full balance"
                    >
                      <div className="rounded-md border border-border px-2.5 py-1 font-sans text-xs font-medium text-foreground hover:bg-hover">
                        Max
                      </div>
                    </Pressable>
                  </div>
                </div>

                <div className="flex flex-col gap-1 rounded-xl border border-border bg-elevated p-4 focus-within:border-foreground">
                  <Label htmlFor="send-to">To</Label>
                  <TextField
                    id="send-to"
                    aria-label="Destination address"
                    value={to}
                    onChangeText={setTo}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={provider.kind === "evm" ? "0x address" : "Wallet address"}
                    className="border-0 bg-transparent px-0 py-0 font-sans text-base outline-none!"
                  />
                </div>
                {provider.kind === "peridot" && (
                  <p className="text-xs text-muted-foreground">Confirmed with your passkey (WebAuthn).</p>
                )}
                {provider.kind === "solana" && (
                  <p className="text-xs text-muted-foreground">
                    Signed in {provider.label} — it must be on the same network as this wallet.
                  </p>
                )}
                {!externalReady && (
                  <p role="alert" className="text-sm text-danger">{provider.label} isn&apos;t installed in this browser.</p>
                )}
                {error && <p role="alert" tabIndex={-1} id="send-error" className="text-sm text-danger">{error}</p>}
              </>
            )}
            {phase === "quoting" && <p role="status" className="text-xs text-muted-foreground">Loading fee quote…</p>}
            {phase === "review" && reviewQuote && (
              <>
                <h2 id="send-review" tabIndex={-1} className="text-xl font-semibold text-foreground">Review fees</h2>
                <p className="text-xs text-muted-foreground">
                  Send {amount} {picked.symbol} to {to.trim()}. Nothing is signed until you approve below.
                </p>
                {withdrawAsset(picked) === "SOL" && reviewBalance == null && (
                  <p className="text-xs text-muted-foreground">Balance unavailable — the shortfall check is skipped; on-chain checks still apply.</p>
                )}
                <FeePanel
                  quote={reviewQuote}
                  assetSymbol="SOL"
                  decimals={9}
                  valueBaseUnits={withdrawAsset(picked) === "SOL" ? reviewValue : null}
                  balanceBaseUnits={withdrawAsset(picked) === "SOL" ? reviewBalance : null}
                />
                {showFirstAction && <p className="text-xs text-muted-foreground">{FIRST_ACTION_REVIEW_NOTICE}</p>}
                {error && <p role="alert" tabIndex={-1} id="send-error" className="text-sm text-danger">{error}</p>}
              </>
            )}
            {phase === "sending" && (
              <p role="status" className="text-xs text-muted-foreground">
                {provider.kind === "peridot"
                  ? firstAction ? FIRST_ACTION_SENDING_COPY : "Waiting for passkey… approve in your authenticator to sign the quoted send."
                  : `Confirm the transfer in ${provider.label}…`}
              </p>
            )}
            {phase === "activating" && <p role="status" className="text-xs text-muted-foreground">{SETUP_PROGRESS_COPY}</p>}
          </>
        )}
      </BottomSheet>
    </div>
  );
}
