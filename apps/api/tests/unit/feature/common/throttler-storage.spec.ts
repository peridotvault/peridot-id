import { BoundedThrottlerStorage } from "../../../../src/shared/throttler-storage";

describe("BoundedThrottlerStorage (M6)", () => {
  it("counts hits, blocks after the limit, and resets after the block", async () => {
    let now = 1_000_000;
    const storage = new BoundedThrottlerStorage({ now: () => now });
    expect((await storage.increment("k", 1_000, 2, 500, "default")).isBlocked).toBe(false);
    expect((await storage.increment("k", 1_000, 2, 500, "default")).isBlocked).toBe(false);
    const blocked = await storage.increment("k", 1_000, 2, 500, "default");
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.totalHits).toBe(3);
    expect(blocked.timeToBlockExpire).toBeGreaterThan(0);
    // Blocked requests do not add hits.
    const stillBlocked = await storage.increment("k", 1_000, 2, 500, "default");
    expect(stillBlocked.isBlocked).toBe(true);
    expect(stillBlocked.totalHits).toBe(3);
    now += 501;
    const after = await storage.increment("k", 1_000, 2, 500, "default");
    expect(after.isBlocked).toBe(false);
    expect(after.totalHits).toBe(1);
  });

  it("prunes expired hits after the ttl", async () => {
    let now = 5_000_000;
    const storage = new BoundedThrottlerStorage({ now: () => now });
    await storage.increment("k", 1_000, 1, 1_000, "default");
    expect((await storage.increment("k", 1_000, 1, 1_000, "default")).isBlocked).toBe(true);
    now += 1_001;
    const fresh = await storage.increment("k", 1_000, 1, 1_000, "default");
    expect(fresh.isBlocked).toBe(false);
    expect(fresh.totalHits).toBe(1);
  });

  it("enforces the max-entry cap by evicting least-recently-used keys", async () => {
    const storage = new BoundedThrottlerStorage({ maxEntries: 3, sweepEvery: 100_000 });
    await storage.increment("a", 60_000, 10, 60_000, "default");
    await storage.increment("b", 60_000, 10, 60_000, "default");
    await storage.increment("c", 60_000, 10, 60_000, "default");
    await storage.increment("a", 60_000, 10, 60_000, "default"); // refresh a as MRU
    await storage.increment("d", 60_000, 10, 60_000, "default");
    expect(storage.size).toBe(3);
    const entries = (storage as unknown as { entries: Map<string, unknown> }).entries;
    expect(entries.has("b")).toBe(false);
    expect(entries.has("a")).toBe(true);
    expect(entries.has("d")).toBe(true);
  });

  it("sweeps expired keys (no unbounded growth, no timers)", async () => {
    let now = 10_000_000;
    const storage = new BoundedThrottlerStorage({ now: () => now, sweepEvery: 1 });
    await storage.increment("old", 1_000, 10, 1_000, "default");
    now += 1_001;
    await storage.increment("new", 1_000, 10, 1_000, "default");
    const entries = (storage as unknown as { entries: Map<string, unknown> }).entries;
    expect(entries.has("old")).toBe(false);
    expect(entries.has("new")).toBe(true);
    expect(storage.size).toBe(1);
  });
});
