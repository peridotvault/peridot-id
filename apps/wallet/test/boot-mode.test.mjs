// A dapp popup's ?env= picks the network for that page load only; it must not
// overwrite the wallet's stored network mode (pid_network_mode).
// Run: `node --test "test/*.test.mjs"` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readBootNetworkMode } from "../src/shared/app/bootMode.ts";

async function withWindow(search, stored, fn) {
  const saved = globalThis.window;
  const store = new Map(stored === undefined ? [] : [["pid_network_mode", stored]]);
  globalThis.window = {
    location: { search },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
  };
  try {
    return await fn(store);
  } finally {
    globalThis.window = saved;
  }
}

describe("readBootNetworkMode", () => {
  it("uses ?env= for this load without persisting over the stored mode", async () => {
    await withWindow("?env=testnet", "mainnet", (store) => {
      assert.equal(readBootNetworkMode(), "testnet");
      assert.equal(store.get("pid_network_mode"), "mainnet");
    });
    await withWindow("?env=mainnet", "testnet", (store) => {
      assert.equal(readBootNetworkMode(), "mainnet");
      assert.equal(store.get("pid_network_mode"), "testnet");
    });
  });

  it("falls back to the stored mode without a param", async () => {
    await withWindow("", "testnet", () => {
      assert.equal(readBootNetworkMode(), "testnet");
    });
    await withWindow("", "mainnet", () => {
      assert.equal(readBootNetworkMode(), "mainnet");
    });
  });
});
