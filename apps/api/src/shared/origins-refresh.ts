/**
 * Start the periodic verified-origin refresh. The timer is unref'd (never holds
 * the event loop open) and the returned stop clears it for graceful shutdown.
 */
export function startOriginsRefresh(refresh: () => Promise<void>, intervalMs: number): () => void {
  const timer = setInterval(() => {
    void refresh();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
