// Asset source store for the Home provider picker.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getAssetSource,
  sameAssetSource,
  setAssetSource,
  subscribeAssetSource,
} from "../src/shared/data/assetSource.ts";

describe("asset source", () => {
  it("defaults to all and notifies subscribers on change only", () => {
    let hits = 0;
    const off = subscribeAssetSource(() => hits++);
    assert.deepEqual(getAssetSource(), { kind: "all" });

    setAssetSource({ kind: "all" });
    assert.equal(hits, 0, "same source is a no-op");

    setAssetSource({ kind: "wallet", address: "abc" });
    assert.equal(hits, 1);
    assert.deepEqual(getAssetSource(), { kind: "wallet", address: "abc" });

    setAssetSource({ kind: "wallet", address: "abc" });
    assert.equal(hits, 1, "same wallet is a no-op");

    off();
    setAssetSource({ kind: "all" });
    assert.equal(hits, 1, "unsubscribed listener stays silent");
  });

  it("treats only the same kind (and address) as the same source", () => {
    assert.ok(sameAssetSource({ kind: "all" }, { kind: "all" }));
    assert.ok(sameAssetSource({ kind: "account" }, { kind: "account" }));
    assert.ok(sameAssetSource({ kind: "wallet", address: "a" }, { kind: "wallet", address: "a" }));
    assert.ok(!sameAssetSource({ kind: "account" }, { kind: "all" }));
    assert.ok(!sameAssetSource({ kind: "wallet", address: "a" }, { kind: "wallet", address: "b" }));
    assert.ok(!sameAssetSource({ kind: "wallet", address: "a" }, { kind: "account" }));
  });
});
