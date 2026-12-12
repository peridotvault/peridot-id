import type { Chain, ChainAccount, LinkedWallet } from "@peridotvault/pid-types";
import { walletBrandIcon, walletBrandLabel } from "../../../shared/data/walletBrand.ts";
import { SOL_IMAGE } from "./coins.ts";

export interface DepositTarget {
  key: string;
  label: string;
  sublabel: string;
  address: string;
  qrValue: string;
  /** Brand/chain mark URL (API-served); absent means no known icon. */
  iconUrl?: string;
  /** Logos of every chain that answers at this same address (linked EVM
   *  wallets); empty when the registry carries no logos. */
  chainIcons?: string[];
}

// ponytail: offline fallback labels — registry rows (GET /v1/chains, managed in
// the dashboard) win so a newly registered chain shows its real name/symbol.
const EVM_LABELS: Record<string, { label: string; asset: string }> = {
  "10143": { label: "Monad Testnet", asset: "MON" },
  "97": { label: "BNB Testnet", asset: "tBNB" },
  "421614": { label: "Arbitrum Sepolia", asset: "ETH" },
  "84532": { label: "Base Sepolia", asset: "ETH" },
};

function registryRow(chains: Chain[], namespace: string, reference: string): Chain | undefined {
  return chains.find((c) => c.namespace === namespace && c.reference === reference);
}

/** PeridotID's own mark, the provider of every smart-account address. */
const PERIDOT_ICON = walletBrandIcon("passkey");

/** Deposit cards for the wallet's smart-account rows plus every linked
 *  external wallet. `chains` is the registry list (optional — labels fall back
 *  to the built-in table). */
export function buildDepositTargets(
  accounts: ChainAccount[],
  chains: Chain[] = [],
  wallets: LinkedWallet[] = [],
): DepositTarget[] {
  const rows = (accounts ?? []).filter((c) => c.accountType === "smart_account");
  // One row per address: the smart account's chain, or a linked wallet brand.
  // chainIcons says which chains answer at that same address.
  const targets: DepositTarget[] = rows.map((c, i) => {
    if (c.chainNamespace === "solana") {
      return {
        key: `solana-${i}`,
        label: "Solana",
        sublabel: "SOL or SPL tokens",
        address: c.address,
        qrValue: `solana:${c.address}`,
        iconUrl: PERIDOT_ICON,
        chainIcons: [registryRow(chains, "solana", c.chainReference)?.logoUrl ?? SOL_IMAGE],
      };
    }
    const known = registryRow(chains, "eip155", c.chainReference);
    const fallback = EVM_LABELS[c.chainReference];
    return {
      key: `eip155-${c.chainReference}`,
      label: known?.name ?? fallback?.label ?? `EVM ${c.chainReference}`,
      sublabel: known?.nativeSymbol ?? fallback?.asset ?? "native",
      address: c.address,
      qrValue: c.address,
      iconUrl: PERIDOT_ICON,
      chainIcons: known?.logoUrl ? [known.logoUrl] : [],
    };
  });
  // Linked external wallets (Phantom/MetaMask): the address is real on every
  // network, including mainnet where no PeridotID program/contract exists yet.
  // An EVM address is identical on every EVM chain, so it gets one card — and
  // the card shows the logos of the chains that answer at that address.
  const evmChainIcons = [
    ...new Set(
      chains
        .filter((c) => c.namespace === "eip155")
        .map((c) => c.logoUrl)
        .filter((url): url is string => !!url),
    ),
  ];
  const seen = new Set<string>();
  for (const w of wallets ?? []) {
    if (seen.has(w.address)) continue;
    seen.add(w.address);
    const name = walletBrandLabel(w.providerCode, w.namespace);
    targets.push({
      key: `wallet-${w.namespace}-${w.address}`,
      label: name,
      sublabel: w.namespace === "solana" ? "SOL or SPL tokens" : "same address on every EVM chain",
      address: w.address,
      qrValue: w.namespace === "solana" ? `solana:${w.address}` : w.address,
      iconUrl: walletBrandIcon(w.providerCode),
      chainIcons: w.namespace === "evm" ? evmChainIcons : [SOL_IMAGE],
    });
  }
  return targets;
}
