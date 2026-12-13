import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateDailyOiComparison } from '../src/utils/niftyOptionsAnalytics';

const makeRows = (missingQuality = false) => Array.from({ length: 5 }, (_, index) => {
  const strike = 25900 + index * 50;
  return [
    { expiry: '2026-12-29', strike, type: 'CE' as const, ltp: 100 + index, oi: 10000 + index, dataQuality: missingQuality && index === 0 ? undefined : { oi: true, changeOi: true, volume: true } },
    { expiry: '2026-12-29', strike, type: 'PE' as const, ltp: 110 + index, oi: 12000 + index, dataQuality: { oi: true, changeOi: true, volume: true } },
  ];
}).flat();

test('daily OI comparison works with fully quality-checked CSV snapshots', () => {
  const previous = { date: '2026-12-11', spot: 25950, rows: makeRows() };
  const latest = { date: '2026-12-12', spot: 25960, rows: makeRows() };
  const result = calculateDailyOiComparison(latest, previous, '2026-12-29');
  assert.ok(result);
  assert.equal(result.matched.length, 10);
});

test('daily OI comparison refuses legacy rows without explicit quality metadata', () => {
  const previous = { date: '2026-12-11', spot: 25950, rows: makeRows(true) };
  const latest = { date: '2026-12-12', spot: 25960, rows: makeRows() };
  assert.equal(calculateDailyOiComparison(latest, previous, '2026-12-29'), null);
});
