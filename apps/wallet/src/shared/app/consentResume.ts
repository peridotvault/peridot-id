// Same-tab resume for MCP consent links (/consent?request=<uuid>&env=<mode>).
//
// Login methods that stay on the page keep the live query string; Google OAuth
// redirects away and returns to the wallet origin root. The pending consent is
// kept in sessionStorage for this tab only, as a validated request UUID plus
// the boot network mode — never an arbitrary URL — and is restored only onto
// the canonical `/consent?request=<uuid>&env=<mode>` address.
import type { NetworkMode } from "./bootMode.ts";
import type { Screen } from "../hooks/useSessionBootstrap.ts";

const KEY = "pid_pending_consent";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConsentLinkStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): ConsentLinkStorage | null {
  try {
    return typeof window !== "undefined" ? (window.sessionStorage ?? null) : null;
  } catch {
    return null;
  }
}

function cleanPath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

function normalizeRequestId(raw: unknown): string | null {
  if (typeof raw !== "string" || !UUID_RE.test(raw)) return null;
  return raw.toLowerCase();
}

/** Request UUID from a live canonical consent address, or null. */
export function consentRequestOf(pathname: string, search: string): string | null {
  if (cleanPath(pathname) !== "/consent") return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return null;
  }
  const values = params.getAll("request");
  if (values.length !== 1) return null;
  return normalizeRequestId(values[0]);
}

/** Canonical consent address for a validated request id and enum network mode. */
export function consentPath(requestId: string, mode: NetworkMode): string | null {
  const id = normalizeRequestId(requestId);
  if (!id || (mode !== "mainnet" && mode !== "testnet")) return null;
  return `/consent?request=${id}&env=${mode}`;
}

/**
 * Resolve the consent request for this page load: a live `/consent?request=`
 * wins and is remembered for the tab; on the bare origin (OAuth return) the
 * pending request resumes only when its bound network mode matches.
 */
export function resolveConsentLink(
  pathname: string,
  search: string,
  mode: NetworkMode,
  storage: ConsentLinkStorage | null = defaultStorage(),
): string | null {
  const live = consentRequestOf(pathname, search);
  if (live) {
    try {
      storage?.setItem(KEY, JSON.stringify({ requestId: live, mode }));
    } catch {
      // storage disabled — same-page login flows still preserve the URL
    }
    return live;
  }
  if (cleanPath(pathname) !== "/" || !storage) return null;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { requestId?: unknown; mode?: unknown };
    if (parsed.mode !== mode || (mode !== "mainnet" && mode !== "testnet")) return null;
    const id = normalizeRequestId(parsed.requestId);
    if (!id) {
      storage.removeItem(KEY);
      return null;
    }
    return id;
  } catch {
    return null;
  }
}

/** Drop the pending consent once decided, denied, expired or invalid. */
export function clearConsentLink(storage: ConsentLinkStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // non-fatal
  }
}

export type ConsentResumeStep =
  | { action: "none" }
  | { action: "wait" }
  | { action: "mark" }
  | { action: "apply"; target: string };

/**
 * Decision for the shell's deep-link effect on a pending consent request.
 * "apply" restores the canonical address and switches to the consent screen;
 * the guard is only burned ("mark") once the consent screen actually renders,
 * so the address-bar effect on the applying render still knows it is pending.
 */
export function consentResumeStep(args: {
  consentRequestId: string | null;
  screen: Screen;
  authed: boolean;
  applied: boolean;
  mode: NetworkMode;
}): ConsentResumeStep {
  const { consentRequestId, screen, authed, applied, mode } = args;
  if (!consentRequestId || !authed || applied) return { action: "none" };
  if (screen === "consent") return { action: "mark" };
  if (screen !== "home") return { action: "wait" };
  const target = consentPath(consentRequestId, mode);
  if (!target) return { action: "wait" };
  return { action: "apply", target };
}

/**
 * Address-bar synchronization must leave the URL alone while a consent link
 * owns it: the consent screen owns its canonical query, and a pending resume
 * (e.g. Google return to `/`) is applied by the shell only after it runs.
 */
export function consentOwnsAddressBar(args: {
  consentRequestId: string | null;
  consentApplied: boolean;
  screen: Screen;
}): boolean {
  const { consentRequestId, consentApplied, screen } = args;
  return screen === "consent" || (consentRequestId !== null && !consentApplied);
}
