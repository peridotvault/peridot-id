// Predefined + loopback dynamic MCP OAuth clients (apps/docs/insight.mdx).
//
// The operator's set of remote clients is config (MCP_OAUTH_CLIENTS): every
// redirect URI must match a registered string exactly, unknown clients fail
// closed (empty list = nothing works), which is the correct failure for an
// authorization server.
//
// Local code agents (Claude Code, Codex, any local MCP client) cannot be
// pre-registered with a fixed loopback callback port. They register through
// RFC 7591 dynamic client registration with a loopback redirect URI ONLY; the
// resulting client_id is self-describing and HMAC-signed (no database row, no
// client secret, PKCE mandatory), and the user must still approve the consent
// screen in the wallet. Setting MCP_OAUTH_CLIENTS=[] disables every client,
// including dynamic ones (global kill switch); malformed JSON fails closed.
//
// Shared (not identity-module private) because the money agent-payments seam
// re-checks live client registration too: deregistering a client must disable
// its existing bearer access, refresh rotation and payment calls, not only new
// authorizations (M3).

import { createHmac, timingSafeEqual } from "node:crypto";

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
const DCR_PREFIX = "dcr_";
const MAX_DCR_REDIRECT_URIS = 5;
const MAX_REDIRECT_URI_LENGTH = 512;
const MAX_DCR_CLIENT_ID_LENGTH = 4096;
const CLIENT_NAME_MAX = 64;
const DCR_KEY_CONTEXT = "peridot-mcp-dcr-v1";

/** Registration error carrying the RFC 7591 error code the controller returns. */
export class McpClientRegistrationError extends Error {
  constructor(
    readonly code: "invalid_redirect_uri" | "invalid_client_metadata",
    message: string,
  ) {
    super(message);
  }
}

function absoluteHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.hash;
  } catch {
    return false;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function isLoopbackOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Loopback redirect URI for local agent registration: http(s), exact loopback
 * host, no credentials, no fragment, bounded length. Any port/path is allowed
 * because the client registers the exact value it will call back.
 */
export function isLoopbackRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_REDIRECT_URI_LENGTH) {
    return false;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (url.username || url.password || url.hash) return false;
    return isLoopbackHost(url.hostname);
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

/**
 * Dynamic loopback client registration is live configuration: enabled with the
 * default/custom client list, disabled by `MCP_OAUTH_CLIENTS=[]` or malformed
 * JSON (same fail-closed rule as predefined clients).
 */
export function mcpDcrEnabled(raw: string | undefined): boolean {
  if (!raw?.trim()) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  return Array.isArray(parsed) && parsed.length > 0;
}

function normalizeClientName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length >= 1 && cleaned.length <= CLIENT_NAME_MAX ? cleaned : null;
}

/** Validate an RFC 7591 registration body for a local (loopback) agent client. */
export function validateDynamicClientRegistration(input: unknown): {
  name: string;
  redirectUris: string[];
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new McpClientRegistrationError("invalid_client_metadata", "Registration body must be a JSON object");
  }
  const body = input as Record<string, unknown>;
  const name = normalizeClientName(body.client_name);
  if (!name) {
    throw new McpClientRegistrationError(
      "invalid_client_metadata",
      `client_name is required (1–${CLIENT_NAME_MAX} printable characters)`,
    );
  }
  const rawUris = body.redirect_uris;
  if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > MAX_DCR_REDIRECT_URIS) {
    throw new McpClientRegistrationError(
      "invalid_redirect_uri",
      `redirect_uris must contain 1–${MAX_DCR_REDIRECT_URIS} loopback URIs`,
    );
  }
  const redirectUris: string[] = [];
  for (const uri of rawUris) {
    if (!isLoopbackRedirectUri(uri)) {
      throw new McpClientRegistrationError(
        "invalid_redirect_uri",
        "Only loopback redirect URIs (localhost, 127.0.0.1, ::1) are allowed for dynamic clients",
      );
    }
    if (!redirectUris.includes(uri)) redirectUris.push(uri);
  }
  if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== "none") {
    throw new McpClientRegistrationError(
      "invalid_client_metadata",
      "token_endpoint_auth_method must be none (public client)",
    );
  }
  if (body.grant_types !== undefined) {
    const grants = body.grant_types;
    if (
      !Array.isArray(grants) ||
      grants.length === 0 ||
      !grants.includes("authorization_code") ||
      grants.some((g) => g !== "authorization_code" && g !== "refresh_token")
    ) {
      throw new McpClientRegistrationError(
        "invalid_client_metadata",
        "grant_types must be authorization_code and optionally refresh_token",
      );
    }
  }
  if (body.response_types !== undefined) {
    const responses = body.response_types;
    if (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== "code") {
      throw new McpClientRegistrationError("invalid_client_metadata", "response_types must be [code]");
    }
  }
  return { name, redirectUris };
}

function dcrKey(secret: string): Buffer {
  return createHmac("sha256", secret).update(DCR_KEY_CONTEXT).digest();
}

function dcrSignature(secret: string, payload: string): Buffer {
  return createHmac("sha256", dcrKey(secret)).update(payload).digest();
}

/** Seal a validated local-agent client into a self-describing, HMAC-signed id. */
export function sealDynamicMcpClient(input: unknown, secret: string): McpOAuthClient {
  const { name, redirectUris } = validateDynamicClientRegistration(input);
  const payload = Buffer.from(JSON.stringify({ v: 1, n: name, u: redirectUris }), "utf8").toString("base64url");
  const signature = dcrSignature(secret, payload).toString("base64url");
  return { clientId: `${DCR_PREFIX}${payload}.${signature}`, name, redirectUris };
}

/** Verify and decode a sealed dynamic client_id; null when invalid/tampered. */
export function unsealDynamicMcpClient(clientId: string, secret: string): McpOAuthClient | null {
  if (
    !secret ||
    typeof clientId !== "string" ||
    !clientId.startsWith(DCR_PREFIX) ||
    clientId.length > MAX_DCR_CLIENT_ID_LENGTH
  ) {
    return null;
  }
  const rest = clientId.slice(DCR_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot <= 0 || dot !== rest.lastIndexOf(".")) return null;
  const payload = rest.slice(0, dot);
  const signature = rest.slice(dot + 1);
  let provided: Buffer;
  try {
    provided = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  const expected = dcrSignature(secret, payload);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!body || body.v !== 1) return null;
    const name = normalizeClientName(body.n);
    const uris = body.u;
    if (
      !name ||
      !Array.isArray(uris) ||
      uris.length === 0 ||
      uris.length > MAX_DCR_REDIRECT_URIS ||
      !uris.every(isLoopbackRedirectUri)
    ) {
      return null;
    }
    return { clientId, name, redirectUris: [...new Set(uris as string[])] };
  } catch {
    return null;
  }
}

/** Resolve an enabled client: operator-list entry, else a valid loopback dynamic client. */
export function resolveMcpClient(
  raw: string | undefined,
  clientId: string,
  dcrSecret?: string,
): McpOAuthClient | undefined {
  const configured = parseMcpClients(raw).find((c) => c.clientId === clientId);
  if (configured) return configured;
  if (!dcrSecret || !mcpDcrEnabled(raw)) return undefined;
  return unsealDynamicMcpClient(clientId, dcrSecret) ?? undefined;
}

/** True when `clientId` is currently a registered (enabled) MCP client. */
export function isMcpClientEnabled(raw: string | undefined, clientId: string, dcrSecret?: string): boolean {
  return resolveMcpClient(raw, clientId, dcrSecret) !== undefined;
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
