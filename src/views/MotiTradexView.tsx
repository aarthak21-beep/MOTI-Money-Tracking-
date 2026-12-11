import React, { useEffect, useMemo, useState } from 'react';
import { loadNiftyOptionsHistory } from '../services/cloudScannerStorage';

type CsvRow = { expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number; bid?: number; ask?: number };
type CsvSnapshot = { date: string; expiry?: string; source?: string; updatedAt?: string | null; spot: number; rows: CsvRow[] };
type Sample = { date: string; x: number[]; y: number };
type Signal = { expiry: string; strike: number; type: 'CE' | 'PE'; probability: number; ltp: number };

const money = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
const expiryDateISO = (value: string) => {
  const parts = String(value || '').trim().replace(/\//g, '-').split('-');
  if (parts.length !== 3) return '';
  if (parts[0].length === 4) return parts[0] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0');
  if (parts[2].length === 4) return parts[2] + '-' + parts[1].padStart(2, '0') + '-' + parts[0].padStart(2, '0');
  return '';
};
const features = (row: CsvRow, spot: number) => [
  Math.log1p(Math.max(0, Number(row.oi) || 0)),
  Math.log1p(Math.max(0, Number(row.volume) || 0)),
  Math.max(-5, Math.min(5, (Number(row.changeOi) || 0) / Math.max(1, Number(row.oi) || 1) * 100)),
  Math.max(0, Math.min(200, Number(row.iv) || 0)),
  spot > 0 ? Math.max(-10, Math.min(10, (Number(row.strike) - spot) / spot * 100)) : 0,
  row.type === 'CE' ? 1 : -1
];
const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const trainModel = (samples: Sample[]) => {
  const dimensions = samples[0].x.length;
  const means = Array.from({ length: dimensions }, (_, j) => samples.reduce((s, v) => s + v.x[j], 0) / samples.length);
  const scales = means.map((mean, j) => Math.sqrt(samples.reduce((s, v) => s + (v.x[j] - mean) ** 2, 0) / samples.length) || 1);
  const normalized = samples.map(s => s.x.map((v, j) => (v - means[j]) / scales[j]));
  const weights = Array(dimensions + 1).fill(0);
  for (let epoch = 0; epoch < 350; epoch++) {
    const gradients = Array(dimensions + 1).fill(0);
    normalized.forEach((x, i) => {
      const p = sigmoid(weights[0] + x.reduce((sum, v, j) => sum + v * weights[j + 1], 0));
      const error = p - samples[i].y;
      gradients[0] += error;
      x.forEach((v, j) => { gradients[j + 1] += error * v; });
    });
    weights.forEach((_, j) => { weights[j] -= 0.08 * (gradients[j] / samples.length + (j ? 0.01 * weights[j] : 0)); });
  }
  return {
    predict: (x: number[]) => sigmoid(weights[0] + x.reduce((sum, v, j) => sum + ((v - means[j]) / scales[j]) * weights[j + 1], 0))
  };
};

export const MotiTradexView: React.FC = () => {
  const [history, setHistory] = useState<CsvSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [expiry, setExpiry] = useState('');

  useEffect(() => {
    let active = true;
    const refresh = () => setRefreshKey(v => v + 1);
    window.addEventListener('moti-nifty-options-updated', refresh);
    (async () => {
      setLoading(true);
      try {
        const data = await loadNiftyOptionsHistory<CsvSnapshot>();
        const csv = data.filter(s => s.source === 'CSV IMPORT' && Array.isArray(s.rows) && s.rows.length)
          .sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (active) { setHistory(csv); setLoadError(''); }
      } catch (e) {
        if (active) setLoadError(e instanceof Error ? e.message : 'CSV history load अयशस्वी.');
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; window.removeEventListener('moti-nifty-options-updated', refresh); };
  }, [refreshKey]);

  const analysis = useMemo(() => {
    const samples: Sample[] = [];
    const byContract = new Map<string, Array<{ date: string; x: number[]; ltp: number }>>();
    history.forEach(snapshot => {
      (snapshot.rows || []).forEach(row => {
        const ltp = Number(row.ltp);
        if (!(ltp > 0) || !(Number(row.strike) > 0)) return;
        const key = [row.expiry || snapshot.expiry || '', row.strike, row.type].join('|');
        const list = byContract.get(key) || [];
        list.push({ date: String(snapshot.date), x: features(row, Number(snapshot.spot) || 0), ltp });
        byContract.set(key, list);
      });
    });
    byContract.forEach(points => {
      points.sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 0; i < points.length - 1; i++) {
        if (points[i + 1].date <= points[i].date) continue;
        samples.push({ date: points[i].date, x: points[i].x, y: points[i + 1].ltp > points[i].ltp ? 1 : 0 });
      }
    });
    samples.sort((a, b) => a.date.localeCompare(b.date));
    const dates = new Set(history.map(s => s.date));
    if (samples.length < 30 || dates.size < 3) return { samples, dates: dates.size, accuracy: null as number | null, signals: [] as Signal[], enough: false };
    const split = Math.max(1, Math.min(samples.length - 1, Math.floor(samples.length * 0.8)));
    const train = trainModel(samples.slice(0, split));
    const validation = samples.slice(split);
    const accuracy = validation.length ? validation.filter(s => (train.predict(s.x) >= 0.5 ? 1 : 0) === s.y).length / validation.length * 100 : null;
    const finalModel = trainModel(samples);
    const latest = history[history.length - 1];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const signals = (latest?.rows || []).filter(row => expiryDateISO(row.expiry || latest.expiry || '') > today && Number(row.ltp) > 0)
      .map(row => ({ expiry: row.expiry || latest.expiry || '', strike: Number(row.strike), type: row.type, ltp: Number(row.ltp), probability: finalModel.predict(features(row, Number(latest.spot) || 0)) }))
      .sort((a, b) => Math.abs(b.probability - 0.5) - Math.abs(a.probability - 0.5))
      .slice(0, 12);
    return { samples, dates: dates.size, accuracy, signals, enough: true };
  }, [history]);

  const latest = history[history.length - 1];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const validRows = (latest?.rows || []).filter(row => expiryDateISO(row.expiry || latest?.expiry || '') > today);
  const expiries = Array.from(new Set(validRows.map(row => row.expiry || latest?.expiry || '').filter(Boolean))).sort();
  const activeExpiry = expiries.includes(expiry) ? expiry : expiries[0] || '';
  const chainRows = validRows.filter(row => (row.expiry || latest?.expiry || '') === activeExpiry).sort((a, b) => a.strike - b.strike || a.type.localeCompare(b.type));

  return <div className="space-y-5">
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-sm font-bold text-white">NSE Option Chain · CSV Data</h2><p className="mt-1 text-xs text-slate-400">NIFTY Options Scanner मधून upload केलेल्या NSE CSV snapshots वर आधारित. Live market feed नाही.</p></div>
        <button type="button" onClick={() => setRefreshKey(v => v + 1)} className="rounded-lg border border-cyan-300/30 px-3 py-2 text-xs font-semibold text-cyan-200">Refresh CSV</button>
      </div>
      {loading && <p className="mt-4 text-xs text-slate-400">CSV history load होत आहे…</p>}
      {loadError && <p role="alert" className="mt-3 text-xs text-rose-300">{loadError}</p>}
      {!loading && !loadError && !history.length && <p className="mt-4 text-xs text-amber-300">अजून CSV history नाही. NIFTY Options Scanner मध्ये NSE option-chain CSV upload करा.</p>}
      {latest && <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-300"><span>Spot: <b className="text-white">{money(Number(latest.spot) || 0)}</b></span><span>CSV date: <b className="text-white">{latest.date}</b></span><span>Historical snapshots: <b className="text-white">{history.length}</b></span></div>}
      {expiries.length > 0 && <div className="mt-4"><label className="mr-2 text-xs text-slate-400" htmlFor="tradex-expiry">Expiry</label><select id="tradex-expiry" value={activeExpiry} onChange={e => setExpiry(e.target.value)} className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white">{expiries.map(e => <option key={e} value={e}>{e}</option>)}</select></div>}
      {chainRows.length > 0 && <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[560px] text-right text-[11px]"><thead className="text-slate-400"><tr><th className="p-2 text-left">Type</th><th className="p-2">Strike</th><th className="p-2">LTP</th><th className="p-2">OI</th><th className="p-2">OI Change</th><th className="p-2">Volume</th><th className="p-2">IV</th></tr></thead><tbody>{chainRows.map((row, i) => <tr key={i} className="border-t border-slate-700/70 text-slate-200"><td className={`p-2 text-left font-bold ${row.type === 'CE' ? 'text-emerald-300' : 'text-rose-300'}`}>{row.type}</td><td className="p-2">{money(row.strike)}</td><td className="p-2">{money(row.ltp)}</td><td className="p-2">{money(row.oi)}</td><td className="p-2">{money(row.changeOi || 0)}</td><td className="p-2">{money(row.volume || 0)}</td><td className="p-2">{row.iv == null ? '—' : money(row.iv)}</td></tr>)}</tbody></table></div>}
    </section>

    <section className="rounded-2xl border border-violet-300/25 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-sm font-bold text-white">MOTI ML Signal Dashboard</h2><p className="mt-1 text-xs text-slate-400">CSV history वर logistic-regression ML model train होते. पुढील उपलब्ध snapshot मध्ये option premium वर/खाली गेला का हे शिकते.</p></div><span className="rounded-full border border-violet-300/30 px-3 py-1 text-[10px] font-semibold text-violet-200">CSV-trained ML</span></div>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3"><div className="rounded-xl bg-slate-800/70 p-3"><p className="text-[10px] text-slate-400">Training samples</p><p className="mt-1 text-lg font-bold text-white">{analysis.samples.length}</p></div><div className="rounded-xl bg-slate-800/70 p-3"><p className="text-[10px] text-slate-400">CSV dates</p><p className="mt-1 text-lg font-bold text-white">{analysis.dates}</p></div><div className="col-span-2 rounded-xl bg-slate-800/70 p-3 sm:col-span-1"><p className="text-[10px] text-slate-400">Holdout accuracy</p><p className="mt-1 text-lg font-bold text-white">{analysis.accuracy == null ? '—' : `${analysis.accuracy.toFixed(1)}%`}</p></div></div>
      {!analysis.enough ? <p className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-200">ML signal साठी पुरेसा data नाही. किमान 3 वेगवेगळ्या CSV dates आणि 30 consecutive contract samples लागतील. अधिक historical CSV snapshots upload करा.</p> : <><p className="mt-4 text-[11px] text-slate-400">Holdout accuracy ही जुन्या unseen samples वरील मोजणी आहे; भविष्यातील अचूकतेची हमी नाही. Signal म्हणजे contract premium वाढण्याची model probability.</p><div className="mt-3 space-y-2">{analysis.signals.map((signal, i) => { const up = signal.probability >= 0.5; const confidence = Math.round((up ? signal.probability : 1 - signal.probability) * 100); return <div key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/70 p-3"><div><p className="text-xs font-bold text-white">{signal.strike} {signal.type} · {signal.expiry}</p><p className="mt-1 text-[10px] text-slate-400">CSV LTP ₹{money(signal.ltp)} · Premium {up ? 'UP' : 'DOWN'} probability {(signal.probability * 100).toFixed(1)}%</p></div><span className={`text-sm font-bold ${up ? 'text-emerald-300' : 'text-rose-300'}`}>{up ? 'UP' : 'DOWN'} · {confidence}%</span></div>; })}{!analysis.signals.length && <p className="text-xs text-slate-400">Latest CSV मध्ये active expiry चे usable contracts नाहीत.</p>}</div></>}
      <p className="mt-4 text-[10px] text-slate-500">हे decision-support आहे, buy/sell call नाही. CSV snapshots कमी किंवा विसंगत असतील तर signal वापरू नका. Paper trading / trade-entry module काढले आहे.</p>
    </section>
  </div>;
};
