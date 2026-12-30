import { CommonStockAnalysisPanel } from '../components/CommonStockAnalysisPanel';
import { ChartPatternPanel } from '../components/ChartPatternPanel';
import React, { useEffect, useMemo, useState } from 'react';
import { loadScannerData } from '../services/cloudScannerStorage';
import { Activity, RefreshCw, Search, Info, Download, Trash2 } from 'lucide-react';

type StockRow = {
  date: string; symbol: string; series: string; open?: number; high?: number; low?: number;
  close: number; prevClose?: number; volume: number; deliveryQty?: number; deliveryPct?: number; sources?: string[];
};
type WeekBar = { week: string; open?: number; high: number; low: number; close: number; volume: number; deliveryQty: number; deliveryVolume: number };
type WeeklyStock = {
  symbol: string; close: number; weeklyOpen?: number; weeklyHigh: number; weeklyLow: number;
  weeklyChange?: number; volumeRatio?: number; breakout: boolean; deliveryPct?: number;
  priorFourWeekHigh: number; breakoutPct: number; closeFromHighPct: number; averageFourWeekVolume: number; weeklySessionCount: number; signalReason: string;
  status: 'STRONG' | 'WATCH' | 'AVOID'; score: number; week: string; newStrong: boolean;
  breakoutQuality: 'EXCELLENT' | 'STRONG' | 'WEAK' | 'NO BREAKOUT'; consecutiveStrongWeeks: number; relativeStrengthPct?: number;
  candlePattern: 'DOJI' | 'SPINNING TOP' | '—';
  candleBodyPct: number; candleBullish: boolean; candleConfirmation: 'CONFIRMED' | 'WEAK' | 'BEARISH';
  earlyDistancePct?: number; earlyTrendUp?: boolean; earlyCompression?: boolean; earlyScore?: number;
};
const weekStart = (value: string) => {
  const d = new Date(value + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const lastCompletedWeekStart = () => {
  // NSE week is treated as complete after Friday's 15:30 IST close.
  // On Saturday/Sunday the most recent Monday-Friday week is complete;
  // Monday-Thursday still use the preceding week.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  const weekday = get('weekday');
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const currentWeekIsComplete = weekday === 'Sat' || weekday === 'Sun' ||
    (weekday === 'Fri' && (hour > 15 || (hour === 15 && minute >= 30)));
  const [year, month, day] = [Number(get('year')), Number(get('month')), Number(get('day'))];
  const d = new Date(Date.UTC(year, month - 1, day));
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday + (currentWeekIsComplete ? 0 : -7));
  return d.toISOString().slice(0, 10);
};
const pct = (v?: number) => v === undefined ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%';
const fmt = (v?: number) => v === undefined ? '—' : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const isEtf = (symbol: string) => /(?:ETF|BEES|LIQUID|GILT|GOLD|SILVER)/i.test(symbol);
export const WeeklyStrongStocksView: React.FC = () => {
  const [rows, setRows] = useState<StockRow[]>([]);
  const [query, setQuery] = useState('');
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [filter, setFilter] = useState<'ALL' | 'STRONG' | 'WATCH' | 'AVOID' | 'DOJI' | 'SPINNING TOP'>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState('');
  const [deletedSymbols, setDeletedSymbols] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('moti-weekly-strong-hidden-symbols') || '[]');
      return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [];
    } catch { return []; }
  });
  const deleteWeeklyStock = (symbol: string) => {
    if (!window.confirm(symbol + ' Weekly Strong Stocks यादीतून hide करायचा? Swing Scanner आणि Smart Money मधील मूळ इतिहास delete होणार नाही.')) return;
    setDeletedSymbols(current => {
      const next = [...new Set([...current, symbol])];
      try { localStorage.setItem('moti-weekly-strong-hidden-symbols', JSON.stringify(next)); } catch { /* state still updates for this session */ }
      return next;
    });
  };
  const refresh = async () => {
    setLoading(true); setError('');
    try {
      // Reuse the existing datasets from both scanners; do not call any separate market-data API.
      const [swingSaved, smartMoneySaved] = await Promise.all([
        loadScannerData<StockRow[]>('swing'),
        loadScannerData<StockRow[]>('smart-money')
      ]);
      const validRows = (saved: StockRow[] | null | undefined, source: 'swing' | 'smart-money') =>
        Array.isArray(saved) ? saved.filter(r =>
          r && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(r.date) && r.series === 'EQ' &&
          // Older saved Swing Bhavcopy rows may not carry source metadata.
          // Complete EQ OHLCV rows remain usable even when that legacy tag is absent.
          (r.open === undefined || Number.isFinite(r.open)) && Number.isFinite(r.close) && Number.isFinite(r.volume) &&
          Number.isFinite(r.high) && Number.isFinite(r.low)
        ) : [];
      const merged = new Map<string, StockRow>();
      // Smart Money carries delivery fields; Swing contributes rows only when explicitly tagged as Bhavcopy.
      [...validRows(swingSaved, 'swing'), ...validRows(smartMoneySaved, 'smart-money')].forEach(row => {
        const key = row.date + '|' + row.symbol;
        const previous = merged.get(key);
        merged.set(key, previous
          ? { ...previous, ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) }
          : row);
      });
      const valid = [...merged.values()].sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
      setRows(valid);
      setUpdated(new Date().toLocaleString('en-IN'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Weekly scanner data load झाले नाही.');
    } finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  const latestStoredDate = rows.reduce((latest, row) => row.date > latest ? row.date : latest, '');
  const stocks = useMemo<WeeklyStock[]>(() => {
    const grouped = new Map<string, StockRow[]>();
    rows.forEach(r => { const list = grouped.get(r.symbol) || []; list.push(r); grouped.set(r.symbol, list); });
    const cutoff = lastCompletedWeekStart();
    const result: WeeklyStock[] = [];
    grouped.forEach((history, symbol) => {
      if (isEtf(symbol)) return;
      const byWeek = new Map<string, StockRow[]>();
      history.forEach(r => { const key = weekStart(r.date); const list = byWeek.get(key) || []; list.push(r); byWeek.set(key, list); });
      const bars: WeekBar[] = [...byWeek.entries()]
        .filter(([key, days]) => {
          // Only completed weeks are eligible. Judge data completeness per
          // symbol: an unrelated symbol or missing market-wide row must not
          // invalidate this stock's otherwise complete weekly candle.
          if (key > cutoff) return false;
          const uniqueDates = new Set(days.map(day => day.date));
          return uniqueDates.size >= 3 && days.every(day =>
            (day.open === undefined || Number.isFinite(day.open)) &&
            Number.isFinite(day.high) && Number.isFinite(day.low) &&
            Number.isFinite(day.close) && Number.isFinite(day.volume)
          );
        })
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([week, days]) => {
          const ordered = days.slice().sort((a,b) => a.date.localeCompare(b.date));
          const deliveryRows = ordered.filter(d => d.deliveryQty !== undefined || d.deliveryPct !== undefined);
          const deliveryQty = deliveryRows.reduce((sum,d) => sum + (d.deliveryQty ?? (d.deliveryPct !== undefined ? d.volume * d.deliveryPct / 100 : 0)), 0);
          const deliveryVolume = deliveryRows.reduce((sum,d) => sum + d.volume, 0);
          return { week, open: ordered[0].open ?? ordered[0].prevClose, high: Math.max(...ordered.map(d => d.high ?? d.close)), low: Math.min(...ordered.map(d => d.low ?? d.close)), close: ordered[ordered.length-1].close, volume: ordered.reduce((sum,d) => sum + d.volume, 0), deliveryQty, deliveryVolume };
        });
      if (bars.length < 5) return;
      // Original eligibility rule: at least five valid completed weekly candles.
      // Missing calendar weeks do not invalidate otherwise usable historical bars.
      const latest = bars[bars.length - 1];
      // Weekly Strong universe: include stocks whose latest completed weekly
      // close is within the requested ₹1,501–₹3,200 range (inclusive).
      if (latest.close < 1501 || latest.close > 3200) return;
      const previous = bars[bars.length - 2];
      const base = bars.slice(-5, -1);
      const resistance = Math.max(...base.map(bar => bar.high));
      const distanceToHighPct = resistance > 0 ? (resistance - latest.close) / resistance * 100 : Infinity;
      const earlyVolumeRatio = base.reduce((sum, bar) => sum + bar.volume, 0) > 0
        ? latest.volume / (base.reduce((sum, bar) => sum + bar.volume, 0) / 4) : 0;
      const recentThree = bars.slice(-3);
      const trendUp = recentThree.length === 3 && recentThree[1].high > recentThree[0].high &&
        recentThree[2].high > recentThree[1].high && recentThree[1].low > recentThree[0].low &&
        recentThree[2].low > recentThree[1].low;
      const recentRange = recentThree.reduce((sum, bar) => sum + (bar.high - bar.low) / Math.max(bar.close, 0.01), 0) / 3;
      const priorRanges = base.map(bar => (bar.high - bar.low) / Math.max(bar.close, 0.01));
      const compression = priorRanges.length === 4 && recentRange < priorRanges.reduce((sum, value) => sum + value, 0) / 4 * 0.8;
      const earlyScore = Math.min(35, Math.max(0, (earlyVolumeRatio - 0.8) * 35)) +
        (trendUp ? 30 : 0) + (compression ? 20 : 0) +
        (distanceToHighPct >= 0 && distanceToHighPct <= 1 ? 15 : distanceToHighPct <= 2 ? 10 : distanceToHighPct <= 3 ? 5 : 0);

      const weeklyChange = previous.close > 0 ? (latest.close / previous.close - 1) * 100 : undefined;
      const avgVolume = base.reduce((sum,b) => sum + b.volume, 0) / base.length;
      const volumeRatio = avgVolume > 0 ? latest.volume / avgVolume : undefined;
      const priorFourWeekHigh = Math.max(...base.map(b => b.high));
      const breakout = latest.close > priorFourWeekHigh;
      const nearHigh = latest.high > 0 && latest.close >= latest.high * 0.97;
      const breakoutPct = priorFourWeekHigh > 0 ? (latest.close / priorFourWeekHigh - 1) * 100 : 0;
      const closeFromHighPct = latest.high > 0 ? (latest.high - latest.close) / latest.high * 100 : 0;
      const weeklySessionCount = (byWeek.get(latest.week) || []).length;
      const signalReason = [breakout ? '4W resistance च्या वर close' : '4W breakout नाही', (weeklyChange ?? 0) >= 5 ? 'Weekly change ≥ 5%' : 'Weekly change 5% पेक्षा कमी', (volumeRatio ?? 0) >= 1.2 ? 'Volume ≥ 1.2x' : 'Volume 1.2x पेक्षा कमी', nearHigh ? 'Close weekly high च्या 3% आत' : 'Close weekly high पासून दूर'].join(' · ');
      const deliveryPct = latest.deliveryVolume > 0 ? latest.deliveryQty / latest.deliveryVolume * 100 : undefined;
      // Detect patterns only on the latest fully completed weekly candle.
      const candleRange = latest.high - latest.low;
      const candleBody = Math.abs(latest.close - (latest.open ?? latest.close));
      const upperWick = latest.high - Math.max(latest.open ?? latest.close, latest.close);
      const lowerWick = Math.min(latest.open ?? latest.close, latest.close) - latest.low;
      const candlePattern: WeeklyStock['candlePattern'] = candleRange <= 0 ? '—'
        : candleBody / candleRange <= 0.12 ? 'DOJI'
        : candleBody / candleRange <= 0.30 && upperWick >= candleBody && lowerWick >= candleBody && Math.min(upperWick, lowerWick) / Math.max(upperWick, lowerWick) >= 0.85 ? 'SPINNING TOP' : '—';
      // Price-action confirmation: require a bullish real body occupying at least
      // 50% of the weekly range and a close within 3% of the weekly high.
      const candleBodyPct = candleRange > 0 ? candleBody / candleRange * 100 : 0;
      const candleBullish = latest.close > (latest.open ?? latest.close);
      const candleConfirmation: WeeklyStock['candleConfirmation'] = !candleBullish ? 'BEARISH'
        : candleBodyPct >= 50 && nearHigh ? 'CONFIRMED' : 'WEAK';
      const strong = breakout && (weeklyChange ?? 0) >= 5 && (volumeRatio ?? 0) >= 1.2 && nearHigh && candleConfirmation === 'CONFIRMED';
      // Compare the latest completed week with the preceding completed week using the same rules.
      const priorBar = bars[bars.length - 2];
      const priorBase = bars.slice(-6, -2);
      const priorAvgVolume = priorBase.length === 4 ? priorBase.reduce((sum, b) => sum + b.volume, 0) / 4 : 0;
      const priorChange = bars.length >= 3 && bars[bars.length - 3].close > 0
        ? (priorBar.close / bars[bars.length - 3].close - 1) * 100 : undefined;
      const priorBreakout = priorBase.length === 4 && priorBar.close > Math.max(...priorBase.map(b => b.high));
      const priorVolumeRatio = priorAvgVolume > 0 ? priorBar.volume / priorAvgVolume : 0;
      const priorNearHigh = priorBar.high > 0 && priorBar.close >= priorBar.high * 0.97;
      const priorRange = priorBar.high - priorBar.low;
      const priorBody = Math.abs(priorBar.close - (priorBar.open ?? priorBar.close));
      const priorCandleConfirmed = priorBar.close > (priorBar.open ?? priorBar.close) && priorRange > 0 && priorBody / priorRange >= 0.5 && priorBar.close >= priorBar.high * 0.97;
      const wasStrong = priorBase.length === 4 && priorBreakout && (priorChange ?? 0) >= 5 && priorVolumeRatio >= 1.2 && priorNearHigh && priorCandleConfirmed;
      const newStrong = strong && !wasStrong;
      const watch = !strong && (breakout || ((weeklyChange ?? -100) >= 1 && (volumeRatio ?? 0) >= 1.0 && nearHigh));
      const score = (breakout ? 35 : 0) + Math.min(25, Math.max(0, ((weeklyChange ?? 0) / 5) * 25)) + Math.min(25, Math.max(0, (((volumeRatio ?? 0) - 1) / 1) * 25)) + (nearHigh ? 15 : 0);
      const breakoutQuality: WeeklyStock['breakoutQuality'] = !breakout ? 'NO BREAKOUT'
        : (weeklyChange ?? 0) >= 3 && (volumeRatio ?? 0) >= 1.5 && nearHigh && candleConfirmation === 'CONFIRMED' ? 'EXCELLENT'
        : strong ? 'STRONG' : 'WEAK';
      // Count consecutive completed weeks that independently meet the existing STRONG rule.
      let consecutiveStrongWeeks = 0;
      for (let end = bars.length - 1; end >= 4; end--) {
        const current = bars[end], prior = bars.slice(end - 4, end);
        const consecutiveWeeks = [...prior, current].every((bar, index, all) => index === 0 ||
          new Date(bar.week + 'T00:00:00Z').getTime() - new Date(all[index - 1].week + 'T00:00:00Z').getTime() === 7 * 24 * 60 * 60 * 1000);
        if (!consecutiveWeeks) break;
        const priorAverage = prior.reduce((sum, b) => sum + b.volume, 0) / 4;
        const change = prior[3].close > 0 ? (current.close / prior[3].close - 1) * 100 : -Infinity;
        const volRatio = priorAverage > 0 ? current.volume / priorAverage : 0;
        const isBreakout = current.close > Math.max(...prior.map(b => b.high));
        const closesNearHigh = current.high > 0 && current.close >= current.high * 0.97;
        const currentRange = current.high - current.low;
        const currentBody = Math.abs(current.close - (current.open ?? current.close));
        const currentCandleConfirmed = current.close > (current.open ?? current.close) && currentRange > 0 && currentBody / currentRange >= 0.5 && closesNearHigh;
        if (!(isBreakout && change >= 5 && volRatio >= 1.2 && closesNearHigh && currentCandleConfirmed)) break;
        consecutiveStrongWeeks++;
      }
      result.push({ symbol, close: latest.close, weeklyOpen: latest.open, weeklyHigh: latest.high, weeklyLow: latest.low, weeklyChange, volumeRatio, breakout, deliveryPct, priorFourWeekHigh, breakoutPct, closeFromHighPct, averageFourWeekVolume: avgVolume, weeklySessionCount, signalReason, status: strong ? 'STRONG' : watch ? 'WATCH' : 'AVOID', score: Math.round(score), week: latest.week, newStrong, breakoutQuality, consecutiveStrongWeeks, candlePattern, candleBodyPct, candleBullish, candleConfirmation, earlyDistancePct: distanceToHighPct, earlyTrendUp: trendUp, earlyCompression: compression, earlyScore: Math.round(earlyScore) });
    });
    // Cross-sectional relative strength: percentile rank of weekly return within this saved stock universe.
    const ranked = [...result].sort((a, b) => (a.weeklyChange ?? -Infinity) - (b.weeklyChange ?? -Infinity));
    result.forEach(stock => {
      const rank = ranked.findIndex(item => item.symbol === stock.symbol);
      stock.relativeStrengthPct = ranked.length <= 1 ? 100 : Math.round(rank / (ranked.length - 1) * 100);
    });
    const statusPriority: Record<WeeklyStock['status'], number> = { STRONG: 0, WATCH: 1, AVOID: 2 };
    // Show STRONG stocks first; within each status, rank highest weekly % gain first.
    return result.sort((a,b) => statusPriority[a.status] - statusPriority[b.status] ||
      (b.weeklyChange ?? -Infinity) - (a.weeklyChange ?? -Infinity) || b.score - a.score || a.symbol.localeCompare(b.symbol));
  }, [rows]);
  const earlyCandidates = stocks.filter(s => (s.earlyDistancePct ?? Infinity) > 0 && (s.earlyDistancePct ?? Infinity) <= 3 && (s.earlyScore ?? 0) >= 35)
    .sort((a, b) => (b.earlyScore ?? 0) - (a.earlyScore ?? 0) || (a.earlyDistancePct ?? Infinity) - (b.earlyDistancePct ?? Infinity)).slice(0, 30);
  const visible = stocks.filter(s => !deletedSymbols.includes(s.symbol)).filter(s => (filter === 'ALL' || (filter === 'DOJI' || filter === 'SPINNING TOP' ? s.candlePattern === filter : s.status === filter)) && s.symbol.includes(query.trim().toUpperCase()));
  const badge = (status: WeeklyStock['status']) => status === 'STRONG' ? 'bg-emerald-400/10 text-emerald-300 border-emerald-300/20' : status === 'WATCH' ? 'bg-amber-400/10 text-amber-300 border-amber-300/20' : 'bg-slate-500/10 text-slate-400 border-slate-500/20';
  const exportFyersCsv = () => {
    const strongStocks = stocks.filter(stock => stock.status === 'STRONG');
    if (!strongStocks.length) return;
    const csv = ['Symbol', ...strongStocks.map(stock => `NSE:${stock.symbol}-EQ`)]
      .map(value => `"${value.replace(/"/g, '""')}"`)
      .join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `weekly-strong-fyers-${stocks[0]?.week || 'stocks'}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  return <div className="moti-weekly-movement-page mx-auto max-w-7xl space-y-5">
    <CommonStockAnalysisPanel rows={rows} title="Common Stock Analysis · Weekly Strong" minPrice={1501} maxPrice={3200} minChange5d={10} />
    <ChartPatternPanel rows={rows} timeframe="weekly" title="Candlestick & Chart Formation Patterns" />
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><div className="flex items-center gap-2"><Activity className="h-5 w-5 text-emerald-300"/><h1 className="text-xl font-black text-white">Weekly Strong Stocks</h1></div>
        <p className="mt-1 text-sm text-slate-400">फक्त पूर्ण झालेल्या आठवड्यांवर आधारित shortlist. Daily signals या विभागात वापरलेले नाहीत.</p></div>
      <div className="flex flex-wrap gap-2"><button onClick={exportFyersCsv} disabled={!stocks.some(s => s.status === 'STRONG')} className="inline-flex items-center gap-2 rounded-lg border border-emerald-300/20 bg-emerald-300/10 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50"><Download className="h-4 w-4"/> Export FYERS CSV</button><button onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}/> Refresh Weekly Data</button></div>
    </div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {(['STRONG','WATCH','AVOID'] as const).map(status => <div key={status} className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">{status}</p><p className="mt-1 text-2xl font-black text-white">{stocks.filter(s => s.status === status).length}</p></div>)}
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Complete weekly stocks</p><p className="mt-1 text-2xl font-black text-white">{stocks.length}</p></div>
    </div>
    <section className="rounded-xl border border-emerald-300/15 bg-[#0b1421] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-black text-white">Combined Weekly Report</h2><p className="text-[11px] text-slate-400">Swing Scanner + Smart Money Screener · Latest completed week in saved data</p></div>
        <span className="rounded-md border border-emerald-300/20 bg-emerald-300/10 px-2 py-1 text-[10px] font-bold text-emerald-200">{stocks[0]?.week || '—'}</span>
      </div>
      <p className="text-[11px] text-slate-400">Latest saved NSE EQ Bhavcopy date: <span className="font-semibold text-slate-200">{latestStoredDate || 'No data'}</span>. Refresh येथे फक्त दोन्ही scanners मधील saved data पुन्हा वाचतो; नवीन Bhavcopy आपोआप download करत नाही.</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg bg-white/[0.035] p-3"><p className="text-[10px] text-slate-400">Strong this week</p><p className="text-xl font-black text-emerald-300">{stocks.filter(s => s.status === 'STRONG').length}</p></div>
        <div className="rounded-lg bg-white/[0.035] p-3"><p className="text-[10px] text-slate-400">New Strong vs previous week</p><p className="text-xl font-black text-white">{stocks.filter(s => s.newStrong).length}</p></div>
        <div className="rounded-lg bg-white/[0.035] p-3"><p className="text-[10px] text-slate-400">Weekly breakouts</p><p className="text-xl font-black text-white">{stocks.filter(s => s.breakout).length}</p></div>
        <div className="rounded-lg bg-white/[0.035] p-3"><p className="text-[10px] text-slate-400">Delivery ≥ 50%</p><p className="text-xl font-black text-white">{stocks.filter(s => (s.deliveryPct ?? 0) >= 50).length}</p></div>
      </div>
      <div className="text-xs leading-6 text-slate-300">
        <p><span className="font-semibold text-emerald-200">New Strong stocks:</span> {stocks.filter(s => s.newStrong).map(s => s.symbol).join(', ') || 'या आठवड्यात नवीन Strong stock नाही.'}</p>
        <p className="text-slate-400">Previous-week comparison समान weekly breakout, 5% change, 1.2x volume आणि weekly high जवळ close या निकषांवर आहे. Delivery आकडे CSV मध्ये उपलब्ध असतील तेव्हाच मोजले जातात.</p>
      </div>
    </section>
    <section className="rounded-xl border border-amber-300/20 bg-[#0b1421] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-black text-white">Early Breakout Watchlist</h2><p className="text-[11px] text-slate-400">पूर्ण झालेल्या weekly candles वर आधारित संभाव्य breakout जवळचे stocks</p></div>
        <span className="rounded-md border border-amber-300/20 bg-amber-300/10 px-2 py-1 text-[10px] font-bold text-amber-200">{earlyCandidates.length} candidates</span>
      </div>
      {earlyCandidates.length ? <div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs">
        <thead className="text-slate-400"><tr>{['Symbol','Last Close','4W High पासून अंतर','Volume vs 4W avg','Trend','Compression','Early Score'].map(h => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-white/[0.06]">{earlyCandidates.map(item => <tr key={item.symbol}>
          <td className="px-3 py-3 font-bold text-white">{item.symbol}</td><td className="px-3 py-3 text-slate-300">{fmt(item.close)}</td>
          <td className="px-3 py-3 text-amber-200">{(item.earlyDistancePct ?? 0).toFixed(1)}%</td><td className="px-3 py-3 text-slate-300">{(item.volumeRatio ?? 0).toFixed(2)}x</td>
          <td className="px-3 py-3">{item.earlyTrendUp ? <span className="text-emerald-300">Higher highs/lows</span> : <span className="text-slate-500">Not confirmed</span>}</td>
          <td className="px-3 py-3">{item.earlyCompression ? <span className="text-emerald-300">Yes</span> : <span className="text-slate-500">No</span>}</td><td className="px-3 py-3 font-bold text-amber-200">{item.earlyScore}/100</td>
        </tr>)}</tbody>
      </table></div> : <p className="py-5 text-center text-xs text-slate-500">सध्या निकष पूर्ण करणारा Early Breakout candidate नाही.</p>}
      <p className="text-[10px] leading-5 text-slate-500">Score हा heuristic ranking आहे; breakout ची probability किंवा buy recommendation नाही. फक्त 3% च्या आत resistance खाली असलेले stocks दाखवले आहेत. Data source: saved NSE EQ Bhavcopy.</p>
    </section>
    <div className="flex flex-wrap gap-2">
      {(['ALL','STRONG','WATCH','AVOID','DOJI','SPINNING TOP'] as const).map(status => <button key={status} onClick={() => setFilter(status)} className={`rounded-lg border px-3 py-2 text-xs font-bold ${filter === status ? 'border-emerald-300/30 bg-emerald-300/10 text-emerald-200' : 'border-white/10 bg-white/[0.03] text-slate-400'}`}>{status === 'ALL' ? 'All Stocks' : status}{status === 'DOJI' || status === 'SPINNING TOP' ? ` (${stocks.filter(s => s.candlePattern === status).length})` : ''}</button>)}
      <div className="relative min-w-[180px] flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500"/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search symbol..." className="w-full rounded-lg border border-white/10 bg-[#0b1421] py-2 pl-9 pr-3 text-sm text-white outline-none focus:border-emerald-300/40"/></div>
    </div>
    <div className="overflow-hidden rounded-xl border border-white/10 bg-[#0b1421]">
      <div className="overflow-x-auto"><table className="min-w-[1050px] w-full text-left text-xs">
        <thead className="bg-white/[0.04] text-slate-400"><tr>{['Symbol','Last complete week','Weekly O','Weekly H','Weekly L','Weekly C','Candle Pattern','Candle Confirmation','Weekly Change','4W Breakout','Breakout Quality','Strong Weeks','Universe RS','Volume vs 4W avg','Delivery %','Status','Details','Delete'].map(h => <th key={h} className="whitespace-nowrap px-3 py-3 font-semibold">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-white/[0.06]">{visible.map(s => <React.Fragment key={s.symbol}><tr className="hover:bg-white/[0.025]">
          <td className="px-3 py-3 font-bold text-white">{s.symbol}</td><td className="px-3 py-3 text-slate-400">{s.week}</td><td className="px-3 py-3 text-slate-300">{fmt(s.weeklyOpen)}</td><td className="px-3 py-3 text-slate-300">{fmt(s.weeklyHigh)}</td><td className="px-3 py-3 text-slate-300">{fmt(s.weeklyLow)}</td><td className="px-3 py-3 font-semibold text-white">{fmt(s.close)}</td><td className={`px-3 py-3 font-semibold ${s.candlePattern === 'DOJI' ? 'text-amber-300' : s.candlePattern === 'SPINNING TOP' ? 'text-sky-300' : 'text-slate-500'}`}>{s.candlePattern}</td><td className={`px-3 py-3 font-semibold ${s.candleConfirmation === 'CONFIRMED' ? 'text-emerald-300' : s.candleConfirmation === 'BEARISH' ? 'text-rose-300' : 'text-amber-300'}`}>{s.candleConfirmation} · {s.candleBodyPct.toFixed(0)}%</td><td className={`px-3 py-3 font-semibold ${(s.weeklyChange ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{pct(s.weeklyChange)}</td><td className="px-3 py-3">{s.breakout ? <span className="text-emerald-300">Yes</span> : <span className="text-slate-500">No</span>}</td><td className="px-3 py-3 font-semibold"><span className={s.breakoutQuality === 'EXCELLENT' ? 'text-emerald-300' : s.breakoutQuality === 'STRONG' ? 'text-sky-300' : s.breakoutQuality === 'WEAK' ? 'text-amber-300' : 'text-slate-500'}>{s.breakoutQuality}</span></td><td className="px-3 py-3 text-slate-200">{s.consecutiveStrongWeeks}</td><td className="px-3 py-3 text-slate-300">{s.relativeStrengthPct === undefined ? '—' : 'RS ' + s.relativeStrengthPct + '/100'}</td><td className="px-3 py-3 text-slate-300">{s.volumeRatio === undefined ? '—' : s.volumeRatio.toFixed(2) + 'x'}</td><td className="px-3 py-3 text-slate-300">{s.deliveryPct === undefined ? '—' : s.deliveryPct.toFixed(1) + '%'}</td><td className="px-3 py-3"><span className={`rounded-md border px-2 py-1 text-[10px] font-bold ${badge(s.status)}`}>{s.status}</span></td>
          <td className="px-3 py-3"><button type="button" onClick={() => setExpandedSymbol(current => current === s.symbol ? null : s.symbol)} className="rounded-md border border-sky-300/20 px-2 py-1 text-[10px] font-semibold text-sky-200 hover:bg-sky-300/10">{expandedSymbol === s.symbol ? 'Hide' : 'Why?'}</button></td>
          <td className="px-3 py-3"><button type="button" onClick={() => deleteWeeklyStock(s.symbol)} className="inline-flex items-center gap-1 rounded-md border border-rose-300/20 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-300/10"><Trash2 className="h-3.5 w-3.5"/>Delete</button></td>
        </tr>{expandedSymbol === s.symbol && <tr className="bg-sky-300/[0.04]"><td colSpan={18} className="px-4 py-4"><div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4"><div><div className="text-slate-500">4W Resistance</div><strong className="text-white">{fmt(s.priorFourWeekHigh)}</strong></div><div><div className="text-slate-500">Breakout above resistance</div><strong className={s.breakout ? "text-emerald-300" : "text-amber-300"}>{pct(s.breakoutPct)}</strong></div><div><div className="text-slate-500">Close below weekly high</div><strong className="text-white">{s.closeFromHighPct.toFixed(2)}%</strong></div><div><div className="text-slate-500">Weekly volume / 4W average</div><strong className="text-white">{fmt(s.volumeRatio)}x · Avg {fmt(s.averageFourWeekVolume)}</strong></div><div><div className="text-slate-500">Latest week sessions</div><strong className="text-white">{s.weeklySessionCount} sessions</strong></div><div><div className="text-slate-500">Weekly return</div><strong className="text-white">{pct(s.weeklyChange)}</strong></div><div><div className="text-slate-500">Candle confirmation</div><strong className={s.candleConfirmation === 'CONFIRMED' ? 'text-emerald-300' : 'text-amber-300'}>{s.candleConfirmation} · Body {s.candleBodyPct.toFixed(1)}%</strong></div><div className="sm:col-span-2"><div className="text-slate-500">Status का मिळाला?</div><strong className="text-slate-200">{s.signalReason}</strong></div></div><p className="mt-3 text-[10px] text-slate-500">Signal नंतरचा return / Failed breakout तपासण्यासाठी पुढील पूर्ण आठवड्यांचे saved history आवश्यक आहे. हा panel सध्याच्या पूर्ण झालेल्या आठवड्याचे निकष दाखवतो.</p></td></tr>}</React.Fragment>)}</tbody>
      </table></div>
      {!loading && !error && visible.length === 0 && <div className="p-8 text-center text-sm text-slate-500">या filter साठी weekly stock उपलब्ध नाही. Smart Money Screener मध्ये पुरेसा NSE Bhavcopy history upload झाला आहे का तपासा.</div>}
    </div>
    <div className="rounded-xl border border-sky-300/15 bg-sky-300/[0.04] p-3 text-xs leading-6 text-slate-300"><div className="mb-1 flex items-center gap-2 font-bold text-sky-200"><Info className="h-4 w-4"/> Weekly-only methodology</div>
      Doji = body weekly range च्या ≤12%. Spinning Top = body &gt;12% ते ≤30%, दोन्ही wicks body पेक्षा किमान समान आणि wick lengths मधील फरक ≤15%. हे candle labels स्वतंत्र आहेत; दोन्ही indecision दर्शवतात, direction confirmation नाही. Price filter: latest completed weekly close ₹1,501 ते ₹3,200 (दोन्ही मर्यादा समाविष्ट). STRONG = मागील 4 उपलब्ध पूर्ण आठवड्यांच्या High पेक्षा weekly close वर + weekly change किमान 5% + weekly volume मागील 4 उपलब्ध आठवड्यांच्या सरासरीपेक्षा किमान 1.2x + close हा आठवड्याच्या high च्या 3% आत + bullish candle body हा weekly range च्या किमान 50% आणि close weekly high पासून 3% आत. Candle confirmation नसेल तर breakout असूनही WATCH. WATCH = यापैकी काही weekly अटी पूर्ण. बाकी AVOID. किमान 5 पूर्ण आठवड्यांचा इतिहास आणि प्रत्येक वापरलेल्या आठवड्यात किमान 3 valid trading sessions आवश्यक. Delivery % उपलब्ध असल्यास माहिती म्हणून दाखवला आहे; तो Strong score मध्ये नाही. Details मधून 4W resistance, breakout %, weekly high पासून अंतर, average volume आणि sessions दिसतात. Breakout Quality ही विद्यमान निकषांवर आधारित अतिरिक्त श्रेणी आहे. Strong Weeks सलग पूर्ण आठवड्यांची संख्या आहे. Universe RS हा या saved stock universe मधील weekly return percentile आहे; तो NIFTY 50 विरुद्धचा RS नाही.
      <p className="mt-1 text-slate-500">डेटा: Swing Scanner + Smart Money Screener मध्ये साठवलेले NSE EQ Bhavcopy rows (duplicate date-symbol rows एकत्र केले जातात). Updated: {updated || '—'}</p>
    </div>
    {loading && <p className="text-center text-sm text-slate-400">Weekly data लोड होत आहे...</p>}
    {error && <p className="rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-300">{error}</p>}
  </div>;
};
