// Send screen shaping: provider tabs, a provider's token slice, and the
// amount → base-units parse. Run: `node --test "test/*.test.mjs"` in apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coinsForProvider, buildCoins, SOL_COIN_KEY, SOL_IMAGE } from "../src/feat/chain/utils/coins.ts";
import { buildSendProviders, PERIDOT_LABEL } from "../src/feat/chain/utils/sendProviders.ts";
import { erc20TransferData } from "../src/feat/chain/utils/externalSend.ts";
import { fromUnits } from "../src/feat/chain/utils/units.ts";

const USDC = "4zMMC6tc2RJf5zkCBqsqJ5mTcgnEHXUsdt8E3uBcps15";

const leg = (provider, over = {}) => ({
  coinKey: `solana:${USDC}`,
  mint: USDC,
  amount: "1000000",
  decimals: 6,
  provider,
  chain: "Solana",
  symbol: "USDC",
  name: "USD Coin",
  image: SOL_IMAGE,
  ...over,
});

const coins = () =>
  buildCoins([
    leg(PERIDOT_LABEL, { amount: "2000000" }),
    leg("Phantom", { amount: "5000000" }),
    leg("Base wallet", undefined),
  ]);

describe("fromUnits", () => {
  it("converts a grouped human amount to base units", () => {
    assert.equal(fromUnits("1,234.5", 6), "1234500000");
    assert.equal(fromUnits("0.000000001", 9), "1");
    assert.equal(fromUnits("2", 0), "2");
  });

  it("rejects empty and malformed input", () => {
    assert.throws(() => fromUnits("", 6));
    assert.throws(() => fromUnits(".", 6));
    assert.throws(() => fromUnits("1.2.3", 6));
  });
});

describe("buildSendProviders", () => {
  it("lists the smart account first and only wallets holding a token", () => {
    const providers = buildSendProviders(coins(), [
      { namespace: "evm", address: "0xabc", providerCode: "metamask" },
    ]);
    // MetaMask has no leg in this portfolio (the third leg is an unknown brand),
    // so it gets no tab; PeridotID always has one.
    assert.deepEqual(providers.map((p) => p.label), [PERIDOT_LABEL]);

    const withPhantom = buildSendProviders(coins(), [
      { namespace: "solana", address: "So1ana", providerCode: "phantom" },
    ]);
    assert.deepEqual(withPhantom.map((p) => p.label), [PERIDOT_LABEL, "Phantom"]);
    assert.equal(withPhantom[1].address, "So1ana");
  });
});

describe("coinsForProvider", () => {
  it("keeps only that provider's legs and recomputes the amount", () => {
    const phantom = buildSendProviders(coins(), [
      { namespace: "solana", address: "So1ana", providerCode: "phantom" },
    ])[1];
    const rows = coinsForProvider(coins(), phantom.match);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].symbol, "USDC");
    assert.equal(rows[0].holdings.length, 1);
    assert.equal(rows[0].holdings[0].provider, "Phantom");
    assert.equal(rows[0].raw, "5000000");
    assert.equal(rows[0].amount, "5");
  });

  it("SOL stays its own row for the smart account", () => {
    const rows = coinsForProvider(
      buildCoins([
        { coinKey: SOL_COIN_KEY, mint: SOL_COIN_KEY, amount: "1000000000", decimals: 9, provider: PERIDOT_LABEL, chain: "Solana", symbol: "SOL", name: "Solana" },
        leg("Phantom"),
      ]),
      buildSendProviders(coins(), [])[0].match,
    );
    assert.deepEqual(rows.map((r) => r.symbol), ["SOL"]);
  });
});

describe("erc20TransferData", () => {
  it("encodes transfer(address,uint256)", () => {
    const data = erc20TransferData("0x000000000000000000000000000000000000dEaD", "1000");
    assert.equal(
      data,
      "0xa9059cbb" +
        "000000000000000000000000000000000000000000000000000000000000dead" +
        "00000000000000000000000000000000000000000000000000000000000003e8",
    );
  });
});
