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

type Listener = () => void;
const listeners = new Set<Listener>();

let current: AssetSource = ALL;

export function getAssetSource(): AssetSource {
  return current;
}

export function setAssetSource(next: AssetSource): void {
  if (sameAssetSource(next, current)) return;
  current = next;
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* a dead subscriber must not break the store */
    }
  });
}

export function subscribeAssetSource(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
