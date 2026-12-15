// Solana tokens the swap flow can trade, built from Home's portfolio snapshot.
// A swap runs from one provider (the smart account or a linked external
// wallet), so the sell list matches that provider's own Solana legs.
import type { RegistryToken } from "@peridotvault/pid-types";
import { SOL_MINT, USDC_MINT, USDT_MINT } from "../../../shared/data/swap.ts";
import { fmtBalance, isSpamToken, SOL_COIN_KEY, type Coin, type CoinHolding } from "./coins.ts";
import { PERIDOT_LABEL } from "./sendProviders.ts";

export interface SwapToken {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Base units as reported by the portfolio. */
  raw: string;
  /** Grouped display balance. */
  balance: string;
  image?: string;
  /** USD value of the held leg (null/undefined when unpriced or not held). */
  valueUsd?: number | null;
  /** Market flags a token with no real market behind it (airdrop/dust). */
  spam?: boolean;
}

const SOLANA_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Solana tokens held by one provider (`match` selects its portfolio legs). */
export function swapTokensFor(coins: Coin[], match: (h: CoinHolding) => boolean): SwapToken[] {
  const out = new Map<string, SwapToken>();
  for (const coin of coins) {
    for (const h of coin.holdings) {
      if (!match(h)) continue;
      if (h.mint.startsWith("eip155:")) continue;
      const mint = h.mint === SOL_COIN_KEY || h.mint === "solana:SOL" ? SOL_MINT : h.mint;
      if (!SOLANA_PUBKEY.test(mint) || out.has(mint)) continue;
      out.set(mint, {
        mint,
        symbol: coin.symbol.toUpperCase(),
        name: coin.name,
        decimals: h.decimals,
        raw: h.raw,
        balance: fmtBalance(h.raw, h.decimals),
        image: coin.image,
        valueUsd: h.valueUsd ?? null,
        spam: isSpamToken(coin.key, coin.key === SOL_COIN_KEY, coin.market),
      });
    }
  }
  return [...out.values()];
}

/** All Solana tokens held by the smart account (zero balances included). */
export function smartAccountSwapTokens(coins: Coin[]): SwapToken[] {
  return swapTokensFor(coins, (h) => h.provider === PERIDOT_LABEL);
}

const KNOWN_SOLANA_TOKENS: Pick<SwapToken, "mint" | "symbol" | "name" | "decimals">[] = [
  { mint: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9 },
  { mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6 },
  { mint: USDT_MINT, symbol: "USDT", name: "Tether USD", decimals: 6 },
];

/** Curated Solana registry rows as swap choices (zero balance until held). */
export function registrySwapTokens(rows: RegistryToken[]): SwapToken[] {
  return rows
    .filter((r) => r.chainNamespace === "solana" && SOLANA_PUBKEY.test(r.mint))
    .map((r) => ({
      mint: r.mint,
      symbol: r.symbol.toUpperCase(),
      name: r.name,
      decimals: r.decimals,
      raw: "0",
      balance: "0",
      image: r.logoUrl ?? undefined,
    }));
}

/**
 * Every token either picker can offer: SOL/USDC/USDT, the curated Solana
 * registry, and every Solana leg in the portfolio (with its real balance).
 */
export function swapCatalog(coins: Coin[], registry: RegistryToken[]): SwapToken[] {
  const byMint = new Map<string, SwapToken>();
  for (const known of KNOWN_SOLANA_TOKENS) {
    byMint.set(known.mint, { ...known, raw: "0", balance: "0" });
  }
  for (const t of registrySwapTokens(registry)) {
    const known = byMint.get(t.mint);
    // Keep SOL's canonical symbol/name; take the registry logo only.
    if (known) byMint.set(t.mint, { ...known, image: known.image ?? t.image });
    else byMint.set(t.mint, t);
  }
  for (const t of swapTokensFor(coins, () => true)) {
    const meta = byMint.get(t.mint);
    byMint.set(t.mint, {
      ...t,
      name: t.name || meta?.name || t.symbol,
      image: t.image ?? meta?.image,
    });
  }
  return [...byMint.values()];
}

/** Receiving choices: every Solana token in the portfolio plus SOL/USDC/USDT. */
export function receivableSwapTokens(coins: Coin[]): SwapToken[] {
  return swapCatalog(coins, []);
}

/** Tokens with a positive balance — the only usable "you pay" choices. */
export function sellableSwapTokens(tokens: SwapToken[]): SwapToken[] {
  return tokens.filter((t) => {
    try {
      return BigInt(t.raw) > 0n;
    } catch {
      return false;
    }
  });
}

export function displayUnits(raw: string, decimals: number): string {
  try {
    const value = Number(raw) / 10 ** decimals;
    return value.toLocaleString("en-US", { maximumFractionDigits: Math.min(8, Math.max(2, decimals)) });
  } catch {
    return raw;
  }
}

/** Exact plain-decimal amount (no grouping) for filling the amount field. */
export { baseUnitsToHuman as humanAmount } from "../../../shared/data/balanceReserve.ts";

/** True for a real held pick worth surfacing at the top of the token list. */
export function isTopSwapToken(token: SwapToken): boolean {
  if (token.spam) return false;
  if ((token.valueUsd ?? 0) <= 1) return false;
  try {
    return BigInt(token.raw) > 0n;
  } catch {
    return false;
  }
}

/** Top choices first (held, > $1, not spam), then other held, then the rest. */
export function sortSwapOptions(tokens: SwapToken[]): SwapToken[] {
  const top = tokens.filter(isTopSwapToken).sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  const rest = tokens.filter((t) => !isTopSwapToken(t));
  const heldSorted = rest
    .filter((t) => {
      try {
        return BigInt(t.raw) > 0n;
      } catch {
        return false;
      }
    })
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  const heldSet = new Set(heldSorted.map((t) => t.mint));
  const zero = rest.filter((t) => !heldSet.has(t.mint));
  return [...top, ...heldSorted, ...zero];
}
