// Token unit prices must never render as "0 IDR" or 2.1e-7.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatAmount, formatCompact, formatFixed, formatTotalParts } from "../src/shared/data/currency.ts";

describe("formatAmount", () => {
  it("rounds whole amounts in both currencies", () => {
    assert.equal(formatAmount(1234.56, "IDR"), "1.235 IDR");
    assert.equal(formatAmount(1234.56, "USD"), "$1,234.56");
  });

  it("keeps fractional digits below one unit", () => {
    assert.equal(formatAmount(0.5, "USD"), "$0.5");
    assert.equal(formatAmount(0.25, "USD"), "$0.25");
    assert.equal(formatAmount(0.5, "IDR"), "0,5 IDR");
  });

  it("uses the compact zero-subscript form for dust prices", () => {
    assert.equal(formatAmount(0.00000206, "USD"), "$0.0₅206");
    assert.equal(formatAmount(0.000206, "USD"), "$0.0₃206");
    assert.equal(formatAmount(0.0000001, "IDR"), "0,0₆1 IDR");
  });

  it("floors instead of printing a zero amount", () => {
    assert.equal(formatAmount(1e-13, "USD"), "$<0.000000001");
    assert.equal(formatAmount(0, "IDR"), "0 IDR");
  });

  it("handles negatives and non-finite input", () => {
    assert.equal(formatAmount(-2.5, "USD"), "-$2.5");
    assert.equal(formatAmount(-1234, "IDR"), "-1.234 IDR");
    assert.equal(formatAmount(Number.NaN, "USD"), "--");
  });

  it("puts the IDR code in a suffix, the USD symbol in a prefix", () => {
    assert.deepEqual(formatTotalParts(1234.5, "IDR"), { prefix: "", int: "1.234", frac: ",5", suffix: " IDR" });
    assert.deepEqual(formatTotalParts(1234.5, "USD"), { prefix: "$", int: "1,234", frac: ".5", suffix: "" });
  });

  it("drops the separator when the fraction is zero", () => {
    assert.deepEqual(formatTotalParts(1234, "IDR"), { prefix: "", int: "1.234", frac: "", suffix: " IDR" });
    assert.deepEqual(formatTotalParts(0, "USD"), { prefix: "$", int: "0", frac: "", suffix: "" });
  });
});

describe("formatCompact", () => {
  it("abbreviates market-scale money in the locale form", () => {
    assert.equal(formatCompact(27_910_000_000, "IDR"), "27,91\u00a0M IDR");
    assert.equal(formatCompact(27_910_000_000, "USD"), "$27.91B");
  });

  it("returns a dash for non-finite input", () => {
    assert.equal(formatCompact(Number.NaN, "IDR"), "—");
  });
});

describe("formatFixed", () => {
  it("never keeps trailing zero decimals", () => {
    assert.equal(formatFixed(12, 2), "12");
    assert.equal(formatFixed(12.5, 2), "12.5");
    assert.equal(formatFixed(0.05, 4), "0.05");
    assert.equal(formatFixed(0, 4), "0");
  });

  it("returns a dash for non-finite input", () => {
    assert.equal(formatFixed(Number.NaN, 2), "—");
  });
});
