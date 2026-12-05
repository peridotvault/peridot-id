// External EVM wallet balances for the Home asset source. Native coin only:
// ERC-20 discovery needs a token list/indexer, so a MetaMask row shows the
// gas coins it actually holds. Reads go straight to the registry RPCs — the
// PeridotID program/factory has nothing to do with an external wallet.
import type { Chain } from "@peridotvault/pid-types";
import type { TokenBalance } from "@peridotvault/pid-solana";
import type { TokenMarket } from "./market";

/** CoinGecko id per chain reference (simple-price keys). */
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
 * row shows the COIN, never the chain it lives on.
 */
const NATIVE_COIN: Record<string, { name: string; image: string }> = {
  "1": { name: "Ethereum", image: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png" },
  "42161": { name: "Ethereum", image: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png" },
  "421614": { name: "Ethereum", image: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png" },
  "8453": { name: "Ethereum", image: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png" },
  "84532": { name: "Ethereum", image: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png" },
  "56": { name: "BNB", image: "https://coin-images.coingecko.com/coins/images/825/large/bnb-icon2_2x.png" },
  "97": { name: "BNB", image: "https://coin-images.coingecko.com/coins/images/825/large/bnb-icon2_2x.png" },
  "143": { name: "Monad", image: "https://coin-images.coingecko.com/coins/images/38927/large/mon.png" },
  "10143": { name: "Monad", image: "https://coin-images.coingecko.com/coins/images/38927/large/mon.png" },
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
    // Same CoinGecko quote the chain's coin id carries (price + market cap).
    const quote = quotes[PRICE_IDS[chain.reference] ?? ""];
    market.set(mint, {
      name: coin?.name ?? chain.nativeSymbol,
      symbol: chain.nativeSymbol,
      image: coin?.image,
      priceUsd: quote?.priceUsd ?? 0,
      marketCapUsd: quote?.marketCapUsd,
      volumeUsd24h: quote?.volumeUsd24h,
    });
  }
  return { tokens, market };
}

let priceCache: { at: number; quotes: Record<string, TokenMarket> } | null = null;

async function nativeQuotes(references: string[]): Promise<Record<string, TokenMarket>> {
  if (priceCache && Date.now() - priceCache.at < 60_000) return priceCache.quotes;
  const ids = [...new Set(references.map((r) => PRICE_IDS[r]).filter(Boolean))];
  if (ids.length === 0) return {};
  // Keyless public endpoint: a Pro key must never ship to the browser.
  const res = await fetch(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`,
  ).catch(() => null);
  const json = res?.ok
    ? ((await res.json().catch(() => ({}))) as Record<string, { usd?: number; usd_market_cap?: number; usd_24h_vol?: number }>)
    : {};
  const quotes: Record<string, TokenMarket> = {};
  for (const id of ids) {
    const usd = Number(json[id]?.usd);
    if (!Number.isFinite(usd) || usd <= 0) continue;
    const marketCapUsd = Number(json[id]?.usd_market_cap);
    const volumeUsd24h = Number(json[id]?.usd_24h_vol);
    quotes[id] = {
      priceUsd: usd,
      marketCapUsd: Number.isFinite(marketCapUsd) ? marketCapUsd : undefined,
      volumeUsd24h: Number.isFinite(volumeUsd24h) ? volumeUsd24h : undefined,
    };
  }
  priceCache = { at: Date.now(), quotes };
  return quotes;
}

async function nativeBalance(rpcUrl: string, address: string): Promise<string | null> {
  const res = await fetch(rpcUrl, {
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
      const amount = await nativeBalance(c.rpcUrls[0], address);
      return amount && amount !== "0" ? { reference: c.reference, amount } : null;
    }),
  );
  const held = read.filter((b): b is EvmBalance => b !== null);
  return buildEvmRows(rows, held, await nativeQuotes(held.map((b) => b.reference)));
}
