// URL mirror: every screen has one address, and the address resolves back.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coinHistoryPath, coinPath, coinRouteOf, coinSlugOf, isTopLevelScreen, pathOf, screenOf } from "../src/shared/app/routes.ts";

const SCREENS = [
  "home",
  "explore",
  "stocks",
  "etfs",
  "tokens",
  "insight",
  "asset-classification",
  "money",
  "send",
  "receive",
  "swap",
  "topup",
  "fiat-transfer",
  "passkey",
  "chains",
  "settings",
  "profile",
  "edit-profile",
  "sessions",
  "connected",
  "app-connections",
];

describe("screen ↔ URL", () => {
  it("round-trips every linkable screen", () => {
    for (const screen of SCREENS) {
      assert.equal(screenOf(pathOf(screen)), screen, `${screen} → ${pathOf(screen)}`);
    }
  });

  it("gives login and home the root address", () => {
    assert.equal(pathOf("login"), "/");
    assert.equal(pathOf("home"), "/");
    assert.equal(screenOf("/"), "home");
  });

  it("sends detail screens to their list on a cold load", () => {
    // The URL cannot carry the item, so the address is the list.
    assert.equal(pathOf("fiat-detail"), pathOf("money"));
    assert.equal(pathOf("fiat-ledger-detail"), pathOf("money"));
    assert.equal(screenOf(pathOf("settings")), "settings");
  });

  it("carries the coin slug in a shareable /token/<slug> link", () => {
    assert.equal(coinPath("ethereum"), "/token/ethereum");
    assert.equal(coinSlugOf(coinPath("ethereum")), "ethereum");
    assert.equal(coinSlugOf("/token/SOL/"), "sol", "case and trailing slash normalise");
    assert.equal(coinSlugOf("/token/a%20b"), "a b", "escaped slugs decode");
    assert.equal(coinSlugOf("/token/%E0%A4%A"), null, "malformed escape resolves to nothing");
    assert.equal(coinSlugOf("/token/"), null);
    assert.equal(coinSlugOf("/"), null);
    assert.equal(coinSlugOf("/money"), null);
  });

  it("carries the coin history screen in /token/<slug>/history", () => {
    assert.equal(coinHistoryPath("ethereum"), "/token/ethereum/history");
    assert.deepEqual(coinRouteOf("/token/ethereum"), { slug: "ethereum", screen: "coin-detail" });
    assert.deepEqual(coinRouteOf("/token/SOL/history/"), { slug: "sol", screen: "coin-history" });
    assert.equal(coinRouteOf("/token/ethereum/other"), null);
    assert.equal(coinRouteOf("/token//history"), null);
  });

  it("marks tab roots, consent and setup as top-level screens", () => {
    for (const screen of ["home", "money", "explore", "insight", "profile", "consent", "provisioning"]) {
      assert.equal(isTopLevelScreen(screen), true, screen);
    }
    for (const screen of ["send", "stocks", "etfs", "settings", "tokens", "asset-classification", "coin-detail", "coin-history"]) {
      assert.equal(isTopLevelScreen(screen), false, screen);
    }
  });

  it("ignores trailing slashes and unknown paths", () => {
    assert.equal(screenOf("/settings/"), "settings");
    assert.equal(screenOf("/activity"), null, "the global Activity screen is gone");
    assert.equal(screenOf("/nope"), null);
    assert.equal(screenOf(""), "home");
  });
});
