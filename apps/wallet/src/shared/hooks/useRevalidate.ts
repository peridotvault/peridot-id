import { useEffect, useRef } from "react";

/** App-level signal: an overlay closed or a tab became active again. Mounted
 *  screens revalidate in the background instead of remounting into a loader. */
export const REVALIDATE_EVENT = "pid:revalidate";

export function dispatchRevalidate(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REVALIDATE_EVENT));
}

export function useRevalidate(callback: () => void): void {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    const listener = () => latest.current();
    window.addEventListener(REVALIDATE_EVENT, listener);
    return () => window.removeEventListener(REVALIDATE_EVENT, listener);
  }, []);
}
