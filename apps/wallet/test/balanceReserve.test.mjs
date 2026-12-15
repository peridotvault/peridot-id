import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATA_RENT_LAMPORTS,
  SOL_SEND_FEE_RESERVE_LAMPORTS,
  SOL_SWAP_FEE_RESERVE_LAMPORTS,
  baseUnitsToHuman,
  percentBaseUnits,
  spendableBaseUnits,
} from '../src/shared/data/balanceReserve.ts';

describe('spendable balance reserve', () => {
  it('reserves network + protocol fee on native SOL only', () => {
    assert.equal(spendableBaseUnits('1000000', { isSol: true }), 1000000n - SOL_SEND_FEE_RESERVE_LAMPORTS);
    assert.equal(spendableBaseUnits('1000000', { isSol: false }), 1000000n);
    assert.equal(spendableBaseUnits(String(SOL_SEND_FEE_RESERVE_LAMPORTS), { isSol: true }), 0n);
    assert.equal(spendableBaseUnits('5000', { isSol: true }), 0n);
  });
  it('reserves swap rent on SOL and applies percentages to the spendable part', () => {
    const raw = String(SOL_SWAP_FEE_RESERVE_LAMPORTS + 1_000_000n);
    assert.equal(percentBaseUnits(raw, 100, { isSol: true, reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS }), 1_000_000n);
    assert.equal(percentBaseUnits(raw, 50, { isSol: true, reserveLamports: SOL_SWAP_FEE_RESERVE_LAMPORTS }), 500_000n);
    assert.equal(SOL_SWAP_FEE_RESERVE_LAMPORTS, SOL_SEND_FEE_RESERVE_LAMPORTS + ATA_RENT_LAMPORTS * 2n);
  });
  it('formats base units back to a plain decimal', () => {
    assert.equal(baseUnitsToHuman('1234500000', 9), '1.2345');
    assert.equal(baseUnitsToHuman('1000000', 6), '1');
    assert.equal(baseUnitsToHuman('0', 9), '0');
  });
});
