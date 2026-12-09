// One refresh per browser: same-tab callers coalesce, tabs share a Web Lock.
// Run: `node --test "test/*.test.mjs"` from apps/wallet.
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { refreshSession } from "../src/shared/app/sessionRefresh.ts";

const realNavigator = globalThis.navigator;

function withLocks(locks) {
  Object.defineProperty(globalThis, "navigator", { value: locks ? { locks } : {}, configurable: true });
}

afterEach(() => {
  Object.defineProperty(globalThis, "navigator", { value: realNavigator, configurable: true });
});

describe("refreshSession", () => {
  it("coalesces concurrent callers into one refresh", async () => {
    withLocks(null);
    let calls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const refresh = async () => {
      calls += 1;
      await gate;
      return true;
    };

    const first = refreshSession(refresh);
    const second = refreshSession(refresh);
    release();

    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    assert.equal(calls, 1);
  });

  it("refreshes again once the previous attempt settled", async () => {
    withLocks(null);
    let calls = 0;
    const refresh = async () => {
      calls += 1;
      return "step-up";
    };

    assert.equal(await refreshSession(refresh), "step-up");
    assert.equal(await refreshSession(refresh), "step-up");
    assert.equal(calls, 2);
  });

  it("serializes through the browser-wide lock when Web Locks exist", async () => {
    const names = [];
    withLocks({
      request: async (name, callback) => {
        names.push(name);
        return callback(null);
      },
    });

    assert.equal(await refreshSession(async () => true), true);
    assert.deepEqual(names, ["pid:session-refresh"]);
  });

  it("reports a thrown refresh as a plain failure", async () => {
    withLocks(null);
    assert.equal(await refreshSession(async () => { throw new Error("network"); }), false);
  });
});
