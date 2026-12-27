// Narrow read-only portfolio capability contract.
//
// The identity MCP module calls this seam; the money module implements it and
// the composition root wires the two together (app.module.ts). Neither module
// imports the other, and MCP never receives signing/execution capability.
export interface WalletPortfolioHolding {
  symbol: string | null;
  name: string | null;
  mint?: string;
  contract?: string;
  decimals: number;
  /** Human-readable decimal amount (exact base-unit conversion). */
  amount: string;
  priceUsd: number | null;
  valueUsd: number | null;
}

export interface WalletPortfolioAccount {
  kind: "smart_account" | "linked_wallet";
  namespace: string;
  chain: string;
  native: WalletPortfolioHolding;
  tokens: WalletPortfolioHolding[];
  /** Number of nonzero tokens omitted past the per-account display cap. */
  tokensTruncated?: number;
  warnings?: string[];
}

export interface WalletPortfolioView {
  capturedAt: string;
  fiat: {
    balanceIdr: string;
    currency: "IDR";
    truncated: boolean;
  } | null;
  totals: {
    /** USD value of priced crypto holdings; unpriced assets are excluded. */
    cryptoValueUsd: number;
    unpricedHoldings: number;
    pricingComplete: boolean;
    accounts: number;
  };
  accounts: WalletPortfolioAccount[];
  warnings: string[];
}

export interface WalletPortfolioPort {
  /** Read-only balances for the authenticated PID's own accounts. */
  getPortfolio(pid: string): Promise<WalletPortfolioView>;
}

export const WALLET_PORTFOLIO_PORT = Symbol("WALLET_PORTFOLIO_PORT");
