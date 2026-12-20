// Invalidation signal after a wallet mutation (swap, send): drop the short-TTL
// display reads and let mounted portfolio screens re-read immediately.
import { invalidate } from "./apiCache.ts";
import { invalidateFiatCache } from "./fiatCache.ts";
import { clearQuoteCache } from "./quoteCache.ts";

const listeners = new Set<() => void>();

export function subscribeWalletRefresh(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Cache-invalidation target for a completed send from `provider` (external
 *  wallet or PeridotID smart account). EVM tokens carry their chain reference
 *  in the mint (`eip155:<reference>:<contract>`). */
export function walletMutationTarget(
  provider: { kind: string; address?: string | null } | null | undefined,
  mint?: string | null,
): { addresses: string[]; evm?: { reference: string; address: string } } {
  if (!provider || !provider.address) return { addresses: [] };
  const addresses = [provider.address];
  if (provider.kind !== "evm") return { addresses };
  const [, reference] = (mint ?? "").split(":");
  return reference ? { addresses, evm: { reference, address: provider.address } } : { addresses };
}

/** Fresh on-chain balances after a mutation; pass external addresses touched. */
export function notifyWalletMutated(
  addresses: string[] = [],
  evm?: { reference: string; address: string },
): void {
  invalidate("wallet.balance");
  invalidate("wallet.tokens");
  invalidateFiatCache();
  clearQuoteCache();
  for (const address of new Set(addresses.filter((a) => typeof a === "string" && a.length > 0))) {
    invalidate(`wallet.assets:${address}`);
  }
  if (evm && evm.reference && evm.address) {
    for (const address of new Set([evm.address, evm.address.toLowerCase()])) {
      invalidate(`evm.balance:${evm.reference}:${address}`);
      invalidate(`evm.tokens:${evm.reference}:${address}`);
    }
  }
  for (const listener of [...listeners]) listener();
}
