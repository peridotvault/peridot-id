import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import type { ApiError, Authority, Identity, LinkedWallet, Profile, ChainAccount, Chain } from "@peridotvault/pid-types";
import type { NftItem, TokenBalance, TokenInfo } from "@peridotvault/pid-solana";
import type { ActivationView, PeridotClient } from "@peridotvault/pid-sdk-js";
import { Pressable } from "../../shared/components/ui/Pressable";
import { Section, SectionHead } from "../../shared/components/ui/Section";
import { ArrowDownLeft, ArrowUpRight, ChartLine, Coins } from "../../shared/components/icons";
import { usePeridot } from "../../shared/app/AppContext";
import { useSelectedChains } from "../../shared/hooks/useSelectedChains";
import {
  formatTotalParts,
  getCurrency,
  getRates,
  peekRates,
  type Currency,
  type Rates,
} from "../../shared/data/currency";
import { portfolioHistory } from "../../shared/data/portfolio";
import { cachedRead, cachedIdentity, clearApiCache, peekCached, isCacheScopeChange, setCacheIdentity } from "../../shared/data/apiCache";
import { endNetworkTransition, getNetworkMode } from "../../shared/data/networkMode";
import {
  filterChainAccountsForNetwork,
  filterChainAccountsForSelection,
  getCachedChains,
  getSelection,
  isSolanaSelected,
  subscribeSelectedChains,
} from "../../shared/data/selectedChains";
import {
  buildCoins,
  coinSlug,
  historyAsset,
  historyId,
  isSpamToken,
  largestCoins,
  SOL_COIN_KEY,
  SOL_IMAGE,
  type AssetHolding,
  type Coin,
  type InsightSnapshot,
} from "../../feat/chain/utils/coins";
import { ensureChainRows } from "../../feat/chain/utils/chainRows";
import { exploreDetail } from "../../shared/data/explore";
import { exploreCoinFromDetail } from "../../feat/explore/utils/coin";
import { walletBrandIcon, walletBrandLabel } from "../../shared/data/walletBrand";
import { AssetSection } from "../../feat/chain/components/AssetSection";
import { getAssetSource, subscribeAssetSource } from "../../shared/data/assetSource";
import { notifyWalletMutated, subscribeWalletRefresh } from "../../shared/data/walletRefresh";
import {
  estimateHistory,
  getTokenMarket,
  mergePortfolioHistory,
  peekTokenMarket,
  priceInCurrency,
  RANGE_STEP,
  type HistoryPoint,
  type HistoryLeg,
  type HistoryRange,
  type TokenMarket,
} from "../../shared/data/market";
import { chainLabel, nativeCoinId, readEvmWalletAssets, type WalletAssets } from "../../feat/chain/utils/evmAssets";
import { useWideLayout } from "../../shared/hooks/useWideLayout";
import { useRevalidate } from "../../shared/hooks/useRevalidate";
import { ProviderSelect } from "../../shared/components/shell/ProviderSelect";
import { TopBar } from "../../shared/components/shell/TopBar";
import { Card } from "../../shared/components/ui/Card";
import { ActionTile } from "../../shared/components/ui/ActionTile";
import { SkeletonBlock } from "../../shared/components/ui/Skeleton";
import { Sparkline } from "../../shared/components/ui/Sparkline";

/** Who holds a balance: the smart account, or the wallet brand behind it. */
interface ProviderTag {
  provider: string;
  providerImage?: string;
}

const PERIDOT_PROVIDER: ProviderTag = {
  provider: "PeridotID",
  providerImage: walletBrandIcon("passkey"),
};

function walletProvider(providerCode: string | null | undefined, namespace: "solana" | "evm"): ProviderTag {
  return {
    provider: walletBrandLabel(providerCode, namespace),
    providerImage: walletBrandIcon(providerCode),
  };
}

function solHolding(lamports: number, tag: ProviderTag, chainImage: string): AssetHolding | null {
  if (lamports <= 0) return null;
  return {
    coinKey: SOL_COIN_KEY,
    mint: SOL_COIN_KEY,
    amount: String(lamports),
    decimals: 9,
    symbol: "SOL",
    name: "Solana",
    image: SOL_IMAGE,
    ...tag,
    chain: "Solana",
    chainImage,
  };
}

function solTokenHolding(
  token: TokenBalance & Partial<TokenInfo>,
  tag: ProviderTag,
  chainImage: string,
): AssetHolding {
  return {
    coinKey: `solana:${token.mint}`,
    mint: token.mint,
    amount: token.amount,
    decimals: token.decimals,
    symbol: token.symbol,
    name: token.name,
    image: token.image,
    pinned: token.pinned,
    ...tag,
    chain: "Solana",
    chainImage,
  };
}

/** Native mint is `eip155:<ref>`, an ERC-20 mint adds `:<contract>`. */
function evmHolding(token: TokenBalance, chain: Chain, contract: string | undefined, tag: ProviderTag): AssetHolding {
  return {
    coinKey: contract ? `evm:${contract.toLowerCase()}` : nativeCoinId(chain.reference),
    mint: token.mint,
    amount: token.amount,
    decimals: token.decimals,
    ...tag,
    chain: chainLabel(chain),
    chainImage: chain.logoUrl ?? undefined,
  };
}

// First paint from the last cached reads (same values buildCoins painted
// before); the load below replaces them in the background with fresh ones, so
// switching tabs back to Home never sits on an empty skeleton.
function seedHoldings(): AssetHolding[] {
  const source = getAssetSource();
  const holdings: AssetHolding[] = [];
  if (source.kind !== "wallet") {
    const lamports = peekCached<number>("wallet.balance") ?? 0;
    const tokens = peekCached<TokenInfo[]>("wallet.tokens") ?? [];
    const sol = solHolding(lamports, PERIDOT_PROVIDER, SOL_IMAGE);
    if (sol) holdings.push(sol);
    holdings.push(...tokens.map((t) => solTokenHolding(t, PERIDOT_PROVIDER, SOL_IMAGE)));
  }
  if (source.kind !== "account") {
    const wallets = peekCached<LinkedWallet[]>("auth.wallets") ?? [];
    for (const w of wallets) {
      if (w.namespace !== "solana") continue;
      if (source.kind === "wallet" && (source.namespace !== "solana" || source.address !== w.address)) continue;
      const cached = peekCached<{ balance: number; tokens: TokenBalance[]; tokensIncomplete?: boolean }>(`wallet.assets:${w.address}`);
      if (!cached || typeof cached.balance !== "number" || !Array.isArray(cached.tokens)) continue;
      const tag = walletProvider(w.providerCode, "solana");
      const sol = solHolding(cached.balance, tag, SOL_IMAGE);
      if (sol) holdings.push(sol);
      holdings.push(...cached.tokens.map((t) => solTokenHolding(t, tag, SOL_IMAGE)));
    }
  }
  return holdings;
}

// Assets of one linked external wallet (top-bar source picker). Read-only —
// prices/positions stay the wallet's own; nothing is migrated to the smart
// account. Null on failure so the picker degrades to an empty list.
async function readWalletAssets(
  peridot: PeridotClient,
  address: string,
): Promise<{ balance: number; tokens: TokenBalance[]; tokensIncomplete?: boolean } | null> {
  const read = await cachedRead(
    `wallet.assets:${address}`,
    {
      ttlMs: 10_000,
      tier: "device",
      staleOnError: true,
      // A partial read (RPC blocked token discovery) must not stick in cache.
      shouldCache: (value) => !(value && typeof value === "object" && (value as { tokensIncomplete?: boolean }).tokensIncomplete === true),
    },
    () => peridot.wallet.solanaAssetsOf(address),
  ).catch(() => null);
  return read && typeof read === "object" && "balance" in read ? read : null;
}

type LinkedSolAssets = { balance: number; tokens: TokenBalance[]; tokensIncomplete?: boolean };
type WalletExtras = {
  wallets: LinkedWallet[];
  solExtras: Array<{ tag: ProviderTag; a: LinkedSolAssets | null }>;
  evmExtras: Array<{ tag: ProviderTag; a: WalletAssets | null }>;
};

interface HomeProps {
  goSend: () => void;
  goReceive: () => void;
  goSwap: () => void;
  goInsight: () => void;
  /** Opens the all-tokens screen (Home lists the five largest rows). */
  goTokens: () => void;
  /** Publishes the loaded portfolio to the shell for the Insight screen. */
  onSnapshot: (snapshot: InsightSnapshot) => void;
  goPasskeys: () => void;
  /** "+ Add Provider" in the source picker (desktop mount; the phone header
   *  carries the same picker). */
  goAddProvider: () => void;
  /** Opens the coin detail (or full history) screen. */
  onOpenCoin: (coin: Coin, screen?: "coin-detail" | "coin-history") => void;
  /** Coin slug from a shared /token/<slug> link, cleared once opened. */
  pendingCoinSlug: string | null;
  pendingCoinScreen: "coin-detail" | "coin-history";
  onCoinOpened: () => void;
  /** False while another tab is shown: kept mounted so returning never reloads from scratch. */
  active?: boolean;
}

export function Home({
  goSend,
  goReceive,
  goSwap,
  goInsight,
  goTokens,
  onSnapshot,
  goPasskeys,
  goAddProvider,
  onOpenCoin,
  pendingCoinSlug,
  pendingCoinScreen,
  onCoinOpened,
  active = true,
}: HomeProps) {
  const { peridot } = usePeridot();
  const d = useHomeData(peridot, active);
  const wide = useWideLayout();
  // ANT-625 FR2: read-only selection chip (no toggle on Home — Settings is
  // the single place). Links to the Chains group in Settings.
  const sel = useSelectedChains();
  // A scam/airdrop token is not an asset: it gets no row and adds nothing to
  // the total (its fake pool price must not inflate the balance card).
  const holdings = useMemo(
    () => d.holdings.filter((h) => !isSpamToken(h.coinKey, h.pinned, d.market.get(h.mint))),
    [d.holdings, d.market],
  );
  const coins = useMemo(() => buildCoins(holdings, d.market, d.rates?.solUsd), [holdings, d.market, d.rates?.solUsd]);
  // Home is a summary: the five largest rows, the rest behind the heading's
  // chevron (the chart, total and snapshot still use every coin).
  const topCoins = useMemo(() => largestCoins(coins, 5), [coins]);
  // A shared /token/<slug> link opens its coin as soon as the balances that
  // prove it exists are loaded; the slug is cleared so Back does not reopen it.
  const attemptedSlug = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingCoinSlug) return;
    const hit = coins.find((c) => coinSlug(c.key) === pendingCoinSlug);
    if (hit) {
      onCoinOpened();
      onOpenCoin(hit, pendingCoinScreen);
      return;
    }
    // Wait for the portfolio read to settle: a held coin must resolve from the
    // wallet's own balances, not fall through to the explore metadata early.
    if (!d.settled) return;
    if (attemptedSlug.current === pendingCoinSlug) return;
    attemptedSlug.current = pendingCoinSlug;
    exploreDetail(pendingCoinSlug)
      .then((detail) => {
        onCoinOpened();
        onOpenCoin(exploreCoinFromDetail(detail), pendingCoinScreen);
      })
      .catch(() => { onCoinOpened(); });
  }, [coins, d.settled, onCoinOpened, onOpenCoin, pendingCoinScreen, pendingCoinSlug]);
  const totalValue = calcTotal({
    holdings,
    balanceIdr: d.balanceIdr,
    currency: d.currency,
    rates: d.rates,
    market: d.market,
  });
  const marketStale = !!d.rates?.stale || [...d.market.values()].some((q) => q.stale);
  const snapshotScope = d.pid ? JSON.stringify([d.pid, getAssetSource(), sel]) : null;
  const canRecord = d.complete && !d.busy && !d.error && !d.balanceError && d.balanceIdr !== null && d.rates !== null && !marketStale && coins.every((c) => c.priceUsd !== undefined);
  // Chart legs: the same shape Insight uses — current holdings priced by their
  // own history, plus the fiat ledger as a flat leg so the line ends where the
  // balance card ends.
  const chartLegs = useMemo<HistoryLeg[]>(() => {
    const fx = d.rates?.idrPerUsd ?? 16000;
    const list: HistoryLeg[] = coins.map((c) => {
      const units = Number(c.raw) / 10 ** c.decimals;
      return { id: historyAsset(c), units, valueUsd: c.priceUsd === undefined ? 0 : units * c.priceUsd };
    });
    const coinsUsd = list.reduce((sum, l) => sum + l.valueUsd, 0);
    const cashUsd = Math.max(0, totalValue / (d.currency === "USD" ? 1 : fx) - coinsUsd);
    if (cashUsd > 0) list.push({ id: null, units: 0, valueUsd: cashUsd });
    return list;
  }, [coins, d.currency, d.rates?.idrPerUsd, totalValue]);

  // Insight reads this snapshot instead of re-fetching: same coins, same
  // total, same rates — the two screens can never disagree.
  useEffect(() => {
    onSnapshot({ coins, total: totalValue, currency: d.currency, rates: d.rates, complete: d.complete, settled: d.settled, loading: d.busy });
  }, [coins, d.complete, d.settled, d.busy, d.currency, d.rates, onSnapshot, totalValue]);

  return (
    <div className="flex flex-col">
      <TopBar showSource onAddProvider={goAddProvider} />
      <Section className="border-t-0">
        <SectionHead className="pb-7">
          {/* Desktop has no phone header — the same picker sits here, above
              the balance, and both mount points share one store. */}
          {wide && (
            <div className="pb-5">
              <ProviderSelect onAddProvider={goAddProvider} />
            </div>
          )}
          <TotalBalanceSection
            currency={d.currency}
            totalValue={totalValue}
            loading={d.busy && d.balanceIdr === null}
            scope={snapshotScope}
            record={canRecord}
            rates={d.rates}
            legs={chartLegs}
          />
        </SectionHead>
        {/* Balance + actions are one block: no rail between them. */}
        <QuickActions onSend={goSend} onReceive={goReceive} onSwap={goSwap} onInsight={goInsight} />
      </Section>

      {d.error && (
        <Section className="border-t-danger/40 bg-danger/10">
          <SectionHead className="py-3">
            <p role="alert" className="font-sans text-sm text-foreground">{d.error}</p>
          </SectionHead>
        </Section>
      )}

      {d.activated && d.passkeys.length === 0 && !d.busy && (
        <Pressable className="w-full text-left" onPress={goPasskeys} accessibilityLabel="Add a passkey in Security">
          <Section className="bg-secondary">
            <SectionHead className="py-3">
              <span className="font-sans text-sm text-foreground">No passkey — add one in Security to authorize withdrawals.</span>
            </SectionHead>
          </Section>
        </Pressable>
      )}

      {/* ANT-625 FR6: the selection has no smart-account row — defined empty
          state, never an infinite spinner (load() always settles; the
          signing-block failsafe in the store is the ceiling, not the path).
          The notice renders inside the Tokens section, under its heading. */}
      <AssetSection
        coins={topCoins}
        onShowAll={goTokens}
        nfts={d.nfts}
        busy={d.busy}
        currency={d.currency}
        rates={d.rates}
        onOpenCoin={onOpenCoin}
        notice={
          d.emptySelection && !d.busy ? (
            <div className="flex flex-col gap-2">
              <span className="font-sans text-sm font-semibold text-foreground">No {sel.label} account yet</span>
              <span className="font-sans text-sm leading-5 text-muted-foreground">
                This selection has no smart-account row — fund it from your receive address, or change the chains you show in Settings.
              </span>
              <Pressable onPress={goReceive} accessibilityLabel="Show receive addresses">
                <div className="flex items-center gap-1 self-start border-b border-foreground py-1">
                  <span className="font-sans text-sm font-medium text-foreground">Show receive addresses</span>
                </div>
              </Pressable>
            </div>
          ) : d.mainnetIdle && !d.busy ? (
            <div className="flex flex-col gap-2">
              <span className="font-sans text-sm font-semibold text-foreground">Mainnet isn&apos;t live yet</span>
              <span className="font-sans text-sm leading-5 text-muted-foreground">
                PeridotID&apos;s program and contracts aren&apos;t deployed on mainnet, so there is no mainnet
                smart account to show. Link Phantom or MetaMask in Profile → Connected accounts to see
                your own mainnet balance, or turn on Testnet in Settings → Chains for your existing
                addresses and tokens.
              </span>
            </div>
          ) : undefined
        }
      />
    </div>
  );
}

// Dashboard data: identity, chain assets, fiat ledger balance, activation.
// Wraps 5 SDK namespaces, so no single feat can own it — route-private hook.
// Currency pref re-reads on every load (Settings writes localStorage; the
// screen remounts when navigating back, so no subscription needed).
// Network mode re-fetches via the store subscription (ANT-15 req 3): every
// fetch is selection-scoped server-side, so a reload is all it takes to keep
// balances separate (never merged client-side).
//
// Request budget (per-IP 300/min): slow-changing reads go through cachedRead
// (see shared/apiCache.ts) and NTFs load only when the Items tab is opened,
// so revisiting Home costs 3 requests (balance, tokens, fiat) instead of 9.
function useHomeData(peridot: PeridotClient, active = true) {
  const generation = useRef(0);
  const recoveries = useRef(0);
  const [reloadEpoch, setReloadEpoch] = useState(0);
  const [complete, setComplete] = useState(false);
  const [settled, setSettled] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [pid, setPid] = useState<string | null>(null);
  // Seed from this network's last cached read so a reload/switch paints the
  // previous portfolio immediately; the load below then refreshes it.
  const seeded = useRef<{ holdings: AssetHolding[]; market: Map<string, TokenMarket> } | null>(null);
  if (!seeded.current) {
    const seededHoldings = seedHoldings();
    seeded.current = {
      holdings: seededHoldings,
      market: peekTokenMarket(seededHoldings.filter((h) => h.amount !== "0" || h.pinned).map((h) => h.mint)),
    };
  }
  const [holdings, setHoldings] = useState<AssetHolding[]>(seeded.current.holdings);
  // Balance = the fiat ledger. null = failed load (error shown separately).
  const [balanceIdr, setBalanceIdr] = useState<string | null>(
    () => peekCached<{ balanceIdr: string }>("fiat.balance")?.balanceIdr ?? null,
  );
  const [balanceError, setBalanceError] = useState<string | null>(null);
  // name/symbol/logo/price per mint (any SPL token, not only the registry).
  const [market, setMarket] = useState<Map<string, TokenMarket>>(seeded.current.market);
  const [nfts, setNfts] = useState<NftItem[]>([]);
  const [nftsLoaded, setNftsLoaded] = useState(false);
  const [passkeys, setPasskeys] = useState<Authority[]>([]);
  const [activation, setActivation] = useState<ActivationView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currency, setCurrency] = useState<Currency>(getCurrency);
  const [rates, setRates] = useState<Rates | null>(peekRates);
  // ANT-625 FR6: custom selection with no smart-account row in the selected
  // set — the screen renders the defined empty state instead of asset lists.
  const [emptySelection, setEmptySelection] = useState(false);
  // Mainnet mode with no mainnet smart account — nothing is deployed there
  // yet, so the asset group says so instead of rendering an empty zero balance.
  const [mainnetIdle, setMainnetIdle] = useState(false);

  const load = useCallback(async () => {
    const current = ++generation.current;
    const active = () => current === generation.current;
    // Who the rows belonged to when this attempt started: a clear that keeps
    // the same identity is an invalidation, not a session change.
    const startIdentity = cachedIdentity();
    const source = getAssetSource();
    setComplete(false);
    setSettled(false);
    setBusy(true);
    setError(null);
    setEmptySelection(false);
    setCurrency(getCurrency());
    // Non-fatal: without prices the card degrades to fiat + native amounts.
    const ratesP = getRates();
    ratesP.then((rates) => { if (active()) setRates(rates); }).catch(() => { if (active()) setRates(null); });
    // ANT-625 FR3/FR4: read the selection synchronously before the first
    // fetch; Solana reads run only when Solana is selected (strict — no
    // unselected request fires, mode:all stays byte-identical to today).
    const sel = getSelection();
    const solanaSelected = isSolanaSelected(sel);
    try {
      // Recovery starts a new page read and verifies the active cookie identity.
      // Never replay the interrupted loader closure under another account.
      if (recoveries.current > 0) {
        const res = await peridot.get<Identity>("/v1/identity/me");
        if (!active()) return;
        if (!res.ok || "statusCode" in res.data) throw new Error("Please sign in again.");
        setCacheIdentity((res.data as Identity).pid);
      }
      // Independent reads start together: chain rows, profile, identity, fiat
      // balance, passkeys and linked-wallet assets never wait on each other.
      // POST /v1/account is the per-chain row setup; a chain registered in the
      // dashboard after provisioning only gets its row through it. It is one
      // provider, not a gate: a backend failure must not block Home.
      const accP = cachedRead("wallet.me", { ttlMs: 10_000, tier: "device", staleOnError: true }, () => ensureChainRows(peridot));
      const profileP = cachedRead("profile.me", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.profile.me());
      const identityP = cachedRead("identity.me", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.identity.me());
      const fiatP = cachedRead("fiat.balance", { ttlMs: 10_000, tier: "device", staleOnError: true }, () => peridot.fiat.balance());
      const passkeysP = cachedRead("passkey.list", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.passkey.list());
      const allChains = getCachedChains() ?? [];
      const evmChains = filterChainAccountsForNetwork(allChains, getNetworkMode());
      const solanaRow = allChains.find(
        (c) => c.namespace === "solana" && c.isTestnet === (getNetworkMode() === "testnet"),
      );
      const solanaLogo = solanaRow?.logoUrl ?? SOL_IMAGE;
      const src = source;
      const linkedP: Promise<LinkedWallet[]> =
        src.kind === "account"
          ? Promise.resolve([])
          : cachedRead("auth.wallets", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.auth.wallets())
              .then((rows) => (Array.isArray(rows) ? (rows as LinkedWallet[]) : []))
              .catch(() => []);
      // Wallet assets depend only on the linked-wallet list; they run in
      // parallel with the smart-account reads below instead of after them.
      const walletExtrasP: Promise<WalletExtras> = linkedP.then(async (wallets): Promise<WalletExtras> => {
        if (src.kind === "wallet") {
          const wallet = wallets.find((w) => w.namespace === src.namespace && w.address === src.address);
          const tag = walletProvider(wallet?.providerCode, src.namespace);
          if (src.namespace === "solana" && solanaSelected) {
            const a = await readWalletAssets(peridot, src.address);
            return { wallets, solExtras: a ? [{ tag, a }] : [], evmExtras: [] };
          }
          if (src.namespace === "evm") {
            const a = await readEvmWalletAssets(src.address, evmChains).catch(() => null);
            return { wallets, solExtras: [], evmExtras: a ? [{ tag, a }] : [] };
          }
          return { wallets, solExtras: [], evmExtras: [] };
        }
        if (src.kind === "all") {
          const [solExtras, evmExtras] = await Promise.all([
            solanaSelected
              ? Promise.all(
                  wallets
                    .filter((w) => w.namespace === "solana")
                    .map(async (w) => ({ tag: walletProvider(w.providerCode, "solana"), a: await readWalletAssets(peridot, w.address) })),
                )
              : Promise.resolve([] as Array<{ tag: ProviderTag; a: LinkedSolAssets | null }>),
            Promise.all(
              wallets
                .filter((w) => w.namespace === "evm")
                .map(async (w) => ({ tag: walletProvider(w.providerCode, "evm"), a: await readEvmWalletAssets(w.address, evmChains).catch(() => null) })),
            ),
          ]);
          return { wallets, solExtras, evmExtras };
        }
        return { wallets, solExtras: [], evmExtras: [] };
      });
      const acc = await accP;
      if (!active()) return;
      const seenRows = filterChainAccountsForNetwork(
        Array.isArray(acc) ? (acc as ChainAccount[]) : [],
        getNetworkMode(),
      );
      const selectedRows = filterChainAccountsForSelection(seenRows, sel);
      setEmptySelection(
        sel.mode === "custom" && !selectedRows.some((c) => c.accountType === "smart_account"),
      );
      // Mainnet mode with no mainnet smart account: nothing on mainnet is
      // deployed yet, so skip the doomed devnet/mainnet RPC reads and show
      // the state instead of a silent zero balance.
      const hasSolanaSmart = seenRows.some(
        (c) => c.accountType === "smart_account" && c.chainNamespace === "solana",
      );
      const idle = getNetworkMode() === "mainnet" && !hasSolanaSmart;
      // Wallet-only identities have no smart-account row; never call Solana
      // smart-account reads for them. Linked wallets are read below directly.
      const solanaOn = solanaSelected && hasSolanaSmart;

      // Independent reads, one round trip instead of seven serial awaits.
      // Solana reads run only when Solana is selected (strict); the
      // explicitly-typed fallbacks keep the allSettled tuple inference
      // intact when the RPC is skipped.
      const balanceP: Promise<number> = solanaOn
        ? cachedRead("wallet.balance", { ttlMs: 10_000, tier: "device", staleOnError: true }, () => peridot.wallet.getBalance())
        : Promise.resolve(0);
      const tokensP: Promise<unknown> = solanaOn
        ? cachedRead("wallet.tokens", { ttlMs: 10_000, tier: "device", staleOnError: true }, () =>
            peridot.wallet.tokensEnriched().catch(() => peridot.wallet.tokens()),
          )
        : Promise.resolve([]);
      const activationP: Promise<unknown> = solanaOn
        ? cachedRead("wallet.activation", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.wallet.activation())
        : Promise.resolve(null);
      const [p, me, lamports, tok, fiat, creds, act, extras] = await Promise.allSettled([
        profileP,
        identityP,
        balanceP,
        tokensP,
        fiatP,
        passkeysP,
        activationP,
        walletExtrasP,
      ]);

      if (!active()) return;
      const cancelled = [p, me, lamports, tok, fiat, creds, act, extras].find((result) => result.status === "rejected" && isCacheScopeChange(result.reason));
      if (cancelled?.status === "rejected") throw cancelled.reason;
      if (p.status === "fulfilled" && !("statusCode" in p.value)) setProfile(p.value as Profile);
      if (me.status === "fulfilled" && !("statusCode" in me.value)) setPid((me.value as Identity).pid);

      // Asset source (top-bar picker): the smart account alone (web2/passkey
      // login), one linked wallet alone, or everything (smart account plus
      // every linked wallet). Chain reads only — signing, balances of
      // record and the fiat ledger stay account-level. An external wallet is
      // read straight from the registry RPCs: its own assets never depend on
      // the PeridotID program or factory.
      const balances = lamports.status === "fulfilled" ? lamports.value : 0;
      const smartTokens: TokenBalance[] =
        tok.status === "fulfilled" && Array.isArray(tok.value) ? tok.value : [];
      const evmMarket = new Map<string, TokenMarket>();
      // A selected external wallet is real on mainnet even when empty: its own
      // assets never depend on the PeridotID program, so the "mainnet isn't
      // live" state only speaks for the smart account.
      let externalSource = src.kind === "wallet";
      const wallets: LinkedWallet[] = extras.status === "fulfilled" ? extras.value.wallets : [];
      const holdings: AssetHolding[] = [];
      const addSol = (amount: number, tag: ProviderTag) => {
        const h = solHolding(amount, tag, solanaLogo);
        if (h) holdings.push(h);
      };
      const addSolTokens = (list: TokenBalance[], tag: ProviderTag) => {
        for (const t of list) holdings.push(solTokenHolding(t as TokenBalance & Partial<TokenInfo>, tag, solanaLogo));
      };
      const addEvm = (assets: WalletAssets, tag: ProviderTag) => {
        for (const t of assets.tokens) {
          const [, reference, contract] = t.mint.split(":");
          const chain = evmChains.find((c) => c.reference === reference);
          if (chain) holdings.push(evmHolding(t, chain, contract, tag));
        }
        for (const [mint, data] of assets.market) evmMarket.set(mint, data);
      };
      // Smart account first, then whichever source the picker chose.
      if (solanaOn) {
        addSol(balances, PERIDOT_PROVIDER);
        addSolTokens(smartTokens, PERIDOT_PROVIDER);
      }
      if (src.kind === "all") externalSource = wallets.length > 0;
      if (extras.status === "fulfilled") {
        for (const { tag, a } of extras.value.solExtras) {
          if (!a) continue;
          addSol(a.balance, tag);
          addSolTokens(a.tokens, tag);
        }
        for (const { tag, a } of extras.value.evmExtras) if (a) addEvm(a, tag);
      }
      if (!active()) return;
      setHoldings(holdings);
      // Market data (CoinGecko onchain) for every listed Solana mint — priced
      // tokens, unregistered tokens and pinned rows alike. EVM native coins
      // carry their own price from evmAssets; SOL is priced from the FX rates.
      // Only tokens that can actually render (nonzero or pinned) are quoted:
      // a wallet's empty token accounts are dust, not assets, and quoting them
      // persisted metadata for dozens of unheld mints.
      const mints = [...new Set(holdings.filter((h) => h.pinned || h.amount !== "0").map((h) => h.mint))].filter(
        (m) => m !== SOL_COIN_KEY && !evmMarket.has(m),
      );
      const chainMarket = mints.length ? await getTokenMarket(mints) : new Map<string, TokenMarket>();
      const market = new Map([...chainMarket, ...evmMarket]);
      // SOL's market cap/24h volume rides the same FX call (no per-coin fetch).
      const rates = await ratesP.catch(() => null);
      if (rates) {
        market.set(SOL_COIN_KEY, {
          name: "Solana",
          symbol: "SOL",
          image: SOL_IMAGE,
          priceUsd: rates.solUsd,
          stale: rates.stale, observedAt: rates.observedAt,
          marketCapUsd: rates.solMarketCapUsd,
          volumeUsd24h: rates.solVolumeUsd24h,
        });
      }
      if (!active()) return;
      setMarket(market);
      setComplete(lamports.status === "fulfilled" && tok.status === "fulfilled" && fiat.status === "fulfilled");
      // Nothing deployed on mainnet and nothing to show, not even an external
      // wallet: say so instead of rendering an empty zero balance.
      setMainnetIdle(idle && !externalSource && holdings.length === 0);

      // Balance = the fiat ledger. Replay stays server-side; the user sees one
      // usable number. No DOKU sub-account required.
      if (fiat.status === "fulfilled" && !("statusCode" in fiat.value)) {
        setBalanceIdr(fiat.value.balanceIdr);
        setBalanceError(null);
      } else {
        const msg =
          fiat.status === "rejected"
            ? fiat.reason instanceof Error
              ? fiat.reason.message
              : String(fiat.reason)
            : "Balance is temporarily unavailable.";
        setBalanceIdr(null);
        setBalanceError(
          /401|Unauthorized/i.test(msg)
            ? "Session expired — log in again."
            : /503|disabled|frozen|unavailable/i.test(msg)
              ? "Balance is temporarily unavailable."
              : msg,
        );
      }

      setPasskeys(creds.status === "fulfilled" && Array.isArray(creds.value) ? (creds.value as Authority[]) : []);
      // Strict: with Solana unselected the activation view is cleared, never
      // fetched (assertChainEcho paths in withdraw/execute/activate keep
      // working untouched — the echo still asserts on 2xx when Solana runs).
      if (!solanaOn) {
        setActivation(null);
      } else if (act.status === "fulfilled") {
        const v = act.value as ActivationView | ApiError | null;
        if (v && typeof v === "object" && !("statusCode" in v)) setActivation(v);
      }
      recoveries.current = 0;
      // Lazy: NTFs come from the Items tab, so don't spend a request here.
      setNfts([]);
      setNftsLoaded(false);
    } catch (e) {
      if (!active()) return;
      if (isCacheScopeChange(e)) {
        // A clear from elsewhere (another tab, a selection or network switch)
        // moves the cache generation without touching the session; retrying is
        // safe and invisible. Only a different identity is worth asking about.
        const sameAccount = cachedIdentity() === startIdentity;
        if (recoveries.current++ < (sameAccount ? 4 : 2)) setReloadEpoch((epoch) => epoch + 1);
        else setError("The session changed. Refresh the page to continue.");
        return;
      }
      setError(String(e));
    } finally {
      if (active()) {
        setBusy(false);
        setSettled(true);
      }
      // Any reload (including the client swap on an in-place network switch)
      // closes the signing-block window once its reads land.
      endNetworkTransition();
    }
  }, [peridot]);

  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load, reloadEpoch]);

  // Returning to a retained Home revalidates in the background: cached
  // holdings stay painted, so this never shows a loading page.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void load();
    wasActive.current = active;
  }, [active, load]);
  useRevalidate(() => { if (active) void load(); });

  // NFTs are their own section on Home, so they load with the page (60s memo).
  // Strict: skipped entirely while Solana is unselected.
  useEffect(() => {
    if (nftsLoaded) return;
    if (!isSolanaSelected(getSelection())) {
      setNfts([]);
      setNftsLoaded(true);
      return;
    }
    let alive = true;
    cachedRead("wallet.nfts", { ttlMs: 60_000, tier: "device", staleOnError: true }, () => peridot.wallet.nfts())
      .then((n) => {
        if (alive) setNfts(Array.isArray(n) ? n : []);
      })
      .catch(() => {
        if (alive) setNfts([]);
      })
      .finally(() => {
        if (alive) setNftsLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [nftsLoaded, peridot]);

  // Network switches rebuild the client (new peridot identity), so the load
  // effect above re-runs against the new mode; its finally releases the
  // signing block. Cache keys are network-namespaced, so each mode keeps its
  // own last balance.

  const selectionSnap = useRef(JSON.stringify(getSelection()));
  useEffect(() => {
    return subscribeSelectedChains(() => {
      // The store also emits for chain-list refresh and notices; only an actual
      // selection change should clear the cache and restart the load.
      const next = JSON.stringify(getSelection());
      if (next === selectionSnap.current) return;
      selectionSnap.current = next;
      clearApiCache();
      load().then(endNetworkTransition, endNetworkTransition);
    });
  }, [load]);

  // Source picker changed (top bar): re-read the scoped assets. Cache keys are
  // per source, so the previous source's values are never shown as this one's.
  useEffect(() => {
    return subscribeAssetSource(() => {
      load();
    });
  }, [load]);

  // A swap/send just changed on-chain balances: caches were already dropped by
  // the mutating screen, so this load is a real refetch.
  useEffect(() => {
    return subscribeWalletRefresh(() => {
      void load();
    });
  }, [load]);

  // Returning from an external wallet (Phantom tab/extension) or refocusing
  // the app re-reads the selected source so tokens added outside PeridotID
  // appear without a full reload.
  useEffect(() => {
    const refresh = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const linked = peekCached<LinkedWallet[]>("auth.wallets") ?? [];
      notifyWalletMutated(linked.filter((w) => w.namespace === "solana").map((w) => w.address));
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const st = activation?.status;
  return {
    complete,
    settled,
    profile,
    pid,
    balanceIdr,
    balanceError,
    holdings,
    nfts,
    passkeys,
    busy,
    error,
    currency,
    rates,
    market,
    load,
    emptySelection,
    mainnetIdle,
    activated: st === "active",
  };
}

// Priced assets: [IDR rates field, USD rates field]. Unknown SPL mints have
// Cross-rail math (fiat + chain + FX): no single feat owns it — route-private.
// Token values use the market lookup; only SOL still comes from the rates call.
function calcTotal(input: {
  holdings: AssetHolding[];
  balanceIdr: string | null;
  currency: Currency;
  rates: Rates | null;
  market: Map<string, TokenMarket>;
}): number {
  const { holdings, balanceIdr, currency, rates, market } = input;
  const idrPerUsd = rates?.idrPerUsd ?? 16000;
  const toDisplay = (usd: number) => (currency === "USD" ? usd : usd * idrPerUsd);
  const fiatValue =
    balanceIdr === null || !Number.isFinite(Number(balanceIdr))
      ? 0
      : currency === "IDR"
        ? Number(balanceIdr)
        : Number(balanceIdr) / idrPerUsd;
  const holdingsValue = holdings.reduce((sum, h) => {
    const units = Number(h.amount) / 10 ** h.decimals;
    const usd = market.get(h.mint)?.priceUsd ?? (h.coinKey === SOL_COIN_KEY ? rates?.solUsd : undefined);
    if (!Number.isFinite(units) || usd === undefined) return sum;
    return sum + toDisplay(units * usd);
  }, 0);
  return fiatValue + holdingsValue;
}

// New top section: portfolio total (fiat + crypto). Reuses the same
// calcTotal value as the card — no new fetch, no new logic. Integer leg is
// 5xl, the 2-decimal leg rides smaller + muted on the same baseline.
function TotalBalanceSection({
  currency,
  totalValue,
  loading,
  scope,
  record,
  rates,
  legs,
}: {
  currency: Currency;
  totalValue: number;
  loading: boolean;
  scope: string | null;
  record: boolean;
  rates: Rates | null;
  legs: HistoryLeg[];
}) {
  const { prefix, int, frac, suffix } = formatTotalParts(totalValue, currency);
  const [range, setRange] = useState<HistoryRange>("1D");
  const [series, setSeries] = useState<HistoryPoint[] | null>(null);
  useEffect(() => {
    let alive = true;
    if (!scope) { setSeries([]); return; }
    const fx = rates?.idrPerUsd;
    const value = record && fx ? { usd: currency === "USD" ? totalValue : totalValue / fx, idr: currency === "IDR" ? totalValue : totalValue * fx } : undefined;
    const days = { "1D": 1, "1W": 7, "1M": 30, "1Y": 365, ALL: 365 }[range];
    const step = RANGE_STEP[range];
    const start = Date.now() - days * 86_400_000;
    void portfolioHistory(scope, value).then(async (rows) => {
      if (!alive) return;
      const observed = rows.filter((r) => r.at >= start).map((r) => ({ t: r.at, value: r.usd }));
      // Snapshots only exist from the first visit; price history (IndexedDB,
      // so offline too) fills the earlier span at current holdings.
      const covered = observed.length > 0 && observed[0].t <= start + step;
      const estimate = covered ? [] : await estimateHistory(legs, days);
      if (!alive) return;
      // USD in, like every other chart: Sparkline converts to the display
      // currency for the tooltip (converting here too would square the rate).
      setSeries(mergePortfolioHistory(estimate, observed, step));
    });
    return () => { alive = false; };
  }, [scope, record, totalValue, currency, rates?.idrPerUsd, range, legs]);

  return (
    <Card className="flex flex-col gap-3 p-4">
      {/* No visible title: one h1 per screen still required, so it stays
          screen-reader-only. */}
      <h1 className="sr-only">Total Balance</h1>
      {loading ? (
        <div role="status" aria-label="Loading total balance">
          <SkeletonBlock className="h-9 w-40" />
        </div>
      ) : (
        <div className="flex flex-row items-baseline" aria-label={`${prefix}${int}${frac}${suffix}`}>
          <span className="font-sans text-3xl text-foreground">{prefix}{int}</span>
          <span className="font-sans text-2xl text-muted-foreground">{frac}{suffix}</span>
        </div>
      )}
      <Sparkline points={series} range={range} onRange={setRange} currency={currency} rates={rates} />
    </Card>
  );
}

function QuickActions({
  onSend,
  onReceive,
  onSwap,
  onInsight,
}: {
  onSend: () => void;
  onReceive: () => void;
  onSwap: () => void;
  onInsight: () => void;
}) {
  return (
    <div className="grid grid-cols-4 gap-2 px-6 pb-6">
      <ActionTile icon={ArrowUpRight} label="Send" onPress={onSend} />
      <ActionTile icon={ArrowDownLeft} label="Receive" onPress={onReceive} />
      <ActionTile icon={Coins} label="Swap" onPress={onSwap} />
      <ActionTile icon={ChartLine} label="Insight" onPress={onInsight} />
    </div>
  );
}
