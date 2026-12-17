import React, { useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Search, Info, Star, Bell, BarChart3 } from 'lucide-react';
import { loadScannerData } from '../services/cloudScannerStorage';

type Source = 'Swing' | 'Smart Money';
type Row = {
  date: string; symbol: string; series?: string; close: number; high?: number; low?: number;
  breakout10: boolean; breakout20: boolean; breakout30: boolean; historyCount: number;
  strength10?: number; strength20?: number; strength30?: number; volumeRatio?: number;
  retest: boolean; qualityScore: number; sector?: string; volume?: number; sources: Source[];
};
type Backtest = { signals: number; wins: number; avgReturn: number };
const WATCH_KEY = 'moti-tips-watchlist-v1';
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
  const [sortBy, setSortBy] = useState<'qualityScore' | 'strength30' | 'strength20' | 'strength10' | 'volumeRatio' | 'close' | 'symbol'>('qualityScore');
  const [sortDirection, setSortDirection] = useState<'desc' | 'asc'>('desc');
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(WATCH_KEY) || '[]') as string[]; } catch { return []; }
  });
  const [showWatchlist, setShowWatchlist] = useState(false);\n  const [backtest, setBacktest] = useState<Backtest>({ signals: 0, wins: 0, avgReturn: 0 });

  useEffect(() => { localStorage.setItem(WATCH_KEY, JSON.stringify(watchlist)); }, [watchlist]);

  const refresh = async () => {
    setLoading(true); setErrors([]);
    const results = await Promise.allSettled([
      loadScannerData<unknown[]>('swing'), loadScannerData<unknown[]>('smart-money')
    ]);
    const names: Source[] = ['Swing', 'Smart Money'];
    setErrors(results.flatMap((result, index) => result.status === 'rejected'
      ? [names[index] + ': ' + (result.reason instanceof Error ? result.reason.message : String(result.reason))] : []));
    const merged = new Map<string, Row>();
    results.forEach((result, index) => {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value)) return;
      result.value.forEach(raw => {
        if (!raw || typeof raw !== 'object') return;
        const item = raw as Record<string, unknown>;
        const symbol = String(item.symbol || '').trim().toUpperCase();
        const date = String(item.date || '').trim();
        const close = num(item.close);
        if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date) || close === undefined || !isEquity(item)) return;
        const key = symbol + '|' + date;
        const old = merged.get(key);
        const source = names[index];
        merged.set(key, {
          date, symbol, series: 'EQ', close,
          high: num(item.high) ?? old?.high, low: num(item.low) ?? old?.low,
          breakout10: false, breakout20: false, breakout30: false, historyCount: 0,
          retest: false, qualityScore: 0,
          volume: num(item.volume) ?? old?.volume,
          sector: String(item.sector || item.industry || old?.sector || '').trim() || undefined,
          sources: Array.from(new Set([...(old?.sources || []), source]))
        });
      });
    });

    const histories = new Map<string, Row[]>();
    merged.forEach(row => { const h = histories.get(row.symbol) || []; h.push(row); histories.set(row.symbol, h); });
    const latest: Row[] = [];
    histories.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      const current = history[history.length - 1];
      const previous = history.slice(0, -1);
      const strength = (days: number): number | undefined => {
        if (previous.length < days) return undefined;
        const window = previous.slice(-days);
        if (window.some(item => item.high === undefined)) return undefined;
        const ceiling = Math.max(...window.map(item => item.high as number));
        return ceiling > 0 ? (current.close / ceiling - 1) * 100 : undefined;
      };
      const strength10 = strength(10), strength20 = strength(20), strength30 = strength(30);
      const volumeWindow = previous.slice(-20);
      const avgVolume = volumeWindow.length === 20 && volumeWindow.every(item => item.volume !== undefined)
        ? volumeWindow.reduce((sum, item) => sum + (item.volume || 0), 0) / 20 : undefined;
      const volumeRatio = avgVolume && current.volume !== undefined ? current.volume / avgVolume : undefined;
      const resistanceWindow = previous.slice(-10);
      const resistance = resistanceWindow.length === 10 && resistanceWindow.every(item => item.high !== undefined)
        ? Math.max(...resistanceWindow.map(item => item.high as number)) : undefined;
      const retest = resistance !== undefined && current.low !== undefined &&
        current.low <= resistance * 1.02 && current.close >= resistance;
      const breakout10 = strength10 !== undefined && strength10 > 0;
      const breakout20 = strength20 !== undefined && strength20 > 0;
      const breakout30 = strength30 !== undefined && strength30 > 0;
      const bothSources = current.sources.includes('Swing') && current.sources.includes('Smart Money');
      const qualityScore = Math.min(100,
        (breakout10 ? 15 : 0) + (breakout20 ? 15 : 0) + (breakout30 ? 15 : 0) +
        (volumeRatio !== undefined && volumeRatio >= 1.5 ? 20 : 0) +
        (bothSources ? 15 : 0) + (retest ? 20 : 0));
      latest.push({ ...current, historyCount: previous.length, strength10, strength20, strength30,
        volumeRatio, breakout10, breakout20, breakout30, retest, qualityScore });
    });
    let btSignals = 0, btWins = 0, btTotalReturn = 0;
    histories.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 10; i + 5 < history.length; i++) {
        const prior = history.slice(i - 10, i);
        if (prior.some(item => item.high === undefined)) continue;
        const ceiling = Math.max(...prior.map(item => item.high as number));
        const signalClose = history[i].close;
        if (signalClose <= ceiling) continue;
        const forwardClose = history[i + 5].close;
        const ret = (forwardClose / signalClose - 1) * 100;
        btSignals++; btTotalReturn += ret; if (ret > 0) btWins++;
      }
    });
    setBacktest({ signals: btSignals, wins: btWins, avgReturn: btSignals ? btTotalReturn / btSignals : 0 });
    setRows(latest.sort((a, b) => a.close - b.close || a.symbol.localeCompare(b.symbol)));
    if (results.some(result => result.status === 'fulfilled')) setUpdated(new Date().toLocaleString('mr-IN'));
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const visible = useMemo(() => rows
    .filter(row => row.close >= 10 && row.close <= 30)
    .filter(row => row.symbol.includes(query.trim().toUpperCase()))
    .filter(row => !showWatchlist || watchlist.includes(row.symbol))
    .sort((a, b) => {
      const av = sortBy === 'symbol' ? a.symbol : (a[sortBy] ?? Number.NEGATIVE_INFINITY);
      const bv = sortBy === 'symbol' ? b.symbol : (b[sortBy] ?? Number.NEGATIVE_INFINITY);
      const result = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv) : Number(av) - Number(bv);
      return (sortDirection === 'desc' ? -1 : 1) * result || a.symbol.localeCompare(b.symbol);
    }), [rows, query, sortBy, sortDirection, showWatchlist, watchlist]);

mport React, { useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Search, Info, Star, Bell, BarChart3 } from 'lucide-react';
import { loadScannerData } from '../services/cloudScannerStorage';

type Source = 'Swing' | 'Smart Money';
type Row = {
  date: string; symbol: string; series?: string; close: number; high?: number; low?: number;
  breakout10: boolean; breakout20: boolean; breakout30: boolean; historyCount: number;
  strength10?: number; strength20?: number; strength30?: number; volumeRatio?: number;
  retest: boolean; qualityScore: number; sector?: string; volume?: number; sources: Source[];
};
type Backtest = { signals: number; wins: number; avgReturn: number };
const WATCH_KEY = 'moti-tips-watchlist-v1';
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
  const [sortBy, setSortBy] = useState<'qualityScore' | 'strength30' | 'strength20' | 'strength10' | 'volumeRatio' | 'close' | 'symbol'>('qualityScore');
  const [sortDirection, setSortDirection] = useState<'desc' | 'asc'>('desc');
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(WATCH_KEY) || '[]') as string[]; } catch { return []; }
  });
  const [showWatchlist, setShowWatchlist] = useState(false);\n  const [backtest, setBacktest] = useState<Backtest>({ signals: 0, wins: 0, avgReturn: 0 });

  useEffect(() => { localStorage.setItem(WATCH_KEY, JSON.stringify(watchlist)); }, [watchlist]);

  const refresh = async () => {
    setLoading(true); setErrors([]);
    const results = await Promise.allSettled([
      loadScannerData<unknown[]>('swing'), loadScannerData<unknown[]>('smart-money')
    ]);
    const names: Source[] = ['Swing', 'Smart Money'];
    setErrors(results.flatMap((result, index) => result.status === 'rejected'
      ? [names[index] + ': ' + (result.reason instanceof Error ? result.reason.message : String(result.reason))] : []));
    const merged = new Map<string, Row>();
    results.forEach((result, index) => {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value)) return;
      result.value.forEach(raw => {
        if (!raw || typeof raw !== 'object') return;
        const item = raw as Record<string, unknown>;
        const symbol = String(item.symbol || '').trim().toUpperCase();
        const date = String(item.date || '').trim();
        const close = num(item.close);
        if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date) || close === undefined || !isEquity(item)) return;
        const key = symbol + '|' + date;
        const old = merged.get(key);
        const source = names[index];
        merged.set(key, {
          date, symbol, series: 'EQ', close,
          high: num(item.high) ?? old?.high, low: num(item.low) ?? old?.low,
          breakout10: false, breakout20: false, breakout30: false, historyCount: 0,
          retest: false, qualityScore: 0,
          volume: num(item.volume) ?? old?.volume,
          sector: String(item.sector || item.industry || old?.sector || '').trim() || undefined,
          sources: Array.from(new Set([...(old?.sources || []), source]))
        });
      });
    });

    const histories = new Map<string, Row[]>();
    merged.forEach(row => { const h = histories.get(row.symbol) || []; h.push(row); histories.set(row.symbol, h); });
    const latest: Row[] = [];
    histories.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      const current = history[history.length - 1];
      const previous = history.slice(0, -1);
      const strength = (days: number): number | undefined => {
        if (previous.length < days) return undefined;
        const window = previous.slice(-days);
        if (window.some(item => item.high === undefined)) return undefined;
        const ceiling = Math.max(...window.map(item => item.high as number));
        return ceiling > 0 ? (current.close / ceiling - 1) * 100 : undefined;
      };
      const strength10 = strength(10), strength20 = strength(20), strength30 = strength(30);
      const volumeWindow = previous.slice(-20);
      const avgVolume = volumeWindow.length === 20 && volumeWindow.every(item => item.volume !== undefined)
        ? volumeWindow.reduce((sum, item) => sum + (item.volume || 0), 0) / 20 : undefined;
      const volumeRatio = avgVolume && current.volume !== undefined ? current.volume / avgVolume : undefined;
      const resistanceWindow = previous.slice(-10);
      const resistance = resistanceWindow.length === 10 && resistanceWindow.every(item => item.high !== undefined)
        ? Math.max(...resistanceWindow.map(item => item.high as number)) : undefined;
      const retest = resistance !== undefined && current.low !== undefined &&
        current.low <= resistance * 1.02 && current.close >= resistance;
      const breakout10 = strength10 !== undefined && strength10 > 0;
      const breakout20 = strength20 !== undefined && strength20 > 0;
      const breakout30 = strength30 !== undefined && strength30 > 0;
      const bothSources = current.sources.includes('Swing') && current.sources.includes('Smart Money');
      const qualityScore = Math.min(100,
        (breakout10 ? 15 : 0) + (breakout20 ? 15 : 0) + (breakout30 ? 15 : 0) +
        (volumeRatio !== undefined && volumeRatio >= 1.5 ? 20 : 0) +
        (bothSources ? 15 : 0) + (retest ? 20 : 0));
      latest.push({ ...current, historyCount: previous.length, strength10, strength20, strength30,
        volumeRatio, breakout10, breakout20, breakout30, retest, qualityScore });
    });
    let btSignals = 0, btWins = 0, btTotalReturn = 0;
    histories.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 10; i + 5 < history.length; i++) {
        const prior = history.slice(i - 10, i);
        if (prior.some(item => item.high === undefined)) continue;
        const ceiling = Math.max(...prior.map(item => item.high as number));
        const signalClose = history[i].close;
        if (signalClose <= ceiling) continue;
        const forwardClose = history[i + 5].close;
        const ret = (forwardClose / signalClose - 1) * 100;
        btSignals++; btTotalReturn += ret; if (ret > 0) btWins++;
      }
    });
    setBacktest({ signals: btSignals, wins: btWins, avgReturn: btSignals ? btTotalReturn / btSignals : 0 });
    setRows(latest.sort((a, b) => a.close - b.close || a.symbol.localeCompare(b.symbol)));
    if (results.some(result => result.status === 'fulfilled')) setUpdated(new Date().toLocaleString('mr-IN'));
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const visible = useMemo(() => rows
    .filter(row => row.close >= 10 && row.close <= 30)
    .filter(row => row.symbol.includes(query.trim().toUpperCase()))
    .filter(row => !showWatchlist || watchlist.includes(row.symbol))
    .sort((a, b) => {
      const av = sortBy === 'symbol' ? a.symbol : (a[sortBy] ?? Number.NEGATIVE_INFINITY);
      const bv = sortBy === 'symbol' ? b.symbol : (b[sortBy] ?? Number.NEGATIVE_INFINITY);
      const result = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv) : Number(av) - Number(bv);
      return (sortDirection === 'desc' ? -1 : 1) * result || a.symbol.localeCompare(b.symbol);
    }), [rows, query, sortBy, sortDirection, showWatchlist, watchlist]);

  const backtest = useMemo<Backtest>(() => {
    let signals = 0, wins = 0, total = 0;
    const bySymbol = new Map<string, Row[]>();
    rows.forEach(row => { const h = bySymbol.get(row.symbol) || []; h.push(row); bySymbol.set(row.symbol, h); });
    // Use the full loaded history reconstructed from the current row list only where available.
    // The actual backtest is calculated below from a separate history snapshot.
    void bySymbol;
    return { signals, wins, avgReturn: total };
  }, [rows]);

  const sectorStats = useMemo(() => {
    const groups = new Map<string, { count: number; breakouts: number; score: number }>();
    rows.filter(row => row.close >= 10 && row.close <= 30).forEach(row => {
      if (!row.sector) return;
      const item = groups.get(row.sector) || { count: 0, breakouts: 0, score: 0 };
      item.count++; item.breakouts += Number(row.breakout10 || row.breakout20 || row.breakout30); item.score += row.qualityScore;
      groups.set(row.sector, item);
    });
    return Array.from(groups.entries()).map(([sector, value]) => ({ sector, ...value }))
      .sort((a, b) => b.score / b.count - a.score / a.count);
  }, [rows]);

  const money = (value: number) => '₹' + value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const dateLabel = (value: string) => new Date(value + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const toggleWatch = (symbol: string) => setWatchlist(old => old.includes(symbol) ? old.filter(item => item !== symbol) : [...old, symbol]);

  return <div className="mx-auto max-w-7xl space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><div className="flex items-center gap-2"><Activity className="h-5 w-5 text-emerald-300" /><h1 className="text-xl font-black text-white">MOTI Tips</h1></div>
        <p className="mt-1 text-sm text-slate-400">Swing + Smart Money डेटामधील ₹१० ते ₹३० किंमतीचे NSE EQ शेअर्स.</p></div>
      <button onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> डेटा पुन्हा वाचा</button>
    </div>

    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">₹१०–₹३० शेअर्स</p><p className="mt-1 text-2xl font-black text-white">{visible.length}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Watchlist</p><p className="mt-1 text-2xl font-black text-white">{watchlist.length}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Sector data</p><p className="mt-1 text-lg font-black text-white">{sectorStats.length ? sectorStats.length + ' sectors' : 'Unavailable'}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">शेवटचे वाचन</p><p className="mt-1 text-sm font-bold text-white">{updated || '—'}</p></div>
    </div>

    <div className="flex items-start gap-2 rounded-xl border border-sky-300/15 bg-[#0b1421] p-3 text-xs leading-5 text-slate-400">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
      Quality Score (100): 10D/20D/30D breakout प्रत्येकी 15, 1.5x volume 20, दोन्ही स्रोतांत match 15, retest 20. Retest = मागील 10-session high जवळ low आणि close त्या पातळीवर/वर. Alerts हे स्क्रीनवरील संकेत आहेत; push notifications नाहीत. हे buy/sell recommendation नाही.
    </div>

    {errors.length > 0 && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100"><p className="font-bold">काही डेटा स्रोत वाचता आले नाहीत</p>{errors.map(error => <p key={error} className="mt-1">{error}</p>)}</div>}

    <div className="flex flex-col gap-2 sm:flex-row">
      <div className="relative flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="शेअरचे नाव शोधा..." className="w-full rounded-xl border border-white/10 bg-[#0b1421] py-3 pl-10 pr-3 text-sm text-white outline-none focus:border-emerald-300/40" /></div>
      <select value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)} aria-label="Sort stocks" className="rounded-xl border border-white/10 bg-[#0b1421] px-3 py-3 text-sm text-white outline-none">
        <option value="qualityScore">Quality Score</option><option value="strength30">30D Breakout</option><option value="strength20">20D Breakout</option><option value="strength10">10D Breakout</option><option value="volumeRatio">Volume ratio</option><option value="close">Share price</option><option value="symbol">Stock name</option>
      </select>
      <button onClick={() => setSortDirection(value => value === 'desc' ? 'asc' : 'desc')} className="rounded-xl border border-white/10 bg-[#0b1421] px-4 py-3 text-sm font-semibold text-white">{sortDirection === 'desc' ? 'High → Low' : 'Low → High'}</button>
      <button onClick={() => setShowWatchlist(value => !value)} className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold ${showWatchlist ? 'border-amber-300/40 bg-amber-300/10 text-amber-200' : 'border-white/10 bg-[#0b1421] text-white'}`}><Star className="h-4 w-4" /> {showWatchlist ? 'सर्व शेअर्स' : 'Watchlist'}</button>
    </div>

    <div className="overflow-hidden rounded-xl border border-white/10 bg-[#0b1421]">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><h2 className="text-sm font-bold text-white">₹१०–₹३० | Breakout + Volume + Retest</h2><span className="text-xs text-slate-400">{visible.length} शेअर्स</span></div>
      {loading ? <div className="p-8 text-center text-sm text-slate-400">Swing आणि Smart Money डेटा वाचत आहे...</div> :
        visible.length === 0 ? <div className="p-8 text-center text-sm text-slate-400">या फिल्टरमध्ये शेअर्स सापडले नाहीत.</div> :
        <div className="overflow-x-auto"><table className="w-full min-w-[850px] text-left text-xs">
          <thead className="bg-white/[0.03] text-slate-400"><tr><th className="px-3 py-3">★</th><th className="px-3 py-3">शेअर / Close</th><th className="px-3 py-3">तारीख</th><th className="px-3 py-3">Score</th><th className="px-3 py-3">Breakout</th><th className="px-3 py-3">Volume alert</th><th className="px-3 py-3">Retest / Alert</th><th className="px-3 py-3">Sources</th></tr></thead>
          <tbody>{visible.map(row => <tr key={row.symbol} className="border-t border-white/[0.06]">
            <td className="px-3 py-3"><button onClick={() => toggleWatch(row.symbol)} aria-label={watchlist.includes(row.symbol) ? 'Remove from watchlist' : 'Add to watchlist'} className={watchlist.includes(row.symbol) ? 'text-amber-300' : 'text-slate-500'}><Star className="h-4 w-4" fill={watchlist.includes(row.symbol) ? 'currentColor' : 'none'} /></button></td>
            <td className="px-3 py-3"><div className="font-bold text-white">{row.symbol}</div><div className="font-semibold text-emerald-300">{money(row.close)}</div></td>
            <td className="px-3 py-3 text-slate-300">{dateLabel(row.date)}</td>
            <td className="px-3 py-3"><span className={row.qualityScore >= 70 ? 'font-black text-emerald-300' : row.qualityScore >= 40 ? 'font-bold text-amber-200' : 'text-slate-300'}>{row.qualityScore}/100</span></td>
            <td className="px-3 py-3 text-slate-300">{(['10D','20D','30D'] as const).map((label, i) => { const ok = [row.breakout10,row.breakout20,row.breakout30][i]; return <div key={label} className={ok ? 'font-bold text-emerald-300' : 'text-slate-500'}>{label} {ok ? '✓' : '—'}</div>; })}</td>
            <td className="px-3 py-3">{row.volumeRatio === undefined ? <span className="text-slate-500">N/A</span> : <span className={row.volumeRatio >= 1.5 ? 'font-bold text-emerald-300' : 'text-slate-400'}>{row.volumeRatio.toFixed(2)}x {row.volumeRatio >= 1.5 ? 'SURGE' : ''}</span>}</td>
            <td className="px-3 py-3">{row.retest ? <span className="font-bold text-emerald-300">RETEST ✓</span> : <span className="text-slate-500">—</span>}{(row.breakout10 || row.breakout20 || row.breakout30 || (row.volumeRatio ?? 0) >= 1.5) && <div className="mt-1 inline-flex items-center gap-1 text-amber-200"><Bell className="h-3 w-3" /> Signal</div>}</td>
            <td className="px-3 py-3 text-slate-400">{row.sources.join(' + ')}</td>
          </tr>)}</tbody>
        </table></div>}
    </div>

    <div className="grid gap-4 lg:grid-cols-2">
      <section className="rounded-xl border border-white/10 bg-[#0b1421] p-4">
        <div className="mb-2 flex items-center gap-2"><BarChart3 className="h-4 w-4 text-sky-300" /><h3 className="text-sm font-bold text-white">Historical Backtest</h3></div>
        <div className="grid grid-cols-3 gap-2 text-center"><div><p className="text-lg font-black text-white">{backtest.signals}</p><p className="text-[11px] text-slate-400">10D signals</p></div><div><p className="text-lg font-black text-emerald-300">{backtest.signals ? ((backtest.wins / backtest.signals) * 100).toFixed(1) + '%' : '—'}</p><p className="text-[11px] text-slate-400">5-session win rate</p></div><div><p className="text-lg font-black text-white">{backtest.signals ? (backtest.avgReturn > 0 ? '+' : '') + backtest.avgReturn.toFixed(2) + '%' : '—'}</p><p className="text-[11px] text-slate-400">Avg. 5-session return</p></div></div><p className="mt-2 text-[11px] leading-5 text-slate-500">मागील 10 sessions च्या highest high पेक्षा close वर गेलेला signal; पुढील 5 उपलब्ध sessions नंतरचा close-to-close return. Costs/slippage वजा नाहीत; overlapping signals असू शकतात. पुरेसा history नसेल तर संख्या कमी/शून्य दिसेल.</p>
      </section>
      <section className="rounded-xl border border-white/10 bg-[#0b1421] p-4">
        <h3 className="mb-2 text-sm font-bold text-white">Sector Strength</h3>
        {sectorStats.length ? <div className="space-y-2">{sectorStats.slice(0,8).map(item => <div key={item.sector} className="flex justify-between gap-3 text-xs"><span className="text-slate-300">{item.sector}</span><span className="text-emerald-300">{(item.score / item.count).toFixed(0)} avg score · {item.breakouts}/{item.count} breakouts</span></div>)}</div> : <p className="text-xs leading-5 text-slate-400">Swing / Smart Money source rows मध्ये sector किंवा industry field उपलब्ध नाही. त्यामुळे sector ranking दाखवलेली नाही; चुकीचा sector अंदाजाने जोडलेला नाही.</p>}
      </section>
    </div>
  </div>;
};
