// EVM swap token catalogue for one chain: held portfolio legs + curated
// registry rows + a small set of common tokens so a fresh wallet can still buy
// the chain's majors. Native is always the 0xEeee… sentinel required by the
// router; ERC-20 addresses are lower-case identities.
import type { RegistryToken } from "@peridotvault/pid-types";
import { EVM_NATIVE_TOKEN } from "../../../shared/data/swap.ts";
import { fmtBalance, type Coin } from "./coins.ts";

export interface EvmSwapToken {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  raw: string;
  balance: string;
  image?: string;
  priceUsd?: number;
  valueUsd?: number | null;
}

interface CommonToken {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
}

/** Common quote/route tokens per supported EVM chain. */
const COMMON: Record<string, CommonToken[]> = {
  "1": [
    { address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", symbol: "USDC", name: "USD Coin", decimals: 6 },
    { address: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", name: "Tether USD", decimals: 6 },
    { address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
  ],
  "56": [
    { address: "0x55d398326f99059ff775485246999027b3197955", symbol: "USDT", name: "Tether USD", decimals: 18 },
    { address: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", symbol: "USDC", name: "USD Coin", decimals: 18 },
    { address: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", symbol: "WBNB", name: "Wrapped BNB", decimals: 18 },
    { address: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", symbol: "CAKE", name: "PancakeSwap", decimals: 18 },
  ],
  "8453": [
    { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", name: "USD Coin", decimals: 6 },
    { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
  ],
  "42161": [
    { address: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", symbol: "USDC", name: "USD Coin", decimals: 6 },
    { address: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", symbol: "USDT", name: "Tether USD", decimals: 6 },
    { address: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
  ],
  "137": [
    { address: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", symbol: "USDC", name: "USD Coin", decimals: 6 },
    { address: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", symbol: "USDT", name: "Tether USD", decimals: 6 },
    { address: "0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270", symbol: "WPOL", name: "Wrapped POL", decimals: 18 },
  ],
  "10": [
    { address: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", symbol: "USDC", name: "USD Coin", decimals: 6 },
    { address: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", symbol: "USDT", name: "Tether USD", decimals: 6 },
    { address: "0x4200000000000000000000000000000000000006", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
  ],
};

export function evmCommonTokens(chainReference: string): CommonToken[] {
  return COMMON[chainReference] ?? [];
}

function addRaw(current: string, extra: string): string {
  try {
    return (BigInt(current || "0") + BigInt(extra || "0")).toString();
  } catch {
    return current || "0";
  }
}

export function evmSwapCatalog(
  coins: Coin[],
  match: (holding: Coin["holdings"][number]) => boolean,
  chain: { reference: string; name: string; nativeSymbol: string; decimals: number },
  registry: RegistryToken[] = [],
): EvmSwapToken[] {
  const byAddress = new Map<string, EvmSwapToken & { _coinPrice?: number }>();
  const nativeKey = EVM_NATIVE_TOKEN;
  byAddress.set(nativeKey, {
    address: nativeKey,
    symbol: chain.nativeSymbol.toUpperCase(),
    name: chain.name,
    decimals: chain.decimals,
    raw: "0",
    balance: "0",
  });
  for (const coin of coins) {
    for (const h of coin.holdings) {
      if (!match(h)) continue;
      const prefix = `eip155:${chain.reference}`;
      if (h.mint !== prefix && !h.mint.startsWith(`${prefix}:`)) continue;
      const address = h.mint === prefix ? nativeKey : (h.mint.slice(prefix.length + 1).toLowerCase());
      if (address !== nativeKey && !/^0x[0-9a-f]{40}$/.test(address)) continue;
      const existing = byAddress.get(address);
      const raw = existing ? addRaw(existing.raw, h.raw) : h.raw;
      const units = Number(raw) / 10 ** h.decimals;
      byAddress.set(address, {
        address,
        symbol: (coin.symbol || (address === nativeKey ? chain.nativeSymbol : address.slice(0, 6))).toUpperCase(),
        name: coin.name || coin.symbol || chain.name,
        decimals: h.decimals,
        raw,
        balance: fmtBalance(raw, h.decimals),
        image: coin.image,
        priceUsd: coin.priceUsd,
        valueUsd: coin.priceUsd === undefined ? h.valueUsd ?? null : units * coin.priceUsd,
        _coinPrice: coin.priceUsd,
      });
    }
  }
  for (const token of evmCommonTokens(chain.reference)) {
    if (byAddress.has(token.address)) continue;
    byAddress.set(token.address, { ...token, raw: "0", balance: "0" });
  }
  for (const row of registry) {
    if (row.chainNamespace !== "eip155" || row.chainReference !== chain.reference) continue;
    const address = row.mint.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) continue;
    const existing = byAddress.get(address);
    if (existing) {
      byAddress.set(address, {
        ...existing,
        symbol: existing.raw === "0" ? row.symbol.toUpperCase() : existing.symbol,
        name: existing.raw === "0" ? row.name : existing.name,
        image: existing.image ?? row.logoUrl ?? undefined,
      });
    } else {
      byAddress.set(address, {
        address,
        symbol: row.symbol.toUpperCase(),
        name: row.name,
        decimals: row.decimals,
        raw: "0",
        balance: "0",
        image: row.logoUrl ?? undefined,
      });
    }
  }
  return [...byAddress.values()]
    .map(({ _coinPrice: _unused, ...token }) => token)
    .sort((a, b) => {
      const heldA = BigInt(a.raw || "0") > 0n ? 1 : 0;
      const heldB = BigInt(b.raw || "0") > 0n ? 1 : 0;
      if (heldA !== heldB) return heldB - heldA;
      return (b.valueUsd ?? 0) - (a.valueUsd ?? 0);
    });
}

export function hasPositiveRaw(token: Pick<EvmSwapToken, "raw">): boolean {
  try {
    return BigInt(token.raw || "0") > 0n;
  } catch {
    return false;
  }
}
