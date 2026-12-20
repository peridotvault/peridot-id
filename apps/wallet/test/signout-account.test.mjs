// H4: per-account sign-out flow (failure surfaced, list reloaded only on success).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { signOutAccountFlow } from "../src/feat/identity/utils/signOutAccount.ts";

describe("signOutAccountFlow", () => {
  it("throws when the server refuses and does not reload or log out", async () => {
    const calls = [];
    await assert.rejects(
      signOutAccountFlow("other@pid", {
        activePid: "main@pid",
        signOut: async () => false,
        reloadAccounts: async () => { calls.push("reload"); },
        onActiveSignOut: () => calls.push("logout"),
      }),
      /Couldn't sign out/,
    );
    assert.deepEqual(calls, []);
  });

  it("reloads the list after removing another account", async () => {
    const calls = [];
    await signOutAccountFlow("other@pid", {
      activePid: "main@pid",
      signOut: async (pid) => { calls.push(`signout:${pid}`); return true; },
      reloadAccounts: async () => { calls.push("reload"); },
      onActiveSignOut: () => calls.push("logout"),
    });
    assert.deepEqual(calls, ["signout:other@pid", "reload"]);
  });

  it("logs out when the active account is removed", async () => {
    const calls = [];
    await signOutAccountFlow("main@pid", {
      activePid: "main@pid",
      signOut: async () => true,
      reloadAccounts: async () => { calls.push("reload"); },
      onActiveSignOut: () => calls.push("logout"),
    });
    assert.deepEqual(calls, ["logout"]);
  });
});
