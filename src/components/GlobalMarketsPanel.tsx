import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Globe2, Activity, TrendingUp, Landmark, Gauge, Coins, ArrowUpRight } from 'lucide-react';
import { CLOUD_WORKER_URL, getCloudSessionToken } from '../services/pinAuth';

type FiiFlow = { type:'FII'|'DII'; date:string; buy:number; sell:number; net:number };
type GlobalQuote = { region:string; name:string; symbol:string|null; price:number|null; previousClose?:number|null; change?:number|null; changePercent?:number|null; currency?:string; status:string; quoteTime?:string|null; error?:string };
const money = (value:number, currency:string) => new Intl.NumberFormat('en-IN',{maximumFractionDigits:2}).format(value)+(currency?' '+currency:'');
const groups = ['India','USA','Europe','China','Hong Kong','Japan','South Korea','Taiwan','Australia','Singapore','Macro'];

export const GlobalMarketsPanel: React.FC = () => {
  const [quotes,setQuotes]=useState<GlobalQuote[]>([]);
  const [fiiFlows,setFiiFlows]=useState<FiiFlow[]>([]);
  const [fiiDate,setFiiDate]=useState<string|null>(null);
  const [fiiStatus,setFiiStatus]=useState('LOADING');
  const [updatedAt,setUpdatedAt]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const refresh=useCallback(async()=>{
    if(busy)return;
    setBusy(true);setError('');
    try{
      const jwt=await getCloudSessionToken();
      const res=await fetch(`${CLOUD_WORKER_URL}/api/global-markets`,{headers:{authorization:`Bearer ${jwt}`,'x-finova-feature':'moti-tradex'},cache:'no-store'});
      const body=await res.json();
      if(!res.ok)throw new Error(body.error||'Global market data unavailable.');
      setQuotes(Array.isArray(body.quotes)?body.quotes:[]);
      const fiiRes=await fetch(`${CLOUD_WORKER_URL}/api/fii-dii`,{headers:{authorization:`Bearer ${jwt}`,'x-finova-feature':'moti-tradex'},cache:'no-store'});
      const fiiBody=await fiiRes.json();
      if(fiiRes.ok&&Array.isArray(fiiBody.flows)){setFiiFlows(fiiBody.flows);setFiiDate(fiiBody.date||null);setFiiStatus(fiiBody.status||'AVAILABLE');}
      else {setFiiFlows([]);setFiiDate(null);const detail=typeof fiiBody.details==='string'?fiiBody.details.slice(0,160):'';setFiiStatus((fiiBody.error||'UNAVAILABLE')+(detail?' · '+detail:''));}
      setUpdatedAt(body.updatedAt||body.cacheUpdatedAt||new Date().toISOString());
    }catch(e){setError(e instanceof Error?e.message:'Global market data unavailable.');}
    finally{setBusy(false);}
  },[busy]);
  useEffect(()=>{void refresh();const timer=window.setInterval(()=>void refresh(),300000);return()=>window.clearInterval(timer);},[]);
  const byRegion=useMemo(()=>groups.map(region=>({region,items:quotes.filter(q=>q.region===region)})).filter(g=>g.items.length),[quotes]);
  const byName=useMemo(()=>new Map(quotes.map(q=>[q.name,q])),[quotes]);
  const renderQuote=(name:string)=>{
    const q=byName.get(name);
    if(!q||q.price==null)return <div className="mt-2 text-xs text-slate-400">{q?.status||'WAITING'} · {q?.error||'Quote unavailable; no estimate shown.'}</div>;
    return <><p className="mt-2 text-lg font-black text-white">{money(q.price,q.currency||'')}</p><p className={`mt-1 text-xs font-semibold ${(q.change??0)>=0?'text-emerald-300':'text-rose-300'}`}>{q.change==null?'Change unavailable':`${q.change>=0?'+':''}${money(q.change,q.currency||'')} (${q.changePercent?.toFixed(2)??'—'}%)`}</p><p className="mt-1 text-[10px] text-slate-500">{q.status}{q.quoteTime?' · '+new Date(q.quoteTime).toLocaleString('en-IN'):''}</p></>;
  };
  const impactCards=[
    {n:'1',title:'US Market Cues',desc:'Overnight global risk sentiment',icon:TrendingUp,items:['S&P 500','NASDAQ 100','Dow Jones']},
    {n:'2',title:'GIFT Nifty',desc:'Indicative signal for India opening',icon:ArrowUpRight,items:['GIFT NIFTY']},
    {n:'3',title:'Asian Markets',desc:'Morning regional market direction',icon:Globe2,items:['Nikkei 225','Hang Seng','KOSPI','Shanghai Composite']},
    {n:'4',title:'USD/INR & Crude Oil',desc:'Currency and energy-cost pressure',icon:Coins,items:['USD/INR','WTI Crude Oil']},
    {n:'5',title:'FII / DII Activity',desc:'Daily institutional cash-market flows · ₹ Crore',icon:Landmark,items:[]},
    {n:'6',title:'India VIX & Bank Nifty',desc:'Volatility and banking-sector strength',icon:Gauge,items:['INDIA VIX','NIFTY BANK']}
  ];
  return <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><div className="flex items-center gap-2"><Globe2 className="h-4 w-4 text-cyan-300"/><h2 className="text-sm font-bold text-white">Global Markets · World Indices</h2></div>
      <p className="mt-1 text-xs text-slate-400">Global cues आणि Indian market impact · Live उपलब्ध नसेल तर latest completed close.</p></div>
      <button type="button" onClick={()=>void refresh()} disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${busy?'animate-spin':''}`}/>{busy?'Refreshing…':'Refresh Markets'}</button>
    </div>
    {error&&<p role="alert" className="mt-3 text-xs text-rose-300">{error}</p>}
    <div className="mt-5">
      <div className="mb-3 flex items-center gap-2"><Activity className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300">India Market Impact · 6 Key Signals</h3></div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {impactCards.map(card=>{const Icon=card.icon;return <article key={card.n} className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
          <div className="flex items-start gap-2"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-cyan-300/10 text-xs font-bold text-cyan-200">{card.n}</span><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><Icon className="h-4 w-4 text-cyan-300"/><h4 className="text-xs font-bold text-slate-100">{card.title}</h4></div><p className="mt-1 text-[10px] text-slate-500">{card.desc}</p></div></div>
          {card.items.length>0?card.items.map(name=><div key={name} className="mt-3 border-t border-white/5 pt-2"><p className="text-[10px] font-semibold text-slate-300">{name}</p>{renderQuote(name)}</div>):<div className="mt-3 space-y-2">
            {fiiDate&&<p className="text-[10px] text-slate-400">Report date: {fiiDate} · {fiiStatus}</p>}
            {fiiFlows.length?fiiFlows.map(flow=><div key={flow.type} className="rounded-lg border border-white/5 bg-white/[0.03] p-2">
              <div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-slate-100">{flow.type==='FII'?'FII / FPI':'DII'}</span><span className={`text-xs font-bold ${flow.net>=0?'text-emerald-300':'text-rose-300'}`}>{flow.net>=0?'+':''}₹{flow.net.toLocaleString('en-IN',{maximumFractionDigits:2})} Cr</span></div>
              <p className="mt-1 text-[10px] text-slate-400">Buy ₹{flow.buy.toLocaleString('en-IN',{maximumFractionDigits:2})} Cr · Sell ₹{flow.sell.toLocaleString('en-IN',{maximumFractionDigits:2})} Cr</p>
            </div>):<p className="rounded-lg border border-amber-300/10 bg-amber-300/5 p-2 text-[10px] text-amber-100">{fiiStatus==='LOADING'?'Loading NSE report…':fiiStatus+' · No unverified values shown.'}</p>}
            <p className="text-[9px] text-slate-500">NSE cash segment · provisional daily data; published after market close.</p>
          </div>}
        </article>})}
      </div>
    </div>
    {byRegion.length===0&&!error&&<p className="mt-4 text-xs text-slate-400">Global indices data load होत आहे…</p>}
    <div className="mt-5 space-y-4">
      <div className="flex items-center gap-2"><Globe2 className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300">Full Global Market Watchlist</h3></div>
      {byRegion.map(group=><div key={group.region}>
        <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-cyan-300">{group.region}</h4>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {group.items.map(q=><article key={q.symbol||q.name} className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
            <div className="flex items-start justify-between gap-2"><p className="text-xs font-semibold text-slate-200">{q.name}</p><span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${q.status==='DELAYED'?'bg-amber-300/10 text-amber-200':q.status==='LAST CLOSE'?'bg-slate-700 text-slate-300':q.status==='UNAVAILABLE'?'bg-rose-300/10 text-rose-300':'bg-emerald-300/10 text-emerald-300'}`}>{q.status}</span></div>
            <p className="mt-2 text-xl font-black text-white">{q.price==null?'—':money(q.price,q.currency||'')}</p>
            <p className={`mt-1 text-xs font-semibold ${(q.change??0)>=0?'text-emerald-300':'text-rose-300'}`}>{q.change==null?'—':`${q.change>=0?'+':''}${money(q.change,q.currency||'')} (${q.changePercent?.toFixed(2)??'—'}%)`}</p>
            {q.error&&<p className="mt-1 text-[10px] text-rose-300">{q.error}</p>}
            {q.quoteTime&&<p className="mt-2 text-[10px] text-slate-500">Quote: {new Date(q.quoteTime).toLocaleString('en-IN')}</p>}
          </article>)}
        </div>
      </div>)}
    </div>
    {updatedAt&&<p className="mt-3 text-[10px] text-slate-500">MOTI fetch: {new Date(updatedAt).toLocaleString('en-IN')} · Auto refresh: 5 min · Quotes: Yahoo Finance · FII/DII: NSE India · Daily provisional data.</p>}
  </section>;
};
