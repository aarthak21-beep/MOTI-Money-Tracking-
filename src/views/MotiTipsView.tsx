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
  breakout10: boolean;
  breakout20: boolean;
  breakout30: boolean;
  historyCount: number;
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
        if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date) || close === undefined || !isEquity(item)) return;
        const key = symbol + '|' + date;
        const existing = merged.get(key);
        const source = names[index];
        merged.set(key, {
          date, symbol, series: 'EQ',
          close,
          high: high ?? existing?.high,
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
      const rangeBreak = (days: number) => {
        if (previous.length < days) return false;
        const window = previous.slice(-days);
        if (window.some(item => item.high === undefined)) return false;
        return current.close > Math.max(...window.map(item => item.high as number));
      };
      latestRows.push({
        ...current, historyCount: previous.length,
        breakout10: rangeBreak(10), breakout20: rangeBreak(20), breakout30: rangeBreak(30)
      });
    });
    setRows(latestRows.sort((a, b) => a.close - b.close || a.symbol.localeCompare(b.symbol)));
    if (results.some(result => result.status === 'fulfilled')) setUpdated(new Date().toLocaleString('mr-IN'));
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const visible = useMemo(() => rows
    .filter(row => row.close >= 10 && row.close <= 30)
    .filter(row => row.symbol.includes(query.trim().toUpperCase())), [rows, query]);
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
      10D/20D/30D breakout साठी आजचा Close मागील 10/20/30 trading sessions च्या Highest High पेक्षा जास्त असणे आवश्यक. पुरेसा इतिहास किंवा High डेटा नसेल तर breakout दाखवला जाणार नाही. हा scanner buy/sell recommendation नाही.
    </div>

    {errors.length > 0 && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">
      <p className="font-bold">काही डेटा स्रोत वाचता आले नाहीत</p>{errors.map(error => <p key={error} className="mt-1">{error}</p>)}
      <p className="mt-1 text-amber-100/70">खालील यादी उपलब्ध स्रोतांवर आधारित आहे.</p>
    </div>}

    <div className="relative">
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
      <input value={query} onChange={event => setQuery(event.target.value)} placeholder="शेअरचे नाव शोधा..." className="w-full rounded-xl border border-white/10 bg-[#0b1421] py-3 pl-10 pr-3 text-sm text-white outline-none focus:border-emerald-300/40" />
    </div>

    <div className="overflow-hidden rounded-xl border border-white/10 bg-[#0b1421]">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><h2 className="text-sm font-bold text-white">₹१०–₹३० | 10D / 20D / 30D Range Breakout</h2><span className="text-xs text-slate-400">{visible.length} शेअर्स</span></div>
      {loading ? <div className="p-8 text-center text-sm text-slate-400">Swing आणि Smart Money डेटा वाचत आहे...</div> :
        visible.length === 0 ? <div className="p-8 text-center text-sm text-slate-400">या किंमत मर्यादेत शेअर्स सापडले नाहीत.</div> :
        <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs">
          <thead className="bg-white/[0.03] text-slate-400"><tr><th className="px-4 py-3">शेअर</th><th className="px-4 py-3">शेवटचा Close</th><th className="px-4 py-3">तारीख</th><th className="px-4 py-3">Breakout</th><th className="px-4 py-3">स्रोत</th><th className="px-4 py-3 text-right">Volume</th></tr></thead>
          <tbody>{visible.map(row => <tr key={row.symbol} className="border-t border-white/[0.06]">
            <td className="px-4 py-3 font-bold text-white">{row.symbol}</td>
            <td className="px-4 py-3 font-bold text-emerald-300">{money(row.close)}</td>
            <td className="px-4 py-3 text-slate-300">{dateLabel(row.date)}</td>
            <td className="px-4 py-3"><div className="flex flex-wrap gap-1">{([['10D', row.breakout10], ['20D', row.breakout20], ['30D', row.breakout30]] as const).map(([label, active]) => <span key={label} className={`rounded px-2 py-1 text-[10px] font-bold ${active ? 'bg-emerald-400/15 text-emerald-300' : 'bg-white/5 text-slate-500'}`}>{label} {active ? 'BREAKOUT' : '—'}</span>)}</div></td><td className="px-4 py-3 text-slate-300">{row.sources.join(' + ')}</td>
            <td className="px-4 py-3 text-right tabular-nums text-slate-300">{row.volume === undefined ? '—' : row.volume.toLocaleString('en-IN')}</td>
          </tr>)}</tbody>
        </table></div>}
    </div>
  </div>;
};
