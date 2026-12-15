import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ASSET_STANDARDS, classifyStandard, classModel, simulateClassModel, standardReturn } from '../src/feat/chain/utils/assetStandards.ts';

describe('class-based planning presets', () => {
  it('maps crypto cap boundaries and does not substitute FDV or stale data', () => {
    assert.equal(classifyStandard({ symbol: 'BTC', marketCapUsd: 10e9 }), 'cryptoLarge');
    assert.equal(classifyStandard({ symbol: 'AVAX', marketCapUsd: 1e9 }), 'cryptoMid');
    assert.equal(classifyStandard({ symbol: 'ABC', marketCapUsd: 100e6 }), 'cryptoSmall');
    assert.equal(classifyStandard({ symbol: 'ABC', marketCapUsd: 1e6 }), 'cryptoMicro');
    assert.equal(classifyStandard({ symbol: 'BTC' }), null);
    assert.equal(classifyStandard({ symbol: 'ABC', marketCapUsd: 10e9, stale: true }), null);
    assert.equal(classifyStandard({ symbol: 'ABC', marketCapUsd: NaN }), null);
  });
  it('requires underlying company capitalization for tokenized equity', () => {
    assert.equal(classifyStandard({ symbol: 'AAPLx', marketCapUsd: 100e9 }), null);
    assert.equal(classifyStandard({ symbol: 'AAPLx', companyMarketCapUsd: 200e9 }), 'equityLarge');
    assert.equal(classifyStandard({ symbol: 'AAPLx', companyMarketCapUsd: 2e9 }), 'equityMid');
    assert.equal(classifyStandard({ symbol: 'AAPLx', companyMarketCapUsd: 300e6 }), 'equitySmall');
  });
  it('does not assume all stablecoins or ETFs share one mechanism', () => {
    assert.equal(classifyStandard({ symbol: 'USDC' }), 'stable');
    assert.equal(classifyStandard({ symbol: 'USDE' }), null);
    assert.equal(classifyStandard({ symbol: 'SPYx' }), 'etf');
    assert.equal(classifyStandard({ symbol: 'CMC20', name: 'CoinMarketCap 20 Index' }), 'cryptoEtf');
    assert.equal(classifyStandard({ symbol: 'CMC20' }), 'cryptoEtf');
    assert.equal(classifyStandard({ name: 'Leveraged ETF' }), 'leveraged');
    assert.equal(ASSET_STANDARDS.stable.annualReturn, 0);
  });
  it('shows cumulative returns at each horizon, not an annual rate multiplied by years', () => {
    assert.ok(standardReturn('cryptoLarge', 10) > 0);
    assert.ok(standardReturn('cryptoSmall', 10) > 0);
    assert.ok(standardReturn('cryptoMicro', 10) > 0);
    assert.ok(ASSET_STANDARDS.cryptoMid.volatility > ASSET_STANDARDS.cryptoLarge.volatility);
    assert.ok(standardReturn('cryptoEtf', 10) > 0);
    assert.ok(standardReturn('equityMid', 10) > 0);
    assert.equal(standardReturn('stable', 10), null);
    assert.equal(standardReturn('cash', 10), 0);
    assert.ok(standardReturn('gold', 10) > 0);
  });
  it('aggregates weights once per class and refuses incomplete coverage', () => {
    const a = classModel([{ key: 'gold', weight: 0.5 }, { key: 'cash', weight: 0.5 }]);
    assert.equal(a.annualReturn, ASSET_STANDARDS.gold.annualReturn / 2);
    assert.ok(Math.abs(a.volatility - ASSET_STANDARDS.gold.volatility / 2) < 1e-12);
    assert.equal(a.risk, 4);
    assert.deepEqual(classModel([{ key: 'gold', weight: 0.2 }, { key: 'gold', weight: 0.8 }]), classModel([{ key: 'gold', weight: 1 }]));
    assert.equal(classModel([{ key: 'cash', weight: 0.8 }]), null);
  });
  it('simulates reproducibly from class parameters with no asset history', () => {
    const input = { total: 1000, monthly: 0, months: 120, start: 0, model: classModel([{ key: 'gold', weight: 1 }]) };
    const result = simulateClassModel(input);
    assert.deepEqual(result, simulateClassModel(input));
    assert.equal(result.path.length, 121);
    assert.ok(result.path.slice(1).some((p, i) => p.value < result.path[i].value));
    assert.ok(result.band.at(-1).low < result.band.at(-1).high);
    const cash = simulateClassModel({ ...input, monthly: 100, model: classModel([{ key: 'cash', weight: 1 }]) });
    assert.equal(cash.path.at(-1).value, 13000);
    assert.equal(cash.band.at(-1).high, 13000);
    assert.equal(simulateClassModel({ ...input, model: null }), null);
  });
});

describe('history-implied planning model', () => {
  it('keeps volatility and assumes neutral drift from daily closes', async () => {
    const { historyModelFromSeries } = await import('../src/feat/chain/utils/assetStandards.ts');
    const day = 86_400_000;
    const rising = Array.from({ length: 120 }, (_, i) => ({ t: i * day, value: 100 * 1.001 ** i }));
    const model = historyModelFromSeries(rising);
    // Median log drift is zero regardless of the recent trend.
    assert.ok(Math.abs(Math.log1p(model.annualReturn) - model.volatility ** 2 / 2) < 1e-9);
    assert.ok(model.volatility < 1e-9);
    const flat = Array.from({ length: 120 }, (_, i) => ({ t: i * day, value: 100 }));
    assert.equal(historyModelFromSeries(flat).annualReturn, 0);
    assert.equal(historyModelFromSeries(flat).volatility, 0);
    // Volatile path: log drift must equal mean log return (arithmetic
    // annual return covers the variance the simulator then subtracts).
    let value = 100;
    const wave = [{ t: 0, value }];
    for (let i = 1; i <= 60; i++) { value *= i % 2 ? 1.01 : 1 / 1.01; wave.push({ t: i * day, value }); }
    const volModel = historyModelFromSeries(wave);
    const logSd = Math.log(1.01);
    const expectedVol = Math.sqrt((60 / 59) * logSd ** 2 * 365);
    assert.ok(Math.abs(volModel.volatility - expectedVol) < 1e-9);
    assert.ok(Math.abs(Math.log1p(volModel.annualReturn) - volModel.volatility ** 2 / 2) < 1e-9);
    const simWave = simulateClassModel({ total: 1000, monthly: 0, months: 120, start: 0, model: volModel });
    assert.ok(simWave && simWave.path.at(-1).value / 1000 > 0.02);
    assert.equal(historyModelFromSeries(rising.slice(0, 20)), null);
    assert.equal(historyModelFromSeries([]), null);
    // A short crash window is bounded instead of annualising to -100%/yr.
    const crash = Array.from({ length: 35 }, (_, i) => ({ t: i * day, value: 100 * (i < 30 ? 0.9 ** i : 0.001 * 0.9 ** i) }));
    const crashModel = historyModelFromSeries(crash);
    assert.ok(crashModel && crashModel.annualReturn > -1);
    assert.ok(crashModel.volatility <= 1.5);
    assert.ok(Math.abs(Math.log1p(crashModel.annualReturn) - crashModel.volatility ** 2 / 2) < 1e-9);
  });

  it('resolves per-class models and guards a zeroed simulation', async () => {
    const { resolveClassModels, portfolioModelFromClasses, historyModelFromSeries } = await import('../src/feat/chain/utils/assetStandards.ts');
    const day = 86_400_000;
    const series = Array.from({ length: 120 }, (_, i) => ({ t: i * day, value: 100 * 1.0005 ** i }));
    const classes = resolveClassModels(
      [{ key: 'cryptoMid', weight: 0.7 }, { key: 'stable', weight: 0.2 }, { key: 'cryptoEtf', weight: 0.1 }],
      {},
    );
    assert.ok(classes.every((c) => c.source === 'benchmark'));
    assert.ok(classes.every((c) => Number.isFinite(c.annualReturn)));
    assert.ok(Number.isFinite(portfolioModelFromClasses(classes, series).annualReturn));
    assert.equal(resolveClassModels([{ key: 'cryptoLarge', weight: 1 }], {})[0].source, 'benchmark');
    // Leveraged/inverse stays out of the simulation model even with history.
    assert.equal(resolveClassModels([{ key: 'leveraged', weight: 1 }], { leveraged: series }), null);
    const benchmarked = resolveClassModels([{ key: 'gold', weight: 1 }], {});
    assert.equal(benchmarked[0].source, 'benchmark');
    assert.equal(simulateClassModel({ total: 100, monthly: 0, months: 12, start: 0, model: { annualReturn: -1, volatility: 0.2 } }), null);
    // High-volatility history class stays finite instead of collapsing to zero.
    const wild = Array.from({ length: 80 }, (_, i) => ({ t: i * day, value: i % 2 ? 100 : 60 }));
    const wildModel = historyModelFromSeries(wild);
    const mixed = [
      { key: 'cryptoMid', weight: 0.75, annualReturn: wildModel.annualReturn, volatility: wildModel.volatility, source: 'history' },
      { key: 'cash', weight: 0.25, annualReturn: 0, volatility: 0, source: 'benchmark' },
    ];
    const pm = portfolioModelFromClasses(mixed, wild);
    assert.ok(pm && Number.isFinite(pm.annualReturn) && pm.annualReturn > -1);
    const sim = simulateClassModel({ total: 1000, monthly: 0, months: 12, start: 0, model: pm });
    assert.ok(sim && sim.path.at(-1).value > 1);
  });
});
