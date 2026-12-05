// App-secret hashing/verification shared by the identity domain (PidAppsService)
// and the shared XP-intake guard. Pure functions — no DI, no module coupling.

import { createHash, timingSafeEqual } from "node:crypto";

/** SHA-256 hex of a plaintext secret (what's stored — never the secret itself). */
export function hashAppSecret(secret: string, pepper = ""): string {
  const input = pepper ? `${pepper}:${secret}` : secret;
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** Constant-time comparison against a stored hash (both always 32 bytes). */
export function appSecretMatches(secret: string, hashHex: string, pepper = ""): boolean {
  try {
    const a = Buffer.from(hashAppSecret(secret, pepper), "hex");
    const b = Buffer.from(hashHex, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Full confidential-client check: hash match (peppered, legacy fallback)
 * AND not past `clientSecretExpiresAt`. No secret set = public client,
 * always valid. Callers must map false to a uniform error (no oracle).
 * The previous hash (ANT-283 rotation grace) also verifies while its own
 * overlap deadline is in the future.
 */
export function appClientSecretValid(
  app: {
    clientSecretHash: string | null;
    clientSecretExpiresAt?: Date | null;
    prevClientSecretHash?: string | null;
    prevClientSecretExpiresAt?: Date | null;
  },
  secret: string,
  pepper = "",
): boolean {
  if (!app.clientSecretHash) return true;
  if (app.clientSecretExpiresAt && app.clientSecretExpiresAt <= new Date()) return false;
  if (pepper && appSecretMatches(secret, app.clientSecretHash, pepper)) return true;
  if (appSecretMatches(secret, app.clientSecretHash)) return true;
  // Previous-secret grace: same peppered + legacy fallback, gated by its
  // own short deadline. An expired or missing previous hash never verifies.
  if (app.prevClientSecretHash && app.prevClientSecretExpiresAt && app.prevClientSecretExpiresAt > new Date()) {
    if (pepper && appSecretMatches(secret, app.prevClientSecretHash, pepper)) return true;
    if (appSecretMatches(secret, app.prevClientSecretHash)) return true;
  }
  return false;
}
