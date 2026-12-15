import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { simulatePortfolio, cryptoSize, dailyCloses, priceDiagnostics } from '../src/feat/chain/utils/insightSimulation.ts';

const DAY = 86_400_000;
const start = Date.UTC(2026, 0, 1);
const history = Array.from({ length: 365 }, (_, i) => ({ t: start + i * DAY, value: 100 * Math.exp(0.1 * Math.sin(i * 0.41) + i * 0.0001) }));
const input = { history, total: 1000, monthly: 0, months: 12, annualReturn: 0.07, start: start + 365 * DAY };

describe('Insight historical scenarios', () => {
  it('is reproducible, starts at the actual value, and includes both gains and losses', () => {
    const result = simulatePortfolio(input);
    assert.deepEqual(result, simulatePortfolio(input));
    assert.equal(result.path.length, 13);
    assert.equal(result.path[0].value, 1000);
    const changes = result.path.slice(1).map((p, i) => p.value - result.path[i].value);
    assert.ok(changes.some((v) => v < 0));
    assert.ok(changes.some((v) => v > 0));
    for (const p of result.band) assert.ok(p.low > 0 && p.low <= p.high);
    assert.equal(result.band[0].low, 1000);
    assert.ok(result.band.at(-1).high > result.band.at(-1).low);
  });

  it('does not invent volatility for flat history; adds contributions at month end', () => {
    const flat = history.map((p) => ({ ...p, value: 100 }));
    const result = simulatePortfolio({ ...input, history: flat, monthly: 100, annualReturn: 0 });
    assert.equal(result.path.at(-1).value, 2200);
    assert.equal(result.band.at(-1).low, 2200);
    assert.equal(result.band.at(-1).high, 2200);
    const growing = simulatePortfolio({ ...input, history: flat, monthly: 100 });
    const expected = 1000 * (1 + 0.07 / 12) ** 12 + 100 * (((1 + 0.07 / 12) ** 12 - 1) / (0.07 / 12));
    assert.ok(Math.abs(growing.path.at(-1).value - expected) / expected < 0.001);
  });

  it('refuses insufficient, invalid, and fragmented history rather than filling gaps', () => {
    assert.equal(simulatePortfolio({ ...input, history: history.slice(0, 20) }), null);
    assert.equal(simulatePortfolio({ ...input, months: 0 }), null);
    assert.equal(simulatePortfolio({ ...input, total: NaN }), null);
    assert.equal(simulatePortfolio({ ...input, monthly: -1 }), null);
    assert.equal(simulatePortfolio({ ...input, history: history.filter((_, i) => i % 10 !== 0) }), null);
    assert.equal(simulatePortfolio({ ...input, total: Number.MAX_VALUE, annualReturn: 10 }), null);
  });

  it('responds to the actual instrument volatility rather than its asset class', () => {
    const calm = history.map((p) => ({ ...p, value: 100 }));
    assert.equal(priceDiagnostics(calm).volatility, 0);
    assert.equal(priceDiagnostics(calm).drawdown, 0);
    assert.ok(priceDiagnostics(history).volatility > 0.1);
    assert.ok(priceDiagnostics(history).drawdown > 0.1);
  });

  it('orders daily closes and keeps the last quote of each day', () => {
    assert.deepEqual(dailyCloses([{ t: start + 2000, value: 20 }, { t: start, value: 10 }, { t: NaN, value: 100 }]), [{ t: start, value: 20 }]);
  });

  it('uses the research capitalization boundaries and preserves unknown inputs', () => {
    for (const cap of [undefined, null, NaN, Infinity, 0, -1]) assert.equal(cryptoSize(cap), 'Size unknown');
    assert.equal(cryptoSize(10e9), 'Large cap');
    assert.equal(cryptoSize(1e9), 'Mid cap');
    assert.equal(cryptoSize(100e6), 'Small cap');
    assert.equal(cryptoSize(100e6 - 1), 'Micro cap');
  });
});
