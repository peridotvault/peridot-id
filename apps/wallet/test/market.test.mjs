import "fake-indexeddb/auto";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { invalidate, CACHE_PREFIX, CACHE_VERSION } from "../src/shared/data/apiCache.ts";
import { pidDb } from "../src/shared/data/db.ts";
import { getTokenMarket, getPriceHistory, getPriceHistoryDays } from "../src/shared/data/market.ts";
import { getQuotes } from "../src/shared/data/marketApi.ts";
const A = "So11111111111111111111111111111111111111112";
const B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
let calls;
beforeEach(() => {
  calls = [];
  for (const a of [`solana:${A}`, `solana:${B}`, "coin:eth", "coin:bnb"]) invalidate(`market.quote:v2:${a}`);
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const assets = new URL(url).searchParams.get("assets").split(",");
    return { ok: true, json: async () => ({ quotes: assets.map((asset) => ({ asset, priceUsd: 1.5, source: "test", observedAt: Date.now(), stale: false })) }) };
  };
});
test("batches independent callers through our API and caches each mint", async () => {
  const [a, b] = await Promise.all([getTokenMarket([A]), getTokenMarket([B])]);
  assert.equal(a.get(A).priceUsd, 1.5); assert.equal(b.get(B).priceUsd, 1.5);
  assert.equal(calls.length, 1); assert.ok(calls[0].includes("/v1/market/quotes"));
  await getTokenMarket([A, B]); assert.equal(calls.length, 1);
});
test("metadata-only quotes without a price still populate token metadata", async () => {
  invalidate(`market.quote:v2:solana:${A}`);
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ quotes: [{
      asset: `solana:${A}`, priceUsd: null, name: "iShares Core S&P 500 ETF", symbol: "IVVon",
      image: "https://img.test/ivvon.webp", marketIndexed: false, verified: true,
      source: "jupiter-token", observedAt: Date.now(), stale: false,
    }] }),
  });
  const q = (await getTokenMarket([A])).get(A);
  assert.equal(q.name, "iShares Core S&P 500 ETF");
  assert.equal(q.symbol, "IVVon");
  assert.equal(q.priceUsd, undefined);
  assert.equal(q.verified, true);
});

test("a new EVM asset never reuses another coin's response", async () => {
  assert.ok((await getQuotes(["ethereum"])).has("coin:eth"));
  assert.ok((await getQuotes(["binancecoin"])).has("coin:bnb"));
  assert.equal(calls.length, 2);
});
test("provider failure keeps old observation time and last price", async () => {
  const observedAt = Date.now() - 600_000;
  await pidDb().cache.put({ key: CACHE_PREFIX + `market.quote:v2:solana:${A}`, at: observedAt, v: CACHE_VERSION, tier: "local", tab: null, value: { asset: `solana:${A}`, priceUsd: 7, observedAt, source: "test", stale: false } });
  globalThis.fetch = async () => { throw new Error("offline"); };
  const q = (await getTokenMarket([A])).get(A);
  assert.equal(q.priceUsd, 7); assert.equal(q.observedAt, observedAt); assert.equal(q.stale, true);
});
test("ALL and explicit 365 days share one supported request", async () => {
  invalidate("market.history:coin:sol:365");
  globalThis.fetch = async (url) => { calls.push(String(url)); return { ok: true, json: async () => ({ prices: [[1, 3], [2, 4]], observedAt: Date.now(), stale: false }) }; };
  await getPriceHistory("solana", "ALL"); await getPriceHistoryDays("solana", 365);
  assert.equal(calls.length, 1); assert.ok(calls[0].includes("days=365"));
});
