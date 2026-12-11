// EVM activity: trade/transfer identity, incremental sync, and the IndexedDB
// store that survives reload + logout. Run: `node --test test/` from apps/wallet.
import "fake-indexeddb/auto";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  activityRefs, coinIdLabel, coinIdOf, expandTransfers, loadActivity, readTradePage,
  readTransferPage, saveActivity, syncActivity, tradesOfCoin, transfersOfCoin,
} from "../src/feat/chain/utils/activity.ts";
import { pidDb } from "../src/shared/data/db.ts";

const chain = (reference) => ({ reference, namespace: "eip155", rpcUrls: ["http://rpc"] });
const apiTrade = {
  id: "base_1", chain: "8453", txHash: "0xabc", at: "2026-12-10T09:43:30Z", kind: "buy",
  fromToken: "0x4200000000000000000000000000000000000006", fromAmount: "0.1",
  toToken: "0x07b3d902783c3c12b077508c3b5c00113d1291d0", toAmount: "500",
  valueUsd: 380,
};
// A transfer is a token movement: the gas coin never appears in this feed.
const apiTransfer = (over = {}) => ({
  id: "token:0xaa:0xdac1:1", chain: "8453", txHash: "0xaa", at: "2025-12-23T12:49:11Z",
  direction: "in", token: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT",
  amount: "1500000", decimals: 6, counterparty: "0x5babe600", ...over,
});

let originalFetch;
let originalStorage;
let store;
beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalStorage = globalThis.localStorage;
  store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.localStorage = originalStorage;
});

describe("evm activity", () => {
  it("maps the wrapped gas coin and a token to their coin identities", () => {
    assert.equal(coinIdOf("8453", "0x4200000000000000000000000000000000000006"), "evm:ethereum");
    assert.equal(coinIdOf("8453", "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"), "evm:ethereum");
    assert.equal(coinIdOf("8453", "0x07b3d902783C3c12b077508C3b5C00113D1291d0"), "evm:0x07b3d902783c3c12b077508c3b5c00113d1291d0");
    assert.equal(coinIdLabel("evm:ethereum", "?"), "ETH");
    assert.equal(coinIdLabel("evm:0x07b3d902783c3c12b077508c3b5c00113d1291d0", "?"), "0x07b3…91d0");
  });

  it("expands one trade into a buy and a sell row, price kept, newest first", async () => {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ trades: [apiTrade], complete: false }) });
    const page = await readTradePage("0x11111111111111111111111111111111111111aa", "8453");
    assert.equal(page.complete, false);
    const rows = page.rows;
    assert.equal(rows.length, 2);
    const eth = tradesOfCoin(rows, "evm:ethereum");
    assert.equal(eth.length, 1);
    assert.equal(eth[0].side, "sell");
    assert.equal(eth[0].amount, "0.1");
    assert.equal(eth[0].valueUsd, 380);
    const token = tradesOfCoin(rows, coinIdOf("8453", apiTrade.toToken));
    assert.equal(token[0].side, "buy");
    assert.equal(token[0].counterAsset, "evm:ethereum");
  });

  it("only offers chains the API indexes, and falls back when the registry is empty", () => {
    assert.deepEqual(activityRefs([chain("8453"), chain("143"), chain("84532")]), ["8453"]);
    assert.deepEqual(activityRefs([]), ["1", "56", "8453", "42161"]);
  });

  it("reads plain transfers and keeps them apart from trades", async () => {
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ transfers: [
          apiTransfer(),
          apiTransfer({ id: "token:0xbb:0xdac1:3", txHash: "0xbb", at: "2025-12-03T03:27:11Z", direction: "out", amount: "38817289" }),
          apiTransfer({ id: "token:0xcc:0xdac1:4", txHash: "0xcc", at: "not-a-date" }),
        ], complete: false }),
      };
    };
    const page = await readTransferPage("0x22222222222222222222222222222222222222cd", "8453");
    assert.equal(page.complete, false);
    const usdt = transfersOfCoin(page.rows, "evm:0xdac17f958d2ee523a2206206994597c13d831ec7");
    // Newest first, and the row without a parseable timestamp is dropped.
    assert.deepEqual(usdt.map((t) => [t.direction, t.amount]), [["in", "1.5"], ["out", "38.817289"]]);
    assert.match(calls[0], /\/v1\/market\/wallets\/0x[0-9a-f]+\/transfers\?chain=8453$/);
  });

  it("formats raw base units without floating point loss", () => {
    const rows = expandTransfers([
      apiTransfer({ id: "a", amount: "1000000000000000000", decimals: 18 }),
      apiTransfer({ id: "b", amount: "123456789012345678901", decimals: 18 }),
      apiTransfer({ id: "c", amount: "0", decimals: 18 }),
    ]);
    assert.deepEqual(rows.map((r) => r.amount), ["1", "123.456789012345678901", "0"]);
  });

  it("stores buys/sells and transfers, and the next sync only walks the past once more", async () => {
    const address = "0x33333333333333333333333333333333333333ef";
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      if (String(url).includes("/trades")) return { ok: true, status: 200, json: async () => ({ trades: [apiTrade], complete: true }) };
      // Newest page says there is older history left.
      return { ok: true, status: 200, json: async () => ({
        transfers: [apiTransfer({ at: "2026-12-01T00:00:00Z", id: "native:0xnew", txHash: "0xnew" })],
        complete: false,
      }) };
    };
    const first = await syncActivity(address, "8453");
    assert.equal(first.complete, false);
    assert.equal(first.transfers.length, 1);
    assert.equal(first.trades.length, 2);
    // Saved by chain + address, never by PID: logout cannot wipe it.
    assert.equal((await loadActivity("8453", address)).transfers.length, 1);
    const rows = await pidDb().activity.where("scope").startsWith("activity:v2:").toArray();
    assert.ok(rows.length > 0, "rows land in IndexedDB");
    assert.ok(rows.every((r) => !r.scope.includes("@pid")));

    urls.length = 0;
    const second = await syncActivity(address, "8453");
    // Incomplete transfers walk back from the oldest saved row; finished trades do not.
    assert.ok(urls.some((u) => /transfers\?chain=8453&before=\d+$/.test(u)));
    assert.ok(!urls.some((u) => /trades\?chain=8453&before=/.test(u)));
    assert.equal(second.transfers.length, 1, "the same row is not duplicated");
  });

  it("moves a pre-Dexie localStorage bucket into IndexedDB once", async () => {
    const address = "0x66666666666666666666666666666666666666af";
    const saved = {
      trades: [{ id: "t1", at: 1_700_000_000_000, chain: "8453", side: "buy", asset: "evm:0xaaa", amount: "1", counterAsset: "evm:ethereum", counterAmount: "1", valueUsd: 1, txHash: "0xt" }],
      tradesComplete: true,
      transfers: [{ id: "x1", at: 1_690_000_000_000, chain: "8453", direction: "in", asset: "evm:0xbbb", amount: "2", txHash: "0xx" }],
      complete: false,
    };
    store.set(`pid_evm_activity:v2:8453:${address}`, JSON.stringify(saved));

    const loaded = await loadActivity("8453", address);
    assert.deepEqual(loaded.trades.map((t) => t.id), ["t1"]);
    assert.equal(loaded.tradesComplete, true);
    assert.equal(loaded.complete, false);
    assert.equal(store.size, 0, "the old localStorage key is gone");
    const rows = await pidDb().activity.where("scope").equals(`activity:v2:8453:${address}`).toArray();
    assert.equal(rows.length, 3, "trades + transfers + the sync row");
  });

  it("caps at 1000 buys and 1000 sells per token, never per wallet", async () => {
    const address = "0x55555555555555555555555555555555555555cd";
    const base = 1_700_000_000_000;
    const trade = (asset, side, i) => ({
      id: `${asset}:${side}:${i}`, at: base - i, chain: "8453", side, asset,
      amount: "1", counterAsset: "evm:ethereum", counterAmount: "1", valueUsd: 1, txHash: `0x${side}${i}`,
    });
    const transfer = (asset, i) => ({
      id: `${asset}:t${i}`, at: base - i, chain: "8453", direction: "in", asset, amount: "1", txHash: `0xt${i}`,
    });
    const busy = "evm:0xaaa";
    const quiet = "evm:0xbbb";
    const trades = [
      ...Array.from({ length: 1200 }, (_, i) => trade(busy, "buy", i)),
      ...Array.from({ length: 1200 }, (_, i) => trade(busy, "sell", i)),
      trade(quiet, "buy", 5000),
    ].sort((a, b) => b.at - a.at);
    await saveActivity("8453", address, {
      trades,
      tradesComplete: true,
      transfers: Array.from({ length: 1500 }, (_, i) => transfer(busy, i)),
      complete: true,
    });

    const saved = await loadActivity("8453", address);
    assert.equal(saved.trades.filter((t) => t.asset === busy && t.side === "buy").length, 1000);
    assert.equal(saved.trades.filter((t) => t.asset === busy && t.side === "sell").length, 1000);
    assert.equal(saved.trades.filter((t) => t.asset === quiet).length, 1, "a quiet token keeps its row");
    assert.equal(saved.transfers.length, 1000);
    // Nothing is lost that the cap allows: the trimmed tail stays gone, not shuffled.
    assert.equal(saved.trades.filter((t) => t.asset === busy).length, 2000);
  });

  it("never erases saved rows when a read fails", async () => {
    await saveActivity("1", "0x44444444444444444444444444444444444444ab", {
      trades: [],
      tradesComplete: true,
      transfers: [{ id: "0xold", at: 1, chain: "1", direction: "in", asset: "evm:0xdac17f958d2ee523a2206206994597c13d831ec7", amount: "0.5", txHash: "0xold" }],
      complete: true,
    });
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    const after = await syncActivity("0x44444444444444444444444444444444444444ab", "1");
    assert.deepEqual(after.transfers.map((t) => t.txHash), ["0xold"]);
  });
});
