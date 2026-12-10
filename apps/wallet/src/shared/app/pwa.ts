/**
 * Service worker lifecycle for the installed wallet.
 *
 * An installed app is rarely reloaded, so two things have to happen without the
 * user doing anything: re-check for a new build whenever the tab gets focus,
 * and swap the running bundle after the new worker takes control. The swap is a
 * reload, so it waits until no field has focus — an update must never eat a
 * half-typed amount or note. Chunks are content-hashed: once the new precache
 * drops the old ones, a page still running the old bundle would 404 on a lazy
 * import, which is why the reload is allowed at all.
 */
export function registerPwa(): void {
  if (import.meta.env.DEV || !("serviceWorker" in navigator)) return;
  // First install also fires `controllerchange` (clientsClaim); that page is
  // already running the current bundle, so it must not reload.
  const hadController = navigator.serviceWorker.controller !== null;
  let registration: ServiceWorkerRegistration | null = null;
  let pending = false;
  const typing = () => {
    const el = document.activeElement;
    return el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
  };
  const reloadWhenIdle = () => {
    if (!pending || typing()) return;
    pending = false;
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return;
    pending = true;
    reloadWhenIdle();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void registration?.update().catch(() => undefined);
    else reloadWhenIdle();
  });
  window.addEventListener("focusout", reloadWhenIdle);
  void navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((r) => { registration = r; })
    .catch(() => undefined);
}
