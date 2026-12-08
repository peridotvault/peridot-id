import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { historyStore } from "../src/shared/data/historyStore.ts";
import { portfolioHistory } from "../src/shared/data/portfolio.ts";
const row = { id: "sig:mint", txHash: "sig", amount: "12345678901234567890", createdAt: "2026-12-01T00:00:00Z" };
test("Dexie history upserts rows without truncating old entries or crossing accounts/networks", async () => {
  const a = "v3:mainnet:solana:A";
  await historyStore.set(a, [row]); await historyStore.set(a, [{ ...row, id: "new" }]);
  assert.equal((await historyStore.get(a)).length, 2);
  assert.deepEqual(await historyStore.get("v3:testnet:solana:A"), []);
  assert.deepEqual(await historyStore.get("v3:mainnet:solana:B"), []);
  assert.equal((await historyStore.get(a)).find((r) => r.id === row.id).amount, row.amount);
});
test("portfolio snapshots preserve observed amounts and isolate different views", async () => {
  const rows = await portfolioHistory("alice:all", { usd: 2, idr: 32000 });
  assert.equal(rows.at(-1).usd, 2); assert.equal(rows.at(-1).idr, 32000);
  assert.deepEqual(await portfolioHistory("bob:all"), []);
});
