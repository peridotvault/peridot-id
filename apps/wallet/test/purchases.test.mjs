import { test } from "node:test";
import assert from "node:assert/strict";
import { transfersOf } from "../src/feat/chain/utils/purchases.ts";
const row = { id: "1", asset: "mint-a", amount: "9007199254740993123", direction: "in", status: "confirmed", createdAt: "2026-12-01T00:00:00Z" };
test("transfers preserve exact amounts and match canonical mint rather than symbol", () => {
  assert.equal(transfersOf([row], "mint-a")[0].amount, row.amount);
  assert.equal(transfersOf([row], "USDC").length, 0);
});
test("pending and failed transactions never become completed transfers", () => {
  assert.equal(transfersOf([{ ...row, status: "failed" }, { ...row, status: "prepared" }], "mint-a").length, 0);
});
