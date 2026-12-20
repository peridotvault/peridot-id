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
  tokens: "/tokens",
  insight: "/insight",
  "asset-classification": "/insight/classification",
  money: "/money",
  provisioning: "/setup",
  send: "/send",
  receive: "/receive",
  swap: "/swap",
  topup: "/topup",
  explore: "/explore",
  stocks: "/stocks",
  etfs: "/etfs",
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
  "agent-payments": "/agent/payments",
  "agent-payment": "/agent/payments",
};

// Reverse map written out (several screens share a path, so Object.entries
// order would decide the winner). Unknown paths return null, never a guess.
const SCREEN_BY_PATH: Record<string, Screen> = {
  "/": "home",
  "/tokens": "tokens",
  "/money": "money",
  "/consent": "consent",
  "/setup": "provisioning",
  "/send": "send",
  "/receive": "receive",
  "/swap": "swap",
  "/topup": "topup",
  "/explore": "explore",
  "/stocks": "stocks",
  "/etfs": "etfs",
  "/insight": "insight",
  "/insight/classification": "asset-classification",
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
  "/agent/payments": "agent-payments",
};

// Coin detail carries the coin's slug in the address (/token/ethereum), so the
// link is shareable and reads as the token, not its source. The shell parses it
// back on load and on Back.
const COIN_PATH = "/token/";
const COIN_HISTORY_SUFFIX = "/history";

/** Address of a coin detail screen. */
export function coinPath(slug: string): string {
  return COIN_PATH + encodeURIComponent(slug);
}

/** Address of a coin's full history screen. */
export function coinHistoryPath(slug: string): string {
  return coinPath(slug) + COIN_HISTORY_SUFFIX;
}

export interface CoinRoute {
  slug: string;
  screen: "coin-detail" | "coin-history";
}

/** Coin route of /token/<slug> or /token/<slug>/history, or null. */
export function coinRouteOf(pathname: string): CoinRoute | null {
  if (!pathname.startsWith(COIN_PATH)) return null;
  const rest = pathname.slice(COIN_PATH.length).replace(/\/+$/, "");
  const history = rest.endsWith(COIN_HISTORY_SUFFIX);
  const raw = history ? rest.slice(0, -COIN_HISTORY_SUFFIX.length) : rest;
  if (!raw || raw.includes("/")) return null;
  try {
    const slug = decodeURIComponent(raw).toLowerCase();
    if (!slug) return null;
    return { slug, screen: history ? "coin-history" : "coin-detail" };
  } catch {
    return null; // malformed escape: treat as no coin, never throw
  }
}

/** Coin slug of a /token/<slug> address, or null when the path is not one. */
export function coinSlugOf(pathname: string): string | null {
  return coinRouteOf(pathname)?.slug ?? null;
}

/** URL for a screen (shared paths collapse to the same address). */
export function pathOf(screen: Screen): string {
  return PATH[screen];
}

// Agent payment review links carry an opaque request id: /agent/payments/<id>.
// Only ids matching this shape are accepted — an arbitrary URL never rides in.
const AGENT_PAYMENTS_PATH = "/agent/payments";
const AGENT_PAYMENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface AgentPaymentRoute {
  screen: "agent-payments" | "agent-payment";
  id: string | null;
}

/** Agent payment inbox or review route for a pathname, or null. */
export function agentPaymentRouteOf(pathname: string): AgentPaymentRoute | null {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === AGENT_PAYMENTS_PATH) return { screen: "agent-payments", id: null };
  if (!clean.startsWith(`${AGENT_PAYMENTS_PATH}/`)) return null;
  const raw = clean.slice(AGENT_PAYMENTS_PATH.length + 1);
  if (!AGENT_PAYMENT_ID_RE.test(raw)) return null;
  return { screen: "agent-payment", id: raw };
}

/** Address of the payment inbox, or of one payment's review screen. */
export function agentPaymentPath(id?: string | null): string {
  if (!id) return AGENT_PAYMENTS_PATH;
  if (!AGENT_PAYMENT_ID_RE.test(id)) return AGENT_PAYMENTS_PATH;
  return `${AGENT_PAYMENTS_PATH}/${id}`;
}

/** Screen for a path, or null when the address belongs to nobody. */
export function screenOf(pathname: string): Screen | null {
  const agent = agentPaymentRouteOf(pathname);
  if (agent) return agent.screen;
  return SCREEN_BY_PATH[pathname.replace(/\/+$/, "") || "/"] ?? null;
}

// Screens that render as the base page. Everything else is pushed as an
// overlay on top of one, so a cold link to it opens that overlay.
const TAB_ROOTS: ReadonlySet<Screen> = new Set(["home", "money", "explore", "insight", "profile"]);

/** True when the screen is a base page rather than a pushed overlay. */
export function isTabRootScreen(screen: Screen): boolean {
  return TAB_ROOTS.has(screen);
}

// Non-overlay screens: tab roots plus the full-bleed auth/setup pages. A cold
// link to any of these sets the base screen; everything else opens as an overlay.
const TOP_LEVEL: ReadonlySet<Screen> = new Set([...TAB_ROOTS, "login", "consent", "provisioning"]);

/** True when a cold link should render the screen itself, not an overlay. */
export function isTopLevelScreen(screen: Screen): boolean {
  return TOP_LEVEL.has(screen);
}
