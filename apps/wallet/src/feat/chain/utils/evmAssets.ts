// External EVM wallet balances for the Home asset source. Native coin only:
// ERC-20 discovery needs a token list/indexer, so a MetaMask row shows the
// gas coins it actually holds. Reads go straight to the registry RPCs — the
// PeridotID program/factory has nothing to do with an external wallet.
import type { Chain } from "@peridotvault/pid-types";
import type { NftItem, TokenBalance } from "@peridotvault/pid-solana";
import { apiBaseUrl } from "../../../shared/app/config.ts";
import { apiLogoUrl } from "../../../shared/app/logo.ts";
import { cachedRead } from "../../../shared/data/apiCache.ts";
import { getQuotes, marketAsset } from "../../../shared/data/marketApi.ts";
import type { TokenMarket } from "../../../shared/data/market.ts";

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

/** Chains the API covers with a transfer feed: CoinGecko Onchain + chain index. */
export const INDEXED_EVM_CHAINS = ["1", "56", "8453", "42161"] as const;

/** Chains that can list ERC-20 holdings (CoinGecko prices them, or the index). */
export const TOKEN_CHAINS = ["1", "56", "8453", "42161"] as const;

/** Chains whose chain index lists ERC-721 / ERC-1155 collectibles. */
export const NFT_CHAINS = ["1", "8453", "42161"] as const;

/** Pseudo-mint of an ERC-20 holding: chain + contract, so tokens never merge. */
export const tokenMint = (reference: string, contract: string): string =>
  `eip155:${reference}:${contract.toLowerCase()}`;

/**
 * Grouping identity of the native coin: ETH on Base and Arbitrum is one coin,
 * so the Home row merges them; BNB/MON stay separate. Unknown chains fall back
 * to the chain itself (never merged with another).
 */
export const nativeCoinId = (reference: string): string => `evm:${PRICE_IDS[reference] ?? reference}`;

/** Chain name for the merged-row detail ("MetaMask Arbitrum"), not the coin. */
export const CHAIN_NAMES: Record<string, string> = {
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

/** Mark for a native coin identity; a registry token carries its own logoUrl. */
export const NATIVE_IMAGES: Record<string, string> = {
  "evm:ethereum": apiLogoUrl("public/tokens/ETH.png"),
  "evm:binancecoin": apiLogoUrl("public/tokens/BNB.png"),
  "evm:monad": apiLogoUrl("public/tokens/MON.png"),
};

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

/** One ERC-20 holding from the chain index (base units), priced when known. */
export interface EvmTokenBalance {
  reference: string;
  /** Contract, lowercase. */
  contract: string;
  symbol: string | null;
  name: string | null;
  decimals: number;
  amount: string;
  priceUsd: number | null;
  /** Logo URL from the index; null when the token has no indexed image. */
  image: string | null;
  /** Market signals the spam test reads (null/false when the index has none). */
  liquidityUsd: number | null;
  volumeUsd24h: number | null;
  marketCapUsd: number | null;
  verified: boolean;
  marketIndexed: boolean;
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
  erc20: EvmTokenBalance[] = [],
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
  // ERC-20 holdings: the token's own coin row, priced from the provider when it
  // indexes the contract (an unpriced row still lists, just without a value).
  for (const t of erc20) {
    if (!t.amount || t.amount === "0") continue;
    const mint = tokenMint(t.reference, t.contract);
    tokens.push({ mint, amount: t.amount, decimals: t.decimals, account: "" });
    market.set(mint, {
      name: t.name ?? t.symbol ?? undefined,
      symbol: t.symbol ?? undefined,
      image: t.image ?? undefined,
      address: t.contract,
      priceUsd: t.priceUsd ?? undefined,
      liquidityUsd: t.liquidityUsd ?? undefined,
      volumeUsd24h: t.volumeUsd24h ?? undefined,
      marketCapUsd: t.marketCapUsd ?? undefined,
      verified: t.verified,
      marketIndexed: t.marketIndexed,
    });
  }
  return { tokens, market };
}

async function nativeQuotes(references: string[]): Promise<Record<string, TokenMarket>> {
  const ids = [...new Set(references.map((r) => PRICE_IDS[r]).filter(Boolean))];
  const quotes = await getQuotes(ids);
  return Object.fromEntries(ids.flatMap((id) => {
    const quote = quotes.get(marketAsset(id));
    if (!quote) return [];
    const priceUsd = typeof quote.priceUsd === "number" && quote.priceUsd > 0 ? quote.priceUsd : undefined;
    return [[id, { ...quote, priceUsd } as TokenMarket]];
  }));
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

/** One page of ERC-20 holdings from the chain index, cached per chain+address. */
async function tokenBalances(reference: string, address: string): Promise<EvmTokenBalance[]> {
  const res = await fetch(
    `${apiBaseUrl()}/v1/market/wallets/${encodeURIComponent(address)}/tokens?chain=${reference}`,
    { signal: AbortSignal.timeout(5_000) },
  );
  if (!res.ok) throw new Error(`Tokens HTTP ${res.status}`);
  const json = (await res.json()) as {
    tokens?: {
      token: string; symbol: string | null; name: string | null; decimals: number; amount: string;
      priceUsd: number | null; image?: string | null; liquidityUsd?: number | null; volumeUsd24h?: number | null;
      marketCapUsd?: number | null; verified?: boolean; marketIndexed?: boolean;
    }[];
  };
  if (!Array.isArray(json.tokens)) return [];
  return json.tokens.map((t) => ({
    reference,
    contract: t.token.toLowerCase(),
    symbol: t.symbol,
    name: t.name,
    decimals: t.decimals,
    amount: t.amount,
    priceUsd: t.priceUsd ?? null,
    image: t.image ?? null,
    liquidityUsd: t.liquidityUsd ?? null,
    volumeUsd24h: t.volumeUsd24h ?? null,
    marketCapUsd: t.marketCapUsd ?? null,
    verified: t.verified ?? false,
    marketIndexed: t.marketIndexed ?? false,
  }));
}

interface MarketWalletNft {
  chain: string;
  contract: string;
  tokenId: string;
  name: string | null;
  image: string | null;
  collection: string | null;
  symbol: string | null;
  type: string;
}

/** One page of NFT holdings from the chain index, cached per chain+address. */
async function walletNfts(reference: string, address: string): Promise<MarketWalletNft[]> {
  const res = await fetch(
    `${apiBaseUrl()}/v1/market/wallets/${encodeURIComponent(address)}/nfts?chain=${reference}`,
    { signal: AbortSignal.timeout(8_000) },
  );
  if (!res.ok) throw new Error(`NFTs HTTP ${res.status}`);
  const json = (await res.json()) as { nfts?: MarketWalletNft[] };
  return Array.isArray(json.nfts) ? json.nfts : [];
}

/** ERC-721 / ERC-1155 collectibles of an external EVM wallet across indexed chains. */
export async function readEvmWalletNfts(address: string, chains: Chain[]): Promise<NftItem[]> {
  const rows = chains.filter((c) => c.namespace === "eip155" && (NFT_CHAINS as readonly string[]).includes(c.reference));
  const groups = await Promise.all(
    rows.map((c) =>
      cachedRead(
        `evm.nfts:${c.reference}:${address}`,
        { ttlMs: 120_000, tier: "device", staleOnError: true },
        () => walletNfts(c.reference, address),
      ).catch(() => [] as MarketWalletNft[]),
    ),
  );
  return groups.flat().map((nft) => ({
    mint: `eip155:${nft.chain}:${nft.contract}:${nft.tokenId}`,
    ...(nft.name ? { name: nft.name } : {}),
    ...(nft.image ? { image: nft.image } : {}),
  }));
}

/** Native balances of an external EVM wallet across the given registry rows. */
export async function readEvmWalletAssets(address: string, chains: Chain[]): Promise<WalletAssets> {
  const rows = chains.filter((c) => c.namespace === "eip155" && c.rpcUrls?.[0]);
  const indexed = rows.filter((c) => (TOKEN_CHAINS as readonly string[]).includes(c.reference));
  const [read, erc20] = await Promise.all([
    Promise.all(
      rows.map(async (c) => {
        const amount = await cachedRead(`evm.balance:${c.reference}:${address}`, { ttlMs: 10_000, tier: "device", staleOnError: true }, () => nativeBalance(c.rpcUrls[0], address));
        return amount && amount !== "0" ? { reference: c.reference, amount } : null;
      }),
    ),
    // ERC-20 holdings come from the index, not the RPC: a failed read must not
    // erase the rows the last good read produced.
    Promise.all(
      indexed.map((c) =>
        cachedRead(`evm.tokens:${c.reference}:${address}`, { ttlMs: 60_000, tier: "device", staleOnError: true }, () => tokenBalances(c.reference, address)).catch(() => [] as EvmTokenBalance[]),
      ),
    ),
  ]);
  const held = read.filter((b): b is EvmBalance => b !== null);
  const tokens = erc20.flat();
  return buildEvmRows(rows, held, await nativeQuotes(held.map((b) => b.reference)), tokens);
}
