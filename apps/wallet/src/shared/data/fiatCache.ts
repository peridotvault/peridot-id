// Wallet-layer fiat reads (apiCache) sit in front of the SDK's own fiat cache.
// Every fiat mutation clears the SDK cache itself; this module clears the
// wallet-layer keys too so a mutation can never leave a stale balance or
// paginated activity page visible for the rest of the 10s TTL.
import { cachedIdentity, invalidate, invalidatePrefix } from "./apiCache.ts";

/** Drop every wallet-cached fiat read. Keys are identity-scoped by apiCache,
 *  so the prefix covers the current identity's cursor pages as well. */
export function invalidateFiatCache(): void {
  invalidate("fiat.balance");
  invalidatePrefix("fiat.activity:");
  invalidatePrefix("fiat.deposits:");
}

/** Run a fiat mutation and invalidate the wallet cache only when it succeeds. */
export async function mutateFiat<T>(run: () => Promise<T>): Promise<T> {
  const result = await run();
  invalidateFiatCache();
  return result;
}

/** Identity helper for call sites that key per-PID rows themselves. */
export const fiatCachePid = (): string | null => cachedIdentity();
