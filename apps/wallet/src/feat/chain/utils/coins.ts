import { apiLogoUrl } from "../../../shared/app/logo.ts";
import type { TokenMarket } from "../../../shared/data/market.ts";
import type { Currency, Rates } from "../../../shared/data/currency.ts";

/** Native SOL has no mint; this key is both the row id and the group id. */
export const SOL_COIN_KEY = "solana:SOL";
// Native SOL has no mint to look up; its mark is mirrored into Wasabi.
export const SOL_IMAGE = apiLogoUrl("public/tokens/SOL.png");

/**
 * One balance at one chain + provider. `coinKey` is the grouping identity: the
 * same coin on another chain or in another wallet collapses into one row.
 */
export interface AssetHolding {
  coinKey: string;
  /** Market lookup key for this balance (mint, or the native pseudo-mint). */
  mint: string;
  amount: string;
  decimals: number;
  provider: string;
  providerImage?: string;
  chain: string;
  chainImage?: string;
  symbol?: string;
  name?: string;
  image?: string;
  /** Group-wide price override (SOL comes from the FX rates, not the market). */
  priceUsd?: number;
  pinned?: boolean;
}

/** A single chain + provider leg inside a coin row. */
export interface CoinHolding {
  key: string;
  /** Chain-qualified mint of this leg (`eip155:56:0x…`, an SPL mint, `solana:SOL`). */
  mint: string;
  provider: string;
  providerImage?: string;
  chain: string;
  chainImage?: string;
  amount: string;
  raw: string;
  decimals: number;
  valueUsd: number | null;
  /** Share of this coin's combined value (0..1); null when unpriced. */
  allocation: number | null;
}

export interface Coin {
  key: string;
  symbol: string;
  name: string;
  image?: string;
  amount: string;
  raw: string;
  decimals: number;
  /** USD per whole token; undefined when no market data. */
  priceUsd?: number;
  /** The raw market quote this row was built from (market cap, volume). */
  market?: TokenMarket;
  /** One leg per chain/provider; the row expands to list them. */
  holdings: CoinHolding[];
}

/**
 * What the Insight screen needs from Home's loaded portfolio: the same coins,
 * total and rates Home paints, so the two screens can never disagree.
 */
export interface InsightSnapshot {
  coins: Coin[];
  /** Display-currency total (Home's calcTotal), not USD. */
  total: number;
  currency: Currency;
  rates: Rates | null;
  /** False while Home is still loading: a zero total then is unfinished data,
   *  not an empty portfolio, so the snapshot is not cached. */
  complete: boolean;
  /** True once Home's first load attempt has finished, even if an optional
   *  read failed (complete stays false). Pages can open on this snapshot. */
  settled?: boolean;
  /** Home is fetching right now (a cached snapshot paints, then refreshes). */
  loading?: boolean;
  /** Last read error (RPC/fiat), kept apart from a genuinely empty portfolio. */
  error?: string | null;
}

export type PortfolioStatus = "loading" | "error" | "empty" | "ready";

/**
 * What a snapshot-fed screen may show: a zero total is not automatically
 * "empty" — an unfinished, failed or unpriced read must never ask the user to
 * fund a portfolio they already have.
 */
export function portfolioStatus(s: InsightSnapshot | null): PortfolioStatus {
  if (!s) return "loading";
  if (s.total > 0) return "ready";
  if (s.error) return "error";
  if (!s.complete && !s.settled) return "loading";
  if (s.loading) return "loading";
  if (!s.complete) return "error";
  // Holdings exist but priced to zero: prices are missing, not the portfolio.
  if (s.coins.length > 0) return "error";
  return "empty";
}

export function fmtBalance(units: string, decimals: number): string {
  const n = Number(units) / 10 ** decimals;
  if (n === 0) return "0";
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/**
 * Address slug of a coin for /token/<slug>: the coin identity WITHOUT the
 * source prefix (`evm:`, `solana:`), because a row can hold legs from several
 * chains and providers. `evm:ethereum` → `ethereum`, `solana:SOL` → `sol`,
 * an SPL mint stays the mint.
 */
export function coinSlug(key: string): string {
  const cut = key.indexOf(":");
  return (cut === -1 ? key : key.slice(cut + 1)).toLowerCase();
}

/** CoinGecko id behind a coin group (SOL and EVM natives only; SPL has none). */
export function historyId(coinKey: string): string | null {
  if (coinKey === SOL_COIN_KEY) return "solana";
  const id = coinKey.startsWith("evm:") ? coinKey.slice(4) : null;
  // An ERC-20 key is a contract, not a CoinGecko id: asking for its chart would
  // only produce a failed market read.
  return id && !id.startsWith("0x") ? id : null;
}

/**
 * Asset whose price series charts this row: the coin id for a native coin, and
 * the onchain index asset for a held token (`solana:<mint>`,
 * `eip155:<chain>:<contract>`). Null when nothing prices it over time.
 */
export function historyAsset(coin: Coin): string | null {
  const native = historyId(coin.key);
  if (native !== null) return native;
  // Explore-only assets (not held in the wallet) key on their CoinGecko id.
  if (coin.key.startsWith("explore:")) return coin.key.slice("explore:".length);
  if (coin.key.startsWith("solana:")) return coin.key;
  // An ERC-20 row merges the same contract across chains; the first leg's chain
  // charts it (a token held on two chains charts from the first one).
  const mint = coin.holdings[0]?.mint ?? "";
  return /^eip155:\d+:.+$/.test(mint) ? mint : null;
}

/**
 * A spam drop has no real market behind it: no CoinGecko coin id, no market cap,
 * no pool worth $10k and no 24h volume worth $100. Any ONE of those being real
 * keeps the token (a token can be legitimate before a market cap exists).
 */
export const SPAM_MARKET_USD = 10_000;
export const SPAM_VOLUME_USD = 100;

/**
 * Airdrop/scam contract token: the market index knows the token but reports
 * nothing that backs the balance. Native coins and pinned registry rows are
 * never spam, and a token with no market data at all is unknown — listed, not
 * hidden.
 */
export function isSpamToken(coinKey: string, pinned: boolean | undefined, quote?: TokenMarket): boolean {
  // `historyId` is null exactly for contract tokens (ERC-20 / SPL).
  if (pinned || historyId(coinKey) !== null) return false;
  if (!quote?.marketIndexed) return false;
  if (quote.verified) return false;
  if ((quote.marketCapUsd ?? 0) >= SPAM_MARKET_USD) return false;
  if ((quote.liquidityUsd ?? 0) >= SPAM_MARKET_USD) return false;
  if ((quote.volumeUsd24h ?? 0) >= SPAM_VOLUME_USD) return false;
  return true;
}

export function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

/** Token contract behind a coin row; null for a native coin (none exists). */
export function contractOf(coinKey: string): string | null {
  return coinKey.startsWith("solana:") && coinKey !== SOL_COIN_KEY ? coinKey.slice(7) : null;
}

/** The `limit` biggest rows Home shows: largest USD value first, unpriced last. */
export function largestCoins(coins: Coin[], limit: number): Coin[] {
  const usd = (c: Coin) => (c.priceUsd === undefined ? 0 : (Number(c.raw) / 10 ** c.decimals) * c.priceUsd);
  return [...coins].sort((a, b) => usd(b) - usd(a)).slice(0, limit);
}

/**
 * Home list: one coin row per `coinKey` (same coin on other chains/providers
 * merges), SOL first. Metadata comes from the curated registry first, the
 * market lookup second (any mint, not only registry rows).
 */
export function buildCoins(
  holdings: AssetHolding[],
  market?: Map<string, TokenMarket>,
  solPriceUsd?: number,
): Coin[] {
  const groups = new Map<string, Coin & { totalRaw: bigint }>();
  for (const h of holdings) {
    // Phantom hides empty token accounts — zero-balance rows are dust, not assets.
    // Exception: registry-pinned rows (e.g. USDC) always render as entry points.
    if (h.amount === "0" && !h.pinned) continue;
    const quote = market?.get(h.mint);
    // A scrub token has no market behind it: leave it out entirely rather than
    // give it a row (its transfers stay in the history feeds).
    if (isSpamToken(h.coinKey, h.pinned, quote)) continue;
    // CoinGecko is the primary source for label + logo + price; the curated
    // registry only fills gaps (and still decides visibility).
    const priceUsd =
      h.priceUsd ?? quote?.priceUsd ?? (h.coinKey === SOL_COIN_KEY ? solPriceUsd : undefined);
    const units = Number(h.amount) / 10 ** h.decimals;
    let group = groups.get(h.coinKey);
    if (!group) {
      const symbol = quote?.symbol?.trim() || h.symbol?.trim() || shortMint(h.mint);
      const name = quote?.name?.trim() || h.name?.trim() || symbol;
      group = {
        key: h.coinKey,
        symbol,
        name,
        image: quote?.image ?? h.image,
        amount: "0",
        raw: "0",
        decimals: h.decimals,
        priceUsd,
        market: quote,
        holdings: [],
        totalRaw: 0n,
      };
      groups.set(h.coinKey, group);
    }
    group.totalRaw += BigInt(h.amount);
    group.holdings.push({
      key: `${h.provider}:${h.chain}`,
      mint: h.mint,
      provider: h.provider,
      providerImage: h.providerImage,
      chain: h.chain,
      chainImage: h.chainImage,
      amount: fmtBalance(h.amount, h.decimals),
      raw: h.amount,
      decimals: h.decimals,
      valueUsd: priceUsd === undefined ? null : units * priceUsd,
      allocation: null,
    });
  }

  const coins = [...groups.values()].map((g) => ({
    ...g,
    raw: g.totalRaw.toString(),
    amount: fmtBalance(g.totalRaw.toString(), g.decimals),
    holdings: g.holdings,
  }));
  for (const coin of coins) {
    const total = coin.holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
    for (const h of coin.holdings) {
      h.allocation = coin.priceUsd !== undefined && total > 0 && h.valueUsd !== null ? h.valueUsd / total : null;
    }
  }
  // SOL first (existing Home order); the rest keep discovery order.
  const sol = coins.findIndex((c) => c.key === SOL_COIN_KEY);
  if (sol > 0) coins.unshift(...coins.splice(sol, 1));
  return coins.map(({ totalRaw: _totalRaw, ...coin }) => coin);
}

