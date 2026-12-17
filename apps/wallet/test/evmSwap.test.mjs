import { test } from "node:test";
import assert from "node:assert/strict";
import { evmSwapCatalog, hasPositiveRaw } from "../src/feat/chain/utils/evmSwapTokens.ts";
import { EVM_NATIVE_TOKEN, requestEvmSwapQuote } from "../src/shared/data/swap.ts";
import { erc20ApproveData } from "../src/feat/chain/utils/externalSend.ts";

const BSC = { reference: "56", name: "BNB Smart Chain", nativeSymbol: "BNB", decimals: 18 };
const USDT = "0x55d398326f99059ff775485246999027b3197955";
const CAKE = "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82";
const matchAll = () => true;

function coin(symbol, mint, amount, decimals = 18, priceUsd = 1) {
  return {
    key: `evm:${symbol}`, symbol, name: symbol, image: undefined, amount: "1", raw: amount, decimals, priceUsd,
    holdings: [{ key: "h", mint, provider: "MetaMask", chain: "BNB Smart Chain", amount: "1", raw: amount, decimals, valueUsd: null, allocation: null }],
  };
}

test("evm catalog merges held native/ERC-20, common and registry rows by lower-case address", () => {
  const rows = evmSwapCatalog(
    [
      coin("BNB", "eip155:56", "1000000000000000000", 18, 600),
      coin("USDT", `eip155:56:${USDT.toUpperCase()}`, "2000000", 18, 1),
    ],
    matchAll,
    BSC,
    [{ chainNamespace: "eip155", chainReference: "56", mint: CAKE.toUpperCase(), symbol: "CAKE", name: "PancakeSwap", decimals: 18, logoUrl: "https://img/cake.png" }],
  );
  const native = rows.find((t) => t.address === EVM_NATIVE_TOKEN);
  assert.equal(native.symbol, "BNB");
  assert.equal(native.raw, "1000000000000000000");
  const usdt = rows.find((t) => t.address === USDT);
  assert.equal(usdt.raw, "2000000");
  assert.equal(hasPositiveRaw(usdt), true);
  assert.ok(rows.some((t) => t.address === CAKE && t.symbol === "CAKE"));
  assert.ok(rows.some((t) => t.address === "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d" && t.symbol === "USDC"));
  // Held tokens sort before zero-balance options.
  assert.equal(rows[0].address, EVM_NATIVE_TOKEN);
});

test("evm catalog keeps only the selected chain's tokens and native coin", () => {
  const BSC_USDC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
  const ETH_USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
  const rows = evmSwapCatalog(
    [
      coin("USDC", `eip155:56:${BSC_USDC}`, "100", 18, 1),
      coin("USDC", `eip155:1:${ETH_USDC}`, "200", 6, 1),
      coin("BNB", "eip155:56", "1000", 18, 600),
    ],
    matchAll,
    BSC,
    [],
  );
  const usdc = rows.filter((t) => t.symbol === "USDC").map((t) => t.address);
  assert.ok(usdc.includes(BSC_USDC));
  assert.ok(!usdc.includes(ETH_USDC));
  assert.equal(rows.find((t) => t.address === EVM_NATIVE_TOKEN).symbol, "BNB");
  assert.ok(!rows.some((t) => t.symbol === "ETH"));
});

test("erc20ApproveData encodes approve(address,uint256)", () => {
  assert.equal(
    erc20ApproveData("0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", "1000"),
    "0x095ea7b3" +
      "0000000000000000000000006131b5fae19ea4f9d964eac0408e4408b66337b5" +
      "00000000000000000000000000000000000000000000000000000000000003e8",
  );
});

test("requestEvmSwapQuote rejects a mismatched chain/token echo", async () => {
  const quote = {
    chainReference: "56", tokenIn: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    tokenOut: USDT, amountIn: "1", amountOut: "2", minOut: "1", slippageBps: 100,
    feeBps: 50, feeAmount: "0", feeToken: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    feeReceiver: "0x00000000000000000000000000000000000000fe", routeLabels: [],
    routerAddress: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", data: "0x", transactionValue: "1",
    gas: "1", owner: "0x00000000000000000000000000000000000000ab", deadline: 1,
  };
  const client = { post: async () => ({ ok: true, data: quote }) };
  const input = { chainReference: "56", tokenIn: EVM_NATIVE_TOKEN, tokenOut: USDT, amountIn: "1", owner: quote.owner };
  assert.equal((await requestEvmSwapQuote(client, input)).tokenOut, USDT);
  await assert.rejects(() => requestEvmSwapQuote(client, { ...input, chainReference: "1" }), /mismatch/);
});
