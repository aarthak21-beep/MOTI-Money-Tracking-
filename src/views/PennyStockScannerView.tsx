import React, { useEffect, useMemo, useState } from 'react';
import { loadScannerData } from '../services/cloudScannerStorage';
import { Download, RefreshCw, Search, ShieldAlert, Activity } from 'lucide-react';

type BhavRow = {
  date: string; symbol: string; series: string; open?: number; high?: number; low?: number;
  close: number; prevClose?: number; volume: number; turnover?: number;
  deliveryQty?: number; deliveryPct?: number;
};
type OptionRow = { side: 'CE' | 'PE'; oi?: number; oiChange?: number; volume?: number };
type OptionSnapshot = { id?: string; date?: string; uploadedAt?: string; expiry?: string; spotPrice?: string; rows?: OptionRow[] };
type Candidate = {
  symbol: string; date: string; close: number; historicalTouchDate?: string; historicalTouchPrice?: number; change?: number; trend5d?: number;
  volume: number; avgVolume?: number; volumeRatio?: number; turnover: number;
  delivery?: number; score: number; signal: string; reasons: string[];
};
const fmt = (n?: number) => n === undefined || !Number.isFinite(n) ? '—' : n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const pct = (n?: number) => n === undefined || !Number.isFinite(n) ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%';
// ETF symbols are excluded from both the main scanner and Weekly Picks.
// Keep explicit NSE ETF symbols whose names do not contain ETF / BEES (e.g. MON100).
const ETF_SYMBOLS = new Set([
  'MON100','MOM100','MOM30IETF','NIFTYIETF','HDFCNIFBAN','HDFCSML250','SBINIFTY50',
  'GOLD1','SILVER1','SILVERAG','GOLDCASE','SILVERCASE','LOWVOLIETF','NIF100IETF',
  'HDFCNIFTY','NIFTYAXIS','NIFTYADD','SENSEXBETA','ITBEES','PHARMABEES','PSUBNKBEES',
  'MID150BEES','JUNIORBEES','NIFTYBEES','BANKBEES','AUTOBEES','CPSEETF','ICICIB22',
  'SETFNIF50','SETFNIFBK','SETFGOLD','NIFTYETF','SMALLCAP','SILVERETF','TATAGOLD',
  'GOLDIETF','SILVERIETF','LIQUIDCASE','LIQUIDIETF','LIQUID1','LIQUIDSBI','LIQUIDETF',
  'LIQUIDADD','LIQUIDBETF','LIQUIDPLUS','LIQUIDSHRI','ABSLLIQUID','GILT5YBEES',
  'GROWWLIQID','HDFCLIQUID','LTGILTBEES','GOLDADD','NIFTYADD'
]);
const isEtf = (symbol: string) => {
  const s = String(symbol || '').trim().toUpperCase();
  return ETF_SYMBOLS.has(s) || /(?:ETF|IETF|BEES)$/.test(s) || /(?:LIQUID|GILT|GOLD|SILVER)/.test(s);
};
const turnoverInRupees = (r: BhavRow) => {
  const raw = Number(r.turnover);
  const calculated = Number(r.close) * Number(r.volume);
  if (!Number.isFinite(raw) || raw <= 0) return calculated;
  return raw < calculated / 1000 ? raw * 100000 : raw;
};
const csvCell = (v: unknown) => '"' + String(v ?? '').replace(/"/g, '""') + '"';

export const PennyStockScannerView: React.FC = () => {
  const [bhavRows, setBhavRows] = useState<BhavRow[]>([]);
  const [optionHistory, setOptionHistory] = useState<OptionSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [maxPrice, setMaxPrice] = useState('50');
  const [priceMode, setPriceMode] = useState<'HISTORICAL' | 'LATEST'>('HISTORICAL');
  const [minTurnover, setMinTurnover] = useState('0');
  const [filter, setFilter] = useState('ALL');
  const [niftyEnabled, setNiftyEnabled] = useState(false);
  const [query, setQuery] = useState('');
  const [weeklyBudget, setWeeklyBudget] = useState('250');

  const load = async () => {
    setLoading(true); setError('');
    try {
      // Core Bhavcopy is independent of the optional NIFTY option snapshot.
      // Render the stock scanner as soon as its two required sources are ready.
      const [swingResult, smartResult] = await Promise.allSettled([
        loadScannerData<BhavRow[]>('swing'),
        loadScannerData<BhavRow[]>('smart-money')
      ]);
      const merged = new Map<string, BhavRow>();
      for (const result of [swingResult, smartResult]) {
        if (result.status !== 'fulfilled' || !Array.isArray(result.value)) continue;
        for (const row of result.value) {
          if (!row?.symbol || !row.date || String(row.series).toUpperCase() !== 'EQ') continue;
          const close = Number(row.close), volume = Number(row.volume);
          if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(volume) || volume < 0) continue;
          if (row.turnover !== undefined && row.turnover !== null && (!Number.isFinite(Number(row.turnover)) || Number(row.turnover) < 0)) continue;
          const key = row.date + '|' + row.symbol.toUpperCase();
          const old = merged.get(key);
          merged.set(key, { ...(old || {} as BhavRow), ...row, symbol: row.symbol.toUpperCase(), series: 'EQ' });
        }
      }
      if (!merged.size) {
        const failures = [swingResult, smartResult].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        const detail = failures.length ? ' Cloud error: ' + failures.map(r => r.reason instanceof Error ? r.reason.message : String(r.reason)).join(' | ') : '';
        throw new Error('Cloud मध्ये Smart Money / Swing Bhavcopy rows उपलब्ध नाहीत. Smart Money Scanner मध्ये NSE Bhavcopy CSV upload करून upload पूर्ण झाल्यावर येथे Refresh करा.' + detail);
      }
      setBhavRows(Array.from(merged.values()).sort((a,b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol)));
      setLoading(false);
      // Optional NIFTY context must never block the Penny Stock Scanner.
      void loadScannerData<OptionSnapshot[]>('nifty-options-csv')
        .then(data => setOptionHistory(Array.isArray(data) ? data : []))
        .catch(() => setOptionHistory([]));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'डेटा load करता आला नाही.');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const niftyContext = useMemo(() => {
    const latest = optionHistory.slice().sort((a,b) => String(b.uploadedAt || b.date || '').localeCompare(String(a.uploadedAt || a.date || '')))[0];
    if (!latest?.rows?.length) return { label: 'NIFTY context unavailable', score: 0, pcr: undefined as number | undefined, date: '' };
    const ce = latest.rows.filter(r => r.side === 'CE'), pe = latest.rows.filter(r => r.side === 'PE');
    const sum = (rows: OptionRow[], key: 'oi'|'oiChange'|'volume') => rows.reduce((s,r) => s + (Number(r[key]) || 0), 0);
    const ceOi = sum(ce,'oi'), peOi = sum(pe,'oi'), ceAdd = sum(ce,'oiChange'), peAdd = sum(pe,'oiChange');
    const ceVol = sum(ce,'volume'), peVol = sum(pe,'volume');
    const pcr = ceOi > 0 ? peOi / ceOi : undefined;
    const volumePcr = ceVol > 0 ? peVol / ceVol : undefined;
    let score = 0;
    if (pcr !== undefined) { if (pcr >= 1.15) score += 2; else if (pcr <= 0.85) score -= 2; }
    if (peAdd > ceAdd * 1.1) score += 1; else if (ceAdd > peAdd * 1.1) score -= 1;
    if (volumePcr !== undefined) { if (volumePcr >= 1.1) score += 1; else if (volumePcr <= 0.9) score -= 1; }
    return { label: score >= 2 ? 'Bullish market context' : score <= -2 ? 'Bearish market context' : 'Neutral / wait', score, pcr, date: latest.date || latest.uploadedAt || '' };
  }, [optionHistory]);

  const candidates = useMemo(() => {
    const groups = new Map<string, BhavRow[]>();
    bhavRows.forEach(row => { const list = groups.get(row.symbol) || []; list.push(row); groups.set(row.symbol, list); });
    const priceLimit = Number(maxPrice) > 0 ? Number(maxPrice) : 100;
    const turnoverLimit = Math.max(0, Number(minTurnover) || 0) * 100000;
    const latestRows: Candidate[] = [];
    const availableDates = Array.from(new Set(bhavRows.map(row => row.date))).sort();
    const latestDateIndex = availableDates.length - 1;
    groups.forEach((history, symbol) => {
      const ordered = history.slice().sort((a,b) => a.date.localeCompare(b.date));
      const latest = ordered[ordered.length - 1];
      if (!latest || !Number.isFinite(Number(latest.close)) || Number(latest.close) <= 0 || !Number.isFinite(Number(latest.volume)) || Number(latest.volume) < 0 || isEtf(symbol)) return;
      const symbolDateIndex = availableDates.indexOf(latest.date);
      if (symbolDateIndex < 0 || latestDateIndex - symbolDateIndex > 2) return;
      const historicalTouches = ordered.filter(row => Number(row.close) >= 10 && Number(row.close) <= priceLimit);
      if (priceMode === 'LATEST' && (Number(latest.close) < 10 || Number(latest.close) > priceLimit)) return;
      if (priceMode === 'HISTORICAL' && historicalTouches.length === 0) return;
      const latestTouch = historicalTouches[historicalTouches.length - 1];
      const previous = ordered[ordered.length - 2];
      const change = latest.prevClose && latest.prevClose > 0 ? (latest.close / latest.prevClose - 1) * 100
        : previous?.close ? (latest.close / previous.close - 1) * 100 : undefined;
      const prior = ordered.slice(0, -1);
      const prior5 = prior.slice(-5);
      const avgVolume = prior5.length === 5 && prior5.every(r => Number.isFinite(Number(r.volume)) && Number(r.volume) >= 0) ? prior5.reduce((s,r) => s + Number(r.volume), 0) / 5 : undefined;
      const volumeRatio = avgVolume && avgVolume > 0 ? latest.volume / avgVolume : undefined;
      const base = ordered.length >= 5 ? ordered[ordered.length - 5].close : undefined;
      const trend5d = base && base > 0 ? (latest.close / base - 1) * 100 : undefined;
      const turnover = turnoverInRupees(latest);
      if (turnover < turnoverLimit) return;
      const delivery = latest.deliveryPct ?? (latest.deliveryQty !== undefined && latest.volume > 0 ? latest.deliveryQty / latest.volume * 100 : undefined);
      let score = 0; const reasons: string[] = [];
      if (turnover >= 5000000) { score += 20; reasons.push('Turnover ≥ ₹50L'); }
      else if (turnover >= 2000000) { score += 14; reasons.push('Turnover ≥ ₹20L'); }
      else if (turnover >= 1000000) { score += 8; reasons.push('Turnover ≥ ₹10L'); }
      if (volumeRatio !== undefined && volumeRatio >= 2) { score += 20; reasons.push('Volume ≥ 2x 5D average'); }
      else if (volumeRatio !== undefined && volumeRatio >= 1.5) { score += 14; reasons.push('Volume surge ≥ 1.5x'); }
      else if (volumeRatio !== undefined && volumeRatio >= 1.2) { score += 7; reasons.push('Volume above average'); }
      if (change !== undefined && change >= 2) { score += 15; reasons.push('Positive daily momentum'); }
      else if (change !== undefined && change > 0) { score += 8; reasons.push('Positive daily close'); }
      if (trend5d !== undefined && trend5d >= 3) { score += 15; reasons.push('5-session uptrend'); }
      else if (trend5d !== undefined && trend5d > 0) { score += 8; reasons.push('5-session trend positive'); }
      if (latest.high && latest.high > 0 && latest.close >= latest.high * 0.98) { score += 10; reasons.push('Close near day high'); }
      if (delivery !== undefined && delivery >= 50) { score += 15; reasons.push('Delivery ≥ 50%'); }
      else if (delivery !== undefined && delivery >= 40) { score += 8; reasons.push('Delivery ≥ 40%'); }
      if (niftyEnabled && niftyContext.score >= 2) score += 5;
      else if (niftyEnabled && niftyContext.score <= -2) score = Math.max(0, score - 5);
      const signal = score >= 65 ? 'STRONG WATCH' : score >= 45 ? 'WATCH' : 'LOW SCORE';
      latestRows.push({ symbol, date: latest.date, close: latest.close, historicalTouchDate: latestTouch?.date, historicalTouchPrice: latestTouch?.close, change, trend5d, volume: latest.volume, avgVolume, volumeRatio, turnover, delivery, score, signal, reasons });
    });
    return latestRows.sort((a,b) => b.score - a.score || b.turnover - a.turnover);
  }, [bhavRows, maxPrice, minTurnover, priceMode, niftyContext, niftyEnabled]);


  // Independent weekly shortlist calculated only from NSE Bhavcopy price/volume history.
  const weeklyPicks = useMemo(() => {
    const groups = new Map<string, BhavRow[]>();
    bhavRows.forEach(row => { const list = groups.get(row.symbol) || []; list.push(row); groups.set(row.symbol, list); });
    const budget = Math.min(350, Math.max(150, Number(weeklyBudget) || 250));
    const rows: Array<{symbol:string; close:number; date:string; return6w:number; positiveDays:number; avgTurnover:number; score:number; signal:string; units:number; reasons:string[]}> = [];
    groups.forEach((history, symbol) => {
      if (isEtf(symbol)) return;
      const h = history.slice().sort((a,b) => a.date.localeCompare(b.date)).slice(-30);
      if (h.length < 10) return;
      const last = h[h.length - 1], first = h[0];
      if (!Number.isFinite(Number(last.close)) || !(last.close > 0) || last.close > 50 || last.close < 10) return;
      if (h.some(r => !Number.isFinite(Number(r.close)) || Number(r.close) <= 0 || !Number.isFinite(Number(r.volume)) || Number(r.volume) < 0)) return;
      const return6w = first.close > 0 ? (last.close / first.close - 1) * 100 : 0;
      const changes = h.slice(1).map((r,i) => h[i].close > 0 ? r.close / h[i].close - 1 : 0);
      const positiveDays = changes.length ? changes.filter(v => v > 0).length / changes.length : 0;
      const avgTurnover = h.reduce((sum,r) => sum + turnoverInRupees(r), 0) / h.length;
      let score = 0; const reasons:string[] = [];
      if (return6w >= 5) { score += 25; reasons.push('6-week trend positive'); }
      else if (return6w > 0) { score += 16; reasons.push('6-week return positive'); }
      else if (return6w > -5) score += 8;
      if (positiveDays >= .6) { score += 25; reasons.push('Positive sessions ≥60%'); }
      else if (positiveDays >= .5) score += 16;
      else if (positiveDays >= .4) score += 7;
      if (avgTurnover >= 5000000) { score += 25; reasons.push('Good average turnover'); }
      else if (avgTurnover >= 2000000) { score += 18; reasons.push('Moderate average turnover'); }
      else if (avgTurnover >= 1000000) score += 10;
      if (last.close >= h[h.length-2].close) { score += 10; reasons.push('Latest close holding up'); }
      const signal = score >= 70 ? 'ACCUMULATE' : score >= 50 ? 'WATCH' : 'AVOID';
      rows.push({symbol,close:last.close,date:last.date,return6w,positiveDays,avgTurnover,score,signal,units:Math.floor(budget/last.close),reasons});
    });
    return rows.sort((a,b)=>b.score-a.score || b.avgTurnover-a.avgTurnover).slice(0,5);
  }, [bhavRows, weeklyBudget]);

  const visible = useMemo(() => candidates.filter(r =>
    (filter === 'ALL' || (filter === 'STRONG' ? r.signal === 'STRONG WATCH' : filter === 'WATCH' ? r.signal !== 'LOW SCORE' : r.signal === 'LOW SCORE')) &&
    (!query || r.symbol.toLowerCase().includes(query.toLowerCase()))
  ), [candidates, filter, query]);

  const exportCsv = () => {
    if (!visible.length) return;
    // FYERS Web watchlist import: one row, comma-separated NSE trading symbols.
    // Penny scanner source is EQ-only, matching the other scanner exports.
    const symbols = visible.map(item => 'NSE:' + item.symbol + '-EQ');
    const csv = '\uFEFF' + symbols.join(',');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'fyers-penny-stocks-' + (latestDate || new Date().toISOString().slice(0, 10)) + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const strongCount = candidates.filter(r => r.signal === 'STRONG WATCH').length;
  const watchCount = candidates.filter(r => r.signal === 'WATCH').length;
  const latestDate = bhavRows.reduce((latest, row) => row.date > latest ? row.date : latest, '') || '—';
  const latestBySymbol = new Map<string, BhavRow>();
  bhavRows.filter(row => row.date === latestDate).forEach(row => latestBySymbol.set(row.symbol, row));
  const latestPriceStats = { under50: Array.from(latestBySymbol.values()).filter(row => Number(row.close) > 0 && Number(row.close) <= 50).length, under100: Array.from(latestBySymbol.values()).filter(row => Number(row.close) > 0 && Number(row.close) <= 100).length, invalid: Array.from(latestBySymbol.values()).filter(row => !Number.isFinite(Number(row.close)) || Number(row.close) <= 0).length };
  const historyDates = Array.from(new Set(bhavRows.map(row => row.date))).sort();
  const validHistoryCloses = bhavRows.map(row => Number(row.close)).filter(value => Number.isFinite(value) && value > 0);
  const historyPriceStats = { under10: validHistoryCloses.filter(value => value < 10).length, from10to50: validHistoryCloses.filter(value => value >= 10 && value <= 50).length, from10to100: validHistoryCloses.filter(value => value >= 10 && value <= 100).length, from10to200: validHistoryCloses.filter(value => value >= 10 && value <= 200).length, from10to500: validHistoryCloses.filter(value => value >= 10 && value <= 500).length, min: validHistoryCloses.length ? Math.min(...validHistoryCloses) : 0, max: validHistoryCloses.length ? Math.max(...validHistoryCloses) : 0 };
  return <div className="space-y-5 pb-24 text-slate-200">
    <section className="rounded-2xl border border-emerald-300/20 bg-gradient-to-br from-[#10251f] to-[#0b1421] p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-300">MOTI · Equity Research</p><h1 className="mt-1 text-2xl font-black text-white">Penny Stock Scanner</h1><p className="mt-2 max-w-3xl text-xs leading-relaxed text-slate-300">NSE Bhavcopy मधील मागील ६ आठवड्यांच्या Smart Money / Swing history मध्ये ₹10 ते निवडलेल्या price cap दरम्यान आलेले EQ stocks शोधतो. Latest EOD भावही दाखवतो. NIFTY market context ऐच्छिक आहे. हा EOD research scanner आहे; live feed नाही.</p></div>
        <button onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"><RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')}/>Refresh</button>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-400">Price screening mode<select value={priceMode} onChange={e => setPriceMode(e.target.value as 'HISTORICAL' | 'LATEST')} className="mt-1 block rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-sm text-white"><option value="HISTORICAL">Historical touch (₹10 to selected cap)</option><option value="LATEST">Latest EOD price</option></select></label>
        <label className="text-xs text-slate-400">Maximum stock price (₹)<select value={maxPrice} onChange={e => setMaxPrice(e.target.value)} className="mt-1 block rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-sm text-white"><option value="20">₹20</option><option value="50">₹50</option><option value="100">₹100</option><option value="200">₹200</option><option value="500">₹500</option></select></label>
        <label className="text-xs text-slate-400">Minimum daily turnover<select value={minTurnover} onChange={e => setMinTurnover(e.target.value)} className="mt-1 block rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-sm text-white"><option value="0">No minimum</option><option value="10">₹10 lakh</option><option value="20">₹20 lakh</option><option value="50">₹50 lakh</option></select></label>
        <label className="min-w-[180px] flex-1 text-xs text-slate-400"><span className="mb-1 block">Search symbol</span><span className="relative block"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500"/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="e.g. IDEA" className="w-full rounded-lg border border-white/10 bg-[#070d18] py-2 pl-9 pr-3 text-sm text-white outline-none"/></span></label>
        <button onClick={exportCsv} disabled={!visible.length} className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"><Download className="h-4 w-4"/>Export FYERS CSV</button>
      </div>
      {error && <p className="mt-3 rounded-lg border border-rose-300/20 bg-rose-300/5 p-3 text-xs text-rose-200">{error}</p>}
      <p className="mt-3 text-[11px] text-slate-400">{loading ? 'Cloud data load होत आहे…' : 'Source dates: ' + latestDate + ' · Loaded EQ rows: ' + bhavRows.length + ' · Smart Money + Swing Bhavcopy' + (niftyEnabled ? ' + NIFTY CSV' : '')}</p>
    </section>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Eligible stocks</p><p className="mt-1 text-2xl font-bold text-white">{candidates.length}</p></div>
      <div className="rounded-xl border border-emerald-300/20 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Strong watch</p><p className="mt-1 text-2xl font-bold text-emerald-300">{strongCount}</p></div>
      <div className="rounded-xl border border-amber-300/20 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Watch</p><p className="mt-1 text-2xl font-bold text-amber-200">{watchCount}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Scoring mode</p><p className="mt-1 text-sm font-bold text-white">{niftyEnabled ? 'Stock + NIFTY' : 'Stock-only'}</p></div>
    </div>
    <section className="rounded-2xl border border-white/10 bg-[#0b1421] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-white">Optional NIFTY market context</h2><p className="mt-1 text-xs text-slate-400">Index-wide option-chain PCR / OI / Volume context. Individual penny stocks साठी option-chain signal समजू नका. ON केल्यास score मध्ये जास्तीत जास्त ±5 गुणांचा परिणाम होतो.</p></div><label className="flex items-center gap-2 text-xs font-semibold text-white"><input type="checkbox" checked={niftyEnabled} onChange={e => setNiftyEnabled(e.target.checked)} className="h-4 w-4 accent-emerald-400"/>Use NIFTY context</label></div>
      {niftyEnabled && <><div className="mt-3 flex flex-wrap items-center justify-between gap-2"><span className={'rounded-lg px-3 py-1.5 text-xs font-bold ' + (niftyContext.score >= 2 ? 'bg-emerald-300/10 text-emerald-200' : niftyContext.score <= -2 ? 'bg-rose-300/10 text-rose-200' : 'bg-slate-300/10 text-slate-300')}>{niftyContext.label}</span></div>
      <p className="mt-2 text-xs text-slate-400">NIFTY option snapshot: {niftyContext.date || 'Not uploaded'} · Market context score: {niftyContext.score > 0 ? '+' : ''}{niftyContext.score} · PCR: {niftyContext.pcr === undefined ? '—' : niftyContext.pcr.toFixed(2)}</p></>}
      {!niftyEnabled && <p className="mt-3 text-xs text-slate-400">NIFTY बंद आहे. Score फक्त stock-specific Bhavcopy data वर आधारित आहे; NIFTY option CSV ची गरज नाही.</p>}
    </section>
    <section className="rounded-2xl border border-sky-300/20 bg-[#0b1421] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-white">Weekly Investment Picks · Bhavcopy Only</h2><p className="mt-1 text-xs text-slate-400">मागील उपलब्ध ३० trading sessions मधील price trend, positive sessions आणि turnover वर आधारित स्वतंत्र shortlist. Promoter holding / fundamentals वापरलेले नाहीत.</p></div>
      <label className="text-xs text-slate-400">Weekly budget (₹)<input type="number" min="150" max="350" step="50" value={weeklyBudget} onChange={e=>setWeeklyBudget(e.target.value)} className="mt-1 block w-28 rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-sm text-white"/></label></div>
      {weeklyPicks.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs"><thead className="border-b border-white/10 text-slate-400"><tr>{['Symbol','Latest Close','6W Return','Positive Sessions','Avg Turnover','Score','Signal','Budget Qty'].map(h=><th key={h} className="px-2 py-2">{h}</th>)}</tr></thead><tbody>{weeklyPicks.map(r=><tr key={r.symbol} className="border-b border-white/[0.06]"><td className="px-2 py-3 font-bold text-white">{r.symbol}</td><td className="px-2 py-3">₹{fmt(r.close)}</td><td className="px-2 py-3">{pct(r.return6w)}</td><td className="px-2 py-3">{Math.round(r.positiveDays*100)}%</td><td className="px-2 py-3">₹{(r.avgTurnover/100000).toFixed(1)}L</td><td className="px-2 py-3 font-bold">{r.score}/100</td><td className="px-2 py-3">{r.signal}</td><td className="px-2 py-3">{r.units} shares</td></tr>)}</tbody></table><p className="mt-2 text-[11px] text-slate-400">Budget quantity अंदाजे आहे; brokerage आणि taxes धरलेले नाहीत. {weeklyPicks.map(r=>r.symbol+': '+r.reasons.join(', ')).join(' · ')}</p></div> : <p className="mt-3 text-xs text-slate-400">किमान १० trading sessions चा Bhavcopy history आणि ₹10–₹350 मधील भाव आवश्यक आहे.</p>}
    </section>
    <section className="rounded-2xl border border-white/10 bg-[#0b1421] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold text-white">Penny stock shortlist</h2><p className="mt-1 text-xs text-slate-400">Historical mode मध्ये मागील ६ आठवड्यांत किमान एका दिवशी Close ₹10 ते निवडलेल्या cap मध्ये असलेले stocks दिसतात; Touch Date हा सर्वात अलीकडचा qualifying दिवस आहे. Latest Close वेगळा दाखवला जातो. Score 100 पैकी; फक्त उपलब्ध data points वापरले जातात.</p></div><select value={filter} onChange={e => setFilter(e.target.value)} className="rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-xs text-white"><option value="ALL">All</option><option value="STRONG">Strong watch</option><option value="WATCH">Watch and above</option><option value="LOW">Low score</option></select></div>
      {loading ? <p className="py-8 text-center text-xs text-slate-400">Loading…</p> : visible.length === 0 ? <p className="py-8 text-center text-xs text-slate-400">{bhavRows.length === 0 ? 'Cloud मधून Bhavcopy data मिळाला नाही. Smart Money Scanner मध्ये CSV upload करून Refresh करा.' : 'डेटा load झाला (' + bhavRows.length + ' EQ rows; latest ' + latestDate + '), पण निवडलेल्या historical / latest price आणि turnover filters मध्ये stocks नाहीत. Latest-date price counts: ₹50 खाली ' + latestPriceStats.under50 + ', ₹100 खाली ' + latestPriceStats.under100 + ', invalid close ' + latestPriceStats.invalid + '. Historical rows: ' + historyDates.length + ' dates (' + (historyDates[0] || '—') + ' ते ' + (historyDates[historyDates.length - 1] || '—') + '); ₹10–₹50 rows ' + historyPriceStats.from10to50 + ', ₹10–₹100 rows ' + historyPriceStats.from10to100 + ', ₹10–₹200 rows ' + historyPriceStats.from10to200 + ', ₹10–₹500 rows ' + historyPriceStats.from10to500 + ', under ₹10 ' + historyPriceStats.under10 + ', valid close min/max ₹' + fmt(historyPriceStats.min) + '/₹' + fmt(historyPriceStats.max) + '. Minimum turnover No minimum ठेवा किंवा Maximum price वाढवा.'}</p> : <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[950px] text-left text-xs"><thead className="border-b border-white/10 text-slate-400"><tr>{['Rank','Symbol','EOD Date','Latest Close','Latest ₹10–Cap Touch Date','Touch Price','1D Change','5D Trend','Volume Ratio','Turnover','Delivery %','MOTI Score','Signal','Reason'].map(h => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}</tr></thead><tbody>{visible.map((r,i) => <tr key={r.symbol} className="border-b border-white/[0.06]"><td className="px-2 py-3 font-bold text-emerald-200">#{i+1}</td><td className="px-2 py-3 font-bold text-white">{r.symbol}</td><td className="px-2 py-3 text-slate-300">{r.date}</td><td className="px-2 py-3 text-slate-200">₹{fmt(r.close)}</td><td className="px-2 py-3 text-slate-300">{r.historicalTouchDate || '—'}</td><td className="px-2 py-3 text-slate-300">{r.historicalTouchPrice === undefined ? '—' : '₹' + fmt(r.historicalTouchPrice)}</td><td className="px-2 py-3 text-slate-300">{pct(r.change)}</td><td className="px-2 py-3 text-slate-300">{pct(r.trend5d)}</td><td className="px-2 py-3 text-slate-300">{r.volumeRatio === undefined ? '—' : r.volumeRatio.toFixed(2)+'x'}</td><td className="px-2 py-3 text-slate-300">₹{(r.turnover/100000).toFixed(1)}L</td><td className="px-2 py-3 text-slate-300">{pct(r.delivery)}</td><td className="px-2 py-3 font-bold text-emerald-200">{r.score}/100</td><td className="px-2 py-3 text-slate-300">{r.signal}</td><td className="max-w-[240px] px-2 py-3 text-slate-400">{r.reasons.join(' · ') || 'No strong confirmation'}</td></tr>)}</tbody></table></div>}
    </section>
    <div className="rounded-xl border border-amber-300/20 bg-amber-300/[.05] p-4"><div className="flex items-start gap-2"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300"/><div><p className="text-xs font-bold text-amber-200">महत्त्वाची मर्यादा</p><p className="mt-1 text-xs leading-relaxed text-slate-300">Penny stock मध्ये कमी liquidity, circuits, spread आणि operator risk जास्त असू शकतो. हा scanner EOD Bhavcopy वर आधारित research shortlist आहे; live price, fundamentals, promoter holding, debt, exchange surveillance किंवा buy/sell recommendation नाही. NIFTY option-chain sentiment ON केल्यास तो फक्त संपूर्ण बाजाराचा संदर्भ आहे; OFF असताना score वर त्याचा परिणाम होत नाही. पुरेसा history / delivery data नसेल तर score अपूर्ण राहू शकतो.</p></div></div></div>
    <p className="flex items-center gap-2 text-[11px] text-slate-500"><Activity className="h-3.5 w-3.5"/>किमान ५ trading sessions चा Bhavcopy history असेल तर volume ratio आणि trend अधिक उपयुक्त होतात.</p>
  </div>;
};
