import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { rwaDetail, rwaMarket, rwaPage, solanaPools, solanaTokenMarket } from '../../../../src/integrations/market/rwa-provider';
import { MarketService } from '../../../../src/modules/money/services/market/market.service';
import { RwaListQuery, RwaParams, SolanaMintParams } from '../../../../src/modules/money/schemas/market/market.dto';

const MINT = '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN';
const raw = {
  id: 'nvidia', symbol: 'nvda', name: 'NVIDIA', asset_type: 'stock', image: 'javascript:bad',
  tokenized_market_data: { current_price: 180, market_cap: 4e12, total_volume: 2e9, price_change_percentage_24h: 1.5, last_updated: '2026-12-15T00:00:00Z', sparkline_in_7d: { price: [1, -2, 3, 'x', 4] } },
};
const detailRaw = {
  ...raw,
  tokens: [
    { id: 'nvidia-xstock', symbol: 'nvdax', name: 'NVIDIA xStock', platforms: { solana: MINT, ethereum: '0xabc' }, issuer_details: { id: 'backed', name: 'Backed' } },
    { id: '../bad', symbol: 'x', name: 'bad' },
    { id: 'nvidia-token', symbol: 'nvdaon', name: 'NVIDIA on', platforms: {} },
  ],
};
const poolsRaw = {
  data: [
    { id: 'p1', attributes: { address: MINT, name: 'NVDAx / USDC', reserve_in_usd: '10', volume_usd: { h24: '5' }, transactions: { h24: { buys: 2, sells: 3 } }, price_change_percentage: { h24: '-1.2' } }, relationships: { dex: { data: { id: 'raydium' } } } },
    { id: 'p2', attributes: { address: 'not-a-mint', name: 'bad' } },
  ],
  included: [{ id: 'raydium', type: 'dex', attributes: { name: 'Raydium' } }],
};
const infoRaw = { data: { attributes: { holders: { count: 1200, distribution_percentage: { top_10: 55.5 } }, gt_score: 72.4, mint_authority: 'yes', freeze_authority: 'no' } } };

test('RWA ids and Solana mints are validated before reaching an upstream path', async () => {
  expect(await validate(plainToInstance(RwaListQuery, { page: '2' }))).toHaveLength(0);
  for (const q of [{ page: 0 }, { page: 11 }, { page: 'x' }]) expect((await validate(plainToInstance(RwaListQuery, q))).length).toBeGreaterThan(0);
  expect(await validate(plainToInstance(RwaParams, { id: 'nvidia' }))).toHaveLength(0);
  expect((await validate(plainToInstance(RwaParams, { id: '../secrets' }))).length).toBeGreaterThan(0);
  expect(await validate(plainToInstance(SolanaMintParams, { mint: MINT }))).toHaveLength(0);
  expect((await validate(plainToInstance(SolanaMintParams, { mint: 'bad' }))).length).toBeGreaterThan(0);
});

test('RWA mappers drop unknown values and unsafe URLs', () => {
  expect(rwaMarket(raw)).toMatchObject({ id: 'nvidia', assetType: 'stock', image: null, priceUsd: 180, marketCapUsd: 4e12, change24h: 1.5, sparkline: [1, 3, 4] });
  expect(rwaMarket({ ...raw, id: '../bad' })).toBeNull();
  expect(rwaMarket({ ...raw, asset_type: 'other' })).toBeNull();
  expect(rwaPage([raw, { id: 'bad' }], 1, 100)).toMatchObject({ page: 1, hasMore: false });
  expect(rwaPage([raw], 1, 1).hasMore).toBe(true);

  const detail = rwaDetail(detailRaw, 'nvidia');
  expect(detail.tokens.map((t) => t.id)).toEqual(['nvidia-xstock', 'nvidia-token']);
  expect(detail.tokens[0]).toMatchObject({ issuerId: 'backed', issuerName: 'Backed', solanaMint: MINT, chain: 'Solana', priceUsd: null });
  expect(detail.tokens[1].solanaMint).toBeNull();
  expect(() => rwaDetail({ ...detailRaw, id: 'tesla' }, 'nvidia')).toThrow();
});

test('Solana pool and holder data are bounded and mapped', () => {
  expect(solanaPools(poolsRaw)).toEqual([{ address: MINT, name: 'NVDAx / USDC', dex: 'Raydium', liquidityUsd: 10, volumeUsd24h: 5, buys24h: 2, sells24h: 3, change24h: -1.2 }]);
  expect(solanaTokenMarket(MINT, poolsRaw, infoRaw)).toMatchObject({ mint: MINT, holders: 1200, top10Share: 55.5, gtScore: 72.4, mintAuthority: true, freezeAuthority: false });
  expect(() => solanaTokenMarket('bad', poolsRaw, infoRaw)).toThrow();
});

test('RWA service caches reads and fails when the provider lacks the capability', async () => {
  const cache = new Map<string, any>();
  const repo = { get: jest.fn(async (key: string) => cache.get(key) ?? null), put: jest.fn(async (key: string, value: unknown, at: number) => { cache.set(key, { value, at }); }) };
  const page = rwaPage([raw], 1, 100);
  const provider = { name: 'test', quotes: jest.fn(), history: jest.fn(), walletTrades: jest.fn(), rwaMarkets: jest.fn(async () => page) };
  const service = new MarketService(repo as any, provider, {} as any, {} as any);
  await service.rwaList(1);
  await service.rwaList(1);
  expect(provider.rwaMarkets).toHaveBeenCalledTimes(1);
  await expect(service.rwaDetail('nvidia')).rejects.toThrow();
  await expect(service.solanaTokenMarket(MINT)).rejects.toThrow();
});
