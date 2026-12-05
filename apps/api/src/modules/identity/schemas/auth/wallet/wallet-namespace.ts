/** Chain namespaces an external wallet login can prove. */
export type WalletNamespace = "solana" | "evm";

export const WALLET_NAMESPACES: readonly WalletNamespace[] = ["solana", "evm"];
