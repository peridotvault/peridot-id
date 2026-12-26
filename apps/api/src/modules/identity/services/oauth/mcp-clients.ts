// Moved to shared/mcp-clients.ts so the money seam can re-check live client
// registration without importing the identity module. Re-exported here so the
// identity services and their specs keep one import path.
export {
  DEFAULT_MCP_CLIENTS,
  MCP_SCOPES,
  McpClientRegistrationError,
  isMcpClientEnabled,
  isLoopbackRedirectUri,
  mcpDcrEnabled,
  parseMcpClients,
  parseScope,
  resolveMcpClient,
  sealDynamicMcpClient,
  unsealDynamicMcpClient,
  validateDynamicClientRegistration,
  type McpOAuthClient,
  type McpScope,
} from "../../../../shared/mcp-clients";
