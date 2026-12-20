// Tiny TTL cache with in-flight dedupe. Rejections are never cached, so a
// failed load retries on the next call instead of sticking for the TTL.
export interface TtlCache<K, V> {
  get(key: K, load: () => Promise<V>): Promise<V>;
  clear(): void;
}

export function createTtlCache<K, V>(
  ttlMs: number,
  now: () => number = () => Date.now(),
): TtlCache<K, V> {
  const entries = new Map<K, { at: number; promise: Promise<V> }>();
  return {
    get(key, load) {
      const hit = entries.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.promise;
      const promise = load();
      const entry = { at: now(), promise };
      entries.set(key, entry);
      promise.catch(() => {
        if (entries.get(key) === entry) entries.delete(key);
      });
      return promise;
    },
    clear() {
      entries.clear();
    },
  };
}
