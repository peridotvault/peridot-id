// Predefined MCP OAuth clients (apps/docs/insight.mdx).
//
// No dynamic client registration and no CIMD: the set of clients is an operator
// decision baked into config, and every redirect URI must match a registered
// string exactly. Unknown clients fail closed (empty list = nothing works), which
// is the correct failure for an authorization server.
//
// Shared (not identity-module private) because the money agent-payments seam
// re-checks live client registration too: deregistering a client must disable
// its existing bearer access, refresh rotation and payment calls, not only new
// authorizations (M3).

/** Everything an MCP client may ask for. Nothing outside this list is grantable. */
export const MCP_SCOPES = [
  "wallet:read",
  "payments:read",
  "payments:request",
  "rebalance:write",
  "risk:write",
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

/**
 * Scopes granted when an authorize request omits `scope` (legacy default).
 * Payment scopes are deliberately excluded: `payments:request` and
 * `payments:read` require explicit consent, and existing grants never gain
 * them automatically.
 */
const DEFAULT_SCOPES: readonly McpScope[] = MCP_SCOPES.filter((s) => !s.startsWith("payments:"));

export interface McpOAuthClient {
  clientId: string;
  name: string;
  redirectUris: string[];
}

/** Public predefined clients for the first-party assistants (PKCE required). */
export const DEFAULT_MCP_CLIENTS: readonly McpOAuthClient[] = [
  {
    clientId: "claude",
    name: "Claude",
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
  },
  {
    clientId: "chatgpt",
    name: "ChatGPT",
    redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  },
];

const CLIENT_ID = /^[A-Za-z0-9._-]{3,64}$/;

function absoluteHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.hash;
  } catch {
    return false;
  }
}

function isLoopbackOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/**
 * Parse `MCP_OAUTH_CLIENTS` (JSON array). Invalid entries are dropped, never
 * coerced: a half-understood client would be a redirect-URI guessing surface.
 * Plain http is accepted only for loopback hosts, so a local client works while
 * a remote one cannot be downgraded. When the env is empty the built-in
 * ChatGPT/Claude connectors are registered; malformed JSON still fails closed.
 * An explicit `[]` registers no clients — and disables existing ones too.
 */
export function parseMcpClients(raw: string | undefined): McpOAuthClient[] {
  if (!raw?.trim()) return DEFAULT_MCP_CLIENTS.map((c) => ({ ...c, redirectUris: [...c.redirectUris] }));
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: McpOAuthClient[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const { clientId, name, redirectUris } = entry as Record<string, unknown>;
    if (typeof clientId !== "string" || !CLIENT_ID.test(clientId) || seen.has(clientId)) continue;
    if (typeof name !== "string" || !name.trim() || name.length > 64) continue;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0) continue;
    const uris = redirectUris.filter(
      (u) => absoluteHttpUrl(u) && (u.startsWith("https:") || isLoopbackOrigin(u)),
    );
    if (uris.length === 0) continue;
    seen.add(clientId);
    out.push({ clientId, name: name.trim(), redirectUris: [...new Set(uris)] });
  }
  return out;
}

/** True when `clientId` is currently a registered (enabled) MCP client. */
export function isMcpClientEnabled(raw: string | undefined, clientId: string): boolean {
  return parseMcpClients(raw).some((c) => c.clientId === clientId);
}

/** Space-delimited scope string → validated, deduped scopes. Empty = non-payment defaults only. */
export function parseScope(scope: string | undefined): McpScope[] {
  const requested = (scope ?? "")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (requested.length === 0) return [...DEFAULT_SCOPES];
  const unknown = requested.filter((s) => !(MCP_SCOPES as readonly string[]).includes(s));
  if (unknown.length > 0) throw new Error(`unknown_scope:${unknown.join(",")}`);
  return [...new Set(requested)] as McpScope[];
}
