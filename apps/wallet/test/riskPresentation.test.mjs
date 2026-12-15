import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { riskPresentation } from '../src/feat/chain/utils/riskPresentation.ts';
import { SORTED_ASSET_STANDARDS, ASSET_STANDARDS } from '../src/feat/chain/utils/assetStandards.ts';

describe('risk presentation policy', () => {
  it('retains all five documented bands, including their boundaries', () => {
    const expected = ['Very Low', 'Very Low', 'Low', 'Low', 'Moderate', 'Moderate', 'High', 'High', 'Very High', 'Very High'];
    assert.deepEqual(Array.from({ length: 10 }, (_, i) => riskPresentation(i + 1).label), expected);
    assert.equal(riskPresentation(4).tone, 'text-success');
    assert.equal(riskPresentation(5).tone, 'text-risk-moderate');
    assert.equal(riskPresentation(7).tone, 'text-risk-high');
    assert.equal(riskPresentation(9).tone, 'text-danger');
  });
  it('does not turn missing or invalid scores into a green low rating', () => {
    for (const score of [null, undefined, NaN, Infinity, 0, 11, 4.5]) {
      assert.equal(riskPresentation(score).label, 'Unrated');
      assert.equal(riskPresentation(score).tone, 'text-muted-foreground');
    }
  });
  it('shows every class once, sorted by score with stable label ordering for ties', () => {
    assert.equal(SORTED_ASSET_STANDARDS.length, Object.keys(ASSET_STANDARDS).length);
    assert.equal(new Set(SORTED_ASSET_STANDARDS.map(([key]) => key)).size, SORTED_ASSET_STANDARDS.length);
    for (let i = 1; i < SORTED_ASSET_STANDARDS.length; i++) {
      const a = SORTED_ASSET_STANDARDS[i - 1][1], b = SORTED_ASSET_STANDARDS[i][1];
      assert.ok(a.risk <= b.risk);
      if (a.risk === b.risk) assert.ok(a.label.localeCompare(b.label) <= 0);
    }
  });
  it('keeps risk text above WCAG AA contrast on the wallet dark surfaces', () => {
    const css = fs.readFileSync(new URL('../src/shared/styles/tokens.css', import.meta.url), 'utf8');
    const colors = new Map([...css.matchAll(/--color-([a-z-]+):\s*(#[a-f0-9]{6})/gi)].map((m) => [m[1], m[2]]));
    const luminance = (hex) => {
      assert.ok(hex, 'Token must resolve to a hex color');
      const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    for (const fg of ['success', 'risk-moderate', 'risk-high', 'danger', 'muted-foreground']) {
      for (const bg of ['background', 'card', 'muted', 'elevated']) {
        const values = [luminance(colors.get(fg)), luminance(colors.get(bg))].sort((a, b) => a - b);
        assert.ok((values[1] + 0.05) / (values[0] + 0.05) >= 4.5, `${fg} on ${bg}`);
      }
    }
  });
});
