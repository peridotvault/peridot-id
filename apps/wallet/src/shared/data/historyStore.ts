import type { HistoryStore, HistorySyncState } from "@peridotvault/pid-sdk-js";
import type { WalletTransaction } from "@peridotvault/pid-types";
import { pidDb } from "./db.ts";

const memory = new Map<string, WalletTransaction[]>();
const failed = new Set<string>();
const sync = new Map<string, HistorySyncState>();
export const historyStore: HistoryStore = {
  async get(scope) {
    if (failed.has(scope)) return memory.get(scope) ?? null;
    try {
      const db = pidDb();
      if (db) return (await db.history.where("scope").equals(scope).toArray()).map((r) => r.value).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch { /* memory fallback */ }
    return memory.get(scope) ?? null;
  },
  async set(scope, rows) {
    memory.set(scope, rows);
    try { await pidDb()?.history.bulkPut(rows.map((value) => ({ scope, id: value.id, value }))); failed.delete(scope); } catch { failed.add(scope); }
  },
  async getSync(scope) {
    if (failed.has(scope)) return sync.get(scope) ?? null;
    try { return (await pidDb()?.historySync.get(scope))?.value as HistorySyncState ?? sync.get(scope) ?? null; }
    catch { return sync.get(scope) ?? null; }
  },
  async setSync(scope, value) {
    sync.set(scope, value);
    if (failed.has(scope)) return;
    try { await pidDb()?.historySync.put({ scope, value }); } catch { /* memory fallback */ }
  },
};
