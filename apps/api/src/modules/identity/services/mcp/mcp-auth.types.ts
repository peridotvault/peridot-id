import type { McpScope } from "../oauth/mcp-clients";

/** Authenticated MCP caller attached to the request by McpAuthGuard. */
export interface McpAuth {
  pid: string;
  grantId: string;
  clientId: string;
  scopes: McpScope[];
  accountIds: string[];
}
