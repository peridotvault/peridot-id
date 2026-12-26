import type { ApiError, McpConnectionView, McpConsentView } from "@peridotvault/pid-types";
import type { PeridotClient } from "./client.js";

/**
 * MCP client access (apps/docs/insight.mdx).
 *
 * The request was parked by `/oauth/authorize`; this client only reads it,
 * decides once, and lists/revokes the owner's live grants. Agents connect from
 * their own settings — never from here.
 */
export class PeridotAgent {
  constructor(private client: PeridotClient) {}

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

  /**
   * Revoking ends the grant and every refresh token under it. Returns `true`
   * on success, or the ApiError body on a non-2xx response (same contract as
   * the sibling reads: failures are returned, never silently treated as ok).
   */
  async revokeConnection(id: string): Promise<true | ApiError> {
    const res = await this.client.delete(`/v1/agent/oauth/grants/${id}`);
    return res.ok ? true : (res.data as ApiError);
  }
}
