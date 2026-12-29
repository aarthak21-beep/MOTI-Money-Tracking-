import React, { useMemo, useState } from 'react';
import { ArrowLeft, Search, Building2, CalendarDays, Info, ListFilter, Trophy } from 'lucide-react';
import fundamentals from '../data/pennyFundamentals.json';

type Company = {
  symbol: string; company: string; sector: string; segment: string; period: string;
  revenue: number | null; operatingProfit: number | null; opm: number | null;
  netProfit: number | null; eps: number | null; salesGrowthYoY: number | null;
  grossNpa?: number | null; netNpa?: number | null;
  profitGrowthYoY: number | null; previousPeriod: string | null;
};
const data = fundamentals as { source: string; sourceAsOf: string; metricBasis: string; companies: Company[] };
const fmt = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const pct = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%';
const money = (v: number | null | undefined) => v == null ? '—' : '₹' + fmt(v) + ' Cr';

// Transparent screening points from available fields only; not an investment or valuation score.
const screeningPoints = (c: Company) =>
  (c.netProfit != null && c.netProfit > 0 ? 2 : 0) +
  (c.operatingProfit != null && c.operatingProfit > 0 ? 2 : 0) +
  (c.opm != null && c.opm >= 10 ? 1 : 0) +
  (c.salesGrowthYoY != null && c.salesGrowthYoY > 0 ? 1 : 0) +
  (c.profitGrowthYoY != null && c.profitGrowthYoY > 0 ? 1 : 0);

export const FundamentalAnalysisView: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const [query, setQuery] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState('');
  const [bulkFilter, setBulkFilter] = useState<'all' | 'positive' | 'risk'>('all');
  const [showAll, setShowAll] = useState(false);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return data.companies.filter(c => c.symbol.toLowerCase().includes(q) || c.company.toLowerCase().includes(q)).slice(0, 12);
  }, [query]);
  const ranked = useMemo(() => [...data.companies].sort((a,b) =>
    screeningPoints(b)-screeningPoints(a) ||
    (b.salesGrowthYoY ?? -Infinity)-(a.salesGrowthYoY ?? -Infinity) ||
    (b.profitGrowthYoY ?? -Infinity)-(a.profitGrowthYoY ?? -Infinity)
  ), []);
  const filteredRanked = ranked.filter(c => bulkFilter === 'positive'
    ? c.netProfit != null && c.netProfit > 0 && c.operatingProfit != null && c.operatingProfit > 0
    : bulkFilter === 'risk'
      ? (c.netProfit != null && c.netProfit < 0) || (c.operatingProfit != null && c.operatingProfit < 0) || (c.salesGrowthYoY != null && c.salesGrowthYoY < 0)
      : true);
  const visibleRanked = showAll ? filteredRanked : filteredRanked.slice(0, 30);
  const selected = data.companies.find(c => c.symbol === selectedSymbol);
  const metricRows = selected ? [
    ['Revenue', money(selected.revenue)], ['Operating Profit', money(selected.operatingProfit)],
    ['Operating Margin', selected.opm == null ? '—' : fmt(selected.opm) + '%'],
    ['Net Profit', money(selected.netProfit)], ['EPS', selected.eps == null ? '—' : '₹' + fmt(selected.eps)],
    ['Revenue Growth YoY', pct(selected.salesGrowthYoY)], ['Profit Growth YoY', pct(selected.profitGrowthYoY)]
  ] : [];
  const flags = selected ? [
    ...(selected.netProfit != null && selected.netProfit < 0 ? ['Net Profit तोट्यात आहे.'] : []),
    ...(selected.operatingProfit != null && selected.operatingProfit < 0 ? ['Operating Profit नकारात्मक आहे.'] : []),
    ...(selected.salesGrowthYoY != null && selected.salesGrowthYoY < 0 ? ['Revenue Growth मागील वर्षाच्या तुलनेत कमी आहे.'] : []),
    ...(selected.profitGrowthYoY != null && selected.profitGrowthYoY < 0 ? ['Profit Growth मागील वर्षाच्या तुलनेत कमी आहे.'] : []),
    ...(selected.opm != null && selected.opm < 5 ? ['Operating Margin 5% पेक्षा कमी आहे; sector context तपासा.'] : [])
  ] : [];
  return <div className="space-y-5 rounded-2xl bg-[#050b14] p-3 text-slate-200 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-widest text-emerald-300">MOTI Tips · Free Module</p><h2 className="mt-1 text-2xl font-black text-white">Fundamental Analysis</h2><p className="mt-1 text-sm text-slate-400">कंपनीचे आर्थिक आकडे आणि वर्षागणिक वाढ तपासा. डेटासेटमध्ये {data.companies.length.toLocaleString('en-IN')} कंपन्या आहेत.</p></div>
      <button onClick={onBack} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/5"><ArrowLeft className="h-4 w-4"/> MOTI Tips</button>
    </div>
    <div className="rounded-2xl border border-emerald-300/15 bg-[#0b1724] p-4">
      <label className="mb-2 block text-sm font-bold text-white">कंपनीचे नाव किंवा NSE Symbol शोधा</label>
      <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#07101b] px-3"><Search className="h-4 w-4 text-slate-400"/><input value={query} onChange={e => { setQuery(e.target.value); setSelectedSymbol(''); }} placeholder="उदा. RELIANCE किंवा Tata" className="w-full bg-transparent py-3 text-sm text-white outline-none"/></div>
      {matches.length > 0 && <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-white/10">{matches.map(c => <button key={c.symbol} onClick={() => {setSelectedSymbol(c.symbol);setQuery(c.symbol + ' · ' + c.company);}} className="flex w-full items-center justify-between gap-3 border-b border-white/5 px-3 py-3 text-left last:border-0 hover:bg-white/5"><span><b className="block text-sm text-white">{c.company}</b><span className="text-xs text-slate-400">{c.symbol} · {c.sector}</span></span><span className="text-xs text-emerald-300">{c.segment}</span></button>)}</div>}
      {query.trim() && matches.length === 0 && !selected && <p className="mt-3 text-sm text-amber-200">या शोधासाठी कंपनी सापडली नाही.</p>}
    </div>
    <section className="space-y-3 rounded-2xl border border-sky-300/15 bg-[#0b1724] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="flex items-center gap-2 font-bold text-white"><Trophy className="h-4 w-4 text-amber-300"/> Bulk Fundamental Screening</p><p className="mt-1 text-xs text-slate-400">सर्व कंपन्यांची एकत्र तुलना · वेगळे search करण्याची गरज नाही.</p></div><span className="rounded-lg bg-white/5 px-2 py-1 text-xs text-slate-300">{filteredRanked.length.toLocaleString('en-IN')} कंपन्या</span></div>
      <div className="flex flex-wrap items-center gap-2"><ListFilter className="h-4 w-4 text-slate-400"/><select value={bulkFilter} onChange={e => {setBulkFilter(e.target.value as 'all'|'positive'|'risk');setShowAll(false);}} className="rounded-lg border border-white/10 bg-[#07101b] px-3 py-2 text-xs text-white"><option value="all">सर्व कंपन्या</option><option value="positive">Positive profit + operating profit</option><option value="risk">Negative / weak signals</option></select></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[570px] text-left text-xs"><thead className="text-slate-400"><tr className="border-b border-white/10"><th className="px-2 py-2"># / कंपनी</th><th className="px-2 py-2">Revenue</th><th className="px-2 py-2">Net Profit</th><th className="px-2 py-2">OPM</th><th className="px-2 py-2">Sales Growth</th><th className="px-2 py-2">Points / 7</th></tr></thead><tbody>{visibleRanked.map((c,i)=><tr key={c.symbol} className="border-b border-white/5 hover:bg-white/[0.035]"><td className="px-2 py-2"><button className="text-left" onClick={()=>{setSelectedSymbol(c.symbol);setQuery(c.symbol+' · '+c.company);}}><b className="block text-white">{i+1}. {c.company}</b><span className="text-slate-500">{c.symbol}</span></button></td><td className="px-2 py-2">{money(c.revenue)}</td><td className="px-2 py-2">{money(c.netProfit)}</td><td className="px-2 py-2">{c.opm == null ? '—' : fmt(c.opm)+'%'}</td><td className="px-2 py-2">{pct(c.salesGrowthYoY)}</td><td className="px-2 py-2 font-bold text-emerald-300">{screeningPoints(c)}/7</td></tr>)}</tbody></table></div>
      {filteredRanked.length > 30 && <button onClick={()=>setShowAll(v=>!v)} className="rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/5">{showAll ? 'Top 30 दाखवा' : 'सर्व कंपन्या दाखवा'}</button>}
      <p className="text-xs leading-relaxed text-slate-500">Points हे फक्त उपलब्ध 5 संकेतांवर आधारित प्राथमिक screening आहेत: positive net profit (2), positive operating profit (2), OPM किमान 10% (1), positive sales growth (1), positive profit growth (1). हा पूर्ण Fundamental Score किंवा buy/sell recommendation नाही; sector comparison आणि missing data विचारात घ्यावे.</p>
    </section>
    {selected && <div className="space-y-4">
      <div className="rounded-2xl border border-white/10 bg-[#0b1724] p-4"><div className="flex items-start justify-between gap-3"><div><h3 className="text-xl font-black text-white">{selected.company}</h3><p className="mt-1 text-xs text-slate-400">{selected.symbol} · {selected.sector} · {selected.segment}</p></div><Building2 className="h-6 w-6 text-emerald-300"/></div><div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">{metricRows.map(([label,value])=><div key={label} className="rounded-xl border border-white/[0.06] bg-white/[0.035] p-3"><p className="text-xs text-slate-400">{label}</p><p className="mt-1 text-base font-bold text-white">{value}</p></div>)}</div></div>
      <div className="rounded-2xl border border-white/10 bg-[#0b1724] p-4"><h3 className="font-bold text-white">निरीक्षण</h3>{flags.length ? <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-200">{flags.map(f=><li key={f}>{f}</li>)}</ul> : <p className="mt-2 text-sm text-slate-300">उपलब्ध आकड्यांमध्ये वरील नियमांनुसार ठळक नकारात्मक संकेत दिसत नाहीत. याचा अर्थ शेअर खरेदी करावा असा नाही.</p>}<p className="mt-3 text-xs text-slate-500">Debt, ROE/ROCE, valuation आणि promoter pledge या डेटासेटमध्ये नाहीत; त्यामुळे त्यांचे मूल्यांकन केलेले नाही.</p></div>
    </div>}
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-300/10 bg-sky-300/5 p-3 text-xs text-slate-300"><CalendarDays className="h-4 w-4 text-sky-300"/> Data as of {data.sourceAsOf} · {data.metricBasis} basis · Source: {data.source}</div>
    <div className="flex gap-2 rounded-xl border border-amber-300/15 bg-amber-300/5 p-3 text-xs leading-relaxed text-amber-100"><Info className="mt-0.5 h-4 w-4 shrink-0"/> हा उपलब्ध historical dataset आहे; live market feed नाही. आकडे गुंतवणुकीपूर्वी कंपनीच्या अधिकृत filings मधून पडताळा. Incomplete data मुळे कोणताही एकूण Fundamental Score दाखवलेला नाही.</div>
  </div>;
};
