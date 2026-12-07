// Shared CSV parsing and date helpers for the NIFTY options scanner.
export const normalize = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
export const hasNumericCell = (v?: string) => { if (v == null || !v.trim() || ['-', '—'].includes(v.trim())) return false; const raw = v.replace(/[,₹%\s]/g, '').trim(); const normalized = /^\(.*\)$/.test(raw) ? raw.slice(1, -1) : raw; return Number.isFinite(Number(normalized)); };
export const number = (v?: string) => {
  if (!v || v.trim() === '-' || v.trim() === '—') return 0;
  const raw = v.replace(/[,₹%\s]/g, '').trim();
  const accountingNegative = /^\(.*\)$/.test(raw);
  const normalized = accountingNegative ? raw.slice(1, -1) : raw;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? (accountingNegative ? -Math.abs(parsed) : parsed) : 0;
};
export const isValidDateKey = (key: string) => {
  const match = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
export const parseDate = (v: string) => {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidDateKey(s) ? s : '';
  const numeric = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (numeric) { const key = `${numeric[3]}-${numeric[2].padStart(2, '0')}-${numeric[1].padStart(2, '0')}`; return isValidDateKey(key) ? key : ''; }
  const named = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{4})$/);
  if (named) {
    const months: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
    const month = months[named[2].toLowerCase()];
    if (month) { const key = `${named[3]}-${month}-${named[1].padStart(2, '0')}`; return isValidDateKey(key) ? key : ''; }
  }
  return '';
};
export const expiryFromFilename = (filename: string) => {
  const match = filename.match(/(\d{1,2})[-_ ]([A-Za-z]{3})[-_ ](\d{4})/);
  if (!match) return '';
  const months: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  const month = months[match[2].toLowerCase()];
  const key = month ? `${match[3]}-${month}-${match[1].padStart(2, '0')}` : ''; return key && isValidDateKey(key) ? key : '';
};
export const strikeFromFilename = (filename: string) => {
  const tagged = filename.match(/(?:strike|strk)[-_ ]?(\d{1,3}(?:,\d{3})+|\d{4,6})(?:\.\d+)?/i);
  const grouped = filename.match(/(\d{1,3},\d{3})(?:\.\d+)?/);
  const raw = tagged?.[1] || grouped?.[1];
  return raw ? number(raw) : 0;
};
export const csvLines = (text: string) => text.replace(/^\uFEFF/, '').replace(/\0/g, '').split(/\r\n|\n|\r/).filter(x => x.trim());
export const splitCsvLine = (line: string) => {
  const out: string[] = []; let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (quoted && line[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
    else if (c === ',' && !quoted) { out.push(value.trim()); value = ''; } else value += c;
  }
  out.push(value.trim()); return out;
};
