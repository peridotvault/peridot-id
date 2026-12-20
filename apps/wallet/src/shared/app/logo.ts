// Logo bytes live in Wasabi and are served through the API proxy (the bucket
// blocks public reads; registry tokens ship the same URL as `logoUrl`). Native
// coins have no registry row, so their marks use the proxy key directly — no
// asset hotlinks a third-party CDN.
import { apiBaseUrl } from "./config.ts";

/** API logo-proxy URL for a Wasabi key (e.g. `public/tokens/SOL.png`). */
export function apiLogoUrl(key: string): string {
  return `${apiBaseUrl()}/v1/tokens/logo?key=${encodeURIComponent(key)}`;
}
