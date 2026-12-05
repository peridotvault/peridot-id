/** Agent ID attachment views (docs/plan/07-agent-integration.md). */

/** `peridot.get_identity`-style status of this identity's own attachment. */
export interface AgentIdentityLinkView {
  id: string;
  /** EIP-155 chain id the proof was signed for. */
  chainId: number;
  agentContract: string;
  holderAddress: string;
  /** Owner-reported name. Never a resolved name — no resolver exists in the MVP. */
  reportedName: string;
  status: "proof_verified" | "active" | "revoked";
  registryTxHash: string | null;
  verifiedBlock: string | null;
  createdAt: string;
}

/** EIP-712 payload to hand to the holder wallet unchanged. */
export interface AgentLinkTypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: string };
  types: Record<string, ReadonlyArray<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, string>;
}

export interface AgentLinkStartView {
  challengeId: string;
  chainId: number;
  agentContract: string;
  registry: string;
  holderAddress: string;
  typedData: AgentLinkTypedData;
  digest: string;
  expiresAt: string;
}

/** One EVM account a consenting identity may hand an MCP client. */
export interface McpConsentAccount {
  id: string;
  chainId: number;
  address: string;
  status: string;
}

/** What the consent screen shows. The request is consumed by one decision. */
export interface McpConsentView {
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
