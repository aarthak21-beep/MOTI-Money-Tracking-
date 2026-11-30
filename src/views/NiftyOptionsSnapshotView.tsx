import React, { useEffect, useMemo, useState } from 'react';
import { loadNiftyOptionsHistory } from '../services/cloudScannerStorage';
import { CalendarClock, RefreshCw } from 'lucide-react';

type SnapshotRow = { expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number };
type DailySnapshot = { date: string; expiry?: string; spot: number; updatedAt?: string | null; source?: string; rows: SnapshotRow[] };
const fmt = (v: number) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const pcrOf = (rows: SnapshotRow[]) => {
  const ce = rows.filter(r => r.type === 'CE').reduce((s, r) => s + r.oi, 0);
  const pe = rows.filter(r => r.type === 'PE').reduce((s, r) => s + r.oi, 0);
  return ce > 0 ? pe / ce : 0;
};

export const NiftyOptionsSnapshotView: React.FC = () => {
  const [history, setHistory] = useState<DailySnapshot[]>([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedExpiry, setSelectedExpiry] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastLoaded, setLastLoaded] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true); setError('');
    try {
      const data = await loadNiftyOptionsHistory<DailySnapshot>();
      const sorted = data.filter(s => s && /^\d{4}-\d{2}-\d{2}$/.test(s.date) && Array.isArray(s.rows))
        .sort((a, b) => a.date.localeCompare(b.date)).slice(-30);
      setHistory(sorted);
      setSelectedDate(current => sorted.some(s => s.date === current) ? current : (sorted[sorted.length - 1]?.date || ''));
      const expiries = Array.from(new Set(sorted.flatMap(s => s.rows.map(r => r.expiry)))).sort().slice(0, 5);
      setSelectedExpiry(current => expiries.includes(current) ? current : (expiries[0] || ''));
      setLastLoaded(new Date().toISOString());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Snapshot history load failed.');
    } finally { setLoading(false); }
  };

  useEffect(() => { void refresh(); }, []);

  const dates = useMemo(() => Array.from(new Set(history.map(s => s.date))).sort(), [history]);
  const expiries = useMemo(() => Array.from(new Set(history.flatMap(s => s.rows.map(r => r.expiry)))).sort().slice(0, 5), [history]);
  const selectedSnapshot = useMemo(() => history.filter(s => s.date === selectedDate && s.rows.some(r => r.expiry === selectedExpiry))
    .map(s => ({ ...s, rows: s.rows.filter(r => r.expiry === selectedExpiry) }))[0], [history, selectedDate, selectedExpiry]);
  const previousSnapshot = useMemo(() => {
    const prior = history.filter(s => s.date < selectedDate && s.rows.some(r => r.expiry === selectedExpiry)).sort((a, b) => b.date.localeCompare(a.date))[0];
    return prior ? { ...prior, rows: prior.rows.filter(r => r.expiry === selectedExpiry) } : undefined;
  }, [history, selectedDate, selectedExpiry]);
  const rows = selectedSnapshot?.rows || [];
  const previousByKey = useMemo(() => new Map((previousSnapshot?.rows || []).map(r => [r.strike + '|' + r.type, r])), [previousSnapshot]);
  const metrics = useMemo(() => dates.map(date => {
    const snap = history.find(s => s.date === date && s.rows.some(r => r.expiry === selectedExpiry));
    const filtered = snap?.rows.filter(r => r.expiry === selectedExpiry) || [];
    return { date, spot: snap?.spot || 0, pcr: pcrOf(filtered), contracts: filtered.length, source: snap?.source || 'Legacy / Unknown' };
  }).filter(x => x.contracts > 0), [dates, history, selectedExpiry]);

  return <div className="space-y-5">
    <div className="rounded-2xl border border-amber-300/20 bg-gradient-to-br from-[#302516] via-[#171b2b] to-[#0d1527] p-5 sm:p-7">
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-200"><CalendarClock className="h-4 w-4" /> MOTI · Historical Data Module</div>
      <h1 className="mt-3 text-2xl font-black text-white sm:text-3xl">NIFTY Snapshot Scanner</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-300">इथे फक्त Cloud मध्ये जतन केलेले daily snapshots दिसतात. Live FYERS refresh किंवा live trading signals या module मध्ये चालत नाहीत.</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">Snapshot date
          <select value={selectedDate} onChange={e => setSelectedDate(e.target.value)} className="min-w-40 rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white">
            {dates.slice().reverse().map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">Expiry
          <select value={selectedExpiry} onChange={e => setSelectedExpiry(e.target.value)} className="min-w-40 rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white">
            {expiries.map(e => <option key={e} value={e}>{e}</option>)}
          </select>
        </label>
        <button onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-amber-300/30 px-3 py-2 text-xs font-bold text-amber-100 disabled:opacity-50"><RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')} /> Refresh history</button>
      </div>
      <p className="mt-3 text-[10px] text-slate-400">{history.length} saved expiry snapshots · {dates.length} dates · last loaded {lastLoaded ? new Date(lastLoaded).toLocaleTimeString('en-IN') : '—'}</p>
    </div>
    {error && <div className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-3 text-xs text-rose-200">{error}</div>}
    {loading && !history.length && <div className="rounded-xl border border-slate-700 bg-[#0d1527] p-5 text-sm text-slate-300">Saved snapshots load होत आहेत…</div>}
    {!loading && !history.length && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-5 text-sm text-amber-100">अजून cloud मध्ये daily snapshots नाहीत. Live scanner मध्ये FYERS EOD refresh किंवा CSV import झाल्यावर इथे history दिसेल.</div>}
    {history.length > 0 && <>
      <div className="grid gap-3 sm:grid-cols-4">
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">Selected date</p><p className="mt-1 text-lg font-black text-white">{selectedDate || '—'}</p></div>
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">NIFTY Spot</p><p className="mt-1 text-lg font-black text-white">{selectedSnapshot ? fmt(selectedSnapshot.spot) : '—'}</p></div>
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">PCR · selected expiry</p><p className="mt-1 text-lg font-black text-white">{selectedSnapshot ? pcrOf(rows).toFixed(2) : '—'}</p></div>
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">Contracts saved</p><p className="mt-1 text-lg font-black text-white">{rows.length}</p></div>
      </div>
      <section className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
        <h2 className="text-sm font-bold text-white">Historical snapshot comparison</h2>
        <p className="mt-1 text-[11px] text-slate-400">Selected date चा प्रत्येक contract मागील उपलब्ध snapshot शी compare केला आहे.</p>
        <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[850px] text-left text-xs">
          <thead className="text-[10px] uppercase text-slate-400"><tr>{['Type','Strike','LTP','Previous LTP','Price Δ %','OI','OI Δ','Change OI','Volume'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead>
          <tbody className="divide-y divide-[#1e2e4f]">{rows.slice().sort((a,b)=>a.strike-b.strike || a.type.localeCompare(b.type)).map(r => {
            const prior = previousByKey.get(r.strike + '|' + r.type);
            const delta = prior && prior.ltp > 0 ? (r.ltp - prior.ltp) / prior.ltp * 100 : undefined;
            return <tr key={r.strike + r.type}><td className="px-3 py-2 font-bold text-white">{r.type}</td><td className="px-3 py-2">{fmt(r.strike)}</td><td className="px-3 py-2">₹{fmt(r.ltp)}</td><td className="px-3 py-2">{prior ? '₹' + fmt(prior.ltp) : '—'}</td><td className={'px-3 py-2 ' + (delta === undefined ? 'text-slate-400' : delta >= 0 ? 'text-emerald-300' : 'text-rose-300')}>{delta === undefined ? '—' : (delta >= 0 ? '+' : '') + delta.toFixed(2) + '%'}</td><td className="px-3 py-2">{fmt(r.oi)}</td><td className="px-3 py-2">{prior ? fmt(r.oi - prior.oi) : '—'}</td><td className="px-3 py-2">{fmt(r.changeOi || 0)}</td><td className="px-3 py-2">{fmt(r.volume || 0)}</td></tr>;
          })}</tbody>
        </table></div>
        <p className="mt-2 text-[10px] text-slate-500">Previous snapshot: {previousSnapshot?.date || 'उपलब्ध नाही'} · Source: {selectedSnapshot?.source || 'Legacy / Unknown'} · ही historical comparison आहे; live quote नाही.</p>
      </section>
      <section className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
        <h2 className="text-sm font-bold text-white">Daily PCR & Spot History</h2>
        <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[540px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Spot</th><th className="px-3 py-2">PCR</th><th className="px-3 py-2">Contracts</th><th className="px-3 py-2">Source</th></tr></thead><tbody className="divide-y divide-[#1e2e4f]">{metrics.map(m=><tr key={m.date}><td className="px-3 py-2 font-bold text-white">{m.date}</td><td className="px-3 py-2">{fmt(m.spot)}</td><td className="px-3 py-2">{m.pcr ? m.pcr.toFixed(2) : '—'}</td><td className="px-3 py-2">{m.contracts}</td><td className="px-3 py-2 text-slate-400">{m.source}</td></tr>)}</tbody></table></div>
      </section>
    </>}
  </div>;
};
