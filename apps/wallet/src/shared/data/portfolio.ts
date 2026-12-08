import { pidDb, type PortfolioRow } from "./db.ts";
import { readBootNetworkMode } from "../app/bootMode.ts";
const memory = new Map<string, PortfolioRow[]>();
export async function portfolioHistory(scope: string, value?: { usd: number; idr: number }): Promise<PortfolioRow[]> {
  const key = `${readBootNetworkMode()}:${scope}`;
  const at = Math.floor(Date.now() / 300_000) * 300_000;
  let rows = memory.get(key) ?? [];
  if (value && Number.isFinite(value.usd) && Number.isFinite(value.idr) && value.usd >= 0 && value.idr >= 0) {
    rows = [...rows.filter((r) => r.at !== at), { scope: key, at, ...value }];
    memory.set(key, rows);
  }
  try {
    const db = pidDb();
    if (db) {
      if (value && rows.some((r) => r.at === at)) await db.portfolio.put(rows.find((r) => r.at === at)!);
      rows = await db.portfolio.where("scope").equals(key).toArray();
      memory.set(key, rows);
    }
  } catch { /* device storage unavailable; keep the in-memory timeline */ }
  return rows.sort((a, b) => a.at - b.at);
}
