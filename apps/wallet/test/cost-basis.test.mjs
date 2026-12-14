// Average entry price from priced buy lots. Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { averageEntry } from "../src/feat/chain/utils/costBasis.ts";

const DAY = 86_400_000;
const series = [
  [1 * DAY, 10],
  [2 * DAY, 20],
  [3 * DAY, 40],
];

describe("averageEntry", () => {
  it("weights each lot by its units at the price nearest its time", () => {
    const entry = averageEntry(
      [
        { at: 1 * DAY, units: 1 },
        { at: 3 * DAY, units: 3 },
      ],
      series,
    );
    assert.equal(entry, (10 * 1 + 40 * 3) / 4);
  });

  it("prices a lot older or newer than the series at the nearest edge", () => {
    const entry = averageEntry(
      [
        { at: 0, units: 2 },
        { at: 2 * DAY, units: 0 },
        { at: 2 * DAY, units: 1 },
        { at: 9 * DAY, units: 1 },
      ],
      series,
    );
    assert.equal(entry, (10 * 2 + 20 * 1 + 40 * 1) / 4);
  });

  it("returns null when there is no series or no lot to price", () => {
    assert.equal(averageEntry([{ at: 0, units: 1 }], []), null);
    assert.equal(averageEntry([], series), null);
  });
});
