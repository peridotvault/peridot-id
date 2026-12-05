// External EVM wallet rows: native coins only, zero balances dropped, priced
// by CoinGecko id. Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildEvmRows, chainLabel, nativeCoinId, nativeMint } from "../src/shared/data/evmAssets.ts";

const chain = (reference, name, nativeSymbol, decimals = 18) => ({
  reference,
  name,
  nativeSymbol,
  decimals,
  namespace: "eip155",
  logoUrl: null,
});
const chains = [chain("56", "BNB Smart Chain", "BNB"), chain("8453", "Base", "ETH")];

describe("evm wallet assets", () => {
  it("lists only held native balances, priced per chain", () => {
    const { tokens, market } = buildEvmRows(
      chains,
      [{ reference: "56", amount: "1500000000000000000" }],
      { binancecoin: { priceUsd: 600, marketCapUsd: 1_000, volumeUsd24h: 50 } },
    );
    assert.equal(tokens.length, 1);
    assert.deepEqual(tokens[0], {
      mint: nativeMint("56"),
      amount: "1500000000000000000",
      decimals: 18,
      account: "",
    });
    assert.equal(market.get(nativeMint("56")).symbol, "BNB");
    assert.equal(market.get(nativeMint("56")).name, "BNB");
    assert.equal(market.get(nativeMint("56")).priceUsd, 600);
    assert.equal(market.get(nativeMint("56")).marketCapUsd, 1_000);
    assert.equal(market.get(nativeMint("56")).volumeUsd24h, 50);
    // The CHAIN name must never become the coin name.
    assert.notEqual(market.get(nativeMint("56")).name, chains[0].name);
  });

  it("drops zero/explicit-empty balances and unknown chains", () => {
    const { tokens } = buildEvmRows(
      chains,
      [
        { reference: "56", amount: "0" },
        { reference: "999999", amount: "7" },
      ],
      {},
    );
    assert.deepEqual(tokens, []);
  });

  it("native mint never collides with a Solana mint", () => {
    assert.equal(nativeMint("8453"), "eip155:8453");
  });

  it("groups the same native coin across chains, never another coin", () => {
    assert.equal(nativeCoinId("8453"), nativeCoinId("42161"), "ETH on Base and Arbitrum is one coin");
    assert.notEqual(nativeCoinId("8453"), nativeCoinId("56"), "BNB is not ETH");
    assert.equal(nativeCoinId("999999"), "evm:999999", "unknown chain keeps its own identity");
    assert.equal(chainLabel({ reference: "42161", name: "arbitrum-one" }), "Arbitrum");
    assert.equal(chainLabel({ reference: "999999", name: "custom-chain" }), "custom-chain");
  });
});
