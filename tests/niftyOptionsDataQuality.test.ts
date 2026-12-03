import test from 'node:test';
import assert from 'node:assert/strict';
import { hasCompleteOiValues, hasCompleteOiAndChangeValues } from '../src/utils/niftyOptionsDataQuality';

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

test('legacy rows without quality metadata remain compatible', () => {
  assert.equal(hasCompleteOiValues([{ }]), true);
  assert.equal(hasCompleteOiAndChangeValues([{ }]), true);
  assert.equal(hasCompleteOiValues([]), false);
});
