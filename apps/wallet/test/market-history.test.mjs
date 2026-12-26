// Total Balance graph series: coin history legs aligned into one portfolio line.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildHistorySeries, mergePortfolioHistory, seriesChange, stepSeries } from "../src/shared/data/market.ts";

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

  it("only uses the timeline covered by all priced assets", () => {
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
    assert.equal(values.length, 2, "never extrapolates before an asset has history");
    assert.deepEqual(values.map((p) => p.value), [2020, 4030]);
  });

  it("returns nothing when no leg has a history", () => {
    assert.deepEqual(buildHistorySeries([{ id: null, units: 0, valueUsd: 42 }], new Map()), []);
    assert.deepEqual(buildHistorySeries([], new Map()), []);
  });
});

describe("seriesChange", () => {
  it("reports the move from first to last point", () => {
    assert.deepEqual(seriesChange([{ t: 0, value: 100 }, { t: 1, value: 110 }]), { change: 10, pct: 10 });
    assert.deepEqual(seriesChange([{ t: 0, value: 200 }, { t: 1, value: 150 }]), { change: -50, pct: -25 });
  });

  it("is null without two points or a positive base", () => {
    assert.equal(seriesChange([]), null);
    assert.equal(seriesChange([{ t: 0, value: 100 }]), null);
    assert.equal(seriesChange([{ t: 0, value: 0 }, { t: 1, value: 10 }]), null);
  });
});

describe("mergePortfolioHistory", () => {
  it("puts the estimate before the observed snapshots on one uniform grid", () => {
    const estimate = [{ t: 0, value: 10 }, { t: H, value: 20 }, { t: 2 * H, value: 30 }];
    const observed = [{ t: 2 * H + 60_000, value: 300 }, { t: 3 * H, value: 400 }];
    assert.deepEqual(mergePortfolioHistory(estimate, observed, H), [
      { t: 0, value: 10 },
      { t: H, value: 20 },
      { t: 2 * H, value: 300 },
      { t: 3 * H, value: 400 },
    ]);
  });

  it("keeps one point per tick bucket, last value wins", () => {
    const dense = [{ t: 0, value: 1 }, { t: H / 2, value: 2 }, { t: H, value: 3 }];
    assert.deepEqual(stepSeries(dense, H), [{ t: 0, value: 2 }, { t: H, value: 3 }]);
  });

  it("never lets the estimate overwrite an observed bucket", () => {
    assert.deepEqual(mergePortfolioHistory([{ t: -H, value: 9 }, { t: 0, value: 99 }], [{ t: 0, value: 1 }], H), [
      { t: -H, value: 9 },
      { t: 0, value: 1 },
    ]);
  });

  it("returns the estimate alone when nothing was observed", () => {
    const estimate = [{ t: 0, value: 5 }];
    assert.deepEqual(mergePortfolioHistory(estimate, [], H), estimate);
  });
});
