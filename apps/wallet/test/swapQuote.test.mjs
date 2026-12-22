// Swap quote identity guard: the server echo must match the requested mints.
import { test } from "node:test";
import assert from "node:assert/strict";
import { requestSwapQuote, swapProviderBrand, swapRouteBrands } from "../src/shared/data/swap.ts";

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

test("changing a swap token or flipping the pair keeps the entered amount", async () => {
  const { readFileSync } = await import("node:fs");
  for (const file of [
    "../src/pages/chain/Swap.tsx",
    "../src/feat/chain/components/EvmSwap.tsx",
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    for (const fn of ["chooseToken", "flip", "selectProvider"]) {
      const at = src.indexOf(`const ${fn} =`);
      if (at === -1) continue;
      const next = src.indexOf("\n  };", at);
      const body = src.slice(at, next === -1 ? undefined : next);
      assert.equal(/setAmount\(["']{2}\)/.test(body), false, `${file} ${fn} must not clear the amount`);
    }
  }
});

test("swap provider and route labels map to branded logo badges", () => {
  assert.deepEqual(swapProviderBrand("kyberswap"), { key: "kyberswap", label: "KyberSwap", logo: "/swap/kyberswap.jpg" });
  assert.equal(swapProviderBrand("jupiter").logo, "/swap/jupiter.png");
  const routes = swapRouteBrands(["pancake-v3", "metric-propamm/uniswapv3", "uniswap-v2", "unknown-dex"]);
  assert.deepEqual(routes.map((r) => r.key), ["pancakeswap", "uniswap", "unknown-dex"]);
  assert.equal(routes[0].logo, "/swap/pancakeswap.png");
  assert.equal(routes[1].logo, "/swap/uniswap.png");
  assert.equal(routes[2].logo, undefined);
});
