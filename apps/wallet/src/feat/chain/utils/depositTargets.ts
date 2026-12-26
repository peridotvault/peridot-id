import type { Chain, ChainAccount, LinkedWallet } from "@peridotvault/pid-types";
import { walletBrandIcon, walletBrandLabel } from "../../../shared/data/walletBrand.ts";
import { SOL_IMAGE } from "./coins.ts";
import { CHAIN_NAMES, chainLabel } from "./evmAssets.ts";
import { PERIDOT_LABEL } from "./sendProviders.ts";

/** Who holds the address — the Receive page groups rows under these tabs. */
export interface DepositProvider {
  key: string;
  label: string;
  image?: string;
}

export interface DepositTarget {
  key: string;
  /** Chain name: one row per chain, never a merged EVM row. */
  label: string;
  sublabel: string;
  address: string;
  qrValue: string;
  provider: DepositProvider;
  /** Chain mark URL (API-served); absent means no known icon. */
  chainIcon?: string;
}

// ponytail: offline fallback symbols — registry rows (GET /v1/chains, managed
// in the dashboard) win, and the display name comes from CHAIN_NAMES so a
// registry slug ("monad-testnet") never reaches the screen.
const EVM_SYMBOLS: Record<string, string> = {
  "10143": "MON",
  "97": "tBNB",
  "421614": "ETH",
  "84532": "ETH",
};

function registryRow(chains: Chain[], namespace: string, reference: string): Chain | undefined {
  return chains.find((c) => c.namespace === namespace && c.reference === reference);
}

/** PeridotID's own mark, the provider of every smart-account address. */
const PERIDOT_ICON = walletBrandIcon("passkey");
const PERIDOT_PROVIDER: DepositProvider = { key: "peridot", label: PERIDOT_LABEL, image: PERIDOT_ICON };

/** Deposit rows for the wallet's smart-account chains plus every linked
 *  external wallet, one row per chain. `chains` is the registry list (optional
 *  — labels fall back to the built-in table). */
export function buildDepositTargets(
  accounts: ChainAccount[],
  chains: Chain[] = [],
  wallets: LinkedWallet[] = [],
): DepositTarget[] {
  const rows = (accounts ?? []).filter((c) => c.accountType === "smart_account");
  const targets: DepositTarget[] = rows.map((c, i) => {
    if (c.chainNamespace === "solana") {
      return {
        key: `solana-${i}`,
        label: "Solana",
        sublabel: "SOL or SPL tokens",
        address: c.address,
        qrValue: `solana:${c.address}`,
        provider: PERIDOT_PROVIDER,
        chainIcon: registryRow(chains, "solana", c.chainReference)?.logoUrl ?? SOL_IMAGE,
      };
    }
    const known = registryRow(chains, "eip155", c.chainReference);
    return {
      key: `eip155-${c.chainReference}`,
      label: known ? chainLabel(known) : CHAIN_NAMES[c.chainReference] ?? `EVM ${c.chainReference}`,
      sublabel: known?.nativeSymbol ?? EVM_SYMBOLS[c.chainReference] ?? "native",
      address: c.address,
      qrValue: c.address,
      provider: PERIDOT_PROVIDER,
      chainIcon: known?.logoUrl ?? undefined,
    };
  });
  // Linked external wallets (Phantom/MetaMask): the address is real on every
  // network, including mainnet where no PeridotID program/contract exists yet.
  // One row per chain — the user picks which chain to receive on, so an EVM
  // wallet is never collapsed into a single multi-logo row.
  const evmChains = [...new Map(chains.filter((c) => c.namespace === "eip155").map((c) => [c.reference, c])).values()];
  const seen = new Set<string>();
  for (const w of wallets ?? []) {
    if (seen.has(w.address)) continue;
    seen.add(w.address);
    const provider: DepositProvider = {
      key: `${w.namespace}:${w.address}`,
      label: walletBrandLabel(w.providerCode, w.namespace, w.providerName),
      image: walletBrandIcon(w.providerCode),
    };
    if (w.namespace === "solana") {
      targets.push({
        key: `wallet-solana-${w.address}`,
        label: "Solana",
        sublabel: "SOL or SPL tokens",
        address: w.address,
        qrValue: `solana:${w.address}`,
        provider,
        chainIcon: chains.find((c) => c.namespace === "solana")?.logoUrl ?? SOL_IMAGE,
      });
      continue;
    }
    if (evmChains.length === 0) {
      // No registry rows cached — keep the address reachable as one row.
      targets.push({
        key: `wallet-evm-${w.address}`,
        label: provider.label,
        sublabel: "EVM chains",
        address: w.address,
        qrValue: w.address,
        provider,
      });
      continue;
    }
    for (const chain of evmChains) {
      targets.push({
        key: `wallet-evm-${chain.reference}-${w.address}`,
        label: chainLabel(chain),
        sublabel: chain.nativeSymbol ?? EVM_SYMBOLS[chain.reference] ?? "native",
        address: w.address,
        qrValue: w.address,
        provider,
        chainIcon: chain.logoUrl ?? undefined,
      });
    }
  }
  return targets;
}
