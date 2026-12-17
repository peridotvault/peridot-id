/**
 * Service worker registration for the installed wallet.
 *
 * The worker activates a new build in the background (autoUpdate +
 * skipWaiting/clientsClaim in vite.config.mts); the new build applies on the
 * next reload/navigation, so nothing here reloads the page. Re-checked on
 * every focus, because an installed app is rarely navigated to otherwise.
 */
export function registerPwa(): void {
  if (import.meta.env.DEV || !("serviceWorker" in navigator)) return;
  // A new worker activates in the background (skipWaiting + clientsClaim).
  // The open page keeps the old build until a real reload, and SPA navigation
  // never reloads — so a returning user stayed on a stale production bundle.
  // Reload once when an EXISTING controller is replaced (skip first install).
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });
  void navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((r) => {
      const check = () => void r.update().catch(() => undefined);
      check();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") check();
      });
      window.addEventListener("focus", check);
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
