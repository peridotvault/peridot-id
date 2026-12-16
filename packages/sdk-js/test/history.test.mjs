import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTx, PeridotWallet } from "../dist/esm/wallet/wallet-client.js";
import { clearCache } from "../dist/esm/internal/cache.js";
const tx = { signature: "sig", slot: 1, blockTime: 1700000000, err: null, accountKeys: ["owner"], preBalances: [100], postBalances: [90], preTokenBalances: [], postTokenBalances: [{ owner: "owner", mint: "mint", accountIndex: 1, amount: "9007199254740993123", decimals: 9 }] };
test("a tx that moved value both ways is a trade, and both legs keep exact amounts", () => {
  const rows = parseTx(tx, "owner", "testnet");
  assert.equal(rows.length, 2);
  const bought = rows.find((r) => r.asset === "mint");
  const sold = rows.find((r) => r.asset === "SOL");
  assert.equal(bought.type, "TRADE"); assert.equal(bought.direction, "in");
  assert.equal(bought.amount, "9007199254740993123"); assert.equal(bought.network, "testnet");
  assert.deepEqual(bought.trade, { asset: "SOL", amount: "10", decimals: 9 });
  assert.equal(sold.type, "TRADE"); assert.equal(sold.direction, "out");
  assert.equal(sold.trade.asset, "mint");
});
test("a fee-only SOL leg is not a trade", () => {
  const feeOnly = { ...tx, fee: 5000, preBalances: [10000], postBalances: [5000] };
  const rows = parseTx(feeOnly, "owner");
  assert.equal(rows.some((r) => r.type === "TRADE"), false);
  assert.equal(rows.find((r) => r.asset === "mint").direction, "in");
});
test("closed token accounts and failed transactions", () => {
  const rows = parseTx({ ...tx, preTokenBalances: tx.postTokenBalances, postTokenBalances: [] }, "owner");
  assert.equal(rows.find((r) => r.asset === "mint").direction, "out");
  assert.deepEqual(parseTx({ ...tx, err: "failed" }, "owner"), []);
});
function wallet(mode = "mainnet", storage = new Map(), wallets = []) {
  const sync = new Map();
  const store = { get: async (k) => storage.get(k) ?? [], set: async (k, v) => storage.set(k, v), getSync: async (k) => sync.get(k), setSync: async (k, v) => sync.set(k, v) };
  const api = { networkMode: () => mode, get: async (path) => ({ ok: path === "/v1/auth/wallet", data: path === "/v1/auth/wallet" ? wallets : null }) };
  const w = new PeridotWallet(api, { historyStore: store });
  w.smartAccountAddress = async () => "owner";
  w.tokens = async () => [];
  return { w, storage, sync };
}
test("linked Solana wallets join the watch list, EVM ones are skipped", async () => {
  clearCache();
  const { w } = wallet("mainnet", new Map(), [
    { namespace: "solana", address: "phantom" },
    { namespace: "evm", address: "0xabc" },
  ]);
  const watched = [];
  w.solana = async () => ({ getHistory: async (address) => { watched.push(address); return []; }, parseTransaction: async () => null, getTokenBalancesOf: async () => [] });
  await w.history();
  assert.deepEqual(watched.sort(), ["owner", "phantom"]);
});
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
test("no smart account: reads linked-wallet history and never throws", async () => {
  clearCache();
  const { w } = wallet("mainnet", new Map(), [{ namespace: "solana", address: "phantom" }]);
  w.smartAccountAddress = async () => null;
  const watched = [];
  w.solana = async () => ({ getHistory: async (address) => { watched.push(address); return []; }, parseTransaction: async () => null, getTokenBalancesOf: async () => [] });
  assert.deepEqual(await w.cachedHistory(), []);
  assert.deepEqual(await w.history(), []);
  assert.deepEqual(watched, ["phantom"]);
});
test("failed parsing does not advance sync cursor", async () => {
  clearCache();
  const { w, sync } = wallet();
  w.solana = async () => ({ getHistory: async () => [{ signature: "sig", err: null }], parseTransaction: async () => null });
  await w.history(); assert.equal(sync.size, 0);
});
