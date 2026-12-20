/** Enforce a hard size cap on a Map by evicting the oldest (insertion-order) keys. */
export function capMapSize<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}
