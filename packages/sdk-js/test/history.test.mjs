import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTx, PeridotWallet } from "../dist/esm/wallet/wallet-client.js";
import { clearCache } from "../dist/esm/internal/cache.js";
const tx = { signature: "sig", slot: 1, blockTime: 1700000000, err: null, accountKeys: ["owner"], preBalances: [100], postBalances: [90], preTokenBalances: [], postTokenBalances: [{ owner: "owner", mint: "mint", accountIndex: 1, amount: "9007199254740993123", decimals: 9 }] };
test("SOL and newly created token-account legs coexist without integer loss", () => {
  const rows = parseTx(tx, "owner", "testnet");
  assert.equal(rows.length, 2); assert.equal(rows[1].amount, "9007199254740993123");
  assert.equal(rows[1].asset, "mint"); assert.equal(rows[1].network, "testnet");
});
test("closed token accounts and failed transactions", () => {
  const rows = parseTx({ ...tx, preTokenBalances: tx.postTokenBalances, postTokenBalances: [] }, "owner");
  assert.equal(rows[1].direction, "out");
  assert.deepEqual(parseTx({ ...tx, err: "failed" }, "owner"), []);
});
function wallet(mode = "mainnet", storage = new Map()) {
  const sync = new Map();
  const store = { get: async (k) => storage.get(k) ?? [], set: async (k, v) => storage.set(k, v), getSync: async (k) => sync.get(k), setSync: async (k, v) => sync.set(k, v) };
  const w = new PeridotWallet({ networkMode: () => mode }, { historyStore: store });
  w.smartAccountAddress = async () => "owner";
  w.tokens = async () => [];
  return { w, storage, sync };
}
test("history deduplicates concurrent reads, scopes network, and retains older rows", async () => {
  clearCache();
  const { w, storage } = wallet();
  const key = "v3:mainnet:solana:owner";
  storage.set(key, Array.from({ length: 80 }, (_, i) => ({ ...parseTx(tx, "owner")[0], id: `old${i}`, txHash: `old${i}` })));
  let calls = 0;
  w.solana = async () => ({ getHistory: async () => { calls++; return [{ signature: "sig", err: null }]; }, parseTransaction: async () => tx });
  const [a, b] = await Promise.all([w.history(), w.history()]);
  assert.equal(calls, 1); assert.equal(a.length, 82); assert.equal(b.length, 82);
  assert.equal((await wallet("testnet", storage).w.cachedHistory()).length, 0);
});
test("failed parsing does not advance sync cursor", async () => {
  clearCache();
  const { w, sync } = wallet();
  w.solana = async () => ({ getHistory: async () => [{ signature: "sig", err: null }], parseTransaction: async () => null });
  await w.history(); assert.equal(sync.size, 0);
});
