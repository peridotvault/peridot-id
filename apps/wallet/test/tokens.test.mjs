// Token discovery (Phantom-style list): enriched mapping + zero-filter +
// same-coin grouping across chain/provider.
// calcTotal is route-private (inlined in pages/home/Home.tsx — cross-rail
// math no single feat owns), so only chain-pure shaping is unit-tested here.
// Run: `node --test test/` from apps/wallet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildCoins, coinSlug, contractOf, shortMint, SOL_COIN_KEY } from "../src/feat/chain/utils/coins.ts";

const USDC_DEV = "4zMMC6tc2RJf5zkCBqsqJ5mTcgnEHXUsdt8E3uBcps15";
const UNKNOWN = "11111111111111111111111111111112";

const holding = (over) => ({
  coinKey: `solana:${over.mint}`,
  mint: UNKNOWN,
  amount: "0",
  decimals: 6,
  provider: "PeridotID",
  chain: "Solana",
  ...over,
});

const sol = (lamports) =>
  holding({ coinKey: SOL_COIN_KEY, mint: SOL_COIN_KEY, amount: String(lamports), decimals: 9, symbol: "SOL", name: "Solana" });

describe("buildCoins", () => {
  it("puts SOL first and hides zero-balance dust", () => {
    const coins = buildCoins([
      sol(1_000_000_000),
      holding({ mint: UNKNOWN, amount: "0" }),
      holding({ coinKey: `solana:${USDC_DEV}`, mint: USDC_DEV, amount: "2500000", symbol: "USDC", name: "USD Coin" }),
    ]);
    assert.equal(coins.length, 2);
    assert.equal(coins[0].symbol, "SOL");
    assert.equal(coins[1].symbol, "USDC");
    assert.equal(coins[1].name, "USD Coin");
  });

  it("falls back to short mint for unknown tokens", () => {
    const [, coin] = buildCoins([sol(1), holding({ amount: "5", decimals: 0 })]);
    assert.equal(coin.symbol, shortMint(UNKNOWN));
    assert.equal(coin.name, shortMint(UNKNOWN));
    assert.equal(coin.image, undefined);
  });

  it("prefers enriched registry symbol", () => {
    const [coin] = buildCoins([
      holding({ coinKey: `solana:${USDC_DEV}`, mint: USDC_DEV, amount: "1", symbol: "USDC", name: "USD Coin", image: "https://x/y.png" }),
    ]);
    assert.equal(coin.symbol, "USDC");
    assert.equal(coin.image, "https://x/y.png");
  });

  it("keeps pinned zero-balance rows as entry points", () => {
    const coins = buildCoins([
      sol(1),
      holding({ coinKey: `solana:${USDC_DEV}`, mint: USDC_DEV, amount: "0", symbol: "USDC", name: "USD Coin", pinned: true }),
    ]);
    assert.equal(coins.length, 2);
    assert.equal(coins[1].symbol, "USDC");
    assert.equal(coins[1].amount, "0");
  });

  it("fills unregistered mints from market data (name, symbol, logo, price)", () => {
    const market = new Map([
      [UNKNOWN, { name: "Bonk", symbol: "Bonk", image: "https://img/bonk.png", priceUsd: 0.0000021 }],
    ]);
    const [solCoin, coin] = buildCoins([sol(1_000_000_000), holding({ amount: "5000000", decimals: 5 })], market, 150);
    assert.equal(coin.symbol, "Bonk");
    assert.equal(coin.name, "Bonk");
    assert.equal(coin.image, "https://img/bonk.png");
    assert.equal(coin.priceUsd, 0.0000021);
    assert.equal(coin.amount, "50");
    assert.equal(solCoin.priceUsd, 150);
  });

  it("prefers CoinGecko metadata over the curated registry", () => {
    const market = new Map([[USDC_DEV, { name: "USD Coin", symbol: "USDC", image: "https://img/usdc.png", priceUsd: 1 }]]);
    const [solCoin, coin] = buildCoins(
      [
        sol(1_000_000_000),
        holding({ coinKey: `solana:${USDC_DEV}`, mint: USDC_DEV, amount: "1000000", symbol: "old", name: "Old", image: "https://old/logo.png" }),
      ],
      market,
    );
    assert.equal(coin.symbol, "USDC");
    assert.equal(coin.name, "USD Coin");
    assert.equal(coin.image, "https://img/usdc.png");
    assert.equal(coin.priceUsd, 1);
    assert.equal(solCoin.image, undefined, "SOL logo comes from the holding's own metadata");
  });

  it("falls back to the registry when CoinGecko has no row", () => {
    const [coin] = buildCoins(
      [holding({ coinKey: `solana:${USDC_DEV}`, mint: USDC_DEV, amount: "1000000", symbol: "USDC", name: "USD Coin", image: "https://api/logo.png" })],
      new Map(),
    );
    assert.equal(coin.symbol, "USDC");
    assert.equal(coin.name, "USD Coin");
    assert.equal(coin.image, "https://api/logo.png");
    assert.equal(coin.priceUsd, undefined);
  });

  it("merges the same coin across chain/provider into one expandable row", () => {
    const coins = buildCoins(
      [
        holding({ coinKey: "evm:ethereum", mint: "eip155:8453", amount: "1000000000000000000", decimals: 18, symbol: "ETH", name: "Ethereum", priceUsd: 3000, chain: "Base", provider: "MetaMask" }),
        holding({ coinKey: "evm:ethereum", mint: "eip155:42161", amount: "3000000000000000000", decimals: 18, symbol: "ETH", name: "Ethereum", priceUsd: 3000, chain: "Arbitrum", provider: "MetaMask" }),
        holding({ coinKey: "evm:binancecoin", mint: "eip155:56", amount: "2000000000000000000", decimals: 18, symbol: "BNB", name: "BNB", priceUsd: 600, chain: "BNB Chain", provider: "MetaMask" }),
      ],
    );
    assert.equal(coins.length, 2, "ETH legs collapse, BNB stays its own coin");
    const eth = coins[0];
    assert.equal(eth.amount, "4");
    assert.equal(eth.holdings.length, 2);
    assert.deepEqual(eth.holdings.map((h) => [h.chain, h.provider]), [["Base", "MetaMask"], ["Arbitrum", "MetaMask"]]);
    assert.ok(Math.abs(eth.holdings[0].allocation - 0.25) < 1e-9);
    assert.ok(Math.abs(eth.holdings[1].allocation - 0.75) < 1e-9);
    assert.equal(coins[1].holdings.length, 1, "single leg still renders as one expandable row");

    it("slugs a coin by its identity, not its source", () => {
      assert.equal(coinSlug("evm:ethereum"), "ethereum");
      assert.equal(coinSlug(SOL_COIN_KEY), "sol");
      assert.equal(coinSlug("solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), "epjfwdd5aufqssqem2qn1xzybapc8g4weggkzwytdt1v");
    });
  });
});

describe("coin detail fields", () => {
  it("carries the market quote and hides the contract of a native coin", () => {
    const quote = { priceUsd: 1, marketCapUsd: 5_000, fdvUsd: 6_000, volumeUsd24h: 250 };
    const coins = buildCoins(
      [sol(1_000_000_000), holding({ mint: USDC_DEV, amount: "1000000" })],
      new Map([[USDC_DEV, quote]]),
    );
    const usdc = coins.find((c) => c.key === `solana:${USDC_DEV}`);
    assert.equal(usdc.market.marketCapUsd, 5_000);
    assert.equal(contractOf(usdc.key), USDC_DEV);
    assert.equal(contractOf(coins[0].key), null, "native SOL has no contract");
  });
});
