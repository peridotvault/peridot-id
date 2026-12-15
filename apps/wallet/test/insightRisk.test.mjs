import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bucketOf, portfolioMarketRisk } from '../src/feat/chain/utils/insight.ts';
import { holdingsBackcast } from '../src/feat/chain/utils/insightSimulation.ts';
const DAY = 86_400_000;
const start = Date.UTC(2026, 0, 1);
const prices = (before, after) => Array.from({ length: 60 }, (_, i) => [start + i * DAY, i < 30 ? before : after]);

describe('instrument and portfolio risk', () => {
  it('does not classify AVAX or SNX as equity based on the final letter', () => {
    assert.equal(bucketOf({ symbol: 'AVAX', name: 'Avalanche' }), 'Crypto');
    assert.equal(bucketOf({ symbol: 'SNX', name: 'Synthetix' }), 'Crypto');
    assert.equal(bucketOf({ symbol: 'AAPLx', name: 'Apple' }), 'Stocks');
    assert.equal(bucketOf({ symbol: 'OTHERx', name: 'Other xStock' }), 'Stocks');
  });

  it('uses current scenario weights including cash rather than averaging asset scores', () => {
    const result = portfolioMarketRisk({ cashWeight: 0.8, assets: [{ weight: 0.2, prices: prices(100, 50) }] });
    assert.ok(Math.abs(result.es95 - 0.1) < 1e-12);
    assert.equal(result.score, 7);
    const hedge = portfolioMarketRisk({ cashWeight: 0, assets: [{ weight: 0.5, prices: prices(100, 50) }, { weight: 0.5, prices: prices(100, 150) }] });
    assert.equal(hedge.es95, 0);
    assert.equal(hedge.score, 1);
  });

  it('rejects incomplete weights, missing prices and cash-only false market ratings', () => {
    assert.equal(portfolioMarketRisk({ cashWeight: 0, assets: [{ weight: 0.8, prices: prices(100, 50) }] }), null);
    assert.equal(portfolioMarketRisk({ cashWeight: 0, assets: [{ weight: 1, prices: [] }] }), null);
    assert.equal(portfolioMarketRisk({ cashWeight: 1, assets: [] }), null);
  });

  it('backcasts only common closes; a missing quote is not filled with a nearby price', () => {
    const assets = [{ units: 2, prices: [{ t: start, value: 10 }, { t: start + DAY, value: 20 }] },
      { units: 3, prices: [{ t: start + DAY, value: 5 }] }];
    assert.deepEqual(holdingsBackcast(assets, 100), [{ t: start + DAY, value: 155 }]);
    assert.deepEqual(holdingsBackcast([...assets, { units: 1, prices: [] }], 0), []);
  });
});
