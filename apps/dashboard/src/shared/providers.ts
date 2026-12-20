// Shared TTL cache for the provider catalogues (`/v1/providers` and the admin
// variant). App detail, provider admin and login activity all read the same
// rows; one client-scoped cache keeps them from refetching per screen mount.
import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import { unwrap } from "./api";
import { createTtlCache, type TtlCache } from "./lib/ttlCache";

const TTL_MS = 60_000;
const caches = new WeakMap<PeridotClient, TtlCache<string, unknown>>();

function cacheFor(client: PeridotClient): TtlCache<string, unknown> {
  let cache = caches.get(client);
  if (!cache) {
    cache = createTtlCache<string, unknown>(TTL_MS);
    caches.set(client, cache);
  }
  return cache;
}

export function loadProviderCatalog<T>(
  client: PeridotClient,
  path: "/v1/providers" | "/v1/admin/providers" = "/v1/providers",
): Promise<T[]> {
  return cacheFor(client).get(path, async () =>
    unwrap(await client.get<T[]>(path), "Loading providers"),
  ) as Promise<T[]>;
}

export function invalidateProviderCatalog(client: PeridotClient): void {
  caches.get(client)?.clear();
}
