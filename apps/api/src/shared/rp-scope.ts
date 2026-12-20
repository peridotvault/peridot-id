/**
 * Stable per-origin scope label for an RP session (`rp_live2dev_com`), within
 * SCOPE_RE. It is what Settings lists and what "Disconnect app" / disabling an
 * app revokes. Shared by SsoService and PidAppsService (no module coupling).
 */
export function rpScope(origin: string): string {
  let host = "app";
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    // unparseable origin — keep the generic label
  }
  const slug = host.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 29);
  return `rp_${slug || "app"}`;
}
