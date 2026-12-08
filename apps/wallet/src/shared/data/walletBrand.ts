// Wallet brand table for every place that labels a linked external wallet
// (Home tags, deposit cards, connected accounts). Rows linked before the
// credential stored a brand carry no code, so the fallback stays the chain
// namespace — never guess a brand.

/** Wallet brand → label ("phantom" | "metamask"). */
const WALLET_LABELS: Record<string, string> = { phantom: "Phantom", metamask: "MetaMask" };

/** Brand label for a linked wallet (fallback: its chain namespace). */
export function walletBrandLabel(code: string | null | undefined, namespace: "solana" | "evm"): string {
  return WALLET_LABELS[code ?? ""] ?? (namespace === "solana" ? "Solana wallet" : "EVM wallet");
}
