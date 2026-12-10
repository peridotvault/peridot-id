/**
 * Network state, one source for the shell banner and the boot fallback.
 *
 * `navigator.onLine` is only a hint (a captive portal or a dead API both look
 * "online"), so it is used to *label* the UI, not to gate reads: those pass
 * `staleOnError` and let a real failure decide.
 */
export const isOffline = (): boolean => typeof navigator !== "undefined" && navigator.onLine === false;

export function subscribeOffline(fn: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
}
