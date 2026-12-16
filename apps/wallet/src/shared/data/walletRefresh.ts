// Invalidation signal after a wallet mutation (swap, send): drop the short-TTL
// display reads and let mounted portfolio screens re-read immediately.
import { invalidate } from "./apiCache.ts";

const listeners = new Set<() => void>();

export function subscribeWalletRefresh(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Fresh on-chain balances after a mutation; pass external addresses touched. */
export function notifyWalletMutated(addresses: string[] = []): void {
  invalidate("wallet.balance");
  invalidate("wallet.tokens");
  invalidate("fiat.balance");
  for (const address of new Set(addresses.filter((a) => typeof a === "string" && a.length > 0))) {
    invalidate(`wallet.assets:${address}`);
  }
  for (const listener of [...listeners]) listener();
}
