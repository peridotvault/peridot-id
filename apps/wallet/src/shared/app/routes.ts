import type { Screen } from "../hooks/useSessionBootstrap";

// One URL per screen. The wallet has no router library: the shell owns the
// screen state and mirrors it into the address bar, so a page is linkable and
// the browser's back button works. Detail screens need an item the URL cannot
// carry, so a cold load of one lands on its list instead.
const PATH: Record<Screen, string> = {
  login: "/",
  consent: "/consent",
  home: "/",
  "coin-detail": "/",
  "coin-history": "/",
  tokens: "/",
  insight: "/insight",
  money: "/money",
  provisioning: "/setup",
  send: "/send",
  receive: "/receive",
  swap: "/swap",
  topup: "/topup",
  activity: "/activity",
  "activity-detail": "/activity",
  "fiat-detail": "/money",
  "fiat-ledger-detail": "/money",
  "fiat-transfer": "/money/send",
  passkey: "/passkeys",
  chains: "/chains",
  settings: "/settings",
  profile: "/profile",
  "edit-profile": "/profile/edit",
  sessions: "/sessions",
  connected: "/connected",
  "app-connections": "/apps",
  "ai-assistants": "/ai-assistants",
};

// Reverse map written out (several screens share a path, so Object.entries
// order would decide the winner). Unknown paths return null, never a guess.
const SCREEN_BY_PATH: Record<string, Screen> = {
  "/": "home",
  "/money": "money",
  "/consent": "consent",
  "/setup": "provisioning",
  "/send": "send",
  "/receive": "receive",
  "/swap": "swap",
  "/topup": "topup",
  "/activity": "activity",
  "/insight": "insight",
  "/rupiah": "money",
  "/money/send": "fiat-transfer",
  "/passkeys": "passkey",
  "/chains": "chains",
  "/settings": "settings",
  "/profile": "profile",
  "/profile/edit": "edit-profile",
  "/sessions": "sessions",
  "/connected": "connected",
  "/apps": "app-connections",
  "/ai-assistants": "ai-assistants",
};

// Coin detail carries the coin's slug in the address (/token/ethereum), so the
// link is shareable and reads as the token, not its source. The shell parses it
// back on load and on Back.
const COIN_PATH = "/token/";

/** Address of a coin detail screen. */
export function coinPath(slug: string): string {
  return COIN_PATH + encodeURIComponent(slug);
}

/** Coin slug of a /token/<slug> address, or null when the path is not one. */
export function coinSlugOf(pathname: string): string | null {
  if (!pathname.startsWith(COIN_PATH)) return null;
  try {
    return decodeURIComponent(pathname.slice(COIN_PATH.length).replace(/\/+$/, "")).toLowerCase() || null;
  } catch {
    return null; // malformed escape: treat as no coin, never throw
  }
}

/** URL for a screen (shared paths collapse to the same address). */
export function pathOf(screen: Screen): string {
  return PATH[screen];
}

/** Screen for a path, or null when the address belongs to nobody. */
export function screenOf(pathname: string): Screen | null {
  return SCREEN_BY_PATH[pathname.replace(/\/+$/, "") || "/"] ?? null;
}

// Screens that render as the base page. Everything else is pushed as an
// overlay on top of one, so a cold link to it opens that overlay.
const TAB_ROOTS: ReadonlySet<Screen> = new Set(["home", "money", "activity", "insight", "profile"]);

/** True when the screen is a base page rather than a pushed overlay. */
export function isTabRootScreen(screen: Screen): boolean {
  return TAB_ROOTS.has(screen);
}
