import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/utils/niftyOptionsParser';

const base = 'Expiry,Strike,OptionType,LTP,OI,ChangeOI,Volume,IV,UnderlyingValue,Symbol\n';

test('parses NIFTY 50 contracts and keeps negative Change OI valid', () => {
  const rows = parseCsv(base + '2026-12-29,26000,CE,120,100000,-5000,25000,14.5,25950,NIFTY\n2026-12-29,26000,PE,140,120000,7000,30000,15.2,25950,NIFTY');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, 'CE');
  assert.equal(rows[0].changeOi, -5000);
  assert.equal(rows[1].spot, 25950);
});

test('manual NIFTY spot works when the CSV has no underlying-value column', () => {
  const csv = 'Expiry,Strike,OptionType,LTP,OI,ChangeOI,Volume\n2026-12-29,26000,CE,120,100000,-5000,25000';
  const rows = parseCsv(csv, 'nifty-options.csv', 25950);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].spot, 25950);
  assert.equal(rows[0].spotSource, 'MANUAL INPUT');
});

test('rejects BANKNIFTY rows instead of treating them as NIFTY 50', () => {
  assert.throws(() => parseCsv(base + '2026-12-29,56000,CE,120,100000,5000,25000,14.5,56000,BANKNIFTY'));
});

test('rejects negative OI, volume and premium values', () => {
  const csv = base + '2026-12-29,26000,CE,-120,-100000,5000,-25000,14.5,25950,NIFTY';
  assert.throws(() => parseCsv(csv));
});
