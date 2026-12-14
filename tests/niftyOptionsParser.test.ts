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

test('does not apply a Symbol-column filter during CSV parsing', () => {
  const rows = parseCsv(base + '2026-12-29,56000,CE,120,100000,5000,25000,14.5,56000,BANKNIFTY');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].strike, 56000);
});

test('rejects negative OI, volume and premium values', () => {
  const csv = base + '2026-12-29,26000,CE,-120,-100000,5000,-25000,14.5,25950,NIFTY';
  assert.throws(() => parseCsv(csv));
});

test('rejects negative market values in NSE duplicate-column CSVs', () => {
  const headers = 'CALLS OI,CHNG IN OI,VOLUME,IV,BID PRICE,ASK PRICE,LTP,STRIKE,LTP,BID PRICE,ASK PRICE,IV,VOLUME,CHNG IN OI,OI,EXPIRY DATE,UNDERLYING VALUE,EXTRA';
  const valid = ['100000','5000','25000','14.5','119.5','120.5','120','26000','140','139.5','140.5','15','30000','6000','120000','29-Dec-2026','25950','x'];
  for (const index of [0, 2, 4, 5, 6, 8, 9, 10, 12, 14]) {
    const cells = [...valid];
    cells[index] = '-1';
    assert.throws(() => parseCsv(headers + '\\n' + cells.join(',')), undefined, 'negative NSE market value at column ' + index);
  }
  const negativeChangeOi = [...valid];
  negativeChangeOi[1] = '-5000';
  assert.doesNotThrow(() => parseCsv(headers + '\\n' + negativeChangeOi.join(',')));
});


test('detects option headers after title and metadata rows', () => {
  const csv = 'NIFTY 50 Option Chain Report\nUnderlying Value,25950\n' + base + '2026-12-29,26000,CE,120,100000,-5000,25000,14.5,25950,NIFTY';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].strike, 26000);
});

test('supports explicit column mapping for non-standard CSV headers', () => {
  const csv = 'Expiry Date,Strike Price,Right,Last Traded Price,Open Interest,OI Delta,Traded Qty,Index Spot\n2026-12-29,26000,CE,120,100000,-5000,25000,25950';
  const rows = parseCsv(csv, 'custom.csv', 0, {
    expiry: 'Expiry Date', strike: 'Strike Price', type: 'Right', ltp: 'Last Traded Price',
    oi: 'Open Interest', changeOi: 'OI Delta', volume: 'Traded Qty', spot: 'Index Spot'
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].strike, 26000);
  assert.equal(rows[0].changeOi, -5000);
  assert.equal(rows[0].spot, 25950);
});
