// M6: shared TTL cache for dashboard provider catalogues.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTtlCache } from "../src/shared/lib/ttlCache.ts";

describe("createTtlCache", () => {
  it("caches within the TTL, dedupes in-flight loads, and reloads after expiry", async () => {
    let now = 0;
    let loads = 0;
    const cache = createTtlCache(1_000, () => now);
    const load = () => { loads += 1; return Promise.resolve([loads]); };
    const [a, b] = await Promise.all([cache.get("k", load), cache.get("k", load)]);
    assert.deepEqual(a, [1]);
    assert.deepEqual(b, [1]);
    assert.equal(loads, 1);
    now = 500;
    assert.deepEqual(await cache.get("k", load), [1]);
    now = 1_000;
    assert.deepEqual(await cache.get("k", load), [2]);
    assert.equal(loads, 2);
  });

  it("does not cache rejections", async () => {
    let loads = 0;
    const cache = createTtlCache(10_000);
    const fail = () => { loads += 1; return Promise.reject(new Error("boom")); };
    await assert.rejects(cache.get("k", fail), /boom/);
    await assert.rejects(cache.get("k", fail), /boom/);
    assert.equal(loads, 2);
  });

  it("clear drops cached entries", async () => {
    let loads = 0;
    const cache = createTtlCache(10_000);
    const load = () => Promise.resolve(++loads);
    assert.equal(await cache.get("k", load), 1);
    cache.clear();
    assert.equal(await cache.get("k", load), 2);
  });
});
