import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { MarketService } from "../../../../src/modules/money/services/market/market.service";
import { MarketHistoryQuery, MarketQuotesQuery, MarketWalletParams, MarketWalletTokensQuery, MarketWalletTradesQuery, MarketWalletTransfersQuery } from "../../../../src/modules/money/schemas/market/market.dto";
import { CoinGeckoProvider } from "../../../../src/integrations/market/coingecko-provider";
import type { ProviderTrade } from "../../../../src/integrations/market/market-provider";
import { BlockscoutTransfers, type TransferPage } from "../../../../src/integrations/chain/blockscout-provider";
import type { ProviderToken } from "../../../../src/integrations/chain/token-provider";
import { OnchainTokens } from "../../../../src/integrations/chain/onchain-tokens-provider";
import { OnchainTransfers } from "../../../../src/integrations/chain/onchain-transfers-provider";
import { WalletTransfers } from "../../../../src/integrations/chain/wallet-transfers";
import { FiatActivityRepository } from "../../../../src/modules/money/repositories/fiat/fiat-activity.repository";

const quote = (asset = "coin:sol") => ({ asset, priceUsd: 100, source: "test", observedAt: Date.now(), stale: false });
function setup() {
  const cache = new Map<string, any>();
  const points = new Map<string, [number, number][]>();
  const repo = {
    get: jest.fn(async (key: string) => cache.get(key) ?? null),
    put: jest.fn(async (key: string, value: unknown, at: number) => { cache.set(key, { value, at }); }),
    points: jest.fn(async (asset: string, resolution: number, from: number, to: number) => (points.get(`${asset}:${resolution}`) ?? []).filter(([t]) => t >= from && t <= to)),
    savePoints: jest.fn(async (asset: string, resolution: number, _source: string, fresh: [number, number][]) => {
      const key = `${asset}:${resolution}`;
      points.set(key, [...new Map([...(points.get(key) ?? []), ...fresh])].sort((a, b) => a[0] - b[0]));
    }),
  };
  const provider = { name: "test", quotes: jest.fn(async (assets: string[]) => assets.map(quote)), history: jest.fn(async (_asset: string, from: number, to: number): Promise<[number, number][]> => [[from + 1, 100], [to, 120]]), walletTrades: jest.fn(async (): Promise<ProviderTrade[]> => []) };
  const transfers = {
    chains: ["1", "56", "8453", "42161"],
    transfers: jest.fn(async (): Promise<TransferPage> => ({ rows: [], complete: true })),
    tokens: jest.fn(async (): Promise<ProviderToken[]> => []),
  };
  return { service: new MarketService(repo as any, provider, transfers, transfers), repo, provider, transfers, cache, points };
}
test("shared quote requests coalesce and survive a new API instance", async () => {
  const { service, repo, provider, transfers } = setup();
  const [a, b] = await Promise.all([service.quotes(["coin:sol"]), service.quotes(["coin:sol"])]);
  expect(a.quotes).toEqual(b.quotes); expect(provider.quotes).toHaveBeenCalledTimes(1);
  await new MarketService(repo as any, provider, transfers, transfers).quotes(["coin:sol"]);
  expect(provider.quotes).toHaveBeenCalledTimes(1);
});
test("stale quotes return immediately and provider failure never renews observation time", async () => {
  const { service, cache, provider, repo } = setup();
  const at = Date.now() - 600_000;
  cache.set("quote:coin:sol", { at, value: { ...quote(), observedAt: at } });
  provider.quotes.mockRejectedValue(new Error("429"));
  const response = await service.quotes(["coin:sol"]);
  expect(response.quotes[0]).toMatchObject({ stale: true, observedAt: at });
  await new Promise((r) => setImmediate(r));
  expect(repo.put).not.toHaveBeenCalled();
});
test("cold provider outage is unavailable, never a fabricated zero", async () => {
  const { service, provider } = setup(); provider.quotes.mockRejectedValue(new Error("offline"));
  await expect(service.quotes(["coin:sol"])).rejects.toThrow("unavailable");
});
test("history refresh fetches a correction overlap and preserves the archive", async () => {
  const { service, points, provider } = setup();
  const now = Date.now(), hour = 3_600_000;
  points.set(`coin:sol:${hour}`, [[now - 7 * 86_400_000 + hour, 1], [now - hour, 2]]);
  const result = await service.history("coin:sol", 7);
  expect(provider.history.mock.calls[0][1]).toBeGreaterThan(now - 4 * hour);
  expect(result.prices[0][1]).toBe(1); expect(result.stale).toBe(false);
});
test("untrusted market query is bounded and cannot select a host or unbounded history", async () => {
  expect((await validate(plainToInstance(MarketQuotesQuery, { assets: "coin:sol,coin:eth" }))).length).toBe(0);
  for (const q of [{ assets: "https://internal" }, { assets: Array(31).fill("coin:sol") }]) expect((await validate(plainToInstance(MarketQuotesQuery, q))).length).toBeGreaterThan(0);
  expect((await validate(plainToInstance(MarketHistoryQuery, { asset: "coin:sol", days: 366 }))).length).toBeGreaterThan(0);
});
test("provider rejects bad prices rather than coercing null to zero", async () => {
  const original = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ solana: { usd: null } }) })) as any;
  try { expect(await new CoinGeckoProvider({ get: () => undefined } as any).quotes(["coin:sol"])).toEqual([]); }
  finally { global.fetch = original; }
});
test("a held ERC-20 or SPL token charts from the onchain index, never a free-form host", async () => {
  const original = global.fetch;
  const now = Date.now();
  const candle = (minutesAgo: number, close: number) => [Math.floor((now - minutesAgo * 60_000) / 1000), 1, 2, 0.5, close, 10];
  const seen: string[] = [];
  global.fetch = jest.fn(async (url: string) => {
    seen.push(String(url));
    return { ok: true, status: 200, json: async () => ({ data: { attributes: { ohlcv_list: [candle(5, 2.5), candle(10, 2)] } } }) };
  }) as any;
  try {
    const provider = new CoinGeckoProvider({ get: (k: string) => (k === "COINGECKO_PRO_API_KEY" ? "pro-key" : undefined) } as any);
    const points = await provider.history("eip155:56:0x2f8a339b5889ffac4c5a956787cda593b3c36867", now - 86_400_000, now);
    expect(seen[0]).toContain("/onchain/networks/bsc/tokens/0x2f8a339b5889ffac4c5a956787cda593b3c36867/ohlcv/minute");
    // Candle seconds become milliseconds, oldest first, close price as the value.
    expect(points.map(([t, p]) => [t > 1e12, p])).toEqual([[true, 2], [true, 2.5]]);
    await provider.history("solana:So11111111111111111111111111111111111111112", now - 30 * 86_400_000, now);
    expect(seen[1]).toContain("/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112/ohlcv/hour");
    await expect(provider.history("eip155:999:0x2f8a339b5889ffac4c5a956787cda593b3c36867", now - 86_400_000, now)).rejects.toThrow("Unsupported");
  } finally { global.fetch = original; }
});

test("wallet trades dedupe concurrent reads and lower-case the address", async () => {
  const { service, provider } = setup();
  const trade = { id: "t1", chain: "8453", txHash: "0xab", at: "2026-12-10T00:00:00Z", kind: "buy" as const, fromToken: "0xweth", fromAmount: "0.1", toToken: "0xtoken", toAmount: "10", valueUsd: 12 };
  provider.walletTrades.mockResolvedValueOnce([trade]);
  const address = "0x848A5a211EA2ad7C69d61ce1922ba66dcCeBC16E";
  const [a, b] = await Promise.all([service.walletTrades(address, "8453"), service.walletTrades(address, "8453")]);
  expect(a).toEqual([trade]); expect(b).toEqual([trade]);
  expect(provider.walletTrades).toHaveBeenCalledTimes(1);
  expect(provider.walletTrades).toHaveBeenCalledWith(address.toLowerCase(), "8453");
});
test("trade route validates chain against the covered networks and the address shape", async () => {
  for (const chain of ["https://evil.test", "", "solana"]) {
    expect((await validate(plainToInstance(MarketWalletTradesQuery, { chain }))).length).toBeGreaterThan(0);
  }
  expect((await validate(plainToInstance(MarketWalletTradesQuery, { chain: "8453" }))).length).toBe(0);
  for (const address of ["../etc/passwd", "0x123", "848a5a211ea2ad7c69d61ce1922ba66dccebc16e"]) {
    expect((await validate(plainToInstance(MarketWalletParams, { address }))).length).toBeGreaterThan(0);
  }
  expect((await validate(plainToInstance(MarketWalletParams, { address: "0x848a5a211ea2ad7c69d61ce1922ba66dccebc16e" }))).length).toBe(0);
});
test("wallet transfers cache per chain and never query an unindexed one", async () => {
  const { service, transfers } = setup();
  const row = { id: "native:0xaa", chain: "1", txHash: "0xaa", at: "2025-12-23T12:49:11Z", direction: "in" as const, token: null, symbol: null, amount: "1498324411609971", decimals: 18, counterparty: "0x5babe600" };
  transfers.transfers.mockResolvedValueOnce({ rows: [row], complete: false });
  const address = "0x9EE71795738C982FF9500ECD7F1e2457c2f29770";
  expect(await service.walletTransfers(address, "1")).toEqual({ transfers: [row], complete: false });
  expect(await service.walletTransfers(address, "1")).toEqual({ transfers: [row], complete: false });
  expect(transfers.transfers).toHaveBeenCalledTimes(1);
  expect(transfers.transfers).toHaveBeenCalledWith(address.toLowerCase(), "1", undefined);
  // An unindexed chain: no upstream call, no rows.
  expect(await service.walletTransfers(address, "137")).toEqual({ transfers: [], complete: true });
  expect(transfers.transfers).toHaveBeenCalledTimes(1);
});
test("a failed transfer read is unknown, never finished", async () => {
  const { service, transfers } = setup();
  transfers.transfers.mockRejectedValueOnce(new Error("cloudflare"));
  const page = await service.walletTransfers("0x9ee71795738c982ff9500ecd7f1e2457c2f29770", "8453");
  expect(page).toEqual({ transfers: [], complete: false });
});
test("onchain transfers map in/out rows and skip tokens it could not decode", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { id: "bsc_1_0xaa_7_in", attributes: { tx_hash: "0xaa", direction: "in", token_address: "0xDC17F9", amount_raw: "1500", amount: "0.0015", block_timestamp: "2026-12-11T04:16:11Z", from_address: "0xABC", to_address: who, symbol: "USDT", decimals: 6 } },
          // Undecoded token: no decimals, so its base units cannot be printed.
          { id: "bsc_1_0xbb_8_out", attributes: { tx_hash: "0xbb", direction: "out", token_address: "0xBEEF", amount_raw: "1", amount: null, block_timestamp: "2026-12-10T04:16:11Z", from_address: who, to_address: "0xDEF", symbol: null, decimals: null } },
        ],
        meta: { next_cursor: null },
      }),
    } as any;
  }) as any;
  try {
    expect(await new OnchainTransfers("key").transfers(who, "56", 1_700_000_000_000)).toEqual({
      rows: [{ id: "bsc_1_0xaa_7_in", chain: "56", txHash: "0xaa", at: "2026-12-11T04:16:11Z", direction: "in", token: "0xdc17f9", symbol: "USDT", amount: "1500", decimals: 6, counterparty: "0xabc" }],
      // Rows found: the past is not finished, the next open steps back.
      complete: false,
    });
    expect(urls[0]).toContain("/onchain/networks/bsc/wallets/");
    expect(urls[0]).toContain("to=1700000000");
    // A lone `to` is rejected upstream: the step is a window ending at `before`.
    expect(urls[0]).toContain("from=1697408000");
    // A chain the onchain index does not map is never sent upstream as a path.
    urls.length = 0;
    expect(await new OnchainTransfers("key").transfers(who, "https://evil.test")).toEqual({ rows: [], complete: true });
    expect(urls).toEqual([]);
    // An empty walk-back step ends the backfill instead of looping forever.
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ data: [], meta: { next_cursor: null } }) })) as any;
    expect(await new OnchainTransfers("key").transfers(who, "56", 1_600_000_000_000)).toEqual({ rows: [], complete: true });
  } finally {
    globalThis.fetch = original;
  }
});
test("transfer feed merges both sources and lists one movement once", async () => {
  const token = { id: "cg:in", chain: "1", txHash: "0xaa", at: "2026-12-11T04:16:11Z", direction: "in" as const, token: "0xdc17f9", symbol: "USDT", amount: "1500", decimals: 6, counterparty: "0xabc" };
  const sameFromIndex = { ...token, id: "token:0xaa:0xdc17f9:3" };
  const gas = { id: "native:0xbb", chain: "1", txHash: "0xbb", at: "2026-12-10T04:16:11Z", direction: "out" as const, token: null, symbol: null, amount: "1", decimals: 18, counterparty: "0xdef" };
  const onchain = { chains: ["1", "56"], transfers: jest.fn(async (): Promise<TransferPage> => ({ rows: [token], complete: true })) };
  const index = { chains: ["1", "8453"], transfers: jest.fn(async (): Promise<TransferPage> => ({ rows: [sameFromIndex, gas], complete: true })) };
  const feed = new WalletTransfers(onchain as any, index as any);
  expect(feed.chains).toEqual(["1", "56", "8453"]);
  // Same movement from both feeds: one row with a content id, newest first.
  expect(await feed.transfers("0x9ee", "1")).toEqual({
    rows: [{ ...token, id: "0xaa:0xdc17f9:in:1500" }, { ...gas, id: "0xbb:native:out:1" }],
    complete: true,
  });
  // A failed half never empties the page.
  index.transfers.mockRejectedValueOnce(new Error("cloudflare"));
  expect(await feed.transfers("0x9ee", "1")).toEqual({ rows: [{ ...token, id: "0xaa:0xdc17f9:in:1500" }], complete: true });
  // A chain only one feed covers is answered by that feed alone.
  expect(await feed.transfers("0x9ee", "56")).toEqual({ rows: [{ ...token, id: "0xaa:0xdc17f9:in:1500" }], complete: true });
});
test("wallet tokens list ERC-20 holdings and never query an unindexed chain", async () => {
  const { service, transfers } = setup();
  const usdt = { token: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", name: "Tether USD", decimals: 6, amount: "38817289", priceUsd: 1, image: null, liquidityUsd: 5e6, volumeUsd24h: 1e6, marketCapUsd: 1e8, verified: true, marketIndexed: true };
  transfers.tokens.mockResolvedValueOnce([usdt]);
  const address = "0x9EE71795738C982FF9500ECD7F1e2457c2f29770";
  expect(await service.walletTokens(address, "1")).toEqual([usdt]);
  expect(await service.walletTokens(address, "1")).toEqual([usdt]);
  expect(transfers.tokens).toHaveBeenCalledTimes(1);
  expect(transfers.tokens).toHaveBeenCalledWith(address.toLowerCase(), "1");
  expect(await service.walletTokens(address, "137")).toEqual([]);
  expect(transfers.tokens).toHaveBeenCalledTimes(1);
});
test("blockscout token balances are ERC-20 only, lower-cased, zero dropped", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const original = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ([
      { value: "38817289", token: { address_hash: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", name: "Tether USD", decimals: "6", type: "ERC-20", icon_url: "https://img.test/usdt.png" } },
      { value: "0", token: { address_hash: "0xdead", symbol: "ZERO", name: "Zero", decimals: "18", type: "ERC-20" } },
      { value: "1", token: { address_hash: "0xbeef", symbol: "NFT", name: "NFT", decimals: "0", type: "ERC-721" } },
    ]),
  })) as any;
  try {
    expect(await new BlockscoutTransfers().tokens(who, "1")).toEqual([
      { token: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", name: "Tether USD", decimals: 6, amount: "38817289", priceUsd: null, image: "https://img.test/usdt.png", liquidityUsd: null, volumeUsd24h: null, marketCapUsd: null, verified: false, marketIndexed: false },
    ]);
    expect(await new BlockscoutTransfers().tokens(who, "https://evil.test")).toEqual([]);
  } finally {
    globalThis.fetch = original;
  }
});
test("token route validates chain against the indexed networks", async () => {
  for (const chain of ["143", "https://evil.test", "", "solana"]) {
    expect((await validate(plainToInstance(MarketWalletTokensQuery, { chain }))).length).toBeGreaterThan(0);
  }
  for (const chain of ["1", "56", "8453", "42161"]) {
    expect((await validate(plainToInstance(MarketWalletTokensQuery, { chain }))).length).toBe(0);
  }
});
test("coingecko holdings keep ERC-20 only, priced, native skipped", async () => {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    if (String(url).includes("/tokens/multi/")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ attributes: {
          address: "0xA8993039e7118A36b1abd94e60c513959b163d6b",
          image_url: "https://img.test/hachi.png",
          coingecko_coin_id: "hachiko",
          total_reserve_in_usd: "12000.5",
          volume_usd: { h24: "500" },
          market_cap_usd: "0",
        } }] }),
      } as any;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { attributes: { balances: [
        { network: "base", address: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", token_type: "native", symbol: "ETH", decimals: 18, balance_raw: "5", price_usd: "1470.9" },
        { network: "base", address: "0xA8993039e7118A36b1abd94e60c513959b163d6b", token_type: "erc20", symbol: "$HACHI", name: "Hachiko", decimals: 18, balance_raw: "198742295985218951", price_usd: "0.0000475564021066926" },
        { network: "base", address: "0x55cdcf24515c5d39b2545dfa29f55cdcd6a815ad", token_type: "erc20", symbol: null, name: null, decimals: 18, balance_raw: "0", price_usd: null },
      ] } } }),
    } as any;
  }) as any;
  try {
    const rows = await new OnchainTokens("key").tokens("0x9ee71795738c982ff9500ecd7f1e2457c2f29770", "8453");
    expect(rows).toEqual([{
      token: "0xa8993039e7118a36b1abd94e60c513959b163d6b",
      symbol: "$HACHI",
      name: "Hachiko",
      decimals: 18,
      amount: "198742295985218951",
      priceUsd: 0.0000475564021066926,
      image: "https://img.test/hachi.png",
      liquidityUsd: 12000.5,
      volumeUsd24h: 500,
      marketCapUsd: null,
      verified: true,
      marketIndexed: true,
    }]);
    expect(urls[0]).toContain("/onchain/wallets/0x9ee71795738c982ff9500ecd7f1e2457c2f29770/balances?networks=base");
    // One multi-token call fills the logos for the whole holdings list.
    expect(urls[1]).toContain("/onchain/networks/base/tokens/multi/0xa8993039e7118a36b1abd94e60c513959b163d6b");
    // A chain the onchain index does not cover is never sent upstream.
    expect(await new OnchainTokens("key").tokens("0x9ee71795738c982ff9500ecd7f1e2457c2f29770", "143")).toEqual([]);
  } finally {
    globalThis.fetch = original;
  }
});
test("blockscout rows keep only real value moves, both directions, ERC-20 only", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const pages: Record<string, unknown> = {
    transactions: { items: [
      { hash: "0xaa", timestamp: "2025-12-23T12:49:11.000000Z", from: { hash: "0x5babe600" }, to: { hash: "0x9EE71795738C982FF9500ECD7F1e2457c2f29770" }, value: "1498324411609971", status: "ok" },
      { hash: "0xbb", timestamp: "2025-12-03T03:24:11.000000Z", from: { hash: who }, to: { hash: "0xdac17f958d2ee523a2206206994597c13d831ec7" }, value: "0", status: "ok" },
      { hash: "0xcc", timestamp: "2025-12-03T03:25:11.000000Z", from: { hash: who }, to: { hash: "0xdead" }, value: "7", status: "error" },
    ] },
    "token-transfers": { items: [
      { transaction_hash: "0xdd", timestamp: "2025-12-03T03:27:11.000000Z", log_index: 3, from: { hash: who }, to: { hash: "0x5427fefa" }, total: { value: "38817289", decimals: "6" }, token: { address_hash: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", decimals: "6", type: "ERC-20" } },
      { transaction_hash: "0xee", timestamp: "2025-12-03T03:27:12.000000Z", log_index: 4, from: { hash: "0x1" }, to: { hash: who }, total: { value: "1", decimals: "0" }, token: { address_hash: "0xnft", symbol: "NFT", type: "ERC-721" } },
    ] },
  };
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    const body = String(url).endsWith("/transactions") ? pages.transactions : pages["token-transfers"];
    return { ok: true, status: 200, json: async () => body } as any;
  }) as any;
  try {
    const page = await new BlockscoutTransfers().transfers(who, "1");
    const rows = page.rows;
    expect(page.complete).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(["native:0xaa", "token:0xdd:0xdac17f958d2ee523a2206206994597c13d831ec7:3"]);
    expect(rows[0]).toMatchObject({ direction: "in", token: null, counterparty: "0x5babe600" });
    expect(rows[1]).toMatchObject({ direction: "out", symbol: "USDT", decimals: 6, amount: "38817289" });
    // The host is built from the registry chain, never from the request.
    expect(calls.every((u) => u.startsWith("https://eth.blockscout.com/api/v2/addresses/"))).toBe(true);
    expect(await new BlockscoutTransfers().transfers(who, "https://evil.test")).toEqual({ rows: [], complete: true });
  } finally {
    globalThis.fetch = original;
  }
});
test("a backwards walk stops at the oldest known row and reports the rest", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("token-transfers")) return { ok: true, status: 200, json: async () => ({ items: [] }) } as any;
    // Page 1 is newer than the caller's oldest row, page 2 bridges it.
    const body = u.includes("?")
      ? { items: [{ hash: "0xold", timestamp: "2023-01-01T00:00:00Z", from: { hash: "0x1" }, to: { hash: who }, value: "5", status: "ok" }], next_page_params: { block_number: 5, index: 0, items_count: 1 } }
      : { items: [{ hash: "0xnew", timestamp: "2025-01-01T00:00:00Z", from: { hash: "0x1" }, to: { hash: who }, value: "5", status: "ok" }], next_page_params: { block_number: 10, index: 0, items_count: 1 } };
    return { ok: true, status: 200, json: async () => body } as any;
  }) as any;
  try {
    const before = Date.parse("2024-01-01T00:00:00Z");
    const page = await new BlockscoutTransfers().transfers(who, "1", before);
    expect(page.rows.map((r) => r.txHash)).toEqual(["0xnew", "0xold"]);
    expect(page.complete).toBe(false);
    expect(urls.some((u) => /\/transactions\?block_number=10/.test(u))).toBe(true);
  } finally {
    globalThis.fetch = original;
  }
});
test("transfer route validates chain against the wired feeds", async () => {
  for (const chain of ["https://evil.test", "", "solana", "137"]) {
    expect((await validate(plainToInstance(MarketWalletTransfersQuery, { chain }))).length).toBeGreaterThan(0);
  }
  expect((await validate(plainToInstance(MarketWalletTransfersQuery, { chain: "8453" }))).length).toBe(0);
  // BSC is answered by the onchain index, which indexes it.
  expect((await validate(plainToInstance(MarketWalletTransfersQuery, { chain: "56" }))).length).toBe(0);
  expect((await validate(plainToInstance(MarketWalletTransfersQuery, { chain: "8453", before: -1 }))).length).toBeGreaterThan(0);
  expect((await validate(plainToInstance(MarketWalletTransfersQuery, { chain: "8453", before: "1700000000000" }))).length).toBe(0);
});
test("fiat cursor is scoped to the caller and does not trigger journal replay", async () => {
  const db = { fiatLedgerEntry: { findFirst: jest.fn(async () => null), findMany: jest.fn() } };
  expect(await new FiatActivityRepository(db as any).page("alice@pid", 50, "someone-elses-row")).toEqual({ rows: [], nextCursor: null });
  expect(db.fiatLedgerEntry.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "someone-elses-row", pid: "alice@pid" } }));
  expect(db.fiatLedgerEntry.findMany).not.toHaveBeenCalled();
});
