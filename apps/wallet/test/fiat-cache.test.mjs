// Regression tests for the wallet-layer caches layered on top of the SDK:
// fiat mutations (H1/M4), swap quote identity scoping (H2), external send
// invalidation (H3), and public/explore cache keys (L4).
import "fake-indexeddb/auto";
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cachedRead,
  clearApiCache,
  invalidatePrefix,
  peekCached,
  setCacheIdentity,
} from "../src/shared/data/apiCache.ts";
import { invalidateFiatCache, mutateFiat } from "../src/shared/data/fiatCache.ts";
import { notifyWalletMutated, walletMutationTarget } from "../src/shared/data/walletRefresh.ts";
import { clearQuoteCache, getSwapQuote, setSwapQuote, swapQuoteKey } from "../src/shared/data/quoteCache.ts";
import { pidDb } from "../src/shared/data/db.ts";

const PID = "ifal@pid";

beforeEach(() => {
  clearApiCache();
  setCacheIdentity(PID);
  clearQuoteCache();
});

describe("H1/M4 fiat cache invalidation", () => {
  it("mutateFiat drops balance, activity pages (prefix) and deposits after success", async () => {
    let calls = 0;
    const read = (key) => cachedRead(key, { ttlMs: 10_000, tier: "device" }, async () => ++calls);
    await read("fiat.balance");
    await read(`fiat.activity:${PID}`);
    await read(`fiat.activity:${PID}:cursor-1`);
    await read(`fiat.deposits:${PID}`);
    await read("profile.me");
    assert.equal(calls, 5);

    assert.equal(await mutateFiat(async () => "credited"), "credited");

    assert.equal(peekCached("fiat.balance"), null);
    assert.equal(peekCached(`fiat.activity:${PID}`), null);
    assert.equal(peekCached(`fiat.activity:${PID}:cursor-1`), null);
    assert.equal(peekCached(`fiat.deposits:${PID}`), null);
    assert.equal(peekCached("profile.me"), 5, "unrelated reads survive a fiat mutation");
    assert.equal(await read("fiat.balance"), 6);
    assert.equal(await read(`fiat.activity:${PID}:cursor-1`), 7);
  });

  it("a failed fiat mutation leaves the cached money data untouched", async () => {
    await cachedRead("fiat.balance", { ttlMs: 10_000, tier: "device" }, async () => "100");
    await assert.rejects(
      mutateFiat(async () => {
        throw new Error("network down");
      }),
      /network down/,
    );
    assert.equal(peekCached("fiat.balance"), "100");
  });

  it("invalidateFiatCache also drops paginated pages and deposits (heal path)", async () => {
    await cachedRead(`fiat.activity:${PID}:c2`, { ttlMs: 10_000, tier: "device" }, async () => "page");
    await cachedRead(`fiat.deposits:${PID}`, { ttlMs: 10_000, tier: "device" }, async () => "deps");
    invalidateFiatCache();
    assert.equal(peekCached(`fiat.activity:${PID}:c2`), null);
    assert.equal(peekCached(`fiat.deposits:${PID}`), null);
  });

  it("invalidatePrefix only drops keys with the prefix", async () => {
    await cachedRead("fiat.activity:a", { ttlMs: 10_000, tier: "device" }, async () => 1);
    await cachedRead("fiat.activity:b", { ttlMs: 10_000, tier: "device" }, async () => 2);
    await cachedRead("fiat.balance", { ttlMs: 10_000, tier: "device" }, async () => 3);
    invalidatePrefix("fiat.activity:");
    assert.equal(peekCached("fiat.activity:a"), null);
    assert.equal(peekCached("fiat.activity:b"), null);
    assert.equal(peekCached("fiat.balance"), 3);
  });
});

describe("H2 swap quote cache identity scoping", () => {
  const base = { network: "mainnet", input: "SOL", output: "USDC", amount: "1000" };

  it("keys carry the cached identity so another account never reuses a quote", () => {
    const a = swapQuoteKey(base);
    assert.ok(a.includes(PID));
    setSwapQuote(a, { taker: "A", calls: ["a"] });
    assert.deepEqual(getSwapQuote(a), { taker: "A", calls: ["a"] });

    // Even without a clear, a different identity computes a different key.
    const b = swapQuoteKey({ ...base, identity: "other@pid" });
    assert.notEqual(a, b);
    assert.equal(getSwapQuote(b), null);
  });

  it("clears on identity switch/logout (cache reset) and on balance mutations", async () => {
    const a = swapQuoteKey(base);
    setSwapQuote(a, { taker: "A" });
    setCacheIdentity("other@pid");
    assert.equal(getSwapQuote(a), null);

    setCacheIdentity(PID);
    const b = swapQuoteKey(base);
    setSwapQuote(b, { taker: "B" });
    notifyWalletMutated([]);
    assert.equal(getSwapQuote(b), null);
  });

  it("expires entries after 15s", () => {
    const key = swapQuoteKey(base);
    setSwapQuote(key, { taker: "A" }, 1_000);
    assert.deepEqual(getSwapQuote(key, 1_000 + 14_999), { taker: "A" });
    assert.equal(getSwapQuote(key, 1_000 + 15_000), null);
  });
});

describe("H3 external send invalidation target", () => {
  it("derives the EVM chain reference from the token mint", () => {
    assert.deepEqual(walletMutationTarget({ kind: "evm", address: "0xAbC" }, "eip155:56:0xToken"), {
      addresses: ["0xAbC"],
      evm: { reference: "56", address: "0xAbC" },
    });
    assert.deepEqual(walletMutationTarget({ kind: "solana", address: "SolAddr" }, undefined), {
      addresses: ["SolAddr"],
    });
    assert.deepEqual(walletMutationTarget(null, undefined), { addresses: [] });
  });

  it("drops evm balance/tokens (both cases), wallet.assets and fiat/quote caches", async () => {
    const read = (key) => cachedRead(key, { ttlMs: 60_000, tier: "device" }, async () => key);
    const keys = [
      "evm.balance:56:0xAbC",
      "evm.balance:56:0xabc",
      "evm.tokens:56:0xAbC",
      "evm.tokens:56:0xabc",
      "evm.balance:1:0xAbC",
      "wallet.assets:0xAbC",
      "fiat.balance",
    ];
    for (const k of keys) await read(k);
    const target = walletMutationTarget({ kind: "evm", address: "0xAbC" }, "eip155:56:0xToken");
    notifyWalletMutated(target.addresses, target.evm);
    for (const k of keys.slice(0, 4)) assert.equal(peekCached(k), null, `${k} must be dropped`);
    assert.equal(peekCached("evm.balance:1:0xAbC"), "evm.balance:1:0xAbC", "other chains stay cached");
    assert.equal(peekCached("wallet.assets:0xAbC"), null);
    assert.equal(peekCached("fiat.balance"), null);
  });

  it("drops the external Solana wallet's assets key", async () => {
    await cachedRead("wallet.assets:SolAddr", { ttlMs: 10_000, tier: "device" }, async () => "x");
    notifyWalletMutated(walletMutationTarget({ kind: "solana", address: "SolAddr" }).addresses);
    assert.equal(peekCached("wallet.assets:SolAddr"), null);
  });
});

describe("L4 public keys and explore row cap", () => {
  it("keeps public market data across identity switches", async () => {
    await cachedRead("market:swap-tokens", { ttlMs: 10_000, tier: "device" }, async () => ({ items: [] }));
    await cachedRead("explore:q=priv", { ttlMs: 10_000, tier: "device" }, async () => "mine");
    setCacheIdentity("other@pid");
    assert.deepEqual(peekCached("market:swap-tokens"), { items: [] });
    assert.equal(peekCached("explore:q=priv"), null);
  });

  it("caps persisted explore rows", async () => {
    for (let i = 0; i < 45; i++) {
      await cachedRead(`explore:q=${i}`, { ttlMs: 10_000, tier: "device" }, async () => i);
    }
    await new Promise((r) => setTimeout(r, 50));
    const rows = await pidDb().cache.where("key").startsWith("").toArray();
    const exploreRows = rows.filter((r) => r.key.includes("explore:q="));
    assert.ok(exploreRows.length <= 40, `expected <= 40 explore rows, got ${exploreRows.length}`);
  });
});
