// Rebalance → swap drawer: the pay side must follow the move's left token.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bestProviderForMint } from "../src/feat/chain/utils/sendProviders.ts";

const choice = (key, pay) => ({ provider: { key }, pay });

describe("bestProviderForMint", () => {
  it("picks the provider holding the sell token, not the default tab", () => {
    const choices = [
      choice("solana:phantom", [{ mint: "SOL", raw: "57000000000" }]),
      choice("peridot", [{ mint: "SPL", raw: "1000000" }, { mint: "SOL", raw: "0" }]),
    ];
    assert.equal(bestProviderForMint(choices, "SPL"), "peridot");
  });

  it("prefers the largest balance when several providers hold the token", () => {
    const choices = [
      choice("peridot", [{ mint: "SOL", raw: "100" }]),
      choice("solana:phantom", [{ mint: "SOL", raw: "900" }]),
    ];
    assert.equal(bestProviderForMint(choices, "SOL"), "solana:phantom");
  });

  it("returns null when no provider holds the token", () => {
    assert.equal(bestProviderForMint([choice("peridot", [{ mint: "SOL", raw: "5" }])], "SPL"), null);
    assert.equal(bestProviderForMint([choice("peridot", [{ mint: "SOL", raw: "0" }])], "SOL"), null);
  });
});
