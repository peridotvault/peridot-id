// Smallest runnable check for the registry row a client reads balances from:
// a mainnet client must never resolve the devnet row when both are listed, and
// an external wallet's balance must read on a chain with no PeridotID program.
// Run: pnpm --filter @peridotvault/pid-sdk-js test
import { test } from "node:test";
import assert from "node:assert/strict";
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

test("solanaAssetsOf reads through the API with the selected chain reference", async () => {
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith("/v1/chains")) {
      return new Response(
        JSON.stringify([
          {
            id: "dev",
            namespace: "solana",
            reference: "devnet-key",
            name: "Solana Devnet",
            nativeSymbol: "SOL",
            decimals: 9,
            rpcUrls: ["https://devnet.invalid"],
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
            rpcUrls: ["https://mainnet.invalid"],
            isTestnet: false,
            isActive: true,
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (target.includes("/v1/wallet/solana-assets?")) {
      const params = new URL(target).searchParams;
      assert.equal(params.get("address"), "8wTgZLfsJon5ZFxiBgS94tnG6TEV9WhcmcsddvNb4gzV");
      assert.equal(params.get("chainReference"), "mainnet-key");
      return new Response(
        JSON.stringify({
          balance: 12_345,
          tokens: [{ mint: "Mint1111111111111111111111111111111111111111", amount: "5", decimals: 6, account: "Ata1111111111111111111111111111111111111111" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  };

  try {
    const peridot = Peridot({ baseUrl: "http://api.test", env: "production" });
    const assets = await peridot.wallet.solanaAssetsOf("8wTgZLfsJon5ZFxiBgS94tnG6TEV9WhcmcsddvNb4gzV");
    assert.equal(assets.balance, 12_345);
    assert.equal(assets.tokens.length, 1);
    assert.equal(assets.tokens[0].mint, "Mint1111111111111111111111111111111111111111");
    assert.ok(calls.some((u) => u.includes("/v1/wallet/solana-assets?")));
  } finally {
    globalThis.fetch = saved;
  }
});
