// Connect shortcut helpers for MCP assistants (ChatGPT, Claude).
//
// The wallet never starts the OAuth flow itself — the assistant's connector
// settings do, and the consent screen approves the grant. This module owns the
// URLs, steps and clipboard rule the AI assistants screen needs so that the
// screen stays a thin view and the rules are unit-tested.
import { MAINNET_API_BASE_URL } from "./config.ts";

export type AssistantKey = "chatgpt" | "claude";

/**
 * ChatGPT's connector settings entry. The exact in-app path can move; the UI
 * shows Settings → Connectors fallback copy alongside this shortcut, so a
 * changed path never strands the user. Override per deploy with
 * `VITE_CHATGPT_CONNECT_URL` (validated: https on the vendor host only).
 */
export const CHATGPT_DEFAULT_CONNECT_URL = "https://chatgpt.com/#settings/Connectors";
export const CLAUDE_DEFAULT_CONNECT_URL = "https://claude.ai/settings/connectors";

// An env override may only point at the assistant's own https host, so a bad
// deploy value can never send users to an unrelated origin.
const CONNECT_HOSTS: Record<AssistantKey, ReadonlySet<string>> = {
  chatgpt: new Set(["chatgpt.com", "chat.openai.com"]),
  claude: new Set(["claude.ai"]),
};

/** Validated override URL, or null when missing/invalid/off-host. */
export function allowedConnectUrl(raw: string | undefined, assistant: AssistantKey): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (!CONNECT_HOSTS[assistant].has(url.hostname.toLowerCase())) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Effective connect URLs for a build env; invalid overrides fall back. */
export function resolveAssistantConnectUrls(
  env: Record<string, string | undefined> = {},
): Record<AssistantKey, string> {
  return {
    chatgpt: allowedConnectUrl(env.VITE_CHATGPT_CONNECT_URL, "chatgpt") ?? CHATGPT_DEFAULT_CONNECT_URL,
    claude: allowedConnectUrl(env.VITE_CLAUDE_CONNECT_URL, "claude") ?? CLAUDE_DEFAULT_CONNECT_URL,
  };
}

const buildEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
export const ASSISTANT_CONNECT_URLS: Record<AssistantKey, string> = resolveAssistantConnectUrls(buildEnv);

export interface AssistantConnectCopy {
  name: string;
  steps: readonly string[];
}

export const ASSISTANT_CONNECT_COPY: Record<AssistantKey, AssistantConnectCopy> = {
  chatgpt: {
    name: "ChatGPT",
    steps: [
      "Copy the MCP server URL below.",
      "In ChatGPT, open Settings → Connectors and choose Add MCP server.",
      "Paste the URL, then approve the PeridotID consent screen in this browser.",
    ],
  },
  claude: {
    name: "Claude",
    steps: [
      "Copy the MCP server URL below.",
      "In Claude, open Settings → Connectors and choose Add custom connector.",
      "Paste the URL, then approve the PeridotID consent screen in this browser.",
    ],
  },
};

export const CONNECT_FALLBACK_HINT =
  "If the settings page doesn't open, add the MCP server URL under Settings → Connectors (or Apps & Connectors) → Add MCP server.";

export const LOCAL_MCP_URL_HINT =
  "ChatGPT and Claude cloud connectors need a public HTTPS URL — expose the API with a tunnel and set MCP_RESOURCE_URL. Local code agents (Claude Code, Codex) can use this URL as-is.";

export type GuideKey = "chatgpt" | "claude" | "claude-code" | "codex" | "other";

export interface GuideCommand {
  label: string;
  /** `{url}` is replaced with the resolved MCP server URL. */
  template: string;
}

export interface AssistantGuide {
  key: GuideKey;
  /** Short label for the guide switcher. */
  label: string;
  name: string;
  intro: string;
  steps: readonly string[];
  commands?: readonly GuideCommand[];
  /** Cloud connectors cannot reach a loopback URL; local agents can. */
  cloud?: boolean;
}

export const ASSISTANT_GUIDE_ORDER: readonly GuideKey[] = [
  "chatgpt",
  "claude",
  "claude-code",
  "codex",
  "other",
];

/**
 * Complete setup guides shown on Settings → AI assistants (`/agents`). Cloud
 * assistants use a public connector URL; local code agents run on the user's
 * machine and register a loopback OAuth callback automatically.
 */
export const ASSISTANT_GUIDES: Record<GuideKey, AssistantGuide> = {
  chatgpt: {
    key: "chatgpt",
    label: "ChatGPT",
    name: "ChatGPT",
    intro: "Cloud connector. ChatGPT calls the MCP server from OpenAI's servers.",
    cloud: true,
    steps: [
      "Copy the MCP server URL below.",
      "In ChatGPT, open Settings → Connectors (or Apps & Connectors) and choose Add MCP server.",
      "Paste the URL, then approve the PeridotID consent screen in this browser.",
      "The connection appears under Connected below; disconnect it here any time.",
    ],
  },
  claude: {
    key: "claude",
    label: "Claude",
    name: "Claude",
    intro: "Cloud connector. Claude calls the MCP server from Anthropic's servers.",
    cloud: true,
    steps: [
      "Copy the MCP server URL below.",
      "In Claude, open Settings → Connectors and choose Add custom connector.",
      "Paste the URL, then approve the PeridotID consent screen in this browser.",
      "The connection appears under Connected below; disconnect it here any time.",
    ],
  },
  "claude-code": {
    key: "claude-code",
    label: "Claude Code",
    name: "Claude Code",
    intro: "Local code agent. Runs in your terminal and registers a loopback OAuth callback on connect.",
    steps: [
      "Run the command below in your terminal to add the PeridotID server.",
      "In Claude Code, open /mcp, select peridot-id, and choose Authenticate.",
      "Sign in to the wallet and choose Allow on the PeridotID consent page that opens.",
      "Return to Claude Code — the PeridotID tools are ready and the connection appears under Connected here.",
    ],
    commands: [
      { label: "Add the PeridotID MCP server", template: "claude mcp add --transport http peridot-id {url}" },
    ],
  },
  codex: {
    key: "codex",
    label: "Codex",
    name: "Codex CLI",
    intro: "Local code agent. Codex registers its own loopback OAuth client when you sign in.",
    steps: [
      "Run both commands below in your terminal to add the server and start sign-in.",
      "Codex opens the PeridotID consent page in your browser.",
      "Sign in to the wallet and choose Allow.",
      "Return to Codex — the PeridotID tools are ready and the connection appears under Connected here.",
    ],
    commands: [
      { label: "Add the PeridotID MCP server", template: "codex mcp add peridot-id --url {url}" },
      { label: "Sign in to PeridotID", template: "codex mcp login peridot-id" },
    ],
  },
  other: {
    key: "other",
    label: "Other",
    name: "Other MCP client",
    intro: "Any client that supports Streamable HTTP and OAuth 2.1 with loopback dynamic registration.",
    steps: [
      "Add the MCP server URL below as a Streamable HTTP MCP server.",
      "On first connect the client discovers OAuth metadata and registers its loopback redirect URI (PKCE S256, no client secret).",
      "Approve the PeridotID consent screen in the browser.",
      "The connection appears under Connected below; revoke it here any time.",
    ],
  },
};

/** Fill a guide command template with the resolved MCP server URL. */
export function guideCommandText(template: string, mcpUrl: string): string {
  return template.replaceAll("{url}", mcpUrl);
}

export const MCP_APPROVAL_STEPS = [
  "Your assistant opens the PeridotID consent page in this browser.",
  "Sign in to the wallet and review the client, redirect URI, scopes and accounts.",
  "Choose Allow. The connection appears under Connected and can be revoked here any time.",
] as const;

export const MCP_SAFETY_NOTE =
  "PeridotID never shares keys, seed phrases or passwords. No MCP tool can sign, swap or move funds — approvals always happen in the wallet.";

const MCP_PATH = "/mcp";
const METADATA_PATH = "/.well-known/oauth-protected-resource";
const METADATA_TTL_MS = 10 * 60 * 1000;
const METADATA_TIMEOUT_MS = 5000;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function trimBase(base: string): string {
  return base.replace(/\/+$/, "");
}

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

export function isLoopbackHost(hostname: string): boolean {
  const host = bareHost(hostname);
  return LOOPBACK_HOSTS.has(host) || host.startsWith("127.");
}

/** Fallback resource URL: `<mainnet api base>/mcp`. */
export function defaultMcpResourceUrl(apiBase: string = MAINNET_API_BASE_URL): string {
  return `${trimBase(apiBase)}${MCP_PATH}`;
}

/**
 * Validate the API's advertised protected-resource URL. Accepts https on the
 * configured API host (or a subdomain of it), or http for a loopback API host
 * in local dev; the path must end in `/mcp`. Anything else falls back.
 */
export function allowedMcpResourceUrl(raw: unknown, apiBase: string = MAINNET_API_BASE_URL): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url: URL;
  let base: URL;
  try {
    url = new URL(raw.trim());
    base = new URL(apiBase);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.pathname.replace(/\/+$/, "").slice(-MCP_PATH.length) !== MCP_PATH) return null;
  const host = bareHost(url.hostname);
  const baseHost = bareHost(base.hostname);
  if (host !== baseHost && !host.endsWith(`.${baseHost}`)) return null;
  if (url.protocol === "https:") return url.toString();
  if (url.protocol === "http:" && isLoopbackHost(host)) return url.toString();
  return null;
}

/** True when ChatGPT/Claude cloud connectors cannot reach this URL. */
export function needsPublicMcpUrlHint(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol !== "https:" || isLoopbackHost(url.hostname);
  } catch {
    return true;
  }
}

export interface FetcherResponse {
  ok: boolean;
  json(): Promise<unknown>;
}

export type Fetcher = (
  input: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<FetcherResponse>;

/** One bounded metadata read; any failure returns the safe fallback URL. */
export async function fetchMcpResourceUrl(
  apiBase: string = MAINNET_API_BASE_URL,
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<string> {
  const fallback = defaultMcpResourceUrl(apiBase);
  try {
    const res = await fetcher(`${trimBase(apiBase)}${METADATA_PATH}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
    if (!res.ok) return fallback;
    const body = await res.json();
    const resource =
      body && typeof body === "object" ? (body as { resource?: unknown }).resource : undefined;
    return allowedMcpResourceUrl(resource, apiBase) ?? fallback;
  } catch {
    return fallback;
  }
}

let cachedResource: { apiBase: string; value: string; at: number } | null = null;
let inflightResource: { apiBase: string; promise: Promise<string> } | null = null;

/**
 * Memoized resource-URL resolver (one bounded read per TTL; concurrent callers
 * share the in-flight read). Always resolves — failure returns the fallback.
 */
export function resolveMcpResourceUrl(
  apiBase: string = MAINNET_API_BASE_URL,
  fetcher?: Fetcher,
  now: () => number = Date.now,
): Promise<string> {
  if (cachedResource && cachedResource.apiBase === apiBase && now() - cachedResource.at < METADATA_TTL_MS) {
    return Promise.resolve(cachedResource.value);
  }
  if (inflightResource && inflightResource.apiBase === apiBase) return inflightResource.promise;
  const promise: Promise<string> = fetchMcpResourceUrl(apiBase, fetcher)
    .then((value) => {
      cachedResource = { apiBase, value, at: now() };
      return value;
    })
    .finally(() => {
      if (inflightResource?.promise === promise) inflightResource = null;
    });
  inflightResource = { apiBase, promise };
  return promise;
}

/** Test hook: drop the memoized resource URL + in-flight read. */
export function resetMcpResourceCache(): void {
  cachedResource = null;
  inflightResource = null;
}

export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

export type CopyResult = { ok: true } | { ok: false; error: string };

/** Clipboard write with an explicit success/error result (never throws). */
export async function copyText(
  text: string,
  clipboard: ClipboardLike | undefined =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined,
): Promise<CopyResult> {
  if (!clipboard || typeof clipboard.writeText !== "function") {
    return { ok: false, error: "Clipboard isn't available in this browser." };
  }
  try {
    await clipboard.writeText(text);
    return { ok: true };
  } catch {
    return { ok: false, error: "Couldn't copy automatically." };
  }
}
