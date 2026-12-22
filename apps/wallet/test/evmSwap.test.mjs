import { test } from "node:test";
import assert from "node:assert/strict";
import { evmSwapCatalog, hasPositiveRaw } from "../src/feat/chain/utils/evmSwapTokens.ts";
import { EVM_NATIVE_TOKEN, requestEvmSwapQuote } from "../src/shared/data/swap.ts";
import { erc20ApproveData, swapWithEvmWallet } from "../src/feat/chain/utils/externalSend.ts";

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

const OWNER = "0x" + "a".repeat(40);
const ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
const TX_HASH = "0x" + "c".repeat(64);
const SWAP = {
  chainReference: "56",
  rpcUrl: "https://bsc.example",
  from: OWNER,
  tokenIn: EVM_NATIVE_TOKEN,
  tokenOut: USDT,
  amountIn: "1000000000000000000",
  routerAddress: ROUTER,
  data: "0x1234",
  transactionValue: "1000000000000000000",
};

async function withEvm(events, rpc, fn) {
  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  globalThis.window = {
    ethereum: {
      isMetaMask: true,
      request: async ({ method, params }) => {
        events.push(`provider:${method}`);
        if (method === "eth_requestAccounts") return [OWNER];
        if (method === "eth_sendTransaction") return TX_HASH;
        return null;
      },
    },
  };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    events.push(`rpc:${body.method}:${body.params?.[0]?.to ?? ""}`);
    return rpc(body);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
}

const rpcResult = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result }) });
const rpcError = (error) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, error }) });

test("evm swap simulates the router call then sends the transaction", async () => {
  const events = [];
  const hash = await withEvm(
    events,
    (body) => rpcResult(body.method === "eth_estimateGas" ? "0x5208" : "0x"),
    () => swapWithEvmWallet(SWAP),
  );
  assert.equal(hash, TX_HASH);
  assert.deepEqual(events.slice(0, 3), [
    "provider:eth_requestAccounts",
    "provider:wallet_switchEthereumChain",
    `rpc:eth_call:${ROUTER}`,
  ]);
  assert.equal(events[3], `rpc:eth_estimateGas:${ROUTER}`);
  assert.equal(events[4], "provider:eth_sendTransaction");
  assert.equal(events.length, 5);
});

test("evm swap aborts before eth_sendTransaction on revert, insufficient funds and timeout", async () => {
  const cases = [
    [() => rpcError({ code: 3, message: "execution reverted: KYBER: insufficient output" }), /reverted/i],
    [() => rpcError({ code: -32000, message: "insufficient funds for gas * price + value" }), /enough funds/i],
    [() => { throw new DOMException("The operation timed out.", "TimeoutError"); }, /didn't respond in time/i],
  ];
  for (const [rpc, pattern] of cases) {
    const events = [];
    await withEvm(events, rpc, () =>
      assert.rejects(
        () => swapWithEvmWallet(SWAP),
        (e) => pattern.test(e.message) && /nothing was signed or sent/i.test(e.message),
      ),
    );
    assert.equal(events.includes("provider:eth_sendTransaction"), false, "router send must not run");
  }
});

test("evm swap approves first, waits for the approval receipt, then simulates and sends", async () => {
  const events = [];
  const hash = await withEvm(
    events,
    (body) => {
      if (body.method === "eth_call" && String(body.params?.[0]?.data).startsWith("0xdd62ed3e")) return rpcResult("0x" + "0".repeat(64));
      if (body.method === "eth_getTransactionReceipt") return rpcResult({ status: "0x1" });
      return rpcResult(body.method === "eth_estimateGas" ? "0x5208" : "0x");
    },
    () => swapWithEvmWallet({ ...SWAP, tokenIn: USDT }),
  );
  assert.equal(hash, TX_HASH);
  const firstSim = events.findIndex((e) => e === `rpc:eth_call:${ROUTER}`);
  const receipt = events.indexOf("rpc:eth_getTransactionReceipt:");
  const sends = events.reduce((acc, e, i) => (e === "provider:eth_sendTransaction" ? [...acc, i] : acc), []);
  assert.equal(sends.length, 2, "approve + router send");
  assert.ok(events.includes(`rpc:eth_call:${USDT}`), "allowance read");
  assert.ok(receipt >= 0 && receipt < firstSim, "simulation waits for the approval to land");
  assert.ok(firstSim < sends[1], "simulation runs before the router send");
});
