// Total Balance graph series: coin history legs aligned into one portfolio line.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHistorySeries } from "../src/shared/data/market.ts";

const H = 3_600_000;

describe("buildHistorySeries", () => {
  it("prices each leg on the shared timeline", () => {
    const sol = [[0, 100], [H, 110], [2 * H, 120]];
    const values = buildHistorySeries([{ id: "solana", units: 2, valueUsd: 0 }], new Map([["solana", sol]]));
    assert.deepEqual(values.map((p) => p.value), [200, 220, 240]);
    assert.deepEqual(values.map((p) => p.t), [0, H, 2 * H]);
  });

  it("adds legs without history as a flat contribution", () => {
    const sol = [[0, 100], [H, 200]];
    const values = buildHistorySeries(
      [
        { id: "solana", units: 1, valueUsd: 0 },
        { id: null, units: 0, valueUsd: 50 },
      ],
      new Map([["solana", sol]]),
    );
    assert.deepEqual(values.map((p) => p.value), [150, 250]);
  });

  it("uses the densest series as the grid and nearest prices for the rest", () => {
    const sol = [[0, 10], [H, 20], [2 * H, 30]];
    // ETH only has points at H and 2H; t=0 takes the nearest (H).
    const eth = [[H, 1000], [2 * H, 2000]];
    const values = buildHistorySeries(
      [
        { id: "solana", units: 1, valueUsd: 0 },
        { id: "ethereum", units: 2, valueUsd: 0 },
      ],
      new Map([
        ["solana", sol],
        ["ethereum", eth],
      ]),
    );
    assert.equal(values.length, 3, "grid comes from the 3-point series");
    assert.deepEqual(values.map((p) => p.value), [2010, 2020, 4030]);
  });

  it("returns nothing when no leg has a history", () => {
    assert.deepEqual(buildHistorySeries([{ id: null, units: 0, valueUsd: 42 }], new Map()), []);
    assert.deepEqual(buildHistorySeries([], new Map()), []);
  });
});
