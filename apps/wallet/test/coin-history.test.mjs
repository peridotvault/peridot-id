// History grouping: one section per month, newest first, and a month of the
// current year carries no year. Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { monthGroups } from "../src/shared/data/format.ts";

const line = (id, at) => ({ id, at });
const at = (iso) => new Date(iso).getTime();

describe("monthGroups", () => {
  it("labels the current year without it, past years with it", () => {
    const groups = monthGroups(
      [line("a", at("2026-01-12T10:00:00Z")), line("b", at("2025-12-30T10:00:00Z"))],
      new Date("2026-02-01T00:00:00Z"),
    );
    assert.deepEqual(groups.map((g) => g.label), ["January", "December 2025"]);
    assert.deepEqual(groups.map((g) => g.lines.map((l) => l.id)), [["a"], ["b"]]);
  });

  it("keeps one group per month, in the order the lines arrive", () => {
    const groups = monthGroups(
      [
        line("a", at("2026-03-20T10:00:00Z")),
        line("b", at("2026-03-01T10:00:00Z")),
        line("c", at("2026-02-28T10:00:00Z")),
      ],
      new Date("2026-03-25T00:00:00Z"),
    );
    assert.deepEqual(groups.map((g) => [g.label, g.lines.length]), [["March", 2], ["February", 1]]);
  });

  it("returns nothing for no lines", () => {
    assert.deepEqual(monthGroups([], new Date()), []);
  });
});
