import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCompleteOiValues, hasCompleteOiAndChangeValues, normalizeIvPercent, hasMinimumPairedStrikeCoverage, selectCompleteMarketPulseExpiries } from '../src/utils/niftyOptionsDataQuality';

test('OI-derived levels remain available when only Change in OI is missing', () => {
  const rows = [{ dataQuality: { oi: true, changeOi: false, volume: true } }];
  assert.equal(hasCompleteOiValues(rows), true);
  assert.equal(hasCompleteOiAndChangeValues(rows), false);
});

test('missing OI blocks OI-derived metrics and directional metrics', () => {
  const rows = [{ dataQuality: { oi: false, changeOi: true, volume: true } }];
  assert.equal(hasCompleteOiValues(rows), false);
  assert.equal(hasCompleteOiAndChangeValues(rows), false);
});

test('mixed snapshots block both completeness checks', () => {
  const rows = [{ dataQuality: { oi: true, changeOi: true, volume: true } }];
  assert.equal(hasCompleteOiValues(rows, true), false);
  assert.equal(hasCompleteOiAndChangeValues(rows, true), false);
});

test('legacy rows without quality metadata are unknown and cannot qualify for trading', () => {
  assert.equal(hasCompleteOiValues([{ }]), false);
  assert.equal(hasCompleteOiAndChangeValues([{ }]), false);
  assert.equal(hasCompleteOiValues([]), false);
});

test('mixed legacy and validated rows remain incomplete', () => {
  const rows = [
    { dataQuality: { oi: true, changeOi: true, volume: true } },
    {},
  ];
  assert.equal(hasCompleteOiValues(rows), false);
  assert.equal(hasCompleteOiAndChangeValues(rows), false);
});

test('normalizes fractional and percentage IV consistently', () => {
  assert.equal(normalizeIvPercent(0.2), 20);
  assert.equal(normalizeIvPercent(20), 20);
  assert.equal(normalizeIvPercent(0), 0);
  assert.equal(normalizeIvPercent('missing'), 0);
});

test('requires at least five paired CE/PE strikes for chain-wide analysis', () => {
  const fourPairs = Array.from({ length: 4 }, (_, i) => [
    { strike: 25000 + i * 50, type: 'CE' as const },
    { strike: 25000 + i * 50, type: 'PE' as const },
  ]).flat();
  const fivePairs = [...fourPairs, { strike: 25200, type: 'CE' as const }, { strike: 25200, type: 'PE' as const }];
  assert.equal(hasMinimumPairedStrikeCoverage(fourPairs), false);
  assert.equal(hasMinimumPairedStrikeCoverage(fivePairs), true);
  assert.equal(hasMinimumPairedStrikeCoverage(fivePairs.filter(row => row.type === 'CE')), false);
});

test('Market PCR selects complete expiries and skips incomplete expiries', () => {
  const expiries = [
    { expiry: '2026-12-08', oiValuesComplete: true },
    { expiry: '2026-12-15', oiValuesComplete: true },
    { expiry: '2026-12-22', oiValuesComplete: false },
    { expiry: '2026-12-29', oiValuesComplete: true },
    { expiry: '2027-01-05', oiValuesComplete: false },
    { expiry: '2027-01-12', oiValuesComplete: true },
  ];
  assert.deepEqual(selectCompleteMarketPulseExpiries(expiries).map(x => x.expiry), [
    '2026-12-08', '2026-12-15', '2026-12-29', '2027-01-12',
  ]);
  assert.deepEqual(selectCompleteMarketPulseExpiries(expiries, 2).map(x => x.expiry), [
    '2026-12-08', '2026-12-15',
  ]);
});
