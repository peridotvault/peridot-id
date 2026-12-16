// Swap quote identity guard: the server echo must match the requested mints.
import { test } from "node:test";
import assert from "node:assert/strict";
import { requestSwapQuote } from "../src/shared/data/swap.ts";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const IVVON = "CqW2pd6dCPG9xKZfAsTovzDsMmAGKJSDBNcwM96ondo";

const quote = (outputMint) => ({
  quoteId: "q1",
  inputMint: SOL,
  outputMint,
  inAmount: "1000",
  outAmount: "10",
  minOut: "9",
  slippageBps: 100,
  priceImpactPct: null,
  routeLabels: [],
  lookupTables: [],
  feeBps: 0,
  feeMint: SOL,
  feeAmount: "0",
  feeAccount: "",
  taker: SOL,
  calls: [],
  expiresAt: Date.now() + 30_000,
});

test("requestSwapQuote rejects a quote whose output mint differs from the selected asset", async () => {
  const client = { post: async () => ({ ok: true, data: quote(IVVON) }) };
  await assert.rejects(
    () => requestSwapQuote(client, { inputMint: SOL, outputMint: SPYX, amount: "1000" }),
    /mint mismatch/,
  );
});

test("requestSwapQuote accepts a quote with matching mints", async () => {
  const client = { post: async () => ({ ok: true, data: quote(SPYX) }) };
  const result = await requestSwapQuote(client, { inputMint: SOL, outputMint: SPYX, amount: "1000" });
  assert.equal(result.outputMint, SPYX);
});
