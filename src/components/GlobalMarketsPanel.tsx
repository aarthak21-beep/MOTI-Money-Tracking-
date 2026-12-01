import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Globe2 } from 'lucide-react';
import { CLOUD_WORKER_URL, getCloudSessionToken } from '../services/pinAuth';

type GlobalQuote = { region:string; name:string; symbol:string; price:number|null; previousClose?:number|null; change?:number|null; changePercent?:number|null; currency?:string; status:string; quoteTime?:string|null; error?:string };
const money = (value:number, currency:string) => new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(value)+(currency?' '+currency:'');
const groups = ['India','USA','Europe','China','Hong Kong','Japan','South Korea','Taiwan','Australia','Singapore'];

export const GlobalMarketsPanel: React.FC = () => {
  const [quotes,setQuotes]=useState<GlobalQuote[]>([]);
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
      setUpdatedAt(body.updatedAt||body.cacheUpdatedAt||new Date().toISOString());
    }catch(e){setError(e instanceof Error?e.message:'Global market data unavailable.');}
    finally{setBusy(false);}
  },[busy]);
  useEffect(()=>{void refresh();const timer=window.setInterval(()=>void refresh(),300000);return()=>window.clearInterval(timer);},[]);
  const byRegion=useMemo(()=>groups.map(region=>({region,items:quotes.filter(q=>q.region===region)})).filter(g=>g.items.length),[quotes]);
  return <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><div className="flex items-center gap-2"><Globe2 className="h-4 w-4 text-cyan-300"/><h2 className="text-sm font-bold text-white">Global Markets · World Indices</h2></div>
      <p className="mt-1 text-xs text-slate-400">India, USA, Europe, China, Japan आणि इतर प्रमुख बाजार · Live उपलब्ध नसेल तर latest close.</p></div>
      <button type="button" onClick={()=>void refresh()} disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${busy?'animate-spin':''}`}/>{busy?'Refreshing…':'Refresh Markets'}</button>
    </div>
    {error&&<p role="alert" className="mt-3 text-xs text-rose-300">{error}</p>}
    {byRegion.length===0&&!error&&<p className="mt-4 text-xs text-slate-400">Global indices data load होत आहे…</p>}
    <div className="mt-4 space-y-4">
      {byRegion.map(group=><div key={group.region}>
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-cyan-300">{group.region}</h3>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {group.items.map(q=><article key={q.symbol} className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
            <div className="flex items-start justify-between gap-2"><p className="text-xs font-semibold text-slate-200">{q.name}</p><span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${q.status==='DELAYED'?'bg-amber-300/10 text-amber-200':q.status==='LAST CLOSE'?'bg-slate-700 text-slate-300':q.status==='UNAVAILABLE'?'bg-rose-300/10 text-rose-300':'bg-emerald-300/10 text-emerald-300'}`}>{q.status}</span></div>
            <p className="mt-2 text-xl font-black text-white">{q.price==null?'—':money(q.price,q.currency||'')}</p>
            <p className={`mt-1 text-xs font-semibold ${(q.change??0)>=0?'text-emerald-300':'text-rose-300'}`}>{q.change==null?'—':`${q.change>=0?'+':''}${money(q.change,q.currency||'')} (${q.changePercent?.toFixed(2)??'—'}%)`}</p>
            {q.error&&<p className="mt-1 text-[10px] text-rose-300">{q.error}</p>}
            {q.quoteTime&&<p className="mt-2 text-[10px] text-slate-500">Quote: {new Date(q.quoteTime).toLocaleString('en-IN')}</p>}
          </article>)}
        </div>
      </div>)}
    </div>
    {updatedAt&&<p className="mt-3 text-[10px] text-slate-500">MOTI fetch: {new Date(updatedAt).toLocaleString('en-IN')} · Auto refresh: 5 min · Source: Yahoo Finance · Indicative, may be delayed.</p>}
  </section>;
};
