// Portfolio snapshot state shown by /insight.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { portfolioStatus } from "../src/feat/chain/utils/coins.ts";

const base = { coins: [], total: 0, currency: "IDR", rates: null, complete: false };

describe("portfolioStatus", () => {
  it("loads until the first read settles", () => {
    assert.equal(portfolioStatus(null), "loading");
    assert.equal(portfolioStatus({ ...base, settled: false, loading: true }), "loading");
    assert.equal(portfolioStatus({ ...base, settled: false }), "loading");
  });

  it("shows ready whenever there is value, even mid-refresh", () => {
    assert.equal(portfolioStatus({ ...base, total: 100, complete: true }), "ready");
    assert.equal(portfolioStatus({ ...base, total: 100, loading: true }), "ready");
  });

  it("never calls a failed or partial read an empty portfolio", () => {
    assert.equal(portfolioStatus({ ...base, settled: true, error: "RPC down" }), "error");
    assert.equal(portfolioStatus({ ...base, settled: true, complete: false }), "error");
    assert.equal(
      portfolioStatus({ ...base, settled: true, complete: true, coins: [{ key: "x" }] }),
      "error",
      "holdings exist but priced to zero",
    );
  });

  it("is empty only after a complete zero read", () => {
    assert.equal(portfolioStatus({ ...base, settled: true, complete: true }), "empty");
  });
});
