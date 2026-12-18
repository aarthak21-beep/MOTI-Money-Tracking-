import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/views/NiftyOptionsCsvScannerView';

const pairedHeader = [
  'OI','CHNG IN OI','VOLUME','IV','LTP','CHNG','BID QTY','BID PRICE','ASK PRICE','ASK QTY','STRIKE',
  'BID QTY','BID PRICE','ASK PRICE','ASK QTY','CHNG','LTP','IV','VOLUME','CHNG IN OI','OI'
].join(',');

function pairedRow(strike: number) {
  const cells = Array(21).fill('');
  cells[10] = String(strike);
  cells[0]='100'; cells[1]='10'; cells[2]='200'; cells[3]='12'; cells[4]='100'; cells[5]='2';
  cells[7]='99'; cells[8]='101';
  cells[12]='99'; cells[13]='101'; cells[15]='-2'; cells[16]='100'; cells[17]='13';
  cells[18]='220'; cells[19]='15'; cells[20]='120';
  return cells.join(',');
}

test('parses paired NSE option-chain CE/PE columns and preserves OI changes', () => {
  const rows = parse([
    pairedHeader,
    pairedRow(22000),
    pairedRow(22100)
  ].join('\n'));
  assert.equal(rows.length, 4);
  assert.equal(rows.find(r=>r.strike===22000&&r.side==='CE')?.oi,100);
  assert.equal(rows.find(r=>r.strike===22000&&r.side==='PE')?.oi,120);
  assert.equal(rows.find(r=>r.strike===22000&&r.side==='PE')?.oiChange,15);
});

test('parses NSE bhavcopy OPTION_TYP and OPEN_INT while excluding other symbols', () => {
  const header='SYMBOL,EXPIRY_DT,STRIKE_PR,OPTION_TYP,OPEN_INT,CHG_IN_OI,CONTRACTS,CLOSE';
  const rows=parse([
    header,
    'NIFTY,31-Dec-2026,22000,CE,100,10,200,120',
    'NIFTY,31-Dec-2026,22000,PE,120,15,220,110',
    'BANKNIFTY,31-Dec-2026,50000,CE,900,20,400,250',
    'BANKNIFTY,31-Dec-2026,50000,PE,800,30,450,240'
  ].join('\n'));
  assert.equal(rows.length,2);
  assert.ok(rows.every(r=>r.strike===22000));
  assert.equal(rows[0].expiry,'31-Dec-2026');
  assert.equal(rows.find(r=>r.side==='CE')?.volume,200);
});

test('keeps unmatched CE or PE strike rows instead of filtering them out', () => {
  const header='SYMBOL,EXPIRY_DT,STRIKE_PR,OPTION_TYP,OPEN_INT,CHG_IN_OI,CONTRACTS,CLOSE';
  const rows=parse([header,'NIFTY,31-Dec-2026,22000,CE,100,10,200,120','NIFTY,31-Dec-2026,22100,CE,110,5,180,115','NIFTY,31-Dec-2026,22100,PE,130,8,190,105'].join('\\n'));
  assert.equal(rows.length,3);
  assert.ok(rows.some(r=>r.strike===22000&&r.side==='CE'));
});
test('rejects duplicate strike-side rows', () => {
  assert.throws(
    () => parse([pairedHeader,pairedRow(22000),pairedRow(22000)].join('\n')),
    /एकापेक्षा जास्त वेळा/
  );
});

test('treats blank or dash Volume cells as zero when NSE Volume columns exist', () => {
  const cells = Array(21).fill('');
  cells[10]='22000'; cells[0]='100'; cells[20]='120';
  cells[2]='-'; cells[18]='';
  const rows=parse([pairedHeader,cells.join(',')].join('\n'));
  assert.equal(rows.find(r=>r.side==='CE')?.volume,0);
  assert.equal(rows.find(r=>r.side==='PE')?.volume,0);
});

test('keeps CE/PE pair when OI cells are blank; OI is not pair existence', () => {
  const cells = Array(21).fill('');
  cells[10]='22000'; cells[2]='-'; cells[18]='-';
  const rows=parse([pairedHeader,cells.join(',')].join('\n'));
  assert.equal(rows.length,2);
  assert.ok(rows.every(r=>r.oi===undefined));
  assert.ok(rows.every(r=>r.volume===0));
});

test('treats missing CONTRACTS values as zero in direct-side Bhavcopy', () => {
  const header='SYMBOL,EXPIRY_DT,STRIKE_PR,OPTION_TYP,OPEN_INT,CHG_IN_OI,CONTRACTS,CLOSE';
  const rows=parse([header,
    'NIFTY,31-Dec-2026,22000,CE,100,10,-,120',
    'NIFTY,31-Dec-2026,22000,PE,120,15,,110'
  ].join('\n'));
  assert.equal(rows.find(r=>r.side==='CE')?.volume,0);
  assert.equal(rows.find(r=>r.side==='PE')?.volume,0);
});
