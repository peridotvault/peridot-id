import type {
  AgentIdentityLinkView,
  AgentLinkStartView,
  ApiError,
  McpConnectionView,
  McpConsentView,
} from "@peridotvault/pid-types";
import type { PeridotClient } from "./client.js";

/**
 * Agent ID attachment (docs/plan/07-agent-integration.md).
 *
 * Two steps, never one: `startLink` returns an EIP-712 request the holder
 * wallet signs; `finishLink` proves the signature AND re-reads holder status on
 * chain. The browser cannot sign for an Agentic Wallet — a client that can runs
 * the ceremony and returns the signature.
 */
export class PeridotAgent {
  constructor(private client: PeridotClient) {}

  async links(): Promise<AgentIdentityLinkView[] | ApiError> {
    const res = await this.client.get<AgentIdentityLinkView[]>("/v1/agent/links");
    return res.data;
  }

  async startLink(input: { reportedName: string; holderAddress: string }): Promise<AgentLinkStartView | ApiError> {
    const res = await this.client.post<AgentLinkStartView>("/v1/agent/links/challenges", input);
    return res.data;
  }

  async finishLink(input: {
    challengeId: string;
    /** 64-byte hex + `signatureRecovery` (Binance), or one 65-byte hex blob. */
    signature: string;
    signatureRecovery?: string;
    registryTxHash?: string;
  }): Promise<AgentIdentityLinkView | ApiError> {
    const res = await this.client.post<AgentIdentityLinkView>("/v1/agent/links", input);
    return res.data;
  }

  /** Re-check the holder's on-chain commitment after the registry tx confirms. */
  async checkRegistry(id: string, registryTxHash?: string): Promise<AgentIdentityLinkView | ApiError> {
    const res = await this.client.post<AgentIdentityLinkView>(`/v1/agent/links/${id}/registry`, { registryTxHash });
    return res.data;
  }

  /** Local revocation. On-chain history and the holder's own commitment remain. */
  async unlink(id: string): Promise<boolean> {
    const res = await this.client.delete(`/v1/agent/links/${id}`);
    return res.ok;
  }

  // ---- MCP OAuth consent (the request was parked by /oauth/authorize) ----

  async consentRequest(requestId: string): Promise<McpConsentView | ApiError> {
    const res = await this.client.get<McpConsentView>(`/oauth/consent/${requestId}`);
    return res.data;
  }

  /** One decision per request. On approve, navigate to the returned URL. */
  async consent(
    requestId: string,
    decision: "approve" | "deny",
    accountIds?: string[],
  ): Promise<{ redirectTo: string } | ApiError> {
    const res = await this.client.post<{ redirectTo: string }>("/oauth/authorize/consent", {
      requestId,
      decision,
      ...(accountIds ? { accountIds } : {}),
    });
    return res.data;
  }

  async connections(): Promise<McpConnectionView[] | ApiError> {
    const res = await this.client.get<McpConnectionView[]>("/v1/agent/oauth/grants");
    return res.data;
  }

  /** Revoking ends the grant and every refresh token under it. */
  async revokeConnection(id: string): Promise<boolean> {
    const res = await this.client.delete(`/v1/agent/oauth/grants/${id}`);
    return res.ok;
  }
}
