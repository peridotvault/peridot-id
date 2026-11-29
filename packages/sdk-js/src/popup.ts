// Popup bridge: trust-critical ceremonies (connect, sign, approve) must run on the
// PeridotID origin inside a popup window, so the browser address bar stays visible
// as the unforgeable trust signal. This module holds both sides of the protocol:
//   - opener side (third-party dapp): openPeridotPopup / openLoginPopup
//   - hosted side (wallet app on the PeridotID origin): readPopupParams,
//     postPopupReady, awaitPopupRequest, postPopupResult
// No prod hosts here — every function takes an explicit base URL / origin
// (layering: no prod defaults in this package — caller-supplied; see the docs
// for the production hosts). Import-safe on native:
// window is only touched inside functions, which throw PopupUnavailableError
// off-browser.

export const POPUP_READY = "pid-popup-ready";
export const POPUP_REQUEST = "pid-popup-request";
export const POPUP_RESULT = "pid-popup-result";

/** sessionStorage key for an approval popup's params, kept across OAuth. */
const POPUP_CTX_KEY = "pid_popup_ctx";

export class PopupBlockedError extends Error {
  constructor() {
    super("Popup was blocked — allow popups for this site and try again.");
    this.name = "PopupBlockedError";
  }
}

export class PopupClosedError extends Error {
  constructor(message = "Popup was closed before completing.") {
    super(message);
    this.name = "PopupClosedError";
  }
}

export class PopupUnavailableError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "PopupUnavailableError";
  }
}

export interface PopupResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

function requireBrowser(): void {
  if (typeof window === "undefined") {
    throw new PopupUnavailableError("Popups need a browser (window is undefined).");
  }
}

/** Opener-asserted origin from `?origin=`: must be an http(s) origin, else null. */
export function parsePopupOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

interface OpenerOpts {
  /** PeridotID popup host, e.g. https://peridot.id (no prod default). */
  popupBaseUrl: string;
  /** Page path on the host (default "/"). */
  path?: string;
  /** Extra query params (popup action, redirect_uri, method, …). */
  params?: Record<string, string | undefined>;
  /**
   * Window already opened synchronously by the caller (keeps the click's user
   * activation across an async PKCE digest). It is navigated to the auth URL.
   */
  target?: Window;
  timeoutMs?: number;
}

interface WindowOpts {
  /** "popup" (default, centered) or "tab" (a normal new tab). */
  mode?: "popup" | "tab";
  width?: number;
  height?: number;
  /** Window the caller already opened synchronously; navigated to the URL. */
  target?: Window;
}

/**
 * Open the auth page in a centered popup (approvals), or a normal new tab when
 * `mode: "tab"` (every login). `onGone` fires once on timeout or user close.
 */
function openWindow(url: string, timeoutMs: number, onGone: () => void, opts: WindowOpts = {}): { popup: Window; cancel: () => void } {
  requireBrowser();
  const { mode = "popup", width = 420, height = 640 } = opts;
  let popup: Window;
  if (opts.target) {
    popup = opts.target;
    popup.location.href = url;
  } else if (mode === "tab") {
    const opened = window.open(url, "_blank");
    if (!opened) throw new PopupBlockedError();
    popup = opened;
  } else {
    const left = Math.max(0, (window.screenX ?? 0) + ((window.innerWidth ?? width) - width) / 2);
    const top = Math.max(0, (window.screenY ?? 0) + ((window.innerHeight ?? height) - height) / 2);
    const opened = window.open(url, "peridot-popup", `width=${width},height=${height},left=${left},top=${top},popup=1`);
    if (!opened) throw new PopupBlockedError();
    popup = opened;
  }
  let done = false;
  const cancel = () => {
    done = true;
    clearTimeout(timer);
    clearInterval(poll);
  };
  const timer = setTimeout(() => {
    if (done) return;
    cancel();
    onGone();
  }, timeoutMs);
  const poll = setInterval(() => {
    if (done || !popup.closed) return;
    cancel();
    onGone();
  }, 400);
  return { popup, cancel };
}

function buildPopupUrl(opts: OpenerOpts): { url: string; origin: string } {
  const origin = new URL(opts.popupBaseUrl).origin;
  const url = new URL(opts.path ?? "/", origin);
  for (const [k, v] of Object.entries(opts.params ?? {})) if (v !== undefined) url.searchParams.set(k, v);
  return { url: url.toString(), origin };
}

/**
 * Generic opener: run one trust-critical action on the PeridotID origin.
 * Handshake: popup posts READY → opener posts REQUEST → popup posts RESULT.
 * Rejects on block / close / timeout / explicit deny.
 */
export async function openPeridotPopup<T>(opts: OpenerOpts & { request: { action: string; payload?: unknown; expectedPid?: string } }): Promise<T> {
  requireBrowser();
  const selfOrigin = window.location.origin;
  const { url, origin } = buildPopupUrl({ ...opts, params: { ...opts.params, origin: selfOrigin, expected_pid: opts.request.expectedPid } });
  return new Promise<T>((resolve, reject) => {
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== popup || e.origin !== origin) return;
      const msg = e.data as { type?: unknown } & Partial<PopupResult<T>>;
      if (msg?.type === POPUP_READY) {
        popup.postMessage({ type: POPUP_REQUEST, request: opts.request }, origin);
      } else if (msg?.type === POPUP_RESULT) {
        finish(() => {
          if (msg.ok) resolve(msg.data as T);
          else reject(new Error(msg.error || "Request was rejected."));
        });
      }
    };
    const { popup, cancel } = openWindow(url, opts.timeoutMs ?? 120_000, () => {
      window.removeEventListener("message", onMessage);
      reject(new PopupClosedError());
    });
    const finish = (fn: () => void): void => {
      cancel();
      window.removeEventListener("message", onMessage);
      try {
        popup.close();
      } catch {
        // already gone
      }
      fn();
    };
    window.addEventListener("message", onMessage);
  });
}

/**
 * Login opener. No handshake: the window goes to Google and, on return, the
 * hosted page mints a pid_code for this app (using our origin + clientId) and
 * posts it back via `window.opener`, then closes. Resolves with { pidCode }.
 * The window stays open through the whole flow — including the "Create your
 * PID" step for new users — and only closes once the user allows (code
 * delivered) or denies/cancels.
 */
function loginFlow(opts: OpenerOpts, windowOpts: WindowOpts): Promise<{ pidCode?: string; codeVerifier?: string }> {
  requireBrowser();
  const selfOrigin = window.location.origin;
  const { url, origin } = buildPopupUrl(opts);
  return new Promise<{ pidCode?: string; codeVerifier?: string }>((resolve, reject) => {
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== popup) return;
      if (e.origin !== origin && e.origin !== selfOrigin) return;
      const msg = e.data as { type?: unknown } & Partial<PopupResult<{ pidCode?: string; codeVerifier?: string }>>;
      if (msg?.type !== POPUP_RESULT) return;
      finish(() => {
        if (msg.ok) resolve(msg.data ?? {});
        else reject(new Error(msg.error || "Sign-in was rejected."));
      });
    };
    const { popup, cancel } = openWindow(url, opts.timeoutMs ?? 300_000, () => {
      window.removeEventListener("message", onMessage);
      reject(new PopupClosedError());
    }, windowOpts);
    const finish = (fn: () => void): void => {
      cancel();
      window.removeEventListener("message", onMessage);
      try {
        popup.close();
      } catch {
        // already gone
      }
      fn();
    };
    window.addEventListener("message", onMessage);
  });
}

/**
 * Login on a full tab. The name is kept only for API compatibility.
 *
 * There is no popup variant anymore: extension wallets that create their own
 * window (MetaMask calls `chrome.windows.create`) are parented to the window
 * that asked, and Chromium CHECKs when that parent is a script-opened popup —
 * Brave 1.99 kills its whole browser process (SIGTRAP) on every MetaMask
 * sign-in started from a popup login window. A plain tab is the shape every
 * working dapp uses. Use `openLoginTab`.
 *
 * @deprecated use `openLoginTab`; this opens a tab.
 */
export async function openLoginPopup(opts: OpenerOpts): Promise<{ pidCode?: string; codeVerifier?: string }> {
  return openLoginTab(opts);
}

/** Login in a normal new tab (opt-in, for apps that prefer a tab). */
export async function openLoginTab(opts: OpenerOpts): Promise<{ pidCode?: string; codeVerifier?: string }> {
  return loginFlow(opts, { mode: "tab", target: opts.target });
}

/**
 * Dapp-in-popup side: after an OAuth round-trip lands back on the dapp URL
 * inside the popup with `?pid_code=`, forward it to the opener and close.
 * Returns true when it handled the code (caller should render nothing).
 */
export function forwardPopupLoginCode(param = "pid_code"): boolean {
  if (typeof window === "undefined" || !window.opener) return false;
  try {
    const code = new URLSearchParams(window.location.search).get(param);
    if (!code) return false;
    window.opener.postMessage({ type: POPUP_RESULT, ok: true, data: { pidCode: code } }, window.location.origin);
    window.close();
    return true;
  } catch {
    return false;
  }
}

export interface PopupParams {
  /** Action the popup must perform: "login" or a sign action (withdraw, …). */
  action: string;
  /** Opener-asserted origin results are posted back to (validated http(s)). */
  origin: string;
  /** Login hint: which method to auto-start ("google" | "passkey"). */
  method?: string;
  /** Registered app this login is for (binds the issued pid_code). */
  clientId?: string;
  /** PKCE S256 challenge the opener generated (public clients); bound at code mint. */
  codeChallenge?: string;
  /**
   * The app's `?redirect_uri=`: the exact URL the pid_code is minted for, and
   * the fallback landing page when this window has no opener to post to.
   */
  redirectUri?: string;
  /**
   * First-party opener (a PeridotID-owned page on the shared cookie domain):
   * authenticate and close — no pid_code, no consent step. The caller relies on
   * the shared session cookie. Safe for any opener to request: it yields no code.
   */
  firstParty?: boolean;
  /** First-party opener's session namespace — see `sessionScope` on the client. */
  sessionScope?: string;
  /**
   * PID the opener expects approval from (e.g. `live2dev@pid`). Sent as
   * `?expected_pid=` (survives the OAuth round-trip) and inside the REQUEST
   * handshake. The host auto-switches to it when it is signed in this browser
   * and refuses otherwise — the popup never silently signs as the wrong
   * account. Opaque here; verified browser-side against linked identities.
   */
  expectedPid?: string;
}

/** Login hint value from `?redirect_uri=`: must be an absolute http(s) URL. */
function parseRedirectUri(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return ["http:", "https:"].includes(new URL(raw).protocol) ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Hosted side: parse `?popup=<action>&origin=<origin>&method=…&client_id=…`. */
export function readPopupParams(): PopupParams | null {
  if (typeof window === "undefined") return null;
  try {
    const q = new URLSearchParams(window.location.search);
    const action = q.get("popup") ?? "";
    const origin = parsePopupOrigin(q.get("origin"));
    if (action && origin) {
      const method = q.get("method") ?? undefined;
      const clientId = q.get("client_id") ?? undefined;
      const redirectUri = parseRedirectUri(q.get("redirect_uri"));
      const rawChallenge = q.get("code_challenge");
      const codeChallenge = rawChallenge && /^[A-Za-z0-9_-]{43,128}$/.test(rawChallenge) ? rawChallenge : undefined;
      const firstParty = q.get("first_party") === "1";
      const sessionScope = q.get("session_scope") ?? undefined;
      const rawPid = q.get("expected_pid");
      const expectedPid = rawPid && rawPid.length <= 256 ? rawPid : undefined;
      const params: PopupParams = {
        action,
        origin,
        ...(method ? { method } : {}),
        ...(clientId ? { clientId } : {}),
        ...(codeChallenge ? { codeChallenge } : {}),
        ...(redirectUri ? { redirectUri } : {}),
        ...(firstParty ? { firstParty: true } : {}),
        ...(sessionScope ? { sessionScope } : {}),
        ...(expectedPid ? { expectedPid } : {}),
      };
      // Approval popups must survive the sign-in OAuth round-trip: the callback
      // returns to the bare wallet origin and drops ?popup=…. Login keeps its
      // own context (popup-login.ts), so it isn't stored here.
      if (action !== "login") {
        try {
          window.sessionStorage.setItem(POPUP_CTX_KEY, JSON.stringify(params));
        } catch {
          // private mode / storage disabled — this load still works
        }
      }
      return params;
    }
    const raw = window.sessionStorage.getItem(POPUP_CTX_KEY);
    if (raw) return JSON.parse(raw) as PopupParams;
  } catch {
    // ignore
  }
  return null;
}

/** Hosted side: drop a persisted approval popup context once it has resolved. */
export function clearPopupParams(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(POPUP_CTX_KEY);
  } catch {
    // ignore
  }
}

/** Hosted side: tell the opener we're ready for the request handshake. */
export function postPopupReady(targetOrigin: string): void {
  requireBrowser();
  if (!window.opener) throw new PopupUnavailableError("No opener — open this page from a dapp popup.");
  window.opener.postMessage({ type: POPUP_READY }, targetOrigin);
}

/** Hosted side: wait for the opener's REQUEST (origin + source validated). */
export async function awaitPopupRequest(targetOrigin: string, timeoutMs = 30_000): Promise<{ action: string; payload?: unknown; expectedPid?: string }> {
  requireBrowser();
  if (!window.opener) throw new PopupUnavailableError("No opener — open this page from a dapp popup.");
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== window.opener || e.origin !== targetOrigin) return;
      const msg = e.data as { type?: unknown; request?: { action?: unknown; payload?: unknown; expectedPid?: unknown } };
      const req = msg?.request;
      if (msg?.type !== POPUP_REQUEST || typeof req?.action !== "string") return;
      // Copy out: property narrowing doesn't survive into the closure below.
      const action: string = req.action;
      const payload: unknown = req.payload;
      const expectedPid: string | undefined =
        typeof req.expectedPid === "string" && req.expectedPid.length > 0 && req.expectedPid.length <= 256
          ? req.expectedPid
          : undefined;
      finish(() => resolve({ action, payload, ...(expectedPid ? { expectedPid } : {}) }));
    };
    const finish = (fn: () => void): void => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new PopupClosedError("Popup request timed out."))), timeoutMs);
    window.addEventListener("message", onMessage);
  });
}

/** Hosted side: deliver the result to the opener and close (unless keepOpen). */
export function postPopupResult(targetOrigin: string, result: PopupResult, opts?: { keepOpen?: boolean }): void {
  requireBrowser();
  clearPopupParams();
  if (!window.opener) return;
  window.opener.postMessage({ type: POPUP_RESULT, ...result }, targetOrigin);
  if (!opts?.keepOpen) window.close();
}

/**
 * Hosted side, login result: hand it to the opener and close — the login window
 * never navigates to the dapp, so the dapp needs no bridge code. Only when there
 * is no usable opener (a tab, or COOP severed it) does it fall back to a
 * full-page `redirect_uri` navigation. Posting always precedes close().
 */
export function deliverLoginResult(
  targetOrigin: string,
  result: PopupResult<{ pidCode?: string; codeVerifier?: string }>,
  redirectUri?: string,
): "opener" | "redirect" | "none" {
  requireBrowser();
  const opener = window.opener;
  if (opener && !opener.closed) {
    opener.postMessage({ type: POPUP_RESULT, ...result }, targetOrigin);
    window.close();
    return "opener";
  }
  if (!redirectUri) return "none";
  const url = new URL(redirectUri);
  if (result.ok) {
    if (result.data?.pidCode) url.searchParams.set("pid_code", result.data.pidCode);
  } else {
    url.searchParams.set("error", result.error || "access_denied");
  }
  window.location.assign(url.toString());
  return "redirect";
}
