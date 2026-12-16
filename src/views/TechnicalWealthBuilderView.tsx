import React, { useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Search, Info } from 'lucide-react';
import { loadScannerData } from '../services/cloudScannerStorage';

type Row = { date:string; symbol:string; series:string; close:number; high:number; low:number; open?:number; volume:number };
type Pick = { symbol:string; price:number; sma20:number; sma50:number; rsi:number; macd:number; signal:number; volumeRatio:number; score:number; status:'ACCUMULATE'|'WAIT'|'REVIEW'; reason:string };
const avg=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:0;
const ema=(values:number[],period:number)=>{ if(values.length<period)return []; const k=2/(period+1); let e=avg(values.slice(0,period)); const out=[e]; for(const v of values.slice(period)){e=v*k+e*(1-k);out.push(e);} return out; };
const rsi=(values:number[])=>{ if(values.length<15)return 50; let gain=0,loss=0; for(let i=values.length-14;i<values.length;i++){const d=values[i]-values[i-1];if(d>0)gain+=d;else loss-=d;} if(loss===0)return 100; return 100-100/(1+(gain/14)/(loss/14)); };
export const TechnicalWealthBuilderView:React.FC=()=>{
 const [rows,setRows]=useState<Row[]>([]); const [loading,setLoading]=useState(true); const [error,setError]=useState(''); const [query,setQuery]=useState(''); const [updated,setUpdated]=useState('');
 const refresh=async()=>{setLoading(true);setError('');try{
  const [a,b]=await Promise.all([loadScannerData<Row[]>('swing'),loadScannerData<Row[]>('smart-money')]);
  const map=new Map<string,Row>(); [...(Array.isArray(a)?a:[]),...(Array.isArray(b)?b:[])].forEach(r=>{if(r&&r.series==='EQ'&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&Number.isFinite(r.close)&&Number.isFinite(r.high)&&Number.isFinite(r.low)&&Number.isFinite(r.volume)){map.set(r.date+'|'+r.symbol,{...map.get(r.date+'|'+r.symbol),...r});}});
  setRows([...map.values()].sort((x,y)=>x.date.localeCompare(y.date)));setUpdated(new Date().toLocaleString('mr-IN'));
 }catch(e){setError(e instanceof Error?e.message:'जतन केलेला बाजार डेटा वाचता आला नाही.');}finally{setLoading(false);}};
 useEffect(()=>{void refresh();},[]);
 const picks=useMemo(()=>{
  const grouped=new Map<string,Row[]>();rows.forEach(r=>{const list=grouped.get(r.symbol)||[];list.push(r);grouped.set(r.symbol,list);});
  const out:Pick[]=[];
  grouped.forEach((history,symbol)=>{const h=history.sort((a,b)=>a.date.localeCompare(b.date));if(h.length<35)return;
   const closes=h.map(x=>x.close), latest=closes.at(-1)!;const sma20=avg(closes.slice(-20)),sma50=avg(closes.slice(-50));
   const fast=ema(closes,12),slow=ema(closes,26);const macdSeries=fast.slice(-slow.length).map((v,i)=>v-slow[i]);const macd=macdSeries.at(-1)??0;const signal=ema(macdSeries,9).at(-1)??0;
   const rsiValue=rsi(closes);const volumeRatio=avg(h.slice(-5).map(x=>x.volume))/(avg(h.slice(-20,-5).map(x=>x.volume))||1);
   const breakout=latest>Math.max(...h.slice(-21,-1).map(x=>x.high));
   const trend=latest>sma20&&sma20>sma50;const momentum=rsiValue>=50&&rsiValue<=68&&macd>signal;
   const score=(trend?35:0)+(momentum?30:0)+(volumeRatio>=1.2?20:0)+(breakout?15:0);
   const status:Pick['status']=score>=75?'ACCUMULATE':score>=45?'WAIT':'REVIEW';
   const reason=[trend?'किंमत २० व ५० दिवसांच्या सरासरीपेक्षा वर':'कल अजून मजबूत नाही',momentum?'गती सकारात्मक':'गतीची पुष्टी नाही',volumeRatio>=1.2?'व्यवहाराचे प्रमाण वाढले':'व्यवहाराचे प्रमाण सामान्य',breakout?'२० दिवसांचा उच्चांक पार':'नवा ब्रेकआउट नाही'].join(' · ');
   out.push({symbol,price:latest,sma20,sma50,rsi:rsiValue,macd,signal,volumeRatio,score,status,reason});
  });
  const rank={ACCUMULATE:0,WAIT:1,REVIEW:2};return out.sort((a,b)=>rank[a.status]-rank[b.status]||b.score-a.score);
 },[rows]);
 const visible=picks.filter(p=>p.symbol.toUpperCase().includes(query.trim().toUpperCase()));
 const money=(n:number)=>'₹'+n.toLocaleString('en-IN',{maximumFractionDigits:2});
 return <div className="mx-auto max-w-7xl space-y-5">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Activity className="h-5 w-5 text-emerald-300"/><h1 className="text-xl font-black text-white">Technical Wealth Builder</h1></div><p className="mt-1 text-sm text-slate-400">सर्व NSE EQ शेअर्स · फक्त तांत्रिक निकष · खरेदी-विक्री आपोआप होत नाही.</p></div>
   <button onClick={()=>void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading?'animate-spin':''}`}/> डेटा पुन्हा वाचा</button></div>
  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[['ACCUMULATE',picks.filter(x=>x.status==='ACCUMULATE').length],['WAIT',picks.filter(x=>x.status==='WAIT').length],['REVIEW',picks.filter(x=>x.status==='REVIEW').length],['एकूण शेअर्स',picks.length]].map(([label,value])=><div key={String(label)} className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">{label}</p><p className="mt-1 text-2xl font-black text-white">{value}</p></div>)}</div>
  <div className="rounded-xl border border-sky-300/15 bg-[#0b1421] p-4"><div className="flex items-center gap-2 text-sm font-bold text-white"><Info className="h-4 w-4 text-sky-300"/> स्कॅनरचे निकष</div><p className="mt-2 text-xs leading-5 text-slate-400">२०/५० दिवसांची सरासरी, RSI(१४), MACD(१२,२६,९), मागील ५ दिवसांचे सरासरी व्यवहार प्रमाण आणि २० दिवसांचा उच्चांक. किमान ३५ सत्रांचा जतन केलेला डेटा आवश्यक. हा प्राथमिक तांत्रिक छाननीचा परिणाम आहे; खात्रीशीर परतावा किंवा खरेदीची शिफारस नाही.</p><p className="mt-1 text-[11px] text-slate-500">डेटा अपडेट: {updated||'—'} · उपलब्ध जतन केलेल्या NSE Bhavcopy वर आधारित; थेट बाजारभाव नाही.</p></div>
  <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#0b1421] px-3"><Search className="h-4 w-4 text-slate-400"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="शेअरचे नाव शोधा..." className="w-full bg-transparent py-3 text-sm text-white outline-none"/></div>
  {error&&<p className="rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-300">{error}</p>}
  {loading?<p className="py-8 text-center text-sm text-slate-400">जतन केलेला डेटा तपासत आहे...</p>:visible.length===0?<p className="py-8 text-center text-sm text-slate-400">निकष पूर्ण करणारा शेअर सापडला नाही. पुरेसा इतिहास अपलोड केलेला आहे का ते तपासा.</p>:
   <div className="space-y-3">{visible.map(p=><div key={p.symbol} className="rounded-xl border border-white/10 bg-[#0b1421] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-black text-white">{p.symbol}</h3><p className="text-sm text-slate-300">{money(p.price)} · गुण {p.score}/100</p></div><span className={`rounded-md border px-2 py-1 text-[10px] font-bold ${p.status==='ACCUMULATE'?'border-emerald-300/20 bg-emerald-300/10 text-emerald-200':p.status==='WAIT'?'border-amber-300/20 bg-amber-300/10 text-amber-200':'border-slate-500/20 bg-slate-500/10 text-slate-300'}`}>{p.status==='ACCUMULATE'?'संचयासाठी लक्ष द्या':p.status==='WAIT'?'थांबा':'पुन्हा तपासा'}</span></div>
    <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"><div><p className="text-slate-500">RSI</p><p className="text-white">{p.rsi.toFixed(1)}</p></div><div><p className="text-slate-500">२० दिवस सरासरी</p><p className="text-white">{money(p.sma20)}</p></div><div><p className="text-slate-500">५० दिवस सरासरी</p><p className="text-white">{money(p.sma50)}</p></div><div><p className="text-slate-500">व्यवहार प्रमाण</p><p className="text-white">{p.volumeRatio.toFixed(2)}x</p></div></div><p className="mt-3 text-[11px] leading-5 text-slate-400">{p.reason}</p><p className="mt-2 text-[11px] text-slate-500">₹२०० बजेटमध्ये पूर्ण शेअर घेता येतो का: {p.price<=200?'हो, खर्च व शुल्क तपासा':'नाही; रक्कम साठवून ठेवा'}</p>
   </div>)}</div>}
 </div>;
};
