// Short-lived swap quote cache. Quotes carry account-specific fields (`taker`,
// `feeAccount`, `calls`) so entries are keyed by the cached identity and wiped
// on any cache reset (logout, account switch, selection/network switch) and on
// balance-changing mutations (walletRefresh).
import { cachedIdentity, onCacheReset } from "./apiCache.ts";

interface Entry<T> {
  at: number;
  quote: T;
}

const TTL_MS = 15_000;
const MAX_ENTRIES = 50;
const entries = new Map<string, Entry<unknown>>();

onCacheReset(() => clearQuoteCache());

export function swapQuoteKey(parts: {
  network: string;
  input: string;
  output: string;
  amount: string;
  owner?: string | null;
  identity?: string | null;
}): string {
  const identity = parts.identity === undefined ? cachedIdentity() : parts.identity;
  return `${parts.network}:${identity ?? "anon"}:${parts.owner ?? ""}:${parts.input}:${parts.output}:${parts.amount}`;
}

export function getSwapQuote<T>(key: string, now: number = Date.now()): T | null {
  const hit = entries.get(key);
  if (!hit) return null;
  if (now - hit.at >= TTL_MS) {
    entries.delete(key);
    return null;
  }
  return hit.quote as T;
}

export function setSwapQuote<T>(key: string, quote: T, now: number = Date.now()): void {
  entries.delete(key);
  entries.set(key, { at: now, quote });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

export function clearQuoteCache(): void {
  entries.clear();
}
