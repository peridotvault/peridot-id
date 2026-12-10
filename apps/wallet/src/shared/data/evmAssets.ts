// External EVM wallet balances for the Home asset source. Native coin only:
// ERC-20 discovery needs a token list/indexer, so a MetaMask row shows the
// gas coins it actually holds. Reads go straight to the registry RPCs — the
// PeridotID program/factory has nothing to do with an external wallet.
import type { Chain } from "@peridotvault/pid-types";
import type { TokenBalance } from "@peridotvault/pid-solana";
import { apiLogoUrl } from "../app/logo.ts";
import { cachedRead } from "./apiCache.ts";
import { getQuotes, marketAsset } from "./marketApi.ts";
import type { TokenMarket } from "./market.ts";

/** Provider id per chain reference (`marketAsset` maps it to a `coin:*` id). */
const PRICE_IDS: Record<string, string> = {
  "1": "ethereum",
  "56": "binancecoin",
  "42161": "ethereum",
  "8453": "ethereum",
  "143": "monad",
  "97": "binancecoin",
  "421614": "ethereum",
  "84532": "ethereum",
  "10143": "monad",
};

/** Pseudo-mint for a chain's native coin — never collides with a Solana mint. */
export const nativeMint = (reference: string): string => `eip155:${reference}`;

/**
 * Grouping identity of the native coin: ETH on Base and Arbitrum is one coin,
 * so the Home row merges them; BNB/MON stay separate. Unknown chains fall back
 * to the chain itself (never merged with another).
 */
export const nativeCoinId = (reference: string): string => `evm:${PRICE_IDS[reference] ?? reference}`;

/** Chain name for the merged-row detail ("MetaMask Arbitrum"), not the coin. */
const CHAIN_NAMES: Record<string, string> = {
  "1": "Ethereum",
  "56": "BNB Chain",
  "97": "BNB Testnet",
  "143": "Monad",
  "10143": "Monad Testnet",
  "42161": "Arbitrum",
  "421614": "Arbitrum Sepolia",
  "8453": "Base",
  "84532": "Base Sepolia",
};

export function chainLabel(chain: Pick<Chain, "reference" | "name">): string {
  return CHAIN_NAMES[chain.reference] ?? chain.name;
}

/**
 * Native coin per chain reference (CoinGecko coin ids 279/825/38927): a token
 * row shows the COIN, never the chain it lives on. Marks are mirrored into
 * Wasabi (`db:mirror-logos`) and served by our own logo proxy.
 */
const NATIVE_COIN: Record<string, { name: string; image: string }> = {
  "1": { name: "Ethereum", image: apiLogoUrl("public/tokens/ETH.png") },
  "42161": { name: "Ethereum", image: apiLogoUrl("public/tokens/ETH.png") },
  "421614": { name: "Ethereum", image: apiLogoUrl("public/tokens/ETH.png") },
  "8453": { name: "Ethereum", image: apiLogoUrl("public/tokens/ETH.png") },
  "84532": { name: "Ethereum", image: apiLogoUrl("public/tokens/ETH.png") },
  "56": { name: "BNB", image: apiLogoUrl("public/tokens/BNB.png") },
  "97": { name: "BNB", image: apiLogoUrl("public/tokens/BNB.png") },
  "143": { name: "Monad", image: apiLogoUrl("public/tokens/MON.png") },
  "10143": { name: "Monad", image: apiLogoUrl("public/tokens/MON.png") },
};

export interface EvmBalance {
  reference: string;
  /** Raw wei as a decimal string. */
  amount: string;
}

export interface WalletAssets {
  tokens: TokenBalance[];
  market: Map<string, TokenMarket>;
}

/** Held native balances → Home coin rows (priced rows; zero balances dropped). */
export function buildEvmRows(
  chains: Chain[],
  balances: EvmBalance[],
  quotes: Record<string, TokenMarket> = {},
): WalletAssets {
  const byRef = new Map(balances.map((b) => [b.reference, b.amount]));
  const tokens: TokenBalance[] = [];
  const market = new Map<string, TokenMarket>();
  for (const chain of chains) {
    const amount = byRef.get(chain.reference);
    if (!amount || amount === "0") continue;
    const mint = nativeMint(chain.reference);
    tokens.push({ mint, amount, decimals: chain.decimals, account: "" });
    const coin = NATIVE_COIN[chain.reference];
    // Same market quote the chain's coin id carries (price + market cap).
    const quote = quotes[PRICE_IDS[chain.reference] ?? ""];
    market.set(mint, {
      name: coin?.name ?? chain.nativeSymbol,
      symbol: chain.nativeSymbol,
      image: coin?.image,
      ...quote,
      priceUsd: quote?.priceUsd,
      marketCapUsd: quote?.marketCapUsd,
      volumeUsd24h: quote?.volumeUsd24h,
    });
  }
  return { tokens, market };
}

async function nativeQuotes(references: string[]): Promise<Record<string, TokenMarket>> {
  const ids = [...new Set(references.map((r) => PRICE_IDS[r]).filter(Boolean))];
  const quotes = await getQuotes(ids);
  return Object.fromEntries(ids.flatMap((id) => { const quote = quotes.get(marketAsset(id)); return quote ? [[id, quote]] : []; }));
}

async function nativeBalance(rpcUrl: string, address: string): Promise<string | null> {
  const res = await fetch(rpcUrl, {
    signal: AbortSignal.timeout(8000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }),
  }).catch(() => null);
  const json = res?.ok ? ((await res.json().catch(() => null)) as { result?: unknown } | null) : null;
  if (typeof json?.result !== "string") return null;
  try {
    return BigInt(json.result).toString();
  } catch {
    return null;
  }
}

/** Native balances of an external EVM wallet across the given registry rows. */
export async function readEvmWalletAssets(address: string, chains: Chain[]): Promise<WalletAssets> {
  const rows = chains.filter((c) => c.namespace === "eip155" && c.rpcUrls?.[0]);
  const read = await Promise.all(
    rows.map(async (c) => {
      const amount = await cachedRead(`evm.balance:${c.reference}:${address}`, { ttlMs: 10_000, tier: "device", staleOnError: true }, () => nativeBalance(c.rpcUrls[0], address));
      return amount && amount !== "0" ? { reference: c.reference, amount } : null;
    }),
  );
  const held = read.filter((b): b is EvmBalance => b !== null);
  return buildEvmRows(rows, held, await nativeQuotes(held.map((b) => b.reference)));
}
