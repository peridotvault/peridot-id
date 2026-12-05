// URL mirror: every screen has one address, and the address resolves back.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coinPath, coinSlugOf, pathOf, screenOf } from "../src/shared/app/routes.ts";

const SCREENS = [
  "home",
  "money",
  "agents",
  "send",
  "receive",
  "swap",
  "topup",
  "activity",
  "fiat-transfer",
  "passkey",
  "chains",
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
    assert.equal(pathOf("activity-detail"), pathOf("activity"));
    assert.equal(pathOf("fiat-detail"), pathOf("money"));
    assert.equal(pathOf("fiat-ledger-detail"), pathOf("money"));
    assert.equal(screenOf(pathOf("settings")), "profile");
    assert.equal(screenOf(pathOf("activity-detail")), "activity");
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

  it("ignores trailing slashes and unknown paths", () => {
    assert.equal(screenOf("/settings/"), "profile");
    assert.equal(screenOf("/nope"), null);
    assert.equal(screenOf(""), "home");
  });
});
