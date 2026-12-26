import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiError, Authority, ChainAccount, Chain, Identity, LinkedWallet, Profile } from "@peridotvault/pid-types";
import type { NftItem, TokenBalance, TokenInfo } from "@peridotvault/pid-solana";
import type { ActivationView, PeridotClient } from "@peridotvault/pid-sdk-js";
import { getCurrency, getRates, peekRates, type Currency, type Rates } from "../../../shared/data/currency";
import { cachedRead, cachedIdentity, clearApiCache, isCacheScopeChange, peekCached, setCacheIdentity, writeCached } from "../../../shared/data/apiCache";
import { endNetworkTransition, getNetworkMode } from "../../../shared/data/networkMode";
import {
  filterChainAccountsForNetwork,
  filterChainAccountsForSelection,
  getCachedChains,
  getSelection,
  isSolanaSelected,
  refreshRegistryChains,
  subscribeSelectedChains,
} from "../../../shared/data/selectedChains";
import { apiBaseUrl } from "../../../shared/app/config";
import {
  buildCoins,
  isSpamToken,
  SOL_COIN_KEY,
  SOL_IMAGE,
  type AssetHolding,
  type InsightSnapshot,
} from "../utils/coins";
import { ensureChainRows } from "../utils/chainRows";
import { walletBrandIcon, walletBrandLabel } from "../../../shared/data/walletBrand";
import { getAssetSource, subscribeAssetSource } from "../../../shared/data/assetSource";
import { notifyWalletMutated, subscribeWalletRefresh } from "../../../shared/data/walletRefresh";
import { getTokenMarket, peekTokenMarket, type TokenMarket } from "../../../shared/data/market";
import { chainLabel, nativeCoinId, readEvmWalletAssets, readEvmWalletNfts, type WalletAssets } from "../utils/evmAssets";
import { useRevalidate } from "../../../shared/hooks/useRevalidate";

/** Who holds a balance: the smart account, or the wallet brand behind it. */
interface ProviderTag {
  provider: string;
  providerImage?: string;
}

const PERIDOT_PROVIDER: ProviderTag = {
  provider: "PeridotID",
  providerImage: walletBrandIcon("passkey"),
};

function walletProvider(
  providerCode: string | null | undefined,
  namespace: "solana" | "evm",
  providerName?: string | null,
): ProviderTag {
  return {
    provider: walletBrandLabel(providerCode, namespace, providerName),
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
      const tag = walletProvider(w.providerCode, "solana", w.providerName);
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

// Read-only NFT inventory of one Solana address through the API (server-side
// RPC + metadata read; browser-facing public RPCs reject token discovery).
async function readSolanaNfts(
  peridot: PeridotClient,
  address: string,
  chainReference?: string,
): Promise<NftItem[]> {
  const params = new URLSearchParams({ address });
  if (chainReference) params.set("chainReference", chainReference);
  const read = await cachedRead(
    `wallet.nfts:${address}`,
    { ttlMs: 60_000, tier: "device", staleOnError: true },
    async () => {
      const res = await peridot.get<{ nfts?: NftItem[] }>(`/v1/wallet/solana-nfts?${params.toString()}`);
      if (!res.ok || "statusCode" in res.data || !Array.isArray(res.data.nfts)) {
        throw new Error("Solana NFTs unavailable");
      }
      return res.data.nfts;
    },
  ).catch(() => null);
  return Array.isArray(read) ? read : [];
}

type LinkedSolAssets = { balance: number; tokens: TokenBalance[]; tokensIncomplete?: boolean };
type WalletExtras = {
  wallets: LinkedWallet[];
  solExtras: Array<{ tag: ProviderTag; a: LinkedSolAssets | null }>;
  evmExtras: Array<{ tag: ProviderTag; a: WalletAssets | null }>;
};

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


/**
 * Portfolio data source for the whole shell. Lives above the tabs (App) so
 * snapshot-fed screens (/insight, /send, /swap …) load without a Home visit.
 */
export function usePortfolioData(peridot: PeridotClient, active = true, enabled = true) {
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
  const [nftAddresses, setNftAddresses] = useState<{ solana: string[]; evm: string[] }>({ solana: [], evm: [] });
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
    setNftAddresses({ solana: [], evm: [] });
    setNfts([]);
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
      // Registry rows (RPC URLs, chain metadata) are needed to read linked EVM
      // wallets. Refresh them here too: on a cold device that opens /insight
      // directly, Home never mounted its useSelectedChains() to fetch them.
      const chainsP = refreshRegistryChains(apiBaseUrl()).catch(() => null);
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
        const evmChains = filterChainAccountsForNetwork(
          (await chainsP) ?? getCachedChains() ?? [],
          getNetworkMode(),
        );
        if (src.kind === "wallet") {
          const wallet = wallets.find((w) => w.namespace === src.namespace && w.address === src.address);
          const tag = walletProvider(wallet?.providerCode, src.namespace, wallet?.providerName);
          if (src.namespace === "solana" && solanaSelected) {
            const a = await readWalletAssets(peridot, src.address);
            return { wallets, solExtras: [{ tag, a }], evmExtras: [] };
          }
          if (src.namespace === "evm") {
            const a = await readEvmWalletAssets(src.address, evmChains).catch(() => null);
            return { wallets, solExtras: [], evmExtras: [{ tag, a }] };
          }
          return { wallets, solExtras: [], evmExtras: [] };
        }
        if (src.kind === "all") {
          const [solExtras, evmExtras] = await Promise.all([
            solanaSelected
              ? Promise.all(
                  wallets
                    .filter((w) => w.namespace === "solana")
                    .map(async (w) => ({ tag: walletProvider(w.providerCode, "solana", w.providerName), a: await readWalletAssets(peridot, w.address) })),
                )
              : Promise.resolve([] as Array<{ tag: ProviderTag; a: LinkedSolAssets | null }>),
            Promise.all(
              wallets
                .filter((w) => w.namespace === "evm")
                .map(async (w) => ({ tag: walletProvider(w.providerCode, "evm", w.providerName), a: await readEvmWalletAssets(w.address, evmChains).catch(() => null) })),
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
      const chainRows = (await chainsP) ?? getCachedChains() ?? [];
      const evmChains = filterChainAccountsForNetwork(chainRows, getNetworkMode());
      const solanaRow = chainRows.find(
        (c) => c.namespace === "solana" && c.isTestnet === (getNetworkMode() === "testnet"),
      );
      const solanaLogo = solanaRow?.logoUrl ?? SOL_IMAGE;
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
      // NFTs follow the same source selection as tokens: smart account and/or
      // the linked wallets the picker is showing (Solana SPL + EVM ERC-721/1155).
      const smartSol = seenRows.find(
        (c) => c.chainNamespace === "solana" && c.accountType === "smart_account",
      )?.address;
      const linkedSol = wallets.filter((w) => w.namespace === "solana").map((w) => w.address);
      const linkedEvm = wallets.filter((w) => w.namespace === "evm").map((w) => w.address);
      const solTargets = !solanaSelected
        ? []
        : src.kind === "account"
          ? (solanaOn && smartSol ? [smartSol] : [])
          : src.kind === "wallet"
            ? (src.namespace === "solana" ? [src.address] : [])
            : [...(solanaOn && smartSol ? [smartSol] : []), ...linkedSol];
      const evmTargets = src.kind === "account"
        ? []
        : src.kind === "wallet"
          ? (src.namespace === "evm" ? [src.address] : [])
          : linkedEvm;
      setNftAddresses({ solana: [...new Set(solTargets)], evm: [...new Set(evmTargets)] });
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
      // A failed linked-wallet read is incomplete too: a zero total then is
      // "couldn't load", never "your portfolio is empty".
      const extrasIncomplete =
        extras.status !== "fulfilled" ||
        extras.value.solExtras.some((e) => e.a === null) ||
        extras.value.evmExtras.some((e) => e.a === null);
      setComplete(
        lamports.status === "fulfilled" && tok.status === "fulfilled" && fiat.status === "fulfilled" && !extrasIncomplete,
      );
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
        // Only the current load closes the signing-block window: a superseded
        // load finishing late must not release it while the new one is still
        // in flight.
        endNetworkTransition();
      }
    }
  }, [peridot]);

  useEffect(() => {
    if (!enabled) return;
    void load();
    return () => { generation.current++; };
  }, [enabled, load, reloadEpoch]);

  // Returning to a retained Home revalidates in the background: cached
  // holdings stay painted, so this never shows a loading page. Enabling the
  // hook (login) already triggers the load effect above, so skip that first
  // transition here.
  const wasActive = useRef(false);
  const wasEnabled = useRef(false);
  useEffect(() => {
    if (!enabled) {
      wasEnabled.current = false;
      wasActive.current = false;
      return;
    }
    const firstEnable = !wasEnabled.current;
    wasEnabled.current = true;
    const becameActive = active && !wasActive.current && !firstEnable;
    wasActive.current = active;
    if (becameActive) void load();
  }, [active, enabled, load]);
  useRevalidate(() => { if (enabled && active) void load(); });

  // NFTs are their own section on Home: read every address in the active
  // source (Solana SPL via the API, EVM ERC-721/1155 via the chain index).
  useEffect(() => {
    if (!enabled || (nftAddresses.solana.length === 0 && nftAddresses.evm.length === 0)) {
      setNfts([]);
      return;
    }
    let alive = true;
    const cachedChains = getCachedChains() ?? [];
    const solanaRow = cachedChains.find(
      (c) => c.namespace === "solana" && c.isTestnet === (getNetworkMode() === "testnet"),
    );
    const evmChains = filterChainAccountsForNetwork(cachedChains, getNetworkMode());
    void Promise.all([
      ...nftAddresses.solana.map((address) => readSolanaNfts(peridot, address, solanaRow?.reference)),
      ...nftAddresses.evm.map((address) => readEvmWalletNfts(address, evmChains).catch(() => [] as NftItem[])),
    ])
      .then((groups) => {
        if (!alive) return;
        const seen = new Set<string>();
        const list: NftItem[] = [];
        for (const nft of groups.flat()) {
          if (seen.has(nft.mint)) continue;
          seen.add(nft.mint);
          list.push(nft);
        }
        setNfts(list);
      })
      .catch(() => {
        if (alive) setNfts([]);
      });
    return () => {
      alive = false;
    };
  }, [enabled, nftAddresses, peridot]);

  // Network switches rebuild the client (new peridot identity), so the load
  // effect above re-runs against the new mode; its finally releases the
  // signing block. Cache keys are network-namespaced, so each mode keeps its
  // own last balance.

  const selectionSnap = useRef(JSON.stringify(getSelection()));
  useEffect(() => {
    if (!enabled) return;
    return subscribeSelectedChains(() => {
      // The store also emits for chain-list refresh and notices; only an actual
      // selection change should clear the cache and restart the load.
      const next = JSON.stringify(getSelection());
      if (next === selectionSnap.current) return;
      selectionSnap.current = next;
      clearApiCache();
      void load();
    });
  }, [enabled, load]);

  // Source picker changed (top bar): re-read the scoped assets. Cache keys are
  // per source, so the previous source's values are never shown as this one's.
  useEffect(() => {
    if (!enabled) return;
    return subscribeAssetSource(() => {
      load();
    });
  }, [enabled, load]);

  // A swap/send just changed on-chain balances: caches were already dropped by
  // the mutating screen, so this load is a real refetch.
  useEffect(() => {
    if (!enabled) return;
    return subscribeWalletRefresh(() => {
      void load();
    });
  }, [enabled, load]);

  // Returning from an external wallet (Phantom tab/extension) or refocusing
  // the app re-reads the selected source so tokens added outside PeridotID
  // appear without a full reload.
  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);

  // Spam/airdrop tokens are not assets: no row, and they never add to the
  // total or to the snapshot other screens read.
  const visibleHoldings = useMemo(
    () => holdings.filter((h) => !isSpamToken(h.coinKey, h.pinned, market.get(h.mint))),
    [holdings, market],
  );
  const coins = useMemo(
    () => buildCoins(visibleHoldings, market, rates?.solUsd),
    [visibleHoldings, market, rates?.solUsd],
  );
  const totalValue = calcTotal({
    holdings: visibleHoldings,
    balanceIdr,
    currency,
    rates,
    market,
  });
  const snapshotError = error ?? balanceError;
  const snapshot = useMemo<InsightSnapshot>(
    () => ({
      coins,
      total: totalValue,
      currency,
      rates,
      complete,
      settled,
      loading: busy,
      error: snapshotError,
    }),
    [busy, coins, complete, currency, rates, settled, snapshotError, totalValue],
  );
  // Only a valued, settled snapshot is worth restoring on the next cold load.
  useEffect(() => {
    if (settled && totalValue > 0) writeCached("insight.snapshot", snapshot);
  }, [settled, snapshot, totalValue]);

  const st = activation?.status;
  return {
    complete,
    settled,
    profile,
    pid,
    balanceIdr,
    balanceError,
    holdings: visibleHoldings,
    coins,
    totalValue,
    snapshot,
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

export type PortfolioData = ReturnType<typeof usePortfolioData>;
