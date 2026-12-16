// One refresh per browser. Same-tab callers coalesce; tabs serialize on a Web
// Lock. Two rotations of the same refresh token make the second look like a
// replay, which revokes the whole device family (forced logout).

type RefreshResult = true | "step-up" | false;

let inflight: Promise<RefreshResult> | null = null;
let failedAt = 0;

export function refreshSession(refresh: () => Promise<RefreshResult>): Promise<RefreshResult> {
  if (!inflight && failedAt && Date.now() - failedAt < 5_000) return Promise.resolve(false);
  inflight ??= (async () => {
    try {
      const run = (): Promise<RefreshResult> => refresh().catch(() => false as const);
      const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
      // shortcut: no Web Locks (old browser / insecure context) — per-tab coalescing only.
      const result = locks ? await locks.request("pid:session-refresh", run) : await run();
      failedAt = result === false ? Date.now() : 0;
      return result;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
