// Amount input formatting: grouping while typing, plain number back out.
// Run: `node --test "test/*.test.mjs"` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatAmountInput, parseAmountInput } from "../src/shared/data/numberInput.ts";

describe("formatAmountInput", () => {
  it("groups thousands and keeps two decimals", () => {
    assert.equal(formatAmountInput("1234567"), "1,234,567");
    assert.equal(formatAmountInput("1234567.8"), "1,234,567.8");
    assert.equal(formatAmountInput("1234567.891"), "1,234,567.89");
    assert.equal(formatAmountInput("1,234.5"), "1,234.5");
  });

  it("drops junk, extra dots, leading zeros and stray commas", () => {
    assert.equal(formatAmountInput("12a3"), "123");
    assert.equal(formatAmountInput("1.2.3"), "1.23");
    assert.equal(formatAmountInput("007"), "7");
    assert.equal(formatAmountInput(".5"), "0.5");
    assert.equal(formatAmountInput(""), "");
  });

  it("keeps whole units only when decimals is 0", () => {
    assert.equal(formatAmountInput("1000", 0), "1,000");
    assert.equal(formatAmountInput("1000.9", 0), "1,000");
  });
});

describe("parseAmountInput", () => {
  it("reads a grouped field back as a number", () => {
    assert.equal(parseAmountInput("1,234,567.89"), 1234567.89);
    assert.equal(parseAmountInput(""), 0);
    assert.equal(parseAmountInput("abc"), 0);
  });
});
