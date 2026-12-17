// Account-cookie recovery: restores the active wallet session from
// pid_refresh__<hash> cookies via accounts/switch when pid_access/pid_refresh
// were wiped, without asking the user to log in again.
// Run: `node --test "test/*.test.mjs"` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { restoreSessionFromAccounts } from "../src/shared/app/sessionRecovery.ts";

function fakePeridot(accounts, switchOk = true) {
  const calls = { invalidated: [], switched: [], cleared: 0 };
  return {
    calls,
    cache: {
      invalidate: (k) => calls.invalidated.push(k),
      clear: () => { calls.cleared += 1; },
    },
    auth: {
      accounts: async () => accounts,
      switchAccount: async (pid) => {
        calls.switched.push(pid);
        return switchOk;
      },
    },
  };
}

describe("restoreSessionFromAccounts", () => {
  it("returns the already-active account without switching", async () => {
    const p = fakePeridot([
      { pid: "a@pid", isActive: false },
      { pid: "b@pid", isActive: true },
    ]);
    assert.equal(await restoreSessionFromAccounts(p, "a@pid"), "b@pid");
    assert.deepEqual(p.calls.switched, []);
  });

  it("switches to the preferred identity when none is active", async () => {
    const p = fakePeridot([
      { pid: "a@pid", isActive: false },
      { pid: "b@pid", isActive: false },
    ]);
    assert.equal(await restoreSessionFromAccounts(p, "b@pid"), "b@pid");
    assert.deepEqual(p.calls.switched, ["b@pid"]);
  });

  it("switches to the only identity when none is active", async () => {
    const p = fakePeridot([{ pid: "a@pid", isActive: false }]);
    assert.equal(await restoreSessionFromAccounts(p, "other@pid"), "a@pid");
    assert.deepEqual(p.calls.switched, ["a@pid"]);
  });

  it("returns null without guessing between several inactive identities", async () => {
    const p = fakePeridot([
      { pid: "a@pid", isActive: false },
      { pid: "b@pid", isActive: false },
    ]);
    assert.equal(await restoreSessionFromAccounts(p, "c@pid"), null);
    assert.deepEqual(p.calls.switched, []);
  });

  it("returns null when the switch is rejected or there are no accounts", async () => {
    const rejected = fakePeridot([{ pid: "a@pid", isActive: false }], false);
    assert.equal(await restoreSessionFromAccounts(rejected, null), null);
    assert.equal(await restoreSessionFromAccounts(fakePeridot([]), "a@pid"), null);
  });
});
