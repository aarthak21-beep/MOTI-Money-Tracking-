import React, { useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Search, Info } from 'lucide-react';
import { loadScannerData } from '../services/cloudScannerStorage';

type Source = 'Swing' | 'Smart Money';
type Row = {
  date: string;
  symbol: string;
  series?: string;
  close: number;
  high?: number;
  low?: number;
  open?: number;
  breakout10: boolean;
  breakout20: boolean;
  breakout30: boolean;
  historyCount: number;
  strength10?: number;
  strength20?: number;
  strength30?: number;
  volumeRatio?: number;
  atr?: number;
  entry?: number;
  stopLoss?: number;
  target?: number;
  prevClose?: number;
  volume?: number;
  turnover?: number;
  sources: Source[];
};

const num = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};
const isEquity = (row: Record<string, unknown>) =>
  String(row.series || '').trim().toUpperCase() === 'EQ' &&
  !/(?:ETF|BEES|LIQUID|GILT|GOLD|SILVER|MUTUAL|FUND)/i.test(String(row.symbol || ''));

export const MotiTipsView: React.FC = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [updated, setUpdated] = useState('');
  const [sortBy, setSortBy] = useState<'strength30' | 'strength20' | 'strength10' | 'volumeRatio' | 'close' | 'match' | 'symbol'>('strength30');
  const [sortDirection, setSortDirection] = useState<'desc' | 'asc'>('desc');

  const refresh = async () => {
    setLoading(true);
    setErrors([]);
    const results = await Promise.allSettled([
      loadScannerData<unknown[]>('swing'),
      loadScannerData<unknown[]>('smart-money')
    ]);
    const names: Source[] = ['Swing', 'Smart Money'];
    const failures = results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [names[index] + ': ' + (result.reason instanceof Error ? result.reason.message : String(result.reason))]
        : []
    );
    setErrors(failures);
    const merged = new Map<string, Row>();
    results.forEach((result, index) => {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value)) return;
      result.value.forEach(raw => {
        if (!raw || typeof raw !== 'object') return;
        const item = raw as Record<string, unknown>;
        const symbol = String(item.symbol || '').trim().toUpperCase();
        const date = String(item.date || '').trim();
        const close = num(item.close);
        const high = num(item.high);
        const low = num(item.low);
        const open = num(item.open);
        if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date) || close === undefined || !isEquity(item)) return;
        const key = symbol + '|' + date;
        const existing = merged.get(key);
        const source = names[index];
        merged.set(key, {
          date, symbol, series: 'EQ',
          close,
          high: high ?? existing?.high,
          low: low ?? existing?.low,
          open: open ?? existing?.open,
          breakout10: false, breakout20: false, breakout30: false, historyCount: 0,
          prevClose: num(item.prevClose ?? item.prevclose) ?? existing?.prevClose,
          volume: num(item.volume) ?? existing?.volume,
          turnover: num(item.turnover) ?? existing?.turnover,
          sources: Array.from(new Set([...(existing?.sources || []), source]))
        });
      });
    });
    const historyBySymbol = new Map<string, Row[]>();
    merged.forEach(row => {
      const history = historyBySymbol.get(row.symbol) || [];
      history.push(row);
      historyBySymbol.set(row.symbol, history);
    });
    const latestRows: Row[] = [];
    historyBySymbol.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      const current = history[history.length - 1];
      const previous = history.slice(0, -1);
      const rangeStrength = (days: number): number | undefined => {
        if (previous.length < days) return undefined;
        const window = previous.slice(-days);
        if (window.some(item => item.high === undefined)) return undefined;
        const priorHigh = Math.max(...window.map(item => item.high as number));
        return priorHigh > 0 ? ((current.close / priorHigh) - 1) * 100 : undefined;
      };
      const strength10 = rangeStrength(10);
      const strength20 = rangeStrength(20);
      const strength30 = rangeStrength(30);
      const volumeWindow = previous.slice(-20);
      const avgVolume = volumeWindow.length === 20 && volumeWindow.every(item => item.volume !== undefined)
        ? volumeWindow.reduce((sum, item) => sum + (item.volume || 0), 0) / 20 : undefined;
      const volumeRatio = avgVolume && current.volume !== undefined ? current.volume / avgVolume : undefined;
      const atrWindow = history.slice(-15);
      let atr: number | undefined;
      if (atrWindow.length === 15 && atrWindow.every(item => item.high !== undefined && item.low !== undefined)) {
        const trueRanges = atrWindow.map((item, index) => {
          const priorClose = index > 0 ? atrWindow[index - 1].close : item.prevClose;
          const ranges = [item.high! - item.low!];
          if (priorClose !== undefined) ranges.push(Math.abs(item.high! - priorClose), Math.abs(item.low! - priorClose));
          return Math.max(...ranges);
        });
        atr = trueRanges.reduce((sum, value) => sum + value, 0) / trueRanges.length;
      }
      latestRows.push({
        ...current, historyCount: previous.length,
        strength10, strength20, strength30,
        breakout10: strength10 !== undefined && strength10 > 0,
        breakout20: strength20 !== undefined && strength20 > 0,
        breakout30: strength30 !== undefined && strength30 > 0,
        volumeRatio, atr,
        entry: current.close,
        stopLoss: atr !== undefined ? Math.max(0, current.close - 1.5 * atr) : undefined,
        target: atr !== undefined ? current.close + 3 * atr : undefined
      });
    });
    setRows(latestRows.sort((a, b) => a.close - b.close || a.symbol.localeCompare(b.symbol)));
    if (results.some(result => result.status === 'fulfilled')) setUpdated(new Date().toLocaleString('mr-IN'));
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const visible = useMemo(() => {
    const filtered = rows
      .filter(row => row.close >= 10 && row.close <= 30)
      .filter(row => row.symbol.includes(query.trim().toUpperCase()));
    return filtered.sort((a, b) => {
      let result = 0;
      if (sortBy === 'symbol') result = a.symbol.localeCompare(b.symbol);
      else if (sortBy === 'match') result = Number(a.sources.includes('Swing') && a.sources.includes('Smart Money')) - Number(b.sources.includes('Swing') && b.sources.includes('Smart Money'));
      else {
        const av = a[sortBy] ?? Number.NEGATIVE_INFINITY;
        const bv = b[sortBy] ?? Number.NEGATIVE_INFINITY;
        result = av - bv;
      }
      return (sortDirection === 'desc' ? -1 : 1) * result || a.symbol.localeCompare(b.symbol);
    });
  }, [rows, query, sortBy, sortDirection]);
  const money = (value: number) => '₹' + value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const dateLabel = (value: string) => new Date(value + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  return <div className="mx-auto max-w-7xl space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex items-center gap-2"><Activity className="h-5 w-5 text-emerald-300" /><h1 className="text-xl font-black text-white">MOTI Tips</h1></div>
        <p className="mt-1 text-sm text-slate-400">Swing + Smart Money डेटामधील ₹१० ते ₹३० किंमतीचे NSE EQ शेअर्स.</p>
      </div>
      <button onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">
        <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> डेटा पुन्हा वाचा
      </button>
    </div>

    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">₹१०–₹३० शेअर्स</p><p className="mt-1 text-2xl font-black text-white">{visible.length}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">डेटा स्रोत</p><p className="mt-1 text-lg font-black text-white">Swing + Smart Money</p></div>
      <div className="col-span-2 rounded-xl border border-white/10 bg-[#0b1421] p-3 sm:col-span-1"><p className="text-xs text-slate-400">शेवटचे वाचन</p><p className="mt-1 text-sm font-bold text-white">{updated || '—'}</p></div>
    </div>

    <div className="flex items-center gap-2 rounded-xl border border-sky-300/15 bg-[#0b1421] p-3 text-xs leading-5 text-slate-400">
      <Info className="h-4 w-4 shrink-0 text-sky-300" />
      Breakout strength = मागील कालावधीच्या Highest High पेक्षा Close किती % वर आहे. Volume confirmation साठी आजचा Volume मागील 20 sessions च्या सरासरीपेक्षा किमान 1.5x हवा. ATR(14) वर indicative Entry/SL/Target (1.5x ATR risk, 3x ATR target) मोजले आहेत. हे buy/sell recommendation नाही.
    </div>

    {errors.length > 0 && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">
      <p className="font-bold">काही डेटा स्रोत वाचता आले नाहीत</p>{errors.map(error => <p key={error} className="mt-1">{error}</p>)}
      <p className="mt-1 text-amber-100/70">खालील यादी उपलब्ध स्रोतांवर आधारित आहे.</p>
    </div>}

    <div className="flex flex-col gap-2 sm:flex-row">
    <div className="relative flex-1">
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
      <input value={query} onChange={event => setQuery(event.target.value)} placeholder="शेअरचे नाव शोधा..." className="w-full rounded-xl border border-white/10 bg-[#0b1421] py-3 pl-10 pr-3 text-sm text-white outline-none focus:border-emerald-300/40" />
    </div>
    <select value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)} aria-label="Sort stocks" className="rounded-xl border border-white/10 bg-[#0b1421] px-3 py-3 text-sm text-white outline-none">
      <option value="strength30">30D Breakout strength</option>
      <option value="strength20">20D Breakout strength</option>
      <option value="strength10">10D Breakout strength</option>
      <option value="volumeRatio">Volume ratio</option>
      <option value="close">Share price</option>
      <option value="match">Swing + Smart Money match</option>
      <option value="symbol">Stock name</option>
    </select>
    <button onClick={() => setSortDirection(value => value === 'desc' ? 'asc' : 'desc')} className="rounded-xl border border-white/10 bg-[#0b1421] px-4 py-3 text-sm font-semibold text-white">{sortDirection === 'desc' ? 'High → Low' : 'Low → High'}</button>
    </div>

    <div className="overflow-hidden rounded-xl border border-white/10 bg-[#0b1421]">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><h2 className="text-sm font-bold text-white">₹१०–₹३० | 10D / 20D / 30D Range Breakout</h2><span className="text-xs text-slate-400">{visible.length} शेअर्स</span></div>
      {loading ? <div className="p-8 text-center text-sm text-slate-400">Swing आणि Smart Money डेटा वाचत आहे...</div> :
        visible.length === 0 ? <div className="p-8 text-center text-sm text-slate-400">या किंमत मर्यादेत शेअर्स सापडले नाहीत.</div> :
        <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs">
          <thead className="bg-white/[0.03] text-slate-400"><tr><th className="px-4 py-3">शेअर</th><th className="px-4 py-3">शेवटचा Close</th><th className="px-4 py-3">तारीख</th><th className="px-4 py-3">Breakout strength</th><th className="px-4 py-3">Volume</th><th className="px-4 py-3">Swing + Smart</th><th className="px-4 py-3">Entry / SL / Target</th></tr></thead>
          <tbody>{visible.map(row => <tr key={row.symbol} className="border-t border-white/[0.06]">
            <td className="px-4 py-3 font-bold text-white">{row.symbol}</td>
            <td className="px-4 py-3 font-bold text-emerald-300">{money(row.close)}</td>
            <td className="px-4 py-3 text-slate-300">{dateLabel(row.date)}</td>
            <td className="px-4 py-3"><div className="space-y-1">{([['10D', row.strength10], ['20D', row.strength20], ['30D', row.strength30]] as const).map(([label, strength]) => <div key={label} className={strength !== undefined && strength > 0 ? 'font-bold text-emerald-300' : 'text-slate-500'}>{label}: {strength === undefined ? 'N/A' : (strength > 0 ? '+' : '') + strength.toFixed(2) + '%'}</div>)}</div></td>
            <td className="px-4 py-3 text-slate-300">{row.volume === undefined ? '—' : row.volume.toLocaleString('en-IN')}<div className={row.volumeRatio !== undefined && row.volumeRatio >= 1.5 ? 'font-bold text-emerald-300' : 'text-slate-500'}>{row.volumeRatio === undefined ? '20D avg N/A' : row.volumeRatio.toFixed(2) + 'x' + (row.volumeRatio >= 1.5 ? ' ✓' : '')}</div></td>
            <td className="px-4 py-3">{row.sources.includes('Swing') && row.sources.includes('Smart Money') ? <span className="font-bold text-emerald-300">MATCH</span> : <span className="text-slate-500">{row.sources.join(' / ')}</span>}</td>
            <td className="px-4 py-3 text-slate-300">E {row.entry === undefined ? '—' : money(row.entry)}<br/>SL {row.stopLoss === undefined ? '—' : money(row.stopLoss)}<br/>T {row.target === undefined ? '—' : money(row.target)}</td>
          </tr>)}</tbody>
        </table></div>}
    </div>
  </div>;
};
