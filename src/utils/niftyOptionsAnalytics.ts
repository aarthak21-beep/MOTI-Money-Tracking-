import type { OptionRow } from './niftyOptionsParser';
import { hasMinimumPairedStrikeCoverage } from './niftyOptionsDataQuality';

export function calculateMaxPainLevels(rows: OptionRow[], spot: number) {
  const grouped = new Map<number, { ceOi: number; peOi: number }>();
  rows.forEach(row => {
    const value = grouped.get(row.strike) || { ceOi: 0, peOi: 0 };
    if (row.type === 'CE') value.ceOi += Math.max(0, row.oi);
    else value.peOi += Math.max(0, row.oi);
    grouped.set(row.strike, value);
  });

  const strikes = Array.from(grouped.keys()).sort((a, b) => a - b);
  const paired = strikes.filter(strike =>
    (grouped.get(strike)?.ceOi || 0) > 0 && (grouped.get(strike)?.peOi || 0) > 0
  );
  const candidates = strikes.map(settlement => ({
    strike: settlement,
    pain: strikes.reduce((total, optionStrike) => {
      const oi = grouped.get(optionStrike)!;
      return total
        + Math.max(0, settlement - optionStrike) * oi.ceOi
        + Math.max(0, optionStrike - settlement) * oi.peOi;
    }, 0)
  })).sort((a, b) => a.pain - b.pain);

  const nearest = strikes
    .slice()
    .sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot))
    .slice(0, 5);
  const atmCeOi = rows
    .filter(row => nearest.includes(row.strike) && row.type === 'CE')
    .reduce((sum, row) => sum + Math.max(0, row.oi), 0);
  const atmPeOi = rows
    .filter(row => nearest.includes(row.strike) && row.type === 'PE')
    .reduce((sum, row) => sum + Math.max(0, row.oi), 0);

  return { candidates, paired, atmCeOi, atmPeOi, nearest: nearest.sort((a, b) => a - b) };
}


type DailyOiSnapshotRow = {
  expiry: string;
  strike: number;
  type: 'CE' | 'PE';
  ltp: number;
  oi: number;
  dataQuality?: { oi: boolean; changeOi: boolean; volume: boolean; ltp?: boolean };
};
type DailyOiSnapshot = {
  date: string;
  spot: number;
  mixedUploads?: boolean;
  rows: DailyOiSnapshotRow[];
};

export function calculateDailyOiComparison(
  latestSnapshot: DailyOiSnapshot | null,
  previousSnapshot: DailyOiSnapshot | null,
  selectedExpiry: string
) {
  if (!latestSnapshot || !previousSnapshot || latestSnapshot.mixedUploads || previousSnapshot.mixedUploads) return null;
  const keyOf = (row: DailyOiSnapshotRow) => `${row.strike}|${row.type}`;
  const isUsable = (row: DailyOiSnapshotRow) =>
    row.expiry === selectedExpiry && row.ltp > 0
    && (!row.dataQuality || (row.dataQuality.oi && row.dataQuality.changeOi));
  const previousByContract = new Map(
    previousSnapshot.rows.filter(isUsable).map(row => [keyOf(row), row])
  );
  const matched = latestSnapshot.rows.filter(row =>
    isUsable(row) && previousByContract.has(keyOf(row))
  );
  if (!hasMinimumPairedStrikeCoverage(matched)) return null;

  const previousRows = matched.map(row => previousByContract.get(keyOf(row))!);
  const totalOi = (items: DailyOiSnapshotRow[], type: 'CE' | 'PE') =>
    items.filter(row => row.type === type)
      .reduce((sum, row) => sum + Math.max(0, Number(row.oi) || 0), 0);
  const ceOi = totalOi(matched, 'CE');
  const peOi = totalOi(matched, 'PE');
  const previousCeOi = totalOi(previousRows, 'CE');
  const previousPeOi = totalOi(previousRows, 'PE');
  const pcr = ceOi > 0 ? peOi / ceOi : 0;
  const previousPcr = previousCeOi > 0 ? previousPeOi / previousCeOi : 0;
  const buildup = { long: 0, short: 0, covering: 0, unwinding: 0, unchanged: 0 };

  matched.forEach(row => {
    const old = previousByContract.get(keyOf(row))!;
    const up = row.ltp > old.ltp;
    const down = row.ltp < old.ltp;
    const oiUp = row.oi > old.oi;
    const oiDown = row.oi < old.oi;
    if (up && oiUp) buildup.long++;
    else if (down && oiUp) buildup.short++;
    else if (up && oiDown) buildup.covering++;
    else if (down && oiDown) buildup.unwinding++;
    else buildup.unchanged++;
  });

  return {
    fromDate: previousSnapshot.date,
    toDate: latestSnapshot.date,
    matched,
    ceOi,
    peOi,
    previousCeOi,
    previousPeOi,
    pcr,
    previousPcr,
    previousSpot: Number(previousSnapshot.spot) || 0,
    spot: Number(latestSnapshot.spot) || 0,
    buildup
  };
}
