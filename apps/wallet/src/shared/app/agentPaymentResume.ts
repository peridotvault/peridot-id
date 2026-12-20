// Deep-link resume for agent payment review links (/agent/payments/<id>).
//
// Login methods either stay on this page (passkey, email OTP, external wallet)
// or leave it (Google OAuth returns to the wallet origin root). The pending
// link is kept in sessionStorage for this tab only, validated against the
// payment-path shape and the boot network mode, so resume can never be pointed
// at an arbitrary URL or the other network's stack.
import type { NetworkMode } from "./bootMode.ts";
import { agentPaymentPath, agentPaymentRouteOf, type AgentPaymentRoute } from "./routes.ts";

const KEY = "pid_pending_agent_payment";

export interface LinkStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): LinkStorage | null {
  try {
    return typeof window !== "undefined" ? (window.sessionStorage ?? null) : null;
  } catch {
    return null;
  }
}

function storedRoute(raw: string, mode: NetworkMode): AgentPaymentRoute | null {
  try {
    const parsed = JSON.parse(raw) as { path?: unknown; mode?: unknown };
    if (parsed.mode !== mode || typeof parsed.path !== "string") return null;
    const route = agentPaymentRouteOf(parsed.path);
    if (!route) return null;
    // Only the canonical inbox / review path survives — no query or suffix.
    if (parsed.path !== agentPaymentPath(route.id)) return null;
    return route;
  } catch {
    return null;
  }
}

/**
 * Resolve the agent payment route for this page load: the live pathname wins;
 * otherwise (e.g. Google OAuth landed on the bare origin) the same-tab pending
 * link resumes when it belongs to the current network mode.
 */
export function resolveAgentPaymentLink(
  pathname: string,
  mode: NetworkMode,
  storage: LinkStorage | null = defaultStorage(),
): AgentPaymentRoute | null {
  const live = agentPaymentRouteOf(pathname);
  if (live) {
    try {
      storage?.setItem(KEY, JSON.stringify({ path: agentPaymentPath(live.id), mode }));
    } catch {
      // storage disabled — login methods that stay on this page still resume
    }
    return live;
  }
  const root = pathname === "" || pathname === "/";
  if (!root || !storage) return null;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const route = storedRoute(raw, mode);
    if (!route) storage.removeItem(KEY);
    return route;
  } catch {
    return null;
  }
}

/** Drop the pending link once it has been applied (or abandoned). */
export function clearAgentPaymentLink(storage: LinkStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // non-fatal
  }
}

/** True when a pathname is the agent payment inbox or review link. */
export function isAgentPaymentPath(pathname: string): boolean {
  return agentPaymentRouteOf(pathname) !== null;
}
