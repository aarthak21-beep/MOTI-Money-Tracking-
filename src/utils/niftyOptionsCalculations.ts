import { isValidDateKey } from './niftyOptionsCsv';
import type { OptionRow } from './niftyOptionsParser';

const indiaDateKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const LIVE_DATA_MAX_AGE_MS = 3 * 60 * 1000; // Live scanner refreshes every minute; reject data older than three minutes.
const CSV_SNAPSHOT_MIX_MAX_AGE_MS = 15 * 60 * 1000; // Partial uploads older than this are not treated as one coherent snapshot.
const hasMixedCsvSnapshots = (rows: OptionRow[]) => {
  if (rows.some(row => row.mixedSnapshot)) return true;
  const times = rows.map(row => row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt).getTime() : 0).filter(time => Number.isFinite(time) && time > 0);
  return times.length > 1 && Math.max(...times) - Math.min(...times) > CSV_SNAPSHOT_MIX_MAX_AGE_MS;
};

const localDateKey = () => indiaDateKey();
const today = () => { const [year, month, day] = localDateKey().split('-').map(Number); return new Date(Date.UTC(year, month - 1, day)); };
const expiryDaysAway = (expiry: string) => {
  const [year, month, day] = expiry.split('-').map(Number);
  if (!year || !month || !day || !isValidDateKey(expiry)) return Number.NaN;
  const expiryDate = new Date(Date.UTC(year, month - 1, day));
  return Math.round((expiryDate.getTime() - today().getTime()) / 86400000);
};
const getExpiryBucket = (expiry: string): 'next' | 'two-weeks' | 'three-weeks' | 'four-weeks' | 'five-plus' | '' => {
  const daysAway = expiryDaysAway(expiry);
  // Keep the selected expiry eligible through its actual expiry date.
  // On the next India-local calendar day it falls out and the next expiry is selected.
  if (!Number.isFinite(daysAway) || daysAway < 0) return '';
  if (daysAway <= 7) return 'next';
  if (daysAway <= 14) return 'two-weeks';
  if (daysAway <= 21) return 'three-weeks';
  if (daysAway <= 28) return 'four-weeks';
  return 'five-plus';
};
const isEligiblePositionalExpiry = (expiry: string) => Boolean(getExpiryBucket(expiry));

const normalCdf = (x: number) => {
  const ax = Math.abs(x), t = 1 / (1 + 0.2316419 * ax);
  const density = Math.exp(-ax * ax / 2) / Math.sqrt(2 * Math.PI);
  const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
};
// Black-Scholes theta estimate per calendar day, using only uploaded EOD CSV values.
const estimateDailyTheta = (row: OptionRow) => {
  const iv = Number(row.iv), days = expiryDaysAway(row.expiry);
  if (!(iv > 0) || !(row.spot > 0) || !(row.strike > 0) || !(row.ltp > 0) || !(days > 0)) return null;
  const sigma = iv > 1 ? iv / 100 : iv;
  if (!(sigma > 0 && sigma < 5)) return null;
  const t = days / 365, rate = 0.065;
  const d1 = (Math.log(row.spot / row.strike) + (rate + sigma * sigma / 2) * t) / (sigma * Math.sqrt(t));
  const d2 = d1 - sigma * Math.sqrt(t), pdf = Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI);
  const common = -(row.spot * pdf * sigma) / (2 * Math.sqrt(t) * 365);
  const theta = row.type === 'CE'
    ? common - rate * row.strike * Math.exp(-rate * t) * normalCdf(d2) / 365
    : common + rate * row.strike * Math.exp(-rate * t) * normalCdf(-d2) / 365;
  const daily = Math.max(0, -theta);
  return { daily, pct: daily / row.ltp * 100, iv: sigma * 100, days };
};

export { indiaDateKey, localDateKey, today, expiryDaysAway, getExpiryBucket, isEligiblePositionalExpiry, hasMixedCsvSnapshots, estimateDailyTheta };
