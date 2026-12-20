// H5: the display-currency store is subscribable so mounted tabs (Explore)
// follow a Settings change instead of freezing the boot snapshot.
import "fake-indexeddb/auto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getCurrency, setCurrency, subscribeCurrency } from "../src/shared/data/currency.ts";

describe("currency store subscription", () => {
  it("notifies subscribers on change and stops after unsubscribe", () => {
    setCurrency("IDR");
    const seen = [];
    const off = subscribeCurrency(() => seen.push(getCurrency()));
    setCurrency("USD");
    setCurrency("IDR");
    off();
    setCurrency("USD");
    assert.deepEqual(seen, ["USD", "IDR"]);
    assert.equal(getCurrency(), "USD");
    setCurrency("IDR");
  });
});
