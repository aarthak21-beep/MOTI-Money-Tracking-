import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChartPatternPanel } from '../components/ChartPatternPanel';
import type { PatternOHLC } from '../components/ChartPatternPanel';
import { loadScannerData, saveScannerData } from '../services/cloudScannerStorage';

type StoredCandle = PatternOHLC & { open: number; high: number; low: number; close: number };

const parseCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) { cells.push(value.trim()); value = ''; }
    else value += char;
  }
  cells.push(value.trim());
  return cells;
};

const normalizeDate = (raw: string): string | null => {
  const value = raw.trim().replace(/^"|"$/g, '');
  let match = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  match = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
};

const numberValue = (raw: string): number => {
  const value = Number(String(raw || '').replace(/,/g, '').replace(/%$/, '').trim());
  return Number.isFinite(value) ? value : NaN;
};

const parseNiftyCsv = (text: string): StoredCandle[] => {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2) throw new Error('CSV मध्ये header आणि किमान एक candle असणे आवश्यक आहे.');
  const headers = parseCsvLine(lines[0]).map(h => h.toLowerCase().replace(/[\s_-]+/g, ''));
  const find = (...names: string[]) => headers.findIndex(h => names.includes(h));
  const dateIndex = find('date', 'tradedate', 'timestamp');
  const openIndex = find('open', 'openprice');
  const highIndex = find('high', 'highprice');
  const lowIndex = find('low', 'lowprice');
  const closeIndex = find('close', 'closeprice', 'ltp');
  if ([dateIndex, openIndex, highIndex, lowIndex, closeIndex].some(i => i < 0)) {
    throw new Error('CSV headers मध्ये Date, Open, High, Low, Close हे columns आवश्यक आहेत.');
  }
  const rows: StoredCandle[] = [];
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const date = normalizeDate(cells[dateIndex] || '');
    const open = numberValue(cells[openIndex] || '');
    const high = numberValue(cells[highIndex] || '');
    const low = numberValue(cells[lowIndex] || '');
    const close = numberValue(cells[closeIndex] || '');
    if (!date || ![open, high, low, close].every(Number.isFinite) || high < low || high < Math.max(open, close) || low > Math.min(open, close)) continue;
    rows.push({ symbol: 'NIFTY', date, open, high, low, close });
  }
  if (!rows.length) throw new Error('वैध OHLC rows सापडल्या नाहीत. Date format आणि OHLC values तपासा.');
  const byDate = new Map<string, StoredCandle>();
  rows.forEach(row => byDate.set(row.date, row));
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
};

export const NiftyOhlcPatternScanner: React.FC = () => {
  const [rows, setRows] = useState<StoredCandle[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lastUploadAt, setLastUploadAt] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const saved = await loadScannerData<StoredCandle[]>('nifty-chart-patterns');
      const valid = Array.isArray(saved) ? saved.filter(row => row && normalizeDate(String(row.date || '')) && [row.open, row.high, row.low, row.close].every(value => Number.isFinite(Number(value))))
        .map(row => ({ ...row, symbol: 'NIFTY', date: normalizeDate(String(row.date))!, open: Number(row.open), high: Number(row.high), low: Number(row.low), close: Number(row.close) }))
        .sort((a, b) => a.date.localeCompare(b.date)) : [];
      setRows(valid);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'NIFTY OHLC history load अयशस्वी.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const upload = async (file?: File) => {
    if (!file || uploading) return;
    setUploading(true); setError(''); setNotice('');
    try {
      const parsed = parseNiftyCsv(await file.text());
      // Merge by trading date so uploading a shorter correction does not erase older saved candles.
      const merged = new Map(rows.map(row => [row.date, row]));
      parsed.forEach(row => merged.set(row.date, row));
      const next = Array.from(merged.values()).sort((a, b) => a.date.localeCompare(b.date));
      await saveScannerData('nifty-chart-patterns', next);
      setRows(next);
      setLastUploadAt(new Date().toISOString());
      setNotice(`${parsed.length} candles import झाले. एकूण ${next.length} NIFTY candles उपलब्ध.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'NIFTY CSV upload अयशस्वी.');
    } finally { setUploading(false); }
  };

  const dateRange = useMemo(() => rows.length ? `${rows[0].date} ते ${rows[rows.length - 1].date}` : '—', [rows]);
  const latestCandle = rows.length ? rows[rows.length - 1] : null;

  return <section className="rounded-2xl border border-violet-300/20 bg-[#0b1421] p-4 sm:p-5 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-[.16em] text-violet-300">PRIMARY SOURCE · NIFTY INDEX OHLC</p><h2 className="mt-1 text-lg font-bold text-white">NIFTY OHLC Status & Candlestick Chart</h2><p className="mt-1 text-xs text-slate-400">Market Structure, EMA, ATR, Candle Pattern आणि Breakdown/Retest याच saved NIFTY daily candles वर चालतात.</p><a href="https://www.niftyindices.com/reports/historical-data" target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 underline underline-offset-4 hover:text-cyan-200">NSE / NIFTY Indices वरून Historical Data डाउनलोड करा ↗</a></div>
      <label className="cursor-pointer rounded-lg bg-violet-300 px-4 py-2 text-sm font-bold text-slate-950">{uploading ? 'Uploading…' : 'Upload NIFTY OHLC CSV'}<input type="file" accept=".csv,text/csv" className="hidden" disabled={uploading || loading} onChange={e => { const file = e.target.files?.[0]; void upload(file); e.currentTarget.value = ''; }} /></label>
    </div>
    <div className="grid gap-3 sm:grid-cols-4">
      <div className="rounded-xl bg-white/[0.04] p-3"><p className="text-xs text-slate-400">वैध Daily candles</p><p className="mt-1 text-2xl font-black text-violet-300">{loading ? '…' : rows.length.toLocaleString('en-IN')}</p></div>
      <div className="rounded-xl bg-white/[0.04] p-3"><p className="text-xs text-slate-400">OHLC कालावधी</p><p className="mt-2 text-sm font-semibold text-white">{dateRange}</p></div>
      <div className="rounded-xl bg-white/[0.04] p-3"><p className="text-xs text-slate-400">Latest OHLC date</p><p className="mt-2 text-sm font-semibold text-white">{latestCandle?.date || 'डेटा उपलब्ध नाही'}</p></div><div className="rounded-xl bg-white/[0.04] p-3"><p className="text-xs text-slate-400">Latest candle · O / H / L / C</p><p className="mt-2 text-xs font-bold leading-5 text-white">{latestCandle ? `${latestCandle.open.toLocaleString('en-IN')} / ${latestCandle.high.toLocaleString('en-IN')} / ${latestCandle.low.toLocaleString('en-IN')} / ${latestCandle.close.toLocaleString('en-IN')}` : '—'}</p></div>
    </div>
    <div className="flex flex-wrap items-center gap-3"><button onClick={() => void refresh()} disabled={loading || uploading} className="rounded-lg border border-violet-300/30 px-3 py-2 text-xs font-semibold text-violet-200 disabled:opacity-50">Refresh OHLC</button><span className="text-xs text-slate-500">Source: NIFTY Index CSV → D1 saved history. CSV columns: Date, Open, High, Low, Close. Bhavcopy import या history ला बदलत नाही.</span></div>
    {error && <p className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-sm text-rose-300">{error}</p>}
    {notice && <p className="rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-3 text-sm text-emerald-200">{notice}</p>}
    {loading ? <p className="text-sm text-slate-400">NIFTY OHLC history लोड होत आहे…</p> : <ChartPatternPanel rows={rows} timeframe="daily" title="NIFTY Index Pattern Analysis" />}
  </section>;
};
