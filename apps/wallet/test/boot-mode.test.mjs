// A dapp popup's ?env= picks the network for that tab (surviving an OAuth
// round-trip via sessionStorage) without overwriting the wallet's stored
// network mode (pid_network_mode) for other tabs.
// Run: `node --test "test/*.test.mjs"` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readBootNetworkMode } from "../src/shared/app/bootMode.ts";

async function withWindow(search, { stored, tab } = {}, fn) {
  const saved = globalThis.window;
  const local = new Map(stored === undefined ? [] : [["pid_network_mode", stored]]);
  const session = new Map(tab === undefined ? [] : [["pid_popup_network_mode", tab]]);
  const storage = (m) => ({
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  });
  globalThis.window = {
    location: { search },
    localStorage: storage(local),
    sessionStorage: storage(session),
  };
  try {
    return await fn(local, session);
  } finally {
    globalThis.window = saved;
  }
}

describe("readBootNetworkMode", () => {
  it("uses ?env= and remembers it in sessionStorage, not localStorage", async () => {
    await withWindow("?env=testnet", { stored: "mainnet" }, (local, session) => {
      assert.equal(readBootNetworkMode(), "testnet");
      assert.equal(local.get("pid_network_mode"), "mainnet");
      assert.equal(session.get("pid_popup_network_mode"), "testnet");
    });
  });

  it("keeps the popup's network after an OAuth return to the bare origin", async () => {
    await withWindow("?env=mainnet", { stored: "testnet" }, async (local, session) => {
      readBootNetworkMode();
      globalThis.window.location.search = "";
      assert.equal(readBootNetworkMode(), "mainnet", "same tab stays on the dapp network");
      assert.equal(local.get("pid_network_mode"), "testnet", "wallet's stored mode untouched");
      assert.equal(session.get("pid_popup_network_mode"), "mainnet");
    });
  });

  it("falls back to the stored mode without a param or tab override", async () => {
    await withWindow("", { stored: "testnet" }, () => {
      assert.equal(readBootNetworkMode(), "testnet");
    });
    await withWindow("", { stored: "mainnet" }, () => {
      assert.equal(readBootNetworkMode(), "mainnet");
    });
  });
});
