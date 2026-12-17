import { useEffect, useState } from "react";
import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import { cachedRead, peekCached } from "../data/apiCache";

export interface CatalogProvider {
  code: string;
  name: string;
  imageUrl: string | null;
  category: "web2" | "web3";
  protocol: string;
  isAvailable: boolean;
  isSupported: boolean;
}

/**
 * Platform provider catalogue (GET /v1/providers). Returns null until loaded or
 * when the fetch fails — callers then keep their existing allow-list behaviour
 * and the API still rejects unavailable providers.
 */
const PROVIDERS_KEY = "providers.catalog";

export function useProviderCatalog(peridot: PeridotClient): CatalogProvider[] | null {
  const [catalog, setCatalog] = useState<CatalogProvider[] | null>(() => peekCached<CatalogProvider[]>(PROVIDERS_KEY));

  useEffect(() => {
    let cancelled = false;
    cachedRead<CatalogProvider[] | null>(PROVIDERS_KEY, { ttlMs: 300_000, tier: "local", staleOnError: true }, async () => {
      const res = await peridot.get<CatalogProvider[]>("/v1/providers");
      return res.ok && Array.isArray(res.data) ? res.data : null;
    })
      .then((rows) => {
        if (!cancelled && Array.isArray(rows)) setCatalog(rows);
      })
      .catch(() => {
        // fail-open to the app's own switches; the server enforces availability
      });
    return () => {
      cancelled = true;
    };
  }, [peridot]);

  return catalog;
}
