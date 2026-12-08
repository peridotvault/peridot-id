import { createStore } from "zustand/vanilla";
// Asset source for the Home list (top-bar provider picker). "all" = the smart
// account plus every linked wallet; a wallet = only that address. Login-only
// providers (Google, email) hold no readable assets here, so they reach the
// smart account instead — see ProviderSelect. EVM wallets are read as native
// balances (no ERC-20 discovery yet).

export type AssetSource =
  | { kind: "all" }
  /** The identity's own smart account (what a web2/passkey login reaches). */
  | { kind: "account" }
  | { kind: "wallet"; namespace: "solana" | "evm"; address: string };

/** Same source? (kind + namespace + address; equal sources are a no-op) */
export function sameAssetSource(a: AssetSource, b: AssetSource): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind !== "wallet" || b.kind !== "wallet") return true;
  return a.namespace === b.namespace && a.address === b.address;
}

const ALL: AssetSource = { kind: "all" };

const store = createStore<{ source: AssetSource }>(() => ({ source: ALL }));
export function getAssetSource(): AssetSource { return store.getState().source; }
export function setAssetSource(next: AssetSource): void {
  if (!sameAssetSource(next, store.getState().source)) store.setState({ source: next });
}
export function subscribeAssetSource(listener: () => void): () => void {
  return store.subscribe(() => listener());
}
