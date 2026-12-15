/**
 * Service worker lifecycle for the installed wallet.
 *
 * The browser downloads the new precache in the background, so the app cannot
 * report bytes; what it can do is notice the waiting worker (`prompt` mode, no
 * skipWaiting) and ask before swapping. A swap is a full reload, so the user
 * decides — an update must never land mid-send. The worker is re-checked on
 * every focus, because an installed app is rarely navigated to otherwise.
 *
 * Hand-rolled instead of `virtual:pwa-register` + `workbox-window`: the only
 * thing needed is "is anything waiting" + one SKIP_WAITING message.
 */
export type UpdateState = "idle" | "available" | "applying";

let state: UpdateState = "idle";
let registration: ServiceWorkerRegistration | null = null;
const listeners = new Set<() => void>();

const setState = (next: UpdateState): void => {
  if (state === next) return;
  state = next;
  for (const fn of listeners) fn();
};

export const subscribeUpdate = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const updateSnapshot = (): UpdateState => state;

/** Hand over to the waiting worker; `controllerchange` reloads the page. */
export function applyUpdate(): void {
  if (state !== "available") return;
  const waiting = registration?.waiting;
  if (!waiting) {
    setState("idle");
    return;
  }
  setState("applying");
  waiting.postMessage({ type: "SKIP_WAITING" });
}

/** Keep the current build; the same prompt returns on the next update check. */
export function dismissUpdate(): void {
  if (state === "available") setState("idle");
}

export function registerPwa(): void {
  if (import.meta.env.DEV || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // First install also changes the controller, but `applyUpdate` is what puts
    // the prompt into "applying"; only that reloads.
    if (state === "applying") window.location.reload();
  });
  void navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((r) => {
      registration = r;
      // A worker waiting while another one controls the page is a new build.
      const announce = () => {
        if (r.waiting && navigator.serviceWorker.controller) setState("available");
      };
      announce();
      r.addEventListener("updatefound", () => {
        const installing = r.installing;
        installing?.addEventListener("statechange", () => {
          if (installing.state === "installed") announce();
        });
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") void r.update().catch(() => undefined);
      });
    })
    .catch(() => undefined);
}

/**
 * App install ("Add to home screen"). The browser hands out a single
 * `beforeinstallprompt` event; capture it early and call `prompt()` on a user
 * gesture later. On iOS Safari the event never fires: the caller shows the
 * Share → Add to Home Screen hint instead.
 */
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export type InstallState = "available" | "installed" | "unavailable";

let installPrompt: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
const notifyInstall = (): void => {
  for (const fn of installListeners) fn();
};

export const subscribeInstall = (fn: () => void): (() => void) => {
  installListeners.add(fn);
  return () => {
    installListeners.delete(fn);
  };
};

export const installState = (): InstallState => {
  if (installPrompt) return "available";
  if (typeof window !== "undefined" && window.matchMedia("(display-mode: standalone)").matches)
    return "installed";
  return "unavailable";
};

/** Opens the browser's install dialog. Resolves true when the user accepted. */
export async function installApp(): Promise<boolean> {
  const prompt = installPrompt;
  if (!prompt) return false;
  installPrompt = null;
  notifyInstall();
  await prompt.prompt();
  const choice = await prompt.userChoice.catch(() => null);
  return choice?.outcome === "accepted";
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event as BeforeInstallPromptEvent;
    notifyInstall();
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    notifyInstall();
  });
}
