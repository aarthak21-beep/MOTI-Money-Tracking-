export type NiftyDataQualityRow = {
  dataQuality?: { oi: boolean; changeOi: boolean; volume: boolean };
};

export const hasCompleteOiValues = (rows: NiftyDataQualityRow[], mixedSnapshot = false): boolean =>
  rows.length > 0 && !mixedSnapshot && rows.every(row => !row.dataQuality || row.dataQuality.oi);

export const hasCompleteOiAndChangeValues = (rows: NiftyDataQualityRow[], mixedSnapshot = false): boolean =>
  rows.length > 0 && !mixedSnapshot && rows.every(row => !row.dataQuality || (row.dataQuality.oi && row.dataQuality.changeOi));

export const normalizeIvPercent = (value: unknown): number => {
  const iv = Number(value);
  if (!Number.isFinite(iv) || iv <= 0) return 0;
  return iv > 1 ? iv : iv * 100;
};
