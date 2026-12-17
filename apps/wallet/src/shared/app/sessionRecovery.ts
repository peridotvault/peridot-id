import type { PeridotClient } from "@peridotvault/pid-sdk-js";
import type { AccountView } from "@peridotvault/pid-types";

/**
 * Rebuild the active wallet session (`pid_access`/`pid_refresh`) from the
 * per-identity account refresh cookies (`pid_refresh__<hash>`). Those cookies
 * survive when the active pair was wiped (e.g. a failed cookie-less refresh),
 * and `POST /v1/auth/accounts/switch` proves ownership with the account cookie
 * alone (no access token needed).
 *
 * Prefers the identity that was active, else `preferredPid` (the approval
 * popup's expected account), else the only identity present. Returns the pid
 * whose session is active again, or null when nothing could be restored.
 */
export async function restoreSessionFromAccounts(
  peridot: PeridotClient,
  preferredPid?: string | null,
): Promise<string | null> {
  try {
    // A cached list from before the failure must not hide recoverable accounts.
    peridot.cache.invalidate("auth.accounts");
    const res = await peridot.auth.accounts();
    if (!Array.isArray(res)) return null;
    const accounts = res as AccountView[];
    const active = accounts.find((a) => a.isActive);
    const preferred = preferredPid ? accounts.find((a) => a.pid === preferredPid) : undefined;
    const pick = active ?? preferred ?? (accounts.length === 1 ? accounts[0] : undefined);
    if (!pick) return null;
    if (!pick.isActive && !(await peridot.auth.switchAccount(pick.pid))) return null;
    peridot.cache.clear();
    return pick.pid;
  } catch {
    return null;
  }
}
