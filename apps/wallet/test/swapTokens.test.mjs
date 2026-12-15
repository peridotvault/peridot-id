// Swap picker ordering: held non-spam tokens over $1 sit at the top.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sortSwapOptions } from "../src/feat/chain/utils/swapTokens.ts";

const token = (mint, over = {}) => ({
  mint,
  symbol: mint,
  name: mint,
  decimals: 6,
  raw: "1000000",
  balance: "1",
  ...over,
});

describe("sortSwapOptions", () => {
  it("puts held non-spam tokens above $1 first, biggest value first", () => {
    const rows = sortSwapOptions([
      token("zero", { raw: "0", valueUsd: 0 }),
      token("dust", { valueUsd: 0.5 }),
      token("small", { valueUsd: 5 }),
      token("big", { valueUsd: 50 }),
      token("spam", { valueUsd: 99, spam: true }),
    ]);
    assert.deepEqual(rows.map((t) => t.mint), ["big", "small", "spam", "dust", "zero"]);
  });
});
