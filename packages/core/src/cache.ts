// On-chain activity cache (localStorage-backed), scoped per smart-account address.
// `peridot.wallet.history()` reads the live Solana chain for the smart-account address +
// token ATAs, parses the transactions into WalletTransaction rows, and persists them under
// the owner smart account so account A's view never leaks into account B's (a send for A is
// a receive for B, and they share the same on-chain signature). Folks can clear the key to
// force a full re-sync.

import type { WalletTransaction } from "@peridotvault/pid-types";

export interface HistorySyncState {
  watchers: Record<string, { head?: string; before?: string; done?: boolean; pendingBefore?: string; pendingHead?: string }>;
}

export interface HistoryStore {
  get(scope: string): Promise<WalletTransaction[] | null>;
  set(scope: string, rows: WalletTransaction[]): Promise<void>;
  getSync?(scope: string): Promise<HistorySyncState | null>;
  setSync?(scope: string, state: HistorySyncState): Promise<void>;
}

const KEY_PREFIX = "peridot.wallet.history.v2";

function storageKey(scope: string): string {
  return `${KEY_PREFIX}.${scope}`;
}

/** localStorage cache with an in-memory fallback (SSR / no DOM). */
export class LocalHistoryStore implements HistoryStore {
  private readonly memory = new Map<string, string>();
  private get storage(): Storage | null {
    try {
      return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
      return null;
    }
  }

  async get(scope: string): Promise<WalletTransaction[] | null> {
    const key = storageKey(scope);
    let raw = this.memory.get(key) ?? null;
    try { raw = this.storage?.getItem(key) ?? raw; } catch { /* blocked storage */ }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as WalletTransaction[];
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async getSync(scope: string): Promise<HistorySyncState | null> {
    try {
      const raw = this.storage?.getItem(storageKey(scope) + ":sync") ?? this.memory.get(storageKey(scope) + ":sync");
      const value = raw ? JSON.parse(raw) : null;
      return value && typeof value.watchers === "object" ? value : null;
    } catch { return null; }
  }
  async setSync(scope: string, state: HistorySyncState): Promise<void> {
    const key = storageKey(scope) + ":sync";
    const raw = JSON.stringify(state);
    this.memory.set(key, raw);
    try { this.storage?.setItem(key, raw); } catch { /* memory survives */ }
  }

  async set(scope: string, rows: WalletTransaction[]): Promise<void> {
    const key = storageKey(scope);
    const raw = JSON.stringify(rows);
    if (this.storage) {
      try {
        this.storage.setItem(key, raw);
      } catch {
        // quota exceeded — fall back to memory only
      }
    }
    this.memory.set(key, raw);
  }
}