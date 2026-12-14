// Request-budget guard: the wallet must not refetch slow-changing reads on
// every Home mount (per-IP 300/min 429s).
// Run: `node --test test/` from apps/wallet.
import "fake-indexeddb/auto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_PREFIX,
  cacheStorageKey,
  cachedIdentity,
  setCacheIdentity,
  CACHE_VERSION,
  cachedRead,
  clearApiCache,
  forgetApiCache,
  hydrateCache,
  invalidate,
  isCacheScopeChange,
  peekCached,
  writeCached,
} from "../src/shared/data/apiCache.ts";
import { hydratePrefs, pidDb, prefStorage } from "../src/shared/data/db.ts";

const row = (key) => pidDb().cache.get(cacheStorageKey(key));
const seed = (key, value, extra = {}) =>
  pidDb().cache.put({
    key: cacheStorageKey(key),
    at: Date.now(),
    v: CACHE_VERSION,
    value,
    tier: "session",
    tab: "ssr",
    ...extra,
  });

describe("cachedRead", () => {
  it("serves the second call from cache inside the TTL", async () => {
    let calls = 0;
    const fn = async () => ++calls;
    assert.equal(await cachedRead("t-hit", 50, fn), 1);
    assert.equal(await cachedRead("t-hit", 50, fn), 1);
    assert.equal(calls, 1);
  });

  it("dedupes concurrent calls into one request", async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return "v";
    };
    const [a, b] = await Promise.all([cachedRead("t-inflight", 50, fn), cachedRead("t-inflight", 50, fn)]);
    assert.deepEqual([a, b], ["v", "v"]);
    assert.equal(calls, 1);
  });

  it("refetches once the TTL is over", async () => {
    let calls = 0;
    const fn = async () => ++calls;
    await cachedRead("t-expiry", 5, fn);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await cachedRead("t-expiry", 5, fn), 2);
  });

  it("never caches an SDK error shape", async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      return { statusCode: 401 };
    };
    await cachedRead("t-error", 50, fn);
    await cachedRead("t-error", 50, fn);
    assert.equal(calls, 2);
  });

  it("clearApiCache forces a refetch (logout / account switch)", async () => {
    let calls = 0;
    const fn = async () => ++calls;
    await cachedRead("t-clear", 60_000, fn);
    clearApiCache();
    assert.equal(await cachedRead("t-clear", 60_000, fn), 2);
  });

  it("invalidate drops one key only (post-mutation refresh)", async () => {
    let a = 0;
    let b = 0;
    await cachedRead("t-inv-a", 60_000, async () => ++a);
    await cachedRead("t-inv-b", 60_000, async () => ++b);
    invalidate("t-inv-a");
    assert.equal(await cachedRead("t-inv-a", 60_000, async () => ++a), 2);
    assert.equal(await cachedRead("t-inv-b", 60_000, async () => ++b), 1);
  });

  it("persists tiered reads in IndexedDB (Dexie)", async () => {
    let calls = 0;
    const fn = async () => ({ n: ++calls });
    // Write-through: the read lands in the `cache` table…
    assert.deepEqual(await cachedRead("t-tier", { ttlMs: 60_000, tier: "session" }, fn), { n: 1 });
    const written = await row("t-tier");
    assert.deepEqual(written?.value, { n: 1 });
    assert.equal(written?.tier, "session");
    // …and a seeded row is served without calling fn again.
    await seed("t-seed", { n: 7 });
    assert.deepEqual(await cachedRead("t-seed", { ttlMs: 60_000, tier: "session" }, fn), { n: 7 });
    assert.equal(calls, 1);
    // A local-tier read is marked as such (survives more than one tab).
    await cachedRead("t-local", { ttlMs: 60_000, tier: "local" }, fn);
    assert.equal((await row("t-local"))?.tier, "local");
    invalidate("t-tier");
    invalidate("t-seed");
    assert.equal(await row("t-tier"), undefined);
    // Dropped row ⇒ the next read goes to the network again (call #3: the
    // t-tier miss, t-seed's hit and t-local's write came before it).
    assert.deepEqual(await cachedRead("t-tier", { ttlMs: 60_000, tier: "session" }, fn), { n: 3 });
  });

  it("hydrates a stale value for the current network (paints before refresh)", async () => {
    // Old enough to be stale for any TTL, young enough to survive the boot prune.
    await seed("t-stale", { balanceIdr: "123" }, { at: Date.now() - 60_000 });
    await hydrateCache();
    assert.deepEqual(peekCached("t-stale"), { balanceIdr: "123" });
    // Another network's row is never visible (keys are mode-namespaced).
    await pidDb().cache.put({
      key: CACHE_PREFIX.replace(/:mainnet:/, ":testnet:") + "t-other",
      at: Date.now(),
      v: CACHE_VERSION,
      value: "leak",
      tier: "local",
      tab: null,
    });
    await hydrateCache();
    assert.equal(peekCached("t-other"), null);
    invalidate("t-stale");
  });

  it("drops rows written by another cache version", async () => {
    await seed("t-old", 1, { v: 9999 });
    let calls = 0;
    assert.equal(await cachedRead("t-old", { ttlMs: 60_000, tier: "session" }, async () => ++calls), 1);
    assert.equal(calls, 1);
    invalidate("t-old");
  });
});

describe("prefs (Dexie mirror)", () => {
  it("flushes writes to IndexedDB and hydrates them back", async () => {
    const store = prefStorage();
    store.setItem("pid:sound", JSON.stringify({ pack: "zen", enabled: false }));
    // The mirror answers synchronously (first render), the table write follows.
    assert.equal(JSON.parse(store.getItem("pid:sound")).enabled, false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await pidDb().prefs.get("pid:sound"))?.value, store.getItem("pid:sound"));
    store.removeItem("pid:sound");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await pidDb().prefs.get("pid:sound"), undefined);
  });

  it("hydrates stored prefs for the next boot", async () => {
    await pidDb().prefs.put({ key: "pid:probe", value: "1" });
    await hydratePrefs();
    assert.equal(prefStorage().getItem("pid:probe"), "1");
    await pidDb().prefs.delete("pid:probe");
  });
});

testGuard();
function testGuard() {
  it("an invalidated read never reruns an old account closure", async () => {
    let finish;
    const pending = cachedRead("private-race", 60_000, () => new Promise((r) => { finish = r; }));
    await Promise.resolve();
    clearApiCache();
    const next = cachedRead("private-race", 60_000, async () => "new account");
    assert.equal(await next, "new account");
    finish("old account"); // the pre-switch flight settles late
    await assert.rejects(pending, /Cache scope changed/);
    assert.equal(peekCached("private-race"), "new account");
  });
  it("logout preserves public quotes while clearing personal balances", async () => {
    await cachedRead("market.test", 60_000, async () => 9);
    await cachedRead("wallet.test", 60_000, async () => 7);
    clearApiCache();
    assert.equal(peekCached("market.test"), 9);
    assert.equal(peekCached("wallet.test"), null);
  });
}

it("personal cache keys include the verified identity", async () => {
  setCacheIdentity("alice@pid");
  await cachedRead("balance", 60_000, async () => "alice");
  assert.ok(cacheStorageKey("balance").includes("alice@pid"));
  setCacheIdentity("bob@pid");
  assert.equal(peekCached("balance"), null);
  setCacheIdentity("anonymous");
});

it("scope cancellation is distinguishable from a request failure", async () => {
  let finish;
  const old = cachedRead("cancel-kind", 1000, () => new Promise((r) => { finish = r; }));
  clearApiCache();
  finish("old");
  await assert.rejects(old, (error) => isCacheScopeChange(error));
  assert.equal(isCacheScopeChange(new Error("offline")), false);
  assert.equal(isCacheScopeChange(null), false);
});

describe("device tier (offline reads)", () => {
  it("serves a row that outlived the tab it was written in", async () => {
    await seed("t-device", { balanceIdr: "9" }, { tier: "device", tab: null });
    assert.deepEqual(await cachedRead("t-device", { ttlMs: 60_000, tier: "device" }, async () => "net"), { balanceIdr: "9" });
    invalidate("t-device");
  });

  it("never serves a session row from another tab", async () => {
    await seed("t-gone-tab", "old", { tier: "session", tab: "closed" });
    assert.equal(await cachedRead("t-gone-tab", { ttlMs: 60_000, tier: "device" }, async () => "net"), "net");
    invalidate("t-gone-tab");
  });

  it("shows the saved number when the read fails offline", async () => {
    await seed("t-offline", "last", { tier: "device", tab: null, at: Date.now() - 60_000 });
    const value = await cachedRead(
      "t-offline",
      { ttlMs: 1, tier: "device", staleOnError: true },
      () => Promise.reject(new TypeError("Failed to fetch")),
    );
    assert.equal(value, "last");
    // Without staleOnError the failure still surfaces (no silent stale data).
    await assert.rejects(cachedRead("t-offline", { ttlMs: 1, tier: "device" }, () => Promise.reject(new TypeError("Failed to fetch"))));
    invalidate("t-offline");
  });

  it("drops device rows and the remembered PID on logout", async () => {
    setCacheIdentity("device@pid");
    await seed("t-device-logout", "bal", { tier: "device", tab: null });
    const key = cacheStorageKey("t-device-logout");
    assert.equal(cachedIdentity(), "device@pid");
    forgetApiCache();
    assert.equal(peekCached("t-device-logout"), null);
    assert.equal(await pidDb().cache.get(key), undefined);
    assert.equal(cachedIdentity(), null);
  });

  it("an invalidation drops the rows but keeps the account", async () => {
    // A clear from another tab must not re-scope this one: writes would land
    // under `user:anonymous:*` and the offline boot would lose the identity.
    setCacheIdentity("keep@pid");
    await seed("t-invalidate-keep", "bal", { tier: "device", tab: null });
    clearApiCache();
    assert.equal(peekCached("t-invalidate-keep"), null);
    assert.equal(cachedIdentity(), "keep@pid");
    await cachedRead("t-invalidate-keep", { ttlMs: 50, tier: "device" }, async () => "fresh");
    assert.equal(await pidDb().cache.get(cacheStorageKey("t-invalidate-keep")).then((r) => r.tier), "device");
    assert.equal(peekCached("t-invalidate-keep"), "fresh");
    forgetApiCache();
  });
});

describe("writeCached", () => {
  it("persists a caller-built snapshot for the next visit", async () => {
    setCacheIdentity("snap@pid");
    writeCached("insight.snapshot", { total: 42, complete: true });
    assert.deepEqual(peekCached("insight.snapshot"), { total: 42, complete: true });
    const row = await pidDb().cache.get(cacheStorageKey("insight.snapshot"));
    assert.equal(row.tier, "device");
    assert.deepEqual(row.value, { total: 42, complete: true });
    forgetApiCache();
  });
});
