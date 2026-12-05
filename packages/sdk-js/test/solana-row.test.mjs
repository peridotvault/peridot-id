// Smallest runnable check for the registry row a client reads balances from:
// a mainnet client must never resolve the devnet row when both are listed, and
// an external wallet's balance must read on a chain with no PeridotID program.
// Run: pnpm --filter @peridotvault/pid-sdk-js test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { pickSolanaChain } from "../dist/esm/wallet/wallet-client.js";
import { Peridot } from "../dist/esm/index.js";

const row = (reference, isTestnet) => ({ namespace: "solana", reference, isTestnet });
const rows = [row("devnet-key", true), row("mainnet-key", false)];

test("pickSolanaChain: mode picks its own registry row", () => {
  assert.equal(pickSolanaChain(rows, false)?.reference, "mainnet-key");
  assert.equal(pickSolanaChain(rows, true)?.reference, "devnet-key");
});

test("pickSolanaChain: single-network registry falls back to its only row", () => {
  assert.equal(pickSolanaChain([row("devnet-key", true)], false)?.reference, "devnet-key");
});

test("pickSolanaChain: no solana row is undefined", () => {
  assert.equal(pickSolanaChain([{ namespace: "eip155", reference: "1", isTestnet: false }], false), undefined);
});

test("solanaAssetsOf reads the mode's RPC with no program contract", async () => {
  // Real local JSON-RPC: web3.js uses its own fetch, so globalThis.fetch stubs
  // only cover the API call.
  const hits = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const one = (msg) => {
        hits.push(msg.method);
        if (msg.method === "getBalance") return { jsonrpc: "2.0", id: msg.id, result: { context: { slot: 1 }, value: 12_345 } };
        if (msg.method === "getTokenAccountsByOwner") {
          return { jsonrpc: "2.0", id: msg.id, result: { context: { slot: 1 }, value: [] } };
        }
        return { jsonrpc: "2.0", id: msg.id, result: { context: { slot: 1 }, value: [] } };
      };
      const parsed = JSON.parse(body);
      const out = Array.isArray(parsed) ? parsed.map(one) : one(parsed);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (!String(url).endsWith("/v1/chains")) return new Response("{}", { status: 404 });
    return new Response(
      JSON.stringify([
        {
          id: "dev",
          namespace: "solana",
          reference: "devnet-key",
          name: "Solana Devnet",
          nativeSymbol: "SOL",
          decimals: 9,
          rpcUrls: ["http://127.0.0.1:1"],
          isTestnet: true,
          isActive: true,
        },
        {
          id: "main",
          namespace: "solana",
          reference: "mainnet-key",
          name: "Solana",
          nativeSymbol: "SOL",
          decimals: 9,
          rpcUrls: [`http://127.0.0.1:${port}`],
          isTestnet: false,
          isActive: true,
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const peridot = Peridot({ baseUrl: "http://api.test", env: "production" });
    const assets = await peridot.wallet.solanaAssetsOf("8wTgZLfsJon5ZFxiBgS94tnG6TEV9WhcmcsddvNb4gzV");
    assert.equal(assets.balance, 12_345);
    assert.deepEqual(assets.tokens, []);
    assert.ok(hits.includes("getBalance"), "mainnet RPC was read");
  } finally {
    globalThis.fetch = saved;
    server.close();
  }
});
