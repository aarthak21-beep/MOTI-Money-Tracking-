import type { OptionRow } from './niftyOptionsParser';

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
