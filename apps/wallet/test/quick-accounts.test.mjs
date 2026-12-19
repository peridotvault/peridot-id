// Login card exposes up to 3 saved accounts, last-used first.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pickQuickAccounts } from "../src/shared/data/quickAccounts.ts";

const acc = (pid) => ({ pid, displayName: pid, avatarUrl: null, isActive: false, method: "google" });

describe("pickQuickAccounts", () => {
  it("puts the last-used account first and caps at three", () => {
    const list = [acc("a@pid"), acc("b@pid"), acc("c@pid"), acc("d@pid")];
    assert.deepEqual(
      pickQuickAccounts(list, "c@pid").map((a) => a.pid),
      ["c@pid", "a@pid", "b@pid"],
    );
  });

  it("keeps the top three with no last-used match", () => {
    const list = [acc("a@pid"), acc("b@pid"), acc("c@pid"), acc("d@pid")];
    assert.deepEqual(
      pickQuickAccounts(list, "gone@pid").map((a) => a.pid),
      ["a@pid", "b@pid", "c@pid"],
    );
    assert.deepEqual(
      pickQuickAccounts(list, null).map((a) => a.pid),
      ["a@pid", "b@pid", "c@pid"],
    );
  });

  it("returns what exists when there are fewer than three", () => {
    const list = [acc("a@pid"), acc("b@pid")];
    assert.deepEqual(pickQuickAccounts(list, "b@pid").map((a) => a.pid), ["b@pid", "a@pid"]);
    assert.deepEqual(pickQuickAccounts([], "a@pid"), []);
  });
});
