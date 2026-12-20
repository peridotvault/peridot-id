// Cached token-registry rows (`GET /v1/tokens?namespace=&reference=`). Shared
// by the EVM swap picker and the agent payment metadata loader so one endpoint
// has one TTL cache instead of two divergent ones.
import type { RegistryToken } from "@peridotvault/pid-types";
import { cachedRead, invalidatePrefix } from "./apiCache.ts";

type RegistryTransport = {
  get(path: string): Promise<{ ok: boolean; data: unknown }>;
};

export const TOKEN_REGISTRY_PREFIX = "token-registry:";

export function registryTokens(
  transport: RegistryTransport,
  namespace: string,
  reference: string,
): Promise<RegistryToken[]> {
  return cachedRead<RegistryToken[]>(
    `${TOKEN_REGISTRY_PREFIX}${namespace}:${reference}`,
    { ttlMs: 60_000, tier: "local", staleOnError: true },
    async () => {
      const res = await transport.get(
        `/v1/tokens?namespace=${encodeURIComponent(namespace)}&reference=${encodeURIComponent(reference)}`,
      );
      return res.ok && Array.isArray(res.data) ? (res.data as RegistryToken[]) : [];
    },
  ).catch(() => []);
}

export function clearRegistryTokensCache(): void {
  invalidatePrefix(TOKEN_REGISTRY_PREFIX);
}
