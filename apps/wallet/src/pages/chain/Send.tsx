import { useEffect, useMemo, useState } from "react";
import type { LinkedWallet } from "@peridotvault/pid-types";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { TextField } from "../../shared/components/ui/TextField";
import { ListRow } from "../../shared/components/ui/ListRow";
import { ProviderTabs } from "../../feat/chain/components/ProviderTabs";
import { usePeridot } from "../../shared/app/AppContext";
import { PushHeader } from "../../shared/components/ui/PushHeader";
import { cachedRead, peekCached } from "../../shared/data/apiCache";
import { useNetworkMode } from "../../shared/hooks/useNetworkMode";
import { StackedLogo } from "../../feat/chain/components/CoinHoldings";
import { SkeletonBlock, SkeletonStatus } from "../../shared/components/ui/Skeleton";
import type { InsightSnapshot } from "../../feat/chain/utils/coins";
import {
  buildSendProviders,
  sendTokensFor,
  type SendProvider,
  type SendToken,
} from "../../feat/chain/utils/sendProviders";
import { SendDrawer } from "../../feat/chain/components/SendDrawer";
import { formatAmount } from "../../shared/data/currency";
import { priceInCurrency } from "../../shared/data/market";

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
  // The drawer's coin and the provider it sends from. `open` is separate so the
  // exit animation still has content to paint after the close starts.
  const [picked, setPicked] = useState<SendToken | null>(null);
  const [pickedProvider, setPickedProvider] = useState<SendProvider | null>(null);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<string | null>(null);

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

  const openToken = (token: SendToken) => {
    setResult(null);
    setPicked(token);
    setPickedProvider(provider ?? null);
    setOpen(true);
  };

  const closeDrawer = () => {
    setOpen(false);
  };

  const emptyCopy =
    sendable.length === 0
      ? `${provider?.label ?? "This provider"} holds no tokens in this view — set Home's provider picker to All providers to load them.`
      : `No token matches “${query.trim()}”.`;

  // Skeleton while the portfolio is being read: Home flags the fetch itself
  // (`loading`), because a cached snapshot is non-null long before it is done.
  // A failed read clears the flag, so the page cannot pin on the skeleton.
  if (snapshot === null || (!snapshot.complete && !snapshot.settled) || !walletsReady) {
    return (
      <SkeletonStatus label="Loading your tokens" className="flex flex-1 flex-col">
        <Section className="border-t-0">
          <SectionHead className="pt-0 flex flex-col gap-4 pb-4">
            <PushHeader onBack={onDone} title="Send" />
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
          <PushHeader onBack={onDone} title="Send" />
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

      {(result || net.switching) && !open && (
        <Section>
          <SectionHead className="py-3 flex flex-col gap-2">
            {result && <span role="status" className="select-text whitespace-pre-wrap font-sans text-sm text-foreground">{result}</span>}
            {net.switching && <p className="text-xs text-muted-foreground">Network is switching — sending is paused until balances reload.</p>}
          </SectionHead>
        </Section>
      )}

      <SendDrawer
        visible={open}
        token={picked}
        provider={pickedProvider}
        currency={currency}
        rates={rates}
        onClose={closeDrawer}
        onResult={setResult}
      />
    </div>
  );
}
