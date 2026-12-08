export type NiftyDataQualityRow = {
  dataQuality?: { oi: boolean; changeOi: boolean; volume: boolean };
};

// Missing quality metadata is unknown, not proof of completeness. Older saved rows
// must be re-imported from CSV before they can qualify for OI-based trade decisions.
export const hasCompleteOiValues = (rows: NiftyDataQualityRow[], mixedSnapshot = false): boolean =>
  rows.length > 0 && !mixedSnapshot && rows.every(row => row.dataQuality?.oi === true);

export const hasCompleteOiAndChangeValues = (rows: NiftyDataQualityRow[], mixedSnapshot = false): boolean =>
  rows.length > 0 && !mixedSnapshot && rows.every(row => row.dataQuality?.oi === true && row.dataQuality?.changeOi === true);

export const normalizeIvPercent = (value: unknown): number => {
  const iv = Number(value);
  if (!Number.isFinite(iv) || iv <= 0) return 0;
  return iv > 1 ? iv : iv * 100;
};

export const hasMinimumPairedStrikeCoverage = (
  rows: Array<{ strike: number; type: 'CE' | 'PE' }>,
  minimum = 5
): boolean => {
  if (!Array.isArray(rows) || minimum < 1) return false;
  const sides = new Map<number, { ce: boolean; pe: boolean }>();
  for (const row of rows) {
    if (!(Number(row.strike) > 0) || (row.type !== 'CE' && row.type !== 'PE')) continue;
    const pair = sides.get(row.strike) || { ce: false, pe: false };
    if (row.type === 'CE') pair.ce = true;
    else pair.pe = true;
    sides.set(row.strike, pair);
  }
  return Array.from(sides.values()).filter(pair => pair.ce && pair.pe).length >= minimum;
};

// Ignore thin or incomplete expiries instead of letting one expiry suppress
// Market PCR for every other complete expiry.
export const selectCompleteMarketPulseExpiries = <T extends { oiValuesComplete: boolean }>(
  expiries: T[],
  maximum = 5
): T[] => expiries.filter(expiry => expiry.oiValuesComplete).slice(0, Math.max(0, maximum));
