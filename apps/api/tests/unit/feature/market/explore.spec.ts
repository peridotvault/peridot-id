import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CoinGeckoProvider } from '../../../../src/integrations/market/coingecko-provider';
import { exploreAsset, exploreDetail, primaryChain, xstockMetadata } from '../../../../src/integrations/market/explore-provider';
import { ExploreAssetParams, ExploreQuery } from '../../../../src/modules/money/schemas/market/market.dto';
import { MarketService } from '../../../../src/modules/money/services/market/market.service';
const raw = { id: 'nvidia-xstock', name: 'NVIDIA xStock', symbol: 'nvdax', current_price: 12, market_cap: null, total_volume: 50, price_change_percentage_24h: -2, last_updated: '2026-12-15T00:00:00Z' };
const detail = { ...raw, categories: ['BackedFi xStocks Ecosystem', 'Tokenized Stocks'], platforms: { solana: 'MintExactCase' }, links: { homepage: ['javascript:bad'] }, market_data: {}, description: { en: '<p>Tracker certificate</p>' } };
const setup = () => {
  const cache = new Map<string, any>();
  const repo = { get: jest.fn(async (key: string) => cache.get(key) ?? null), put: jest.fn(async (key: string, value: unknown, at: number) => { cache.set(key, { value, at }); }) };
  const provider = { name: 'test', quotes: jest.fn(), history: jest.fn(), walletTrades: jest.fn(),
    explore: jest.fn(async () => ({ items: [exploreAsset(raw)!], page: 1, hasMore: true, fetchedAt: Date.now(), stale: false })), exploreDetail: jest.fn() };
  const service = new MarketService(repo as any, provider, {} as any, {} as any);
  return { service, repo, provider, cache };
};
test('explore queries are bounded and cannot select arbitrary upstream paths', async () => {
  expect(await validate(plainToInstance(ExploreQuery, { scope: 'xstocks', page: '2', order: 'volume_desc' }))).toHaveLength(0);
  expect(await validate(plainToInstance(ExploreQuery, { order: 'trending' }))).toHaveLength(0);
  expect(await validate(plainToInstance(ExploreQuery, { order: 'losers' }))).toHaveLength(0);
  for (const q of [{ scope: 'http://internal' }, { page: 0 }, { page: 1001 }, { order: 'evil' }, { q: 'x'.repeat(65) }, { q: 'x\n' }]) {
    expect((await validate(plainToInstance(ExploreQuery, q))).length).toBeGreaterThan(0);
  }
  expect((await validate(plainToInstance(ExploreAssetParams, { id: '../secrets' }))).length).toBeGreaterThan(0);
});
test('null market values stay unknown and URLs cannot execute script', () => {
  expect(exploreAsset({ ...raw, image: 'javascript:bad' })).toMatchObject({ marketCapUsd: null, image: null, change24h: -2 });
  expect(exploreAsset({ ...raw, id: '../bad' })).toBeNull();
  expect(exploreDetail(detail, raw.id)).toMatchObject({ website: null, description: 'Tracker certificate', isXstock: true, instrument: 'tokenized-stock' });
  expect(exploreDetail({ ...detail, categories: ['Tokenized Exchange-Traded Funds (ETFs)', 'BackedFi xStocks Ecosystem'] }, raw.id).instrument).toBe('tokenized-etf');
});
test('issuer enrichment requires identity matching, not just a matching ticker', () => {
  const coin = exploreDetail(detail, raw.id);
  const issuer = { name: raw.name, symbol: 'NVDAx', coingeckoId: null, deployments: [{ network: 'Solana', address: 'MintExactCase' }], underlying: { symbol: 'NVDA', currency: 'USD' } };
  expect(xstockMetadata(issuer, coin)).toMatchObject({ underlyingSymbol: 'NVDA', verifiedBy: 'contract' });
  expect(xstockMetadata({ ...issuer, deployments: [{ network: 'Solana', address: 'mintexactcase' }] }, coin)).toBeUndefined();
  expect(xstockMetadata({ ...issuer, coingeckoId: 'another-coin' }, coin)).toBeUndefined();
  expect(xstockMetadata({ ...issuer, deployments: [], coingeckoId: raw.id }, coin)?.verifiedBy).toBe('coingecko-id');
});
test('catalog reads coalesce and persist across service instances', async () => {
  const { service, repo, provider } = setup();
  const query = plainToInstance(ExploreQuery, { scope: 'xstocks' });
  const [a, b] = await Promise.all([service.explore(query), service.explore(query)]);
  expect(a).toEqual(b); expect(provider.explore).toHaveBeenCalledTimes(1);
  await new MarketService(repo as any, provider, {} as any, {} as any).explore(query);
  expect(provider.explore).toHaveBeenCalledTimes(1);
  await expect(service.explore(plainToInstance(ExploreQuery, { scope: 'stocks', q: 'apple' }))).rejects.toThrow('All category');
});
test('outages preserve source age, mark stale data, and do not fabricate an empty market', async () => {
  const { service, cache, provider } = setup();
  const query = plainToInstance(ExploreQuery, {});
  const old = Date.now() - 600000;
  cache.set('explore:v1:all:market_cap_desc:1:', { at: old, value: { items: [exploreAsset(raw)!], page: 1, hasMore: false, fetchedAt: old, stale: false } });
  provider.explore.mockRejectedValue(new Error('429'));
  expect(await service.explore(query)).toMatchObject({ fetchedAt: old, stale: true });
  await expect(service.explore(plainToInstance(ExploreQuery, { page: 2 }))).rejects.toThrow('unavailable');
});
test('provider uses verified category IDs and Pro headers without leaking them to xStocks', async () => {
  const original = global.fetch;
  const calls: { url: string; options: any }[] = [];
  global.fetch = jest.fn(async (url: string, options: any) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, json: async () => url.includes('/coins/markets') ? [raw] : url.includes('api.xstocks.fi') ? { name: raw.name, symbol: 'NVDAx', coingeckoId: raw.id } : detail };
  }) as any;
  try {
    const provider = new CoinGeckoProvider({ get: (key: string) => key === 'COINGECKO_PRO_API_KEY' ? 'secret-test-key' : undefined } as any);
    const page = await provider.explore('xstocks', 2, 'market_cap_desc', '');
    expect(page.items[0]?.id).toBe(raw.id);
    expect(new URL(calls[0].url).searchParams.get('category')).toBe('xstocks-ecosystem');
    expect(new URL(calls[0].url).searchParams.get('page')).toBe('2');
    expect(calls[0].options.headers['x-cg-pro-api-key']).toBe('secret-test-key');
    expect((await provider.exploreDetail(raw.id)).issuer?.verifiedBy).toBe('coingecko-id');
    expect(calls.find((c) => c.url.includes('api.xstocks.fi'))?.options.headers).toBeUndefined();
    expect(calls.every((c) => !c.url.includes('secret-test-key'))).toBe(true);
  } finally { global.fetch = original; }
});
test('empty search does not accidentally request the unfiltered market', async () => {
  const original = global.fetch;
  const mock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ coins: [] }) }));
  global.fetch = mock as any;
  try {
    const provider = new CoinGeckoProvider({ get: () => undefined } as any);
    expect((await provider.explore('all', 1, 'market_cap_desc', 'nothing')).items).toEqual([]);
    expect(mock).toHaveBeenCalledTimes(1);
  } finally { global.fetch = original; }
});

test('primary chain prefers wallet-known networks and names native chains', () => {
  expect(primaryChain({ id: 'bitcoin', platforms: {} })).toBe('Bitcoin');
  expect(primaryChain({ id: 'nvidia-xstock', platforms: { 'arbitrum-one': '0x1', solana: 'mint' } })).toBe('Solana');
  expect(primaryChain({ id: 'nvidia-bstocks', platforms: { 'binance-smart-chain': '0x1' } })).toBe('BNB Chain');
  expect(primaryChain({ id: 'some-token', platforms: { 'weird-chain': '0x1' } })).toBe('Weird Chain');
});
test('trending keeps upstream order and losers rank the largest assets ascending', async () => {
  const original = global.fetch;
  const rawFor = (id: string, change: number | null) => ({ id, name: id, symbol: id, current_price: 1, market_cap: 10, total_volume: 5, price_change_percentage_24h: change, sparkline_in_7d: { price: [1, 2] } });
  const list = [
    { id: 'bitcoin', platforms: {} },
    { id: 'nvidia-xstock', platforms: { solana: 'mint' } },
  ];
  let markets = 0;
  global.fetch = jest.fn(async (url: string) => {
    const u = String(url);
    let body: unknown;
    if (u.includes('/search/trending')) body = { coins: [{ item: { id: 'nvidia-xstock' } }, { item: { id: 'bitcoin' } }] };
    else if (u.includes('/coins/list')) body = list;
    else if (u.includes('/coins/markets')) {
      markets++;
      body = new URL(u).searchParams.has('ids')
        ? [rawFor('bitcoin', 1), rawFor('nvidia-xstock', -2)]
        : [rawFor('b', 2), rawFor('a', -10), rawFor('c', null), rawFor('d', -1), rawFor('e', 0), rawFor('f', 5)];
    } else body = {};
    return { ok: true, status: 200, json: async () => body };
  }) as any;
  try {
    const provider = new CoinGeckoProvider({ get: () => undefined } as any);
    const trending = await provider.explore('all', 1, 'trending', '');
    expect(trending.items.map((i) => i.id)).toEqual(['nvidia-xstock', 'bitcoin']);
    expect(trending.items.map((i) => i.chain)).toEqual(['Solana', 'Bitcoin']);
    const losers = await provider.explore('all', 1, 'losers', '');
    expect(losers.items.map((i) => i.id)).toEqual(['a', 'd', 'e', 'b', 'f']);
    expect(losers.items).toHaveLength(5);
    expect(markets).toBe(2);
  } finally { global.fetch = original; }
});

test('explore detail carries per-platform contract decimals', () => {
  const row = {
    ...detail,
    platforms: { solana: 'MintSolana', 'binance-smart-chain': '0x1111111111111111111111111111111111111111' },
    detail_platforms: {
      solana: { decimal_place: 8 },
      'binance-smart-chain': { decimal_place: 18 },
    },
  };
  const coin = exploreDetail(row, raw.id);
  expect(coin.contracts).toEqual([
    { network: 'solana', address: 'MintSolana', decimals: 8 },
    { network: 'binance-smart-chain', address: '0x1111111111111111111111111111111111111111', decimals: 18 },
  ]);
});
