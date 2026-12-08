// Insight model: bucket classification, profile thresholds, projection math.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bucketOf, futureValue, HORIZON_MONTHS, HORIZONS, profileOfLevel, projectionPoints, projectValue, REAL_SHARE } from "../src/feat/chain/utils/insight.ts";

describe("bucketOf", () => {
  it("classifies stablecoins, gold, ETFs and tokenized stocks", () => {
    assert.equal(bucketOf({ symbol: "USDC", name: "USD Coin" }), "Stablecoins");
    assert.equal(bucketOf({ symbol: "XAUT", name: "Tether Gold" }), "Gold");
    assert.equal(bucketOf({ symbol: "SPYx", name: "S&P 500" }), "ETFs");
    assert.equal(bucketOf({ symbol: "AAPLx", name: "Apple" }), "Stocks");
  });

  it("falls back to Crypto for anything unrecognised", () => {
    assert.equal(bucketOf({ symbol: "BONK", name: "Bonk" }), "Crypto");
    assert.equal(bucketOf({}), "Crypto");
  });
});

describe("profileOfLevel", () => {
  it("maps the 1–10 level to the three profile bands", () => {
    assert.equal(profileOfLevel(1), "conservative");
    assert.equal(profileOfLevel(3), "conservative");
    assert.equal(profileOfLevel(4), "balanced");
    assert.equal(profileOfLevel(7), "balanced");
    assert.equal(profileOfLevel(8), "aggressive");
    assert.equal(profileOfLevel(10), "aggressive");
    assert.equal(profileOfLevel(3.5), "balanced");
    assert.equal(profileOfLevel(7.5), "aggressive");
  });
});

describe("projectValue", () => {
  it("compounds the current total monthly", () => {
    const { future, contributed } = projectValue({ total: 1000, monthly: 0, years: 10, annualReturn: 0.07 });
    assert.equal(contributed, 0);
    assert.ok(Math.abs(future - 1000 * (1 + 0.07 / 12) ** 120) < 1e-6);
  });

  it("adds contributions and survives a zero return", () => {
    const { future, contributed } = projectValue({ total: 0, monthly: 100, years: 1, annualReturn: 0 });
    assert.equal(contributed, 1200);
    assert.equal(future, 1200);
  });
});

describe("horizons", () => {
  it("pins the real-history share per horizon", () => {
    assert.deepEqual([...HORIZONS], ["1Y", "3Y", "5Y", "10Y"]);
    assert.equal(REAL_SHARE["1Y"], 0.5);
    assert.equal(REAL_SHARE["3Y"], 0.4);
    assert.equal(REAL_SHARE["5Y"], 0.4);
    assert.equal(REAL_SHARE["10Y"], 0.3);
    assert.equal(HORIZON_MONTHS["10Y"], 120);
  });
});

describe("projectionPoints", () => {
  it("runs from the current total to the end of the horizon", () => {
    const points = projectionPoints({ total: 1000, monthly: 50, months: 12, annualReturn: 0.06, samples: 4 });
    assert.equal(points.length, 5);
    assert.equal(points[0].month, 0);
    assert.equal(points[0].value, 1000);
    assert.equal(points[4].month, 12);
    assert.ok(Math.abs(points[4].value - futureValue(1000, 50, 12, 0.06)) < 1e-6);
  });
});
