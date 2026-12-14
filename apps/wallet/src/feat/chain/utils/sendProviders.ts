// Who can send what: the smart account plus every linked wallet that actually
// holds something in Home's portfolio. A tab is a provider, its `match`
// selects that provider's legs out of the shared coin list.
import { walletBrandIcon, walletBrandLabel } from "../../../shared/data/walletBrand.ts";
import type { Coin, CoinHolding } from "./coins.ts";

/** Home tags the smart account's legs with this label. */
export const PERIDOT_LABEL = "PeridotID";

export interface SendProvider {
  key: string;
  label: string;
  image?: string;
  /** Who signs: the passkey smart account, or an injected wallet's namespace. */
  kind: "peridot" | "solana" | "evm";
  /** Linked wallet address (external kinds only). */
  address?: string;
  match: (holding: CoinHolding) => boolean;
}

/** The shape of a linked wallet this module needs (`LinkedWallet` compatible). */
export interface LinkedWalletRef {
  namespace: "solana" | "evm";
  address: string;
  providerCode?: string | null;
}

const namespaceOf = (h: CoinHolding): "solana" | "evm" => (h.mint.startsWith("eip155:") ? "evm" : "solana");

/**
 * Send tabs: the smart account first, then linked wallets holding at least one
 * token. A wallet with nothing in the portfolio gets no tab (an empty tab is
 * not a provider choice).
 */
export function buildSendProviders(coins: Coin[], wallets: LinkedWalletRef[]): SendProvider[] {
  const legs = coins.flatMap((c) => c.holdings);
  const providers: SendProvider[] = [
    {
      key: "peridot",
      label: PERIDOT_LABEL,
      kind: "peridot",
      match: (h) => h.provider === PERIDOT_LABEL,
    },
  ];
  for (const wallet of wallets) {
    const label = walletBrandLabel(wallet.providerCode, wallet.namespace);
    const provider: SendProvider = {
      key: `${wallet.namespace}:${wallet.address}`,
      label,
      image: walletBrandIcon(wallet.providerCode),
      kind: wallet.namespace,
      address: wallet.address,
      // shortcut: a leg carries the brand label, not the address, so two wallets
      // of one brand share a tab. Add the address to AssetHolding when one
      // identity can link two wallets of the same brand.
      match: (h) => h.provider === label && namespaceOf(h) === wallet.namespace,
    };
    if (legs.some(provider.match)) providers.push(provider);
  }
  return providers;
}
