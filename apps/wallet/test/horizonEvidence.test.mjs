import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { horizonEvidence, benchmarkMoments, classResearch } from '../src/feat/chain/utils/horizonEvidence.ts';
import { classModel, classifyStandard, simulateClassModel } from '../src/feat/chain/utils/assetStandards.ts';
import { ANNUAL_BENCHMARKS } from '../src/feat/chain/utils/annualBenchmarks.ts';
import { CRYPTO_BASKET_MONTHLY } from '../src/feat/chain/utils/cryptoBasketMonthly.ts';
import { EQUITY_MID_MONTHLY, LEVERAGED_MONTHLY } from '../src/feat/chain/utils/marketProxiesMonthly.ts';

describe('research holding-period evidence', () => {
  it('keeps a complete dated source window, including bad years', () => {
    assert.equal(ANNUAL_BENCHMARKS.length, 54);
    assert.equal(ANNUAL_BENCHMARKS[0].year, 1972);
    assert.equal(ANNUAL_BENCHMARKS.at(-1).year, 2025);
    assert.equal(ANNUAL_BENCHMARKS.find((r) => r.year === 1981).gold, -0.326);
  });
  it('does not promise positive gold returns after a decade', () => {
    const s = horizonEvidence('gold', 10);
    assert.equal(s.count, 45);
    assert.equal(s.losses, 10);
    assert.equal(s.worst.start, 1988);
    assert.equal(s.worst.end, 1997);
    assert.ok(Math.abs(s.worst.value - (-0.4005735390961369)) < 1e-12);
    assert.ok(s.low < 0);
    assert.ok(s.low <= s.median && s.median <= s.high);
  });
  it('calculates each horizon from observed compounded windows', () => {
    assert.equal(horizonEvidence('gold', 1).losses, 19);
    assert.equal(horizonEvidence('gold', 3).count, 52);
    assert.equal(horizonEvidence('gold', 5).count, 50);
    assert.equal(horizonEvidence('etf', 10).losses, 2);
    assert.ok(Math.abs(horizonEvidence('etf', 10).worst.value + 0.12785346845413825) < 1e-12);
  });
  it('uses a major-crypto basket proxy for cryptoLarge/cryptoEtf and leaves other tiers unestimated', () => {
    assert.equal(CRYPTO_BASKET_MONTHLY.length, 146);
    assert.equal(CRYPTO_BASKET_MONTHLY[0].month, '2014-10');
    assert.equal(CRYPTO_BASKET_MONTHLY.at(-1).month, '2026-11');
    const s = horizonEvidence('cryptoLarge', 10);
    assert.equal(s.count, 26);
    assert.equal(s.losses, 0);
    assert.ok(s.low > 0 && s.low <= s.median && s.median <= s.high);
    assert.ok(horizonEvidence('cryptoLarge', 1).losses > 0);
    assert.equal(horizonEvidence('cryptoEtf', 1).count, 134);
    const m = benchmarkMoments('cryptoLarge');
    assert.ok(m.volatility > 0.5 && m.volatility < 1.2);
    assert.ok(classModel([{ key: 'cryptoLarge', weight: 1 }]));
    assert.ok(classModel([{ key: 'cryptoEtf', weight: 1 }]));
    const mid1 = horizonEvidence('cryptoMid', 1);
    const micro1 = horizonEvidence('cryptoMicro', 1);
    assert.ok(mid1.count > 2000 && micro1.count > 4000);
    assert.ok(mid1.losses > 0 && micro1.losses > mid1.losses);
    assert.equal(horizonEvidence('cryptoMicro', 10).count, 641);
    assert.ok(horizonEvidence('cryptoMicro', 10).losses > 0);
    assert.ok(benchmarkMoments('cryptoSmall').volatility > benchmarkMoments('cryptoLarge').volatility);
    assert.ok(classModel([{ key: 'cryptoSmall', weight: 1 }]));
    assert.equal(horizonEvidence('stable', 10), null);
    assert.equal(horizonEvidence('gold', 0), null);
  });
  it('adds sourced monthly proxies for mid-cap equities and leveraged/inverse funds', () => {
    assert.equal(EQUITY_MID_MONTHLY.length, 318);
    assert.equal(horizonEvidence('equityMid', 10).count, 198);
    assert.equal(horizonEvidence('equityMid', 1).losses, 79);
    assert.ok(benchmarkMoments('equityMid').annualReturn > 0);
    assert.ok(classModel([{ key: 'equityMid', weight: 1 }]));
    assert.equal(LEVERAGED_MONTHLY.length, 201);
    assert.equal(horizonEvidence('leveraged', 10).count, 81);
    assert.equal(horizonEvidence('leveraged', 10).losses, 81);
    // Leveraged funds stay outside the buy-and-hold simulation model.
    assert.equal(classModel([{ key: 'leveraged', weight: 1 }]), null);
  });
  it('does not invent diversification between classes sharing the same benchmark', () => {
    const one = classModel([{ key: 'equityLarge', weight: 1 }]);
    const split = classModel([{ key: 'equityLarge', weight: 0.5 }, { key: 'etf', weight: 0.5 }]);
    assert.equal(one.volatility, split.volatility);
    assert.equal(one.annualReturn, split.annualReturn);
  });
  it('keeps daily-reset products outside a buy-and-hold Gaussian model', () => {
    assert.equal(classifyStandard({ symbol: 'TQQQ' }), 'leveraged');
    assert.equal(classifyStandard({ symbol: 'SQQQ' }), 'leveraged');
    assert.equal(classModel([{ key: 'leveraged', weight: 1 }]), null);
    assert.ok(classResearch('leveraged').sources.some((s) => s.url.includes('sec.gov')));
    assert.equal(simulateClassModel({ total: 100, monthly: 0, months: 12, start: 0, model: null }), null);
  });
});
