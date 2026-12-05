import type { Chain, ChainAccount, LinkedWallet } from "@peridotvault/pid-types";

export interface DepositTarget {
  key: string;
  label: string;
  sublabel: string;
  address: string;
  qrValue: string;
}

// ponytail: offline fallback labels — registry rows (GET /v1/chains, managed in
// the dashboard) win so a newly registered chain shows its real name/symbol.
const EVM_LABELS: Record<string, { label: string; asset: string }> = {
  "10143": { label: "Monad Testnet", asset: "MON" },
  "97": { label: "BNB Testnet", asset: "tBNB" },
  "421614": { label: "Arbitrum Sepolia", asset: "ETH" },
  "84532": { label: "Base Sepolia", asset: "ETH" },
};

/** Wallet brand → card label ("phantom" | "metamask"; older rows have none). */
const WALLET_LABELS: Record<string, string> = { phantom: "Phantom", metamask: "MetaMask" };

/** Brand label for a linked wallet (fallback: its chain namespace). */
export function walletBrandLabel(code: string | null | undefined, namespace: "solana" | "evm"): string {
  return WALLET_LABELS[code ?? ""] ?? (namespace === "solana" ? "Solana wallet" : "EVM wallet");
}

function registryRow(chains: Chain[], namespace: string, reference: string): Chain | undefined {
  return chains.find((c) => c.namespace === namespace && c.reference === reference);
}

/** Deposit cards for the wallet's smart-account rows plus every linked
 *  external wallet. `chains` is the registry list (optional — labels fall back
 *  to the built-in table). */
export function buildDepositTargets(
  accounts: ChainAccount[],
  chains: Chain[] = [],
  wallets: LinkedWallet[] = [],
): DepositTarget[] {
  const rows = (accounts ?? []).filter((c) => c.accountType === "smart_account");
  const targets = rows.map((c, i) => {
    if (c.chainNamespace === "solana") {
      return {
        key: `solana-${i}`,
        label: "Solana",
        sublabel: "SOL or SPL tokens",
        address: c.address,
        qrValue: `solana:${c.address}`,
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
    };
  });
  // Linked external wallets (Phantom/MetaMask): the address is real on every
  // network, including mainnet where no PeridotID program/contract exists yet.
  // An EVM address is identical on every EVM chain, so it gets one card.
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
    });
  }
  return targets;
}
