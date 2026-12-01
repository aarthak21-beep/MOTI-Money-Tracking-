import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Globe2, Activity, TrendingUp, Landmark, Gauge, Coins, ArrowUpRight, ShieldAlert } from 'lucide-react';
import { CLOUD_WORKER_URL, getCloudSessionToken } from '../services/pinAuth';

type FiiFlow = { type:'FII'|'DII'; date:string; buy:number; sell:number; net:number };
type GlobalQuote = { region:string; name:string; symbol:string|null; price:number|null; previousClose?:number|null; change?:number|null; changePercent?:number|null; currency?:string; status:string; quoteTime?:string|null; error?:string };
const money = (value:number, currency:string) => new Intl.NumberFormat('en-IN',{maximumFractionDigits:2}).format(value)+(currency?' '+currency:'');
const signalRules = [
  {name:'GIFT NIFTY',weight:25,direction:1,threshold:1},
  {name:'S&P 500',weight:15,direction:1,threshold:1},
  {name:'NASDAQ 100',weight:10,direction:1,threshold:1.5},
  {name:'Dow Jones',weight:5,direction:1,threshold:1},
  {name:'Nikkei 225',weight:8,direction:1,threshold:1.5},
  {name:'Hang Seng',weight:7,direction:1,threshold:1.5},
  {name:'USD/INR',weight:8,direction:-1,threshold:0.5},
  {name:'WTI Crude Oil',weight:7,direction:-1,threshold:2},
  {name:'INDIA VIX',weight:5,direction:-1,threshold:10},
  {name:'NIFTY BANK',weight:5,direction:1,threshold:1.5}
];
const groups = ['India','USA','Japan','Hong Kong','Macro'];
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
      const headers={authorization:`Bearer ${jwt}`,'x-finova-feature':'moti-tradex'};
      const res=await fetch(`${CLOUD_WORKER_URL}/api/global-markets`,{headers,cache:'no-store'});
      const body=await res.json();
      if(!res.ok)throw new Error(body.error||'Global market data unavailable.');
      setQuotes(Array.isArray(body.quotes)?body.quotes:[]);
      const fiiRes=await fetch(`${CLOUD_WORKER_URL}/api/fii-dii`,{headers,cache:'no-store'});
      const fiiBody=await fiiRes.json();
      if(fiiRes.ok&&Array.isArray(fiiBody.flows)){setFiiFlows(fiiBody.flows);setFiiDate(fiiBody.date||null);setFiiStatus(fiiBody.status||'AVAILABLE');}
      else{setFiiFlows([]);setFiiDate(null);const detail=typeof fiiBody.details==='string'?fiiBody.details.slice(0,120):'';setFiiStatus((fiiBody.error||'UNAVAILABLE')+(detail?' · '+detail:''));}
      setUpdatedAt(body.updatedAt||body.cacheUpdatedAt||new Date().toISOString());
    }catch(e){setError(e instanceof Error?e.message:'Global market data unavailable.');}
    finally{setBusy(false);}
  },[busy]);
  useEffect(()=>{void refresh();const timer=window.setInterval(()=>void refresh(),300000);return()=>window.clearInterval(timer);},[]);
  const byName=useMemo(()=>new Map(quotes.map(q=>[q.name,q])),[quotes]);
  const impact=useMemo(()=>{
    let weighted=0,availableWeight=0;
    for(const rule of signalRules){
      const q=byName.get(rule.name);
      if(q?.changePercent==null||!Number.isFinite(q.changePercent))continue;
      const normalized=Math.max(-1,Math.min(1,q.changePercent/rule.threshold));
      weighted+=normalized*rule.direction*rule.weight;
      availableWeight+=rule.weight;
    }
    const fii=fiiFlows.find(x=>x.type==='FII');
    if(fii&&Number.isFinite(fii.net)&&Number.isFinite(fii.buy+fii.sell)&&(fii.buy+fii.sell)>0){
      const normalized=Math.max(-1,Math.min(1,fii.net/(fii.buy+fii.sell)*4));
      weighted+=normalized*5;availableWeight+=5;
    }
    return {score:availableWeight>=25?Math.round(50+50*weighted/availableWeight):null,coverage:availableWeight};
  },[byName,fiiFlows]);
  const renderQuote=(name:string)=>{
    const q=byName.get(name);
    if(!q||q.price==null)return <div className="mt-1 text-[10px] text-slate-400">{q?.status||'WAITING'} · {q?.error||'Verified quote unavailable; no estimate shown.'}</div>;
    return <><p className="mt-1 text-base font-black text-white">{money(q.price,q.currency||'')}</p><p className={`mt-0.5 text-[10px] font-semibold ${(q.change??0)>=0?'text-emerald-300':'text-rose-300'}`}>{q.change==null?'Change unavailable':`${q.change>=0?'+':''}${money(q.change,q.currency||'')} (${q.changePercent?.toFixed(2)??'—'}%)`}</p><p className="mt-1 text-[9px] text-slate-500">{q.status}{q.quoteTime?' · '+new Date(q.quoteTime).toLocaleString('en-IN'):''}</p></>;
  };
  const sections=[
    {title:'India opening & domestic cues',items:['GIFT NIFTY','NIFTY BANK','INDIA VIX']},
    {title:'US overnight cues',items:['S&P 500','NASDAQ 100','Dow Jones']},
    {title:'Asian session cues',items:['Nikkei 225','Hang Seng']},
    {title:'Macro pressure',items:['USD/INR','WTI Crude Oil']}
  ];
  const scoreLabel=impact.score==null?'Not enough verified signals':impact.score>=60?'Positive bias':impact.score<=40?'Negative bias':'Neutral / mixed';
  return <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><div className="flex items-center gap-2"><Globe2 className="h-4 w-4 text-cyan-300"/><h2 className="text-sm font-bold text-white">NIFTY Impact Dashboard</h2></div><p className="mt-1 text-xs text-slate-400">Only the major global and domestic signals that can influence NIFTY 50.</p></div>
      <button type="button" onClick={()=>void refresh()} disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${busy?'animate-spin':''}`}/>{busy?'Refreshing…':'Refresh Cues'}</button>
    </div>
    {error&&<p role="alert" className="mt-3 text-xs text-rose-300">{error}</p>}
    <div className="mt-4 rounded-xl border border-cyan-300/20 bg-[#080f1b] p-4">
      <div className="flex items-center gap-2"><Activity className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-bold uppercase tracking-wider text-cyan-200">NIFTY Directional Cue Score</h3></div>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-3xl font-black text-white">{impact.score==null?'—':impact.score}<span className="ml-1 text-sm font-semibold text-slate-400">/ 100</span></p><p className="mt-1 text-xs font-bold text-cyan-200">{scoreLabel}</p></div>
        <div className="text-right"><p className="text-xs text-slate-300">Signal coverage</p><p className="text-sm font-bold text-white">{impact.coverage}/100 weight</p></div>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-700"><div className="h-full rounded-full bg-cyan-300" style={{width:`${impact.score??0}%`}}/></div>
      <p className="mt-3 text-[10px] leading-relaxed text-slate-400">Directional heuristic from available daily percentage changes and FII net flow. It is not a statistical correlation, probability, forecast, or trading signal. Missing sources are excluded and remaining weights are normalized.</p>
    </div>
    <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {sections.map(section=><article key={section.title} className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
        <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-cyan-200">{section.title}</h3>
        {section.items.map(name=><div key={name} className="border-t border-white/5 py-2"><p className="text-[10px] font-semibold text-slate-300">{name}</p>{renderQuote(name)}</div>)}
      </article>)}
    </div>
    <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
      <article className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
        <div className="flex items-center gap-2"><Landmark className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-bold text-slate-100">FII / DII — NSE Cash Market</h3></div>
        {fiiDate&&<p className="mt-2 text-[10px] text-slate-400">Report date: {fiiDate} · {fiiStatus}</p>}
        {fiiFlows.length?fiiFlows.map(flow=><div key={flow.type} className="mt-2 rounded-lg border border-white/5 bg-white/[0.03] p-2"><div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-slate-100">{flow.type==='FII'?'FII / FPI':'DII'}</span><span className={`text-xs font-bold ${flow.net>=0?'text-emerald-300':'text-rose-300'}`}>{flow.net>=0?'+':''}₹{flow.net.toLocaleString('en-IN',{maximumFractionDigits:2})} Cr</span></div><p className="mt-1 text-[10px] text-slate-400">Buy ₹{flow.buy.toLocaleString('en-IN',{maximumFractionDigits:2})} Cr · Sell ₹{flow.sell.toLocaleString('en-IN',{maximumFractionDigits:2})} Cr</p></div>):<p className="mt-2 rounded-lg border border-amber-300/10 bg-amber-300/5 p-2 text-[10px] text-amber-100">{fiiStatus==='LOADING'?'Loading NSE report…':fiiStatus+' · No unverified values shown.'}</p>}
        <p className="mt-2 text-[9px] text-slate-500">Daily provisional cash-market data, usually published after market close.</p>
      </article>
      <article className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
        <div className="flex items-center gap-2"><ShieldAlert className="h-4 w-4 text-cyan-300"/><h3 className="text-xs font-bold text-slate-100">How to read this panel</h3></div>
        <ul className="mt-2 space-y-1.5 text-[10px] leading-relaxed text-slate-300"><li>• GIFT NIFTY is the strongest pre-open indicator when a verified quote is available.</li><li>• US indices and Asian indices provide global risk sentiment.</li><li>• A stronger USD/INR or rising crude can add pressure; rising India VIX indicates higher expected volatility.</li><li>• Bank Nifty and FII flows are domestic confirmation signals.</li></ul>
      </article>
    </div>
    {updatedAt&&<p className="mt-3 text-[10px] text-slate-500">Fetched: {new Date(updatedAt).toLocaleString('en-IN')} · Auto refresh: 5 min · Quote source currently configured in Worker: Yahoo Finance · FII/DII: NSE India. Quotes may be delayed or last close.</p>}
  </section>;
};
