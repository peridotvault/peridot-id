// Insight model: bucket classification, profile thresholds, projection math.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bucketOf,
  classMetricsFromSeries,
  futureValue,
  historicalEs95,
  HORIZON_MONTHS,
  HORIZONS,
  marketRiskFromSeries,
  marketRiskScore,
  profileOfLevel,
  profileScoreFromAssets,
  roundHalfStep,
  projectionPoints,
  projectValue,
  PROFILES,
  driftTolerancePts,
  REAL_SHARE,
  riskLevelOfScore,
} from "../src/feat/chain/utils/insight.ts";

describe("bucketOf", () => {
  it("classifies stablecoins, gold, ETFs and tokenized stocks", () => {
    assert.equal(bucketOf({ symbol: "USDC", name: "USD Coin" }), "Stablecoins");
    assert.equal(bucketOf({ symbol: "XAUT", name: "Tether Gold" }), "Gold");
    assert.equal(bucketOf({ symbol: "SPYx", name: "S&P 500" }), "Equity ETFs");
    assert.equal(bucketOf({ symbol: "CMC20", name: "CoinMarketCap 20 Index" }), "Crypto ETFs");
    assert.equal(bucketOf({ symbol: "AAPLx", name: "Apple" }), "Stocks");
  });

  it("falls back to Crypto for anything unrecognised", () => {
    assert.equal(bucketOf({ symbol: "BONK", name: "Bonk" }), "Crypto");
    assert.equal(bucketOf({}), "Crypto");
  });
});

describe("classMetricsFromSeries", () => {
  it("returns annualized trailing return and ES95 risk from one series", () => {
    const day = 86_400_000;
    const start = Date.UTC(2025, 0, 1);
    const up = Array.from({ length: 366 }, (_, i) => ({ t: start + i * day, value: 100 * 1.1 ** (i / 365) }));
    const metrics = classMetricsFromSeries(up);
    assert.ok(Math.abs(metrics.annualReturn - 0.1) < 1e-6);
    assert.equal(metrics.risk.level, "Very Low");
    const short = up.slice(0, 20);
    assert.equal(classMetricsFromSeries(short).annualReturn, null);
  });
});

describe("adaptive drift tolerance", () => {
  it("scales with the target weight instead of a fixed 10pt band", () => {
    assert.equal(driftTolerancePts(0), 0);
    assert.equal(driftTolerancePts(5), 1.25);
    assert.equal(driftTolerancePts(10), 2.5);
    assert.equal(driftTolerancePts(25), 6.25);
    assert.equal(driftTolerancePts(60), 10);
    assert.ok(driftTolerancePts(5) < 5, "5% target flags a 0% holding");
  });
});

describe("profile targets", () => {
  it("uses different asset-class targets across profiles", () => {
    for (const p of Object.values(PROFILES)) {
      assert.equal(Object.values(p.target).reduce((a, b) => a + b, 0), 100);
    }
    assert.equal(PROFILES.conservative.target.Crypto, 0);
    assert.equal(PROFILES.conservative.target["Crypto ETFs"], 0);
    assert.ok(PROFILES.aggressive.target["Crypto ETFs"] > PROFILES.balanced.target["Crypto ETFs"]);
    assert.ok(PROFILES.conservative.target.Stablecoins > PROFILES.aggressive.target.Stablecoins);
  });
});

describe("risk profile from selected assets", () => {
  it("weights each selected asset by its balance", () => {
    const score = profileScoreFromAssets([
      { risk: 8, weight: 0.25 },
      { risk: 4, weight: 0.75 },
    ]);
    assert.equal(score, 5);
    assert.equal(roundHalfStep(5.74), 5.5);
    assert.equal(roundHalfStep(5.76), 6);
    assert.equal(roundHalfStep(0), 1);
    assert.equal(roundHalfStep(12), 10);
  });

  it("ignores unrated assets and falls back to equal weights without balances", () => {
    assert.equal(profileScoreFromAssets([{ risk: null, weight: 100 }, { risk: 6, weight: 0 }]), 6);
    assert.equal(profileScoreFromAssets([{ risk: 4, weight: 0 }, { risk: 8, weight: 0 }]), 6);
    assert.equal(profileScoreFromAssets([]), null);
    assert.equal(profileScoreFromAssets([{ risk: null, weight: 10 }]), null);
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

describe("cross-asset risk score (research v0.1)", () => {
  it("computes ES95 with fractional tail weighting", () => {
    const losses = [1, 2, 3, 4, 5, 6, ...Array(97).fill(0)];
    const es = historicalEs95(losses);
    assert.ok(Math.abs(es - 20.15 / 5.15) < 1e-12);
    assert.equal(historicalEs95([]), null);
    assert.equal(historicalEs95([-0.02, -0.01]), -0.01);
  });

  it("maps ES95 boundaries and five levels exactly", () => {
    assert.equal(marketRiskScore(-0.1), 1);
    assert.equal(marketRiskScore(0), 1);
    assert.equal(marketRiskScore(0.00249), 1);
    assert.equal(marketRiskScore(0.0025), 2);
    assert.equal(marketRiskScore(0.04), 6);
    assert.equal(marketRiskScore(0.12), 8);
    assert.equal(marketRiskScore(0.35), 10);
    const levels = ["Very Low", "Very Low", "Low", "Low", "Moderate", "Moderate", "High", "High", "Very High", "Very High"];
    assert.deepEqual(levels, Array.from({ length: 10 }, (_, i) => riskLevelOfScore(i + 1)));
  });

  it("scores the portfolio series and returns Unrated on short history", () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 0, 1);
    const flat = Array.from({ length: 40 }, (_, i) => ({ t: start + i * day, value: 100 }));
    assert.equal(marketRiskFromSeries(flat).level, "Very Low");
    const drop = Array.from({ length: 60 }, (_, i) => ({ t: start + i * day, value: i < 30 ? 100 : 80 }));
    const risk = marketRiskFromSeries(drop);
    assert.equal(risk.score, 9);
    assert.equal(risk.level, "Very High");
    assert.equal(risk.observations, 53);
    assert.equal(marketRiskFromSeries(drop.slice(0, 15)), null);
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
