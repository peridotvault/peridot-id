// Send screen shaping: provider tabs, a provider's token slice, and the
// amount → base-units parse. Run: `node --test "test/*.test.mjs"` in apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildCoins, SOL_COIN_KEY, SOL_IMAGE } from "../src/feat/chain/utils/coins.ts";
import { buildSendProviders, sendTokensFor, PERIDOT_LABEL } from "../src/feat/chain/utils/sendProviders.ts";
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
  it("lists the smart account and every linked wallet, richest first", () => {
    const providers = buildSendProviders(coins(), [
      { namespace: "evm", address: "0xabc", providerCode: "metamask" },
    ]);
    // MetaMask is linked even though this portfolio holds no leg for it: the
    // tab stays so its empty state can explain the source picker.
    assert.deepEqual(providers.map((p) => p.label), [PERIDOT_LABEL, "MetaMask"]);

    const withPhantom = buildSendProviders(coins(), [
      { namespace: "solana", address: "So1ana", providerCode: "phantom" },
    ]);
    assert.deepEqual(withPhantom.map((p) => p.label), [PERIDOT_LABEL, "Phantom"]);
    assert.equal(withPhantom[1].address, "So1ana");

    const priced = coins().map((c) => ({
      ...c,
      holdings: c.holdings.map((h) => ({ ...h, valueUsd: h.provider === "Phantom" ? 100 : 1 })),
    }));
    const sorted = buildSendProviders(priced, [{ namespace: "solana", address: "So1ana", providerCode: "phantom" }]);
    assert.deepEqual(sorted.map((p) => p.label), ["Phantom", PERIDOT_LABEL]);
  });
});

describe("sendTokensFor", () => {
  it("keeps only that provider's legs, one row per chain", () => {
    const phantom = buildSendProviders(coins(), [
      { namespace: "solana", address: "So1ana", providerCode: "phantom" },
    ])[1];
    const rows = sendTokensFor(coins(), phantom.match);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].symbol, "USDC");
    assert.equal(rows[0].raw, "5000000");
    assert.equal(rows[0].amount, "5");
    assert.equal(rows[0].chain, "Solana");
  });

  it("does not merge one coin held on two chains into one row", () => {
    const evm = (reference) => ({
      coinKey: "evm:ethereum",
      mint: `eip155:${reference}`,
      amount: "1000",
      decimals: 18,
      provider: "MetaMask",
      chain: reference === "8453" ? "Base" : "Arbitrum",
      symbol: "ETH",
      name: "Ethereum",
    });
    const portfolio = buildCoins([evm("8453"), evm("42161")]);
    const metamask = buildSendProviders(portfolio, [
      { namespace: "evm", address: "0xabc", providerCode: "metamask" },
    ])[1];
    const rows = sendTokensFor(portfolio, metamask.match);
    assert.deepEqual(rows.map((r) => r.chain).sort(), ["Arbitrum", "Base"]);
    assert.equal(rows[0].raw, "1000");
  });

  it("sorts rows by USD value, unpriced last", () => {
    const priced = (symbol, amount, priceUsd) =>
      leg("Phantom", { coinKey: `solana:${symbol}`, mint: symbol, symbol, amount, priceUsd });
    const portfolio = buildCoins([
      priced("DUST", "1000000", 0.01),
      priced("BIG", "1000000", 5),
      priced("NONE", "1000000", undefined),
      priced("MID", "1000000", 1),
    ]);
    const phantom = buildSendProviders(portfolio, [
      { namespace: "solana", address: "So1ana", providerCode: "phantom" },
    ])[0];
    const rows = sendTokensFor(portfolio, phantom.match);
    assert.deepEqual(rows.map((r) => r.symbol), ["BIG", "MID", "DUST", "NONE"]);
    // Same rule for the tabs: the provider holding the most value comes first.
    assert.equal(phantom.label, "Phantom");
  });

  it("SOL stays its own row for the smart account", () => {
    const rows = sendTokensFor(
      buildCoins([
        { coinKey: SOL_COIN_KEY, mint: SOL_COIN_KEY, amount: "1000000000", decimals: 9, provider: PERIDOT_LABEL, chain: "Solana", symbol: "SOL", name: "Solana" },
        leg("Phantom"),
      ]),
      buildSendProviders(coins(), [])[0].match,
    );
    assert.deepEqual(rows.map((r) => r.symbol), ["SOL"]);
    assert.equal(rows[0].mint, SOL_COIN_KEY);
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
