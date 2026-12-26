import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { MarketService } from "../../../../src/modules/money/services/market/market.service";
import { MarketHistoryQuery, MarketQuotesQuery, MarketWalletParams, MarketWalletTokensQuery, MarketWalletNftsQuery, MarketWalletTradesQuery, MarketWalletTransfersQuery } from "../../../../src/modules/money/schemas/market/market.dto";
import { CoinGeckoProvider } from "../../../../src/integrations/market/coingecko-provider";
import type { ProviderTradePage } from "../../../../src/integrations/market/market-provider";
import type { ProviderToken } from "../../../../src/integrations/chain/token-provider";
import { OnchainTokens } from "../../../../src/integrations/chain/onchain-tokens-provider";
import { BlockscoutTokens } from "../../../../src/integrations/chain/blockscout-provider";
import { OnchainTransfers, type TransferPage } from "../../../../src/integrations/chain/onchain-transfers-provider";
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
  const provider = { name: "test", quotes: jest.fn(async (assets: string[]) => assets.map(quote)), history: jest.fn(async (_asset: string, from: number, to: number): Promise<[number, number][]> => [[from + 1, 100], [to, 120]]), walletTrades: jest.fn(async (): Promise<ProviderTradePage> => ({ trades: [], complete: true })) };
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
  expect((await validate(plainToInstance(MarketHistoryQuery, { asset: "bitcoin", days: 7 }))).length).toBe(0);
  expect((await validate(plainToInstance(MarketHistoryQuery, { asset: "../secret", days: 1 }))).length).toBeGreaterThan(0);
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

test("an unindexed token's onchain history is flat, not a 503 outage", async () => {
  const original = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })) as any;
  try {
    const provider = new CoinGeckoProvider({ get: () => "pro-key" } as any);
    const now = Date.now();
    expect(await provider.history("eip155:56:0x2f8a339b5889ffac4c5a956787cda593b3c36867", now - 86_400_000, now)).toEqual([]);
  } finally { global.fetch = original; }
});

test("wallet trades dedupe concurrent reads and lower-case the address", async () => {
  const { service, provider } = setup();
  const trade = { id: "t1", chain: "8453", txHash: "0xab", at: "2026-12-10T00:00:00Z", kind: "buy" as const, fromToken: "0xweth", fromAmount: "0.1", toToken: "0xtoken", toAmount: "10", valueUsd: 12, dex: null };
  provider.walletTrades.mockResolvedValueOnce({ trades: [trade], complete: false });
  const address = "0x848A5a211EA2ad7C69d61ce1922ba66dcCeBC16E";
  const [a, b] = await Promise.all([service.walletTrades(address, "8453"), service.walletTrades(address, "8453")]);
  expect(a).toEqual({ trades: [trade], complete: false }); expect(b).toEqual(a);
  expect(provider.walletTrades).toHaveBeenCalledTimes(1);
  // `before` is part of the cache identity: walking back is a different read.
  expect(provider.walletTrades).toHaveBeenCalledWith(address.toLowerCase(), "8453", undefined);
  await service.walletTrades(address, "8453", 1_700_000_000_000);
  expect(provider.walletTrades).toHaveBeenLastCalledWith(address.toLowerCase(), "8453", 1_700_000_000_000);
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
test("a failed trade read is unknown, never finished", async () => {
  const { service, provider } = setup();
  provider.walletTrades.mockRejectedValueOnce(new Error("429"));
  expect(await service.walletTrades("0x9ee71795738c982ff9500ecd7f1e2457c2f29770", "8453")).toEqual({ trades: [], complete: false });
});
test("wallet transfers cache per chain and never query an unindexed one", async () => {
  const { service, transfers } = setup();
  const row = { id: "token:0xaa", chain: "1", txHash: "0xaa", at: "2025-12-23T12:49:11Z", direction: "in" as const, token: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", amount: "1500000", decimals: 6, counterparty: "0x5babe600" };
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
test("onchain transfers find the newest active month and map in/out rows", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const original = globalThis.fetch;
  const urls: string[] = [];
  const ACTIVE = Date.parse("2026-09-11T04:16:11Z");
  const row = (attrs: Record<string, unknown>) => ({ id: String(attrs.tx_hash), attributes: attrs });
  globalThis.fetch = (async (url: string) => {
    const u = String(url);
    urls.push(u);
    const from = Number(new URL(u).searchParams.get("from")) * 1000;
    const to = Number(new URL(u).searchParams.get("to")) * 1000;
    // The window walk: an empty month is a miss, the active month holds the rows.
    const data = ACTIVE >= from && ACTIVE < to
      ? [
          row({ tx_hash: "0xaa", direction: "in", token_address: "0xDC17F9", amount_raw: "1500", block_timestamp: "2026-09-11T04:16:11Z", from_address: "0xABC", to_address: who, symbol: "USDT", decimals: 6 }),
          // Undecoded token: no decimals, so its base units cannot be printed.
          row({ tx_hash: "0xbb", direction: "out", token_address: "0xBEEF", amount_raw: "1", block_timestamp: "2026-09-10T04:16:11Z", from_address: who, to_address: "0xDEF", symbol: null, decimals: null }),
          // No symbol either: a row the UI could not label is dropped, not blanked.
          row({ tx_hash: "0xcc", direction: "in", token_address: "0xCAFE", amount_raw: "5", block_timestamp: "2026-09-10T04:00:00Z", from_address: "0xABC", to_address: who, symbol: null, decimals: 6 }),
        ]
      : [];
    return { ok: true, status: 200, json: async () => ({ data, meta: { next_cursor: null } }) } as any;
  }) as any;
  try {
    expect(await new OnchainTransfers("key").transfers(who, "56", Date.parse("2026-12-11T00:00:00Z"))).toEqual({
      rows: [{ id: "0xaa", chain: "56", txHash: "0xaa", at: "2026-09-11T04:16:11Z", direction: "in", token: "0xdc17f9", symbol: "USDT", amount: "1500", decimals: 6, counterparty: "0xabc" }],
      // Rows found: the past is not finished, the next open steps back one month.
      complete: false,
    });
    expect(urls[0]).toContain("/onchain/networks/bsc/wallets/");
    // Every request is a window, never a lone bound (rejected upstream), and
    // never wider than the 30 days the endpoint allows.
    for (const u of urls) {
      const q = new URL(u).searchParams;
      const span = Number(q.get("to")) - Number(q.get("from"));
      expect(q.get("from")).not.toBeNull();
      expect(span).toBeGreaterThan(0);
      expect(span).toBeLessThanOrEqual(30 * 86_400);
    }
    // A chain the onchain index does not map is never sent upstream as a path.
    urls.length = 0;
    expect(await new OnchainTransfers("key").transfers(who, "https://evil.test")).toEqual({ rows: [], complete: true });
    expect(urls).toEqual([]);
    // No movement in the whole lookback: nothing to list, and nothing to walk.
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ data: [], meta: { next_cursor: null } }) })) as any;
    expect(await new OnchainTransfers("key").transfers(who, "56", 1_600_000_000_000)).toEqual({ rows: [], complete: true });
  } finally {
    globalThis.fetch = original;
  }
});
test("onchain trades walk explicit windows and stop only on an empty lookback", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const original = globalThis.fetch;
  const urls: string[] = [];
  const NOW = Date.parse("2026-12-11T00:00:00Z");
  // Last trade ten weeks ago: outside the endpoint's default seven-day answer.
  const ACTIVE = NOW - 70 * 86_400_000;
  const trade = { id: "t1", attributes: { block_timestamp: new Date(ACTIVE).toISOString(), tx_hash: "0xab", kind: "buy", from_token_address: "0xWETH", from_token_amount: "0.1", to_token_address: "0xTOKEN", to_token_amount: "10", volume_in_usd: "12", pool_dex: "uniswap_v3" } };
  const quiet = async (url: string) => {
    const u = String(url);
    urls.push(u);
    const q = new URL(u).searchParams;
    const from = Number(q.get("from")) * 1000, to = Number(q.get("to")) * 1000;
    const data = ACTIVE >= from && ACTIVE < to ? [trade] : [];
    return { ok: true, status: 200, json: async () => ({ data, meta: { next_cursor: null } }) } as any;
  };
  globalThis.fetch = quiet as any;
  try {
    const provider = new CoinGeckoProvider({ get: (k: string) => (k === "COINGECKO_PRO_API_KEY" ? "pro-key" : undefined) } as any);
    const page = await provider.walletTrades(who, "8453", NOW);
    expect(page.trades.map((t) => [t.txHash, t.kind, t.chain])).toEqual([["0xab", "buy", "8453"]]);
    // The pool's DEX id rides along for the activity drawer; absent upstream means null.
    expect(page.trades[0].dex).toBe("uniswap_v3");
    // Rows found: the past is not finished, the next open steps back one window.
    expect(page.complete).toBe(false);
    // Every request is an explicit window, never a lone bound or wider than 30 days.
    for (const u of urls) {
      const q = new URL(u).searchParams;
      const span = Number(q.get("to")) - Number(q.get("from"));
      expect(q.get("from")).not.toBeNull();
      expect(q.get("to")).not.toBeNull();
      expect(span).toBeGreaterThan(0);
      expect(span).toBeLessThanOrEqual(30 * 86_400);
    }
    // The dormant month is reached by walking, not by asking for everything at once.
    expect(urls.length).toBeGreaterThan(1);
    // A chain the onchain index does not map is never sent upstream as a path.
    urls.length = 0;
    expect(await provider.walletTrades(who, "https://evil.test", NOW)).toEqual({ trades: [], complete: true });
    expect(urls).toEqual([]);
    // Two years without a trade: nothing to list, and the walk is finished.
    globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ data: [], meta: { next_cursor: null } }) })) as any;
    expect(await provider.walletTrades(who, "8453", NOW)).toEqual({ trades: [], complete: true });
  } finally { globalThis.fetch = original; }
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
      { value: "7", token: { address_hash: "0xcafe", symbol: "UND", name: "Undecoded", decimals: null, type: "ERC-20" } },
    ]),
  })) as any;
  try {
    expect(await new BlockscoutTokens().tokens(who, "1")).toEqual([
      { token: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", name: "Tether USD", decimals: 6, amount: "38817289", priceUsd: null, image: "https://img.test/usdt.png", liquidityUsd: null, volumeUsd24h: null, marketCapUsd: null, verified: false, marketIndexed: false },
    ]);
    expect(await new BlockscoutTokens().tokens(who, "https://evil.test")).toEqual([]);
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
test("blockscout NFT holdings keep ERC-721/1155 instances and normalize ipfs images", async () => {
  const who = "0x9ee71795738c982ff9500ecd7f1e2457c2f29770";
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    expect(String(url)).toContain(`/addresses/${who}/nft`);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          {
            id: "1",
            token: { address_hash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "Collection", symbol: "COL", type: "ERC-721" },
            token_instance: { image_url: "ipfs://QmHash" },
          },
          {
            id: "2",
            token: { address_hash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Multi", symbol: "MULTI", type: "ERC-1155" },
            token_instance: { metadata: { name: "Edition 2", image: "https://img.test/2.png" } },
          },
          { id: "3", token: { address_hash: "0xcccccccccccccccccccccccccccccccccccccccc", name: "Fungible", type: "ERC-20" } },
        ],
      }),
    } as any;
  }) as any;
  try {
    expect(await new BlockscoutTokens().nfts(who, "1")).toEqual([
      {
        contract: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        tokenId: "1",
        name: "Collection #1",
        image: "https://ipfs.io/ipfs/QmHash",
        collection: "Collection",
        symbol: "COL",
        type: "ERC-721",
      },
      {
        contract: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        tokenId: "2",
        name: "Edition 2",
        image: "https://img.test/2.png",
        collection: "Multi",
        symbol: "MULTI",
        type: "ERC-1155",
      },
    ]);
    expect(await new BlockscoutTokens().nfts(who, "56")).toEqual([]);
  } finally {
    globalThis.fetch = original;
  }
});
test("nft route validates chain against the indexed networks", async () => {
  for (const chain of ["56", "https://evil.test", "", "solana"]) {
    expect((await validate(plainToInstance(MarketWalletNftsQuery, { chain }))).length).toBeGreaterThan(0);
  }
  for (const chain of ["1", "8453", "42161"]) {
    expect((await validate(plainToInstance(MarketWalletNftsQuery, { chain }))).length).toBe(0);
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

test("an Explore-only CoinGecko id charts through the coin market_chart path", async () => {
  const original = global.fetch;
  const now = Date.now();
  const seen: string[] = [];
  global.fetch = jest.fn(async (url: string) => {
    seen.push(String(url));
    return { ok: true, status: 200, json: async () => ({ prices: [[now - 3_600_000, 10], [now - 1_800_000, 12], [now, 14]] }) };
  }) as any;
  try {
    const provider = new CoinGeckoProvider({ get: () => undefined } as any);
    const points = await provider.history("nvidia-xstock", now - 86_400_000, now);
    expect(seen[0]).toContain("/coins/nvidia-xstock/market_chart/range");
    expect(points.map(([, price]) => price)).toEqual([10, 12, 14]);
  } finally { global.fetch = original; }
});

test("CoinGecko keeps metadata-only SPL quotes and propagates verified", async () => {
  const original = global.fetch;
  const mint = "CqW2pd6dCPG9xKZfAsTovzDsMmAGKJSDBNcwM96ondo";
  global.fetch = (async (url: string) => {
    const u = String(url);
    if (u.includes("/onchain/networks/solana/tokens/multi/")) {
      return {
        ok: true, status: 200,
        json: async () => ({ data: [{ attributes: {
          address: mint, name: "iShares Core S&P 500 ETF (Ondo Tokenized)", symbol: "IVVon",
          image_url: "https://img.test/ivvon.png", price_usd: null,
          coingecko_coin_id: "ishares-core-s-p-500-etf-ondo-tokenized-etf",
          total_reserve_in_usd: "0", volume_usd: { h24: "0" }, market_cap_usd: null, fdv_usd: null,
        } }] }),
      } as any;
    }
    throw new Error(`unexpected ${u}`);
  }) as any;
  try {
    const provider = new CoinGeckoProvider({ get: (k: string) => (k === "COINGECKO_PRO_API_KEY" ? "pro-key" : undefined) } as any);
    const rows = await provider.quotes([`solana:${mint}`]);
    expect(rows).toEqual([expect.objectContaining({
      asset: `solana:${mint}`, address: mint, priceUsd: null,
      name: "iShares Core S&P 500 ETF (Ondo Tokenized)", symbol: "IVVon",
      image: "https://img.test/ivvon.png", marketIndexed: true, verified: true,
    })]);
  } finally {
    global.fetch = original;
  }
});

test("MarketService falls back to Jupiter token metadata for Solana mints CoinGecko misses", async () => {
  const { repo, provider, transfers } = setup();
  const mint = "CqW2pd6dCPG9xKZfAsTovzDsMmAGKJSDBNcwM96ondo";
  provider.quotes.mockResolvedValueOnce([]);
  const jupiter = {
    quotes: jest.fn(async (assets: string[]) => assets.map((asset) => ({
      asset, priceUsd: 696.18, name: "iShares Core S&P 500 ETF (Ondo Tokenized)", symbol: "IVVon",
      image: "https://img.test/ivvon.webp", address: mint, marketIndexed: false, verified: true,
      source: "jupiter-token", observedAt: Date.now(), stale: false,
    }))),
  };
  const service = new MarketService(repo as any, provider, transfers, transfers, jupiter as any);
  const result = await service.quotes([`solana:${mint}`]);
  expect(jupiter.quotes).toHaveBeenCalledWith([`solana:${mint}`]);
  expect(result.quotes).toEqual([expect.objectContaining({
    asset: `solana:${mint}`, priceUsd: 696.18, name: "iShares Core S&P 500 ETF (Ondo Tokenized)", symbol: "IVVon",
    source: "jupiter-token", marketIndexed: true, verified: true,
  })]);
});

test("MarketService overwrites an unusable persisted quote with the provider's no-market answer", async () => {
  const { repo, provider, transfers, cache } = setup();
  const mint = "GQuWniZTy4kJca88NzVM2bxtjvkorTQjX29FBcGQcnkM";
  const asset = `solana:${mint}`;
  cache.set(`quote:${asset}`, { at: Date.now(), value: { asset, address: mint, priceUsd: null, name: "", symbol: "", source: "jupiter-token", observedAt: Date.now() } });
  provider.quotes.mockImplementation(async (assets: string[]) => assets.includes(asset) ? [] : assets.map(quote));
  const jupiter = { quotes: jest.fn(async () => []) };
  const service = new MarketService(repo as any, provider, transfers, transfers, jupiter as any);
  const result = await service.quotes([asset, "coin:sol"]);
  expect(result.missing).toEqual([]);
  expect(result.quotes).toEqual(expect.arrayContaining([
    expect.objectContaining({ asset, marketIndexed: true, verified: false, priceUsd: null }),
    expect.objectContaining({ asset: "coin:sol", priceUsd: 100 }),
  ]));
  expect(cache.get(`quote:${asset}`).value).toMatchObject({ marketIndexed: true, verified: false });
});

test("MarketService fills an unpriced CoinGecko SPL quote from Jupiter", async () => {
  const { repo, provider, transfers } = setup();
  const mint = "CqW2pd6dCPG9xKZfAsTovzDsMmAGKJSDBNcwM96ondo";
  const quote = (priceUsd: number | null) => ({
    asset: `solana:${mint}`, address: mint, priceUsd,
    name: "iShares Core S&P 500 ETF (Ondo Tokenized)", symbol: "IVVon",
    image: "https://img.test/ivvon.png", marketIndexed: true, verified: true,
    source: "coingecko-onchain", observedAt: Date.now(), stale: false,
  });
  provider.quotes.mockResolvedValueOnce([quote(null)] as any);
  const jupiter = {
    quotes: jest.fn(async (assets: string[]) => assets.map((asset) => ({
      ...quote(696.18), asset, source: "jupiter-token", marketIndexed: false,
    }))),
  };
  const service = new MarketService(repo as any, provider, transfers, transfers, jupiter as any);
  const result = await service.quotes([`solana:${mint}`]);
  expect(jupiter.quotes).toHaveBeenCalledWith([`solana:${mint}`]);
  expect(result.quotes[0]).toMatchObject({
    asset: `solana:${mint}`, priceUsd: 696.18, symbol: "IVVon", verified: true,
  });
});
