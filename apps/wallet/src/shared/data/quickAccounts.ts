import type { AccountView } from "@peridotvault/pid-types";

/** Login card quick list: up to 3 saved accounts, last-used first. */
export function pickQuickAccounts(
  accounts: readonly AccountView[],
  lastPid: string | null,
  limit = 3,
): AccountView[] {
  if (accounts.length === 0) return [];
  const last = lastPid ? accounts.find((a) => a.pid === lastPid) : undefined;
  const ordered = last ? [last, ...accounts.filter((a) => a.pid !== last.pid)] : accounts;
  return ordered.slice(0, limit);
}
