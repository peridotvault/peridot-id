import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeExplore } from '../src/feat/explore/utils/feed.ts';
import { exploreCoin } from '../src/feat/explore/utils/coin.ts';
import { historyAsset } from '../src/feat/chain/utils/coins.ts';
const row = (id, change24h, marketCapUsd = 100) => ({ id, change24h, marketCapUsd, volumeUsd24h: 50 });
describe('Explore feed', () => {
  it('deduplicates repeated coins on paginated, changing upstream pages', () => {
    const merged = mergeExplore([row('same', 1), row('old', 0)], [row('same', 2), row('new', 3)]);
    assert.equal(merged.length, 3);
    assert.equal(merged.find((r) => r.id === 'same').change24h, 2);
  });
  it('builds an unheld coin that charts by its CoinGecko id', () => {
    const coin = exploreCoin({ id: 'nvidia-xstock', symbol: 'nvdax', name: 'NVIDIA xStock', image: null, priceUsd: 12, marketCapUsd: null, volumeUsd24h: 50, change24h: -2, change7d: null, rank: 1, updatedAt: null, sparkline: [], chain: 'Solana' });
    assert.equal(coin.key, 'explore:nvidia-xstock');
    assert.equal(coin.raw, '0');
    assert.deepEqual(coin.holdings, []);
    assert.equal(historyAsset(coin), 'nvidia-xstock');
  });
});
