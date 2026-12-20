// Network switch: persists the mode, drops the stale ?env= override, and
// reloads at the current URL (page route stays, data moves network).
import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("setNetworkMode", () => {
  it("persists, keeps the current URL page, and reloads", async () => {
    const local = new Map([["pid_network_mode", "testnet"]]);
    const session = new Map([["pid_popup_network_mode", "testnet"]]);
    const storage = (m) => ({
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      clear: () => m.clear(),
    });
    const location = {
      href: "http://localhost:3302/settings?env=testnet&tab=1",
      search: "?env=testnet&tab=1",
      pathname: "/settings",
      hostname: "localhost",
      reloads: 0,
      reload() { location.reloads++; },
    };
    globalThis.window = {
      location,
      localStorage: storage(local),
      sessionStorage: storage(session),
      history: {
        state: null,
        replaceState(_s, _t, url) {
          const u = new URL(url);
          location.href = u.toString();
          location.search = u.search;
          location.pathname = u.pathname;
        },
      },
    };
    try {
      const mode = await import("../src/shared/data/networkMode.ts");
      mode.setNetworkMode("mainnet");

      assert.equal(mode.getNetworkMode(), "mainnet");
      assert.equal(local.get("pid_network_mode"), "mainnet");
      assert.equal(session.has("pid_popup_network_mode"), false);
      assert.equal(location.pathname, "/settings", "page stays put");
      assert.equal(location.search, "?tab=1", "stale ?env= stripped, other params kept");
      assert.equal(location.reloads, 1, "full reload so data/caches rebuild");
    } finally {
      delete globalThis.window;
    }
  });
});
