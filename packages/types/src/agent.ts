/** MCP client views: consent screen and the owner's connection list. */

/** One account (EVM or Solana) a consenting identity may hand an MCP client. */
export interface McpConsentAccount {
  id: string;
  namespace: "eip155" | "solana";
  /** Chain reference: decimal chain id for `eip155`, cluster ref for `solana`. */
  chainRef: string;
  /** Numeric EVM chain id; null for Solana. */
  chainId: number | null;
  address: string;
  status: string;
}

/** What the consent screen shows. The request is consumed by one decision. */
export interface McpConsentView {
  /** The authenticated identity that loaded this consent; consent is bound to it. */
  pid: string;
  /** Stack environment this consent belongs to (mainnet has identity authority). */
  environment: "mainnet" | "testnet";
  clientId: string;
  clientName: string;
  /** The `/mcp` URL the access token will be addressed to. */
  resource: string;
  scopes: string[];
  redirectUri: string;
  expiresAt: string;
  accounts: McpConsentAccount[];
}

/** A live MCP connection as listed to the identity owner. */
export interface McpConnectionView {
  id: string;
  clientId: string;
  clientName: string;
  resource: string;
  scopes: string[];
  accountIds: string[];
  lastUsedAt: string | null;
  createdAt: string;
}
