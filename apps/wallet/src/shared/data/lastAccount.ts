// Last identity that had an active session on this device. Persists across
// sign-out so the login card can offer a one-tap resume; scoped by boot
// network so mainnet and testnet identities never cross.

import { readBootNetworkMode } from "../app/bootMode.ts";

const key = () => `pid_last_account:${readBootNetworkMode()}`;

export function rememberLastAccount(pid: string): void {
  try {
    window.localStorage.setItem(key(), pid);
  } catch {
    /* private mode — the login card just falls back to the top account */
  }
}

export function lastAccount(): string | null {
  try {
    return window.localStorage.getItem(key());
  } catch {
    return null;
  }
}
