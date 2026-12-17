import React, { useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Search, Info } from 'lucide-react';
import { backfillTechnicalWealthBatch, loadScannerData } from '../services/cloudScannerStorage';

type Row = { date:string; symbol:string; series:string; close:number; high:number; low:number; open?:number; volume:number; turnover?:number };
type Diagnostics = { pennySwing:number; pennySmart:number; technical:number; fetched:number; merged:number; eq:number; valid:number; symbols20:number; priceRange:number };
type Pick = { symbol:string; price:number; priceDate:string; volumeRatio:number; avgTurnover:number; score:number; status:'STRONG'|'WATCH'|'WAIT'; reason:string; pattern:string; structure:boolean; breakout:boolean; dailyBreakouts:{days:number;enough:boolean;breakout:boolean;resistance?:number}[]; monthlyTrend:boolean; monthlyBreakout:boolean };
const avg=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:0;
const toNum=(v:unknown):number|undefined=>{if(v===null||v===undefined||v==='')return undefined;const n=Number(v);return Number.isFinite(n)?n:undefined;}
const toWeeklyCandles=(daily:Row[]):Row[]=>{
 const weeks=new Map<string,Row[]>();
 daily.forEach(r=>{
  const d=new Date(r.date+'T00:00:00Z');if(!Number.isFinite(d.getTime()))return;
  const day=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-day);
  const weekStart=d.toISOString().slice(0,10);
  // A weekly candle must be isolated by BOTH symbol and week.
  const key=r.symbol+'|'+weekStart;const list=weeks.get(key)||[];list.push(r);weeks.set(key,list);
 });
 return Array.from(weeks.values()).map(items=>{
  const bars=items.slice().sort((a,b)=>a.date.localeCompare(b.date));const first=bars[0],last=bars[bars.length-1];
  return {date:last.date,symbol:last.symbol,series:'EQ',open:first.open,close:last.close,high:Math.max(...bars.map(x=>x.high)),low:Math.min(...bars.map(x=>x.low)),volume:bars.reduce((sum,x)=>sum+x.volume,0),turnover:bars.reduce((sum,x)=>sum+(x.turnover??x.close*x.volume),0)};
 }).sort((a,b)=>a.symbol.localeCompare(b.symbol)||a.date.localeCompare(b.date));
};

export const UniversalBreakoutScannerView:React.FC=()=>{
 const [rows,setRows]=useState<Row[]>([]); const [dailyRows,setDailyRows]=useState<Row[]>([]); const [diagnostics,setDiagnostics]=useState<Diagnostics>({pennySwing:0,pennySmart:0,technical:0,fetched:0,merged:0,eq:0,valid:0,symbols20:0,priceRange:0}); const [loading,setLoading]=useState(true); const [backfilling,setBackfilling]=useState(false); const [backfillMessage,setBackfillMessage]=useState(''); const [backfillNextDate,setBackfillNextDate]=useState('2026-01-01'); const [error,setError]=useState(''); const [sourceErrors,setSourceErrors]=useState<string[]>([]); const [query,setQuery]=useState(''); const [updated,setUpdated]=useState('');
 const refresh=async()=>{setLoading(true);setError('');setSourceErrors([]);try{
  // Read each source independently: one failed request must not hide the other sources.
  // This is strictly read-only; no scanner data is written or pruned here.
  const sourceResults=await Promise.allSettled([
   loadScannerData<unknown[]>('swing'),loadScannerData<unknown[]>('smart-money'),loadScannerData<unknown[]>('technical-wealth')
  ]);
  const sourceNames=['Penny Swing','Penny Smart Money','Technical Wealth'];
  const sourceErrorsNow=sourceResults.flatMap((result,index)=>result.status==='rejected'
   ? [sourceNames[index]+': '+(result.reason instanceof Error?result.reason.message:String(result.reason))]
   : []);
  const successfulSources=sourceResults.filter(result=>result.status==='fulfilled');
  if(successfulSources.length===0) throw new Error('तिन्ही डेटा स्रोत वाचता आले नाहीत. '+sourceErrorsNow.join(' | '));
  setSourceErrors(sourceErrorsNow);
  const swingResult=sourceResults[0],smartResult=sourceResults[1],technicalResult=sourceResults[2];
  const swingStored=swingResult.status==='fulfilled'?swingResult.value:null;
  const smartStored=smartResult.status==='fulfilled'?smartResult.value:null;
  const technicalStored=technicalResult.status==='fulfilled'?technicalResult.value:null;
  const swingRows=Array.isArray(swingStored)?swingStored:[];
  const smartRows=Array.isArray(smartStored)?smartStored:[];
  const technicalRows=Array.isArray(technicalStored)?technicalStored:[];
  const sourceRows=[...swingRows,...smartRows,...technicalRows];
  const merged=new Map<string,Record<string,unknown>>();
  sourceRows.forEach(raw=>{
   if(!raw||typeof raw!=='object')return;
   const r=raw as Record<string,unknown>;
   const symbol=String(r.symbol??'').trim().toUpperCase();
   const date=String(r.date??'').trim();
   if(!symbol||!/^\d{4}-\d{2}-\d{2}$/.test(date))return;
   const key=date+'|'+symbol;
   const previous=merged.get(key)||{};
   const next={...previous,...Object.fromEntries(Object.entries(r).filter(([,v])=>v!==undefined&&v!==null&&v!==''))};
   next.symbol=symbol;next.date=date;next.series=String(next.series??'').trim().toUpperCase();
   for(const field of ['open','close','high','low','volume','turnover'] as const){const n=toNum(next[field]);if(n!==undefined)next[field]=n;}
   merged.set(key,next);
  });
  const mergedRows=Array.from(merged.values());
  const eqRows=mergedRows.filter(r=>String(r.series||'').toUpperCase()==='EQ'&&!/(?:ETF|BEES|LIQUID|GILT|GOLD|SILVER|MUTUAL|FUND)/i.test(String(r.symbol||'')));
  const validRows=eqRows.filter(r=>['close','high','low','volume'].every(k=>typeof r[k]==='number'&&Number.isFinite(r[k] as number))&&Number(r.close)>0&&Number(r.high)>=Number(r.low));
  const normalized=(validRows as unknown as Row[]).filter(r=>{const d=new Date(r.date+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.getUTCDay()!==0&&d.getUTCDay()!==6;});
  const weeklyRows=toWeeklyCandles(normalized.sort((x,y)=>x.date.localeCompare(y.date)));
  const grouped=new Map<string,Row[]>();weeklyRows.forEach(r=>{const list=grouped.get(r.symbol)||[];list.push(r);grouped.set(r.symbol,list);});
  const eligible20=Array.from(grouped.values()).filter(h=>h.length>=21);
  const latestDaily=new Map<string,Row>();
  normalized.forEach(r=>{const prev=latestDaily.get(r.symbol);if(!prev||r.date>prev.date)latestDaily.set(r.symbol,r);});
  const priceRange=Array.from(latestDaily.values()).filter(r=>r.close>=10&&r.close<=50).length;
  setDiagnostics({pennySwing:swingRows.length,pennySmart:smartRows.length,technical:technicalRows.length,fetched:sourceRows.length,merged:mergedRows.length,eq:eqRows.length,valid:validRows.length,symbols20:eligible20.length,priceRange});
  setDailyRows(normalized);setRows(weeklyRows);setUpdated(new Date().toLocaleString('mr-IN'));
 }catch(e){setError(e instanceof Error?e.message:'जतन केलेला बाजार डेटा वाचता आला नाही.');}finally{setLoading(false);}};
 const runYearBackfill=async()=>{setBackfilling(true);setError('');const end=new Date('2026-12-16T00:00:00Z');let cursor=new Date(backfillNextDate+'T00:00:00Z');let imported=0;const fmt=(d:Date)=>d.toISOString().slice(0,10);try{if(cursor>end){await refresh();setBackfillMessage('पूर्ण वर्षाचा डेटा आधीच प्रक्रिया झाला आहे.');return;}while(cursor<=end){const from=fmt(cursor);setBackfillMessage(from+' चा डेटा आणत आहे...');const result=await backfillTechnicalWealthBatch(from,from);imported+=(result.summary?.rowsImported||0);const next=new Date(cursor.getTime()+86400000);setBackfillNextDate(fmt(next));setBackfillMessage(from+' पर्यंत प्रक्रिया पूर्ण · या सत्रात '+imported.toLocaleString('en-IN')+' rows');cursor=next;}await refresh();setBackfillMessage('पूर्ण झाले. १ जानेवारी ते १६ डिसेंबर २०२६ पर्यंतचा डेटा प्रक्रिया झाला.');}catch(e){setError(e instanceof Error?e.message:'Historical backfill अयशस्वी.');setBackfillMessage('पुढचा प्रयत्न '+fmt(cursor)+' पासून सुरू होईल.');}finally{setBackfilling(false);}};
 useEffect(()=>{void refresh();},[]);
 const picks=useMemo(()=>{
  const grouped=new Map<string,Row[]>();rows.forEach(r=>{const list=grouped.get(r.symbol)||[];list.push(r);grouped.set(r.symbol,list);});
  // Build reusable indexes once. Avoid rescanning the full 700k+ daily rows
  // separately for every symbol (the previous O(symbols × rows) hot path).
  const latestDaily=new Map<string,Row>();
  const dailyBySymbol=new Map<string,Row[]>();
  const marketSessions=new Set<string>();
  dailyRows.forEach(r=>{
   const prev=latestDaily.get(r.symbol);if(!prev||r.date>prev.date)latestDaily.set(r.symbol,r);
   const list=dailyBySymbol.get(r.symbol)||[];list.push(r);dailyBySymbol.set(r.symbol,list);
   marketSessions.add(r.date);
  });
  const sortedMarketSessions=Array.from(marketSessions).sort();
  const marketLatestDate=sortedMarketSessions.at(-1)||'';
  const marketLatestTime=marketLatestDate?new Date(marketLatestDate+'T00:00:00Z').getTime():0;
  const out:Pick[]=[];
  grouped.forEach((history,symbol)=>{const h=history.sort((a,b)=>a.date.localeCompare(b.date));if(h.length<21)return;
   const latestBar=h.at(-1)!;const dailyClose=latestDaily.get(symbol);if(!dailyClose)return;const latest=dailyClose.close;
   // Match Swing Scanner's daily breakout method: latest close must exceed the
   // highest high across the immediately preceding 10/20/30 NSE sessions.
   // Require a complete row for every market session; never treat missing data as a breakout.
   const symbolDaily=dailyBySymbol.get(symbol)||[];
   const symbolByDate=new Map(symbolDaily.map(bar=>[bar.date,bar]));
   const priorMarketSessions=sortedMarketSessions.filter(date=>date<dailyClose.date);
   const dailyBreakouts=[10,20,30].map(days=>{const sessionDates=priorMarketSessions.slice(-days);const sample=sessionDates.map(date=>symbolByDate.get(date)).filter((bar):bar is Row=>!!bar);const enough=sessionDates.length===days&&sample.length===days;const resistance=enough?Math.max(...sample.map(bar=>bar.high)):undefined;return {days,enough,resistance,breakout:enough&&resistance!==undefined&&dailyClose.close>resistance};});
   const allDailyBreakouts=dailyBreakouts.length===3&&dailyBreakouts.every(item=>item.enough&&item.breakout);
   // Strict shortlist rule: a symbol must break above all three prior-session resistances (10D, 20D and 30D).
   if(!allDailyBreakouts)return;
   if(latest<10||latest>50)return;
   const ageDays=(marketLatestTime-new Date(dailyClose.date+'T00:00:00Z').getTime())/86400000;if(ageDays>7)return;
   const last10=h.slice(-10);
   if(last10.length<10)return;
   const avgTurnover=avg(last10.map(x=>x.turnover??x.close*x.volume));
   const lockedLikeSessions=last10.filter(x=>x.high===x.low).length;
   const liquidityOk=avgTurnover>=1_000_000;
   const circuitRisk=lockedLikeSessions>=2;
   if(!liquidityOk||circuitRisk)return;
   const previous=h.at(-2)!;
   const recent=h.slice(-6,-1), prior=h.slice(-11,-6);
   const structure=recent.length===5&&prior.length===5&&Math.max(...recent.map(x=>x.high))>Math.max(...prior.map(x=>x.high))&&Math.min(...recent.map(x=>x.low))>Math.min(...prior.map(x=>x.low));
   const resistance=Math.max(...h.slice(-21,-1).map(x=>x.high));
   const breakout=latestBar.close>resistance;
   const body=Math.abs(latestBar.close-(latestBar.open??latestBar.close));
   const range=Math.max(0.0001,latestBar.high-latestBar.low);
   const lowerWick=Math.min(latestBar.open??latestBar.close,latestBar.close)-latestBar.low;
   const bullishEngulfing=latestBar.open!==undefined&&previous.open!==undefined&&latestBar.close>(latestBar.open??latestBar.close)&&previous.close<previous.open&&latestBar.open!==undefined&&latestBar.open<=previous.close&&latestBar.close>=previous.open;
   const hammer=lowerWick>=body*2&&((latestBar.high-Math.max(latestBar.open??latestBar.close,latestBar.close))/range)<=0.25&&latestBar.close>=(latestBar.open??latestBar.close);
   const pattern=bullishEngulfing?'Bullish Engulfing':hammer?'Hammer / Pin Bar':latestBar.close>(latestBar.open??latestBar.close)?'Bullish candle (not qualifying pattern)':'No clear bullish pattern';
   const patternOk=bullishEngulfing||hammer;
   const volumeRatio=avg(h.slice(-3).map(x=>x.volume))/(avg(h.slice(-13,-3).map(x=>x.volume))||1);
   const volumeConfirm=volumeRatio>=1.2;
   const monthlyMap=new Map<string,Row[]>();
   symbolDaily.forEach(bar=>{const month=bar.date.slice(0,7);const list=monthlyMap.get(month)||[];list.push(bar);monthlyMap.set(month,list);});
   const months=[...monthlyMap.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,bars])=>bars.slice().sort((a,b)=>a.date.localeCompare(b.date)).reduce((acc,bar,index)=>({date:bar.date,symbol,series:'EQ',open:index===0?(bar.open??bar.close):acc.open,close:bar.close,high:Math.max(acc.high,bar.high),low:Math.min(acc.low,bar.low),volume:acc.volume+bar.volume,turnover:(acc.turnover??0)+(bar.turnover??bar.close*bar.volume)}),{date:'',symbol,series:'EQ',open:0,close:0,high:0,low:Number.POSITIVE_INFINITY,volume:0,turnover:0} as Row));
   if(months.length<7)return;
   const recentMonths=months.slice(-3), priorMonths=months.slice(-6,-3);
   const monthlyTrend=recentMonths.length===3&&priorMonths.length===3&&Math.max(...recentMonths.map(x=>x.high))>Math.max(...priorMonths.map(x=>x.high))&&Math.min(...recentMonths.map(x=>x.low))>Math.min(...priorMonths.map(x=>x.low));
   const monthlyResistance=Math.max(...months.slice(-7,-1).map(x=>x.high));
   const monthlyBreakout=months.at(-1)!.close>monthlyResistance;
   // Every stated technical condition is mandatory for shortlist eligibility.
   // Daily 10D/20D/30D, liquidity and circuit-risk checks have already passed above.
   if(!structure||!breakout||!monthlyTrend||!monthlyBreakout||!patternOk||!volumeConfirm)return;
   const score=(structure?20:0)+(breakout?15:0)+(allDailyBreakouts?10:0)+(patternOk?10:0)+(volumeConfirm?15:0)+(monthlyBreakout?20:0)+(monthlyTrend?10:0);
   const status:Pick['status']=score>=75?'STRONG':score>=55?'WATCH':'WAIT';
   const dailyBreakoutText=dailyBreakouts.map(item=>item.breakout?`${item.days}D Breakout`:item.enough?`${item.days}D नाही`:`${item.days}D डेटा अपुरा`).join(' / ');
   const reason=[dailyBreakoutText,monthlyBreakout?'६ महिन्यांचा Monthly resistance breakout':'Monthly resistance breakout नाही',monthlyTrend?'Monthly Higher High + Higher Low':'Monthly trend अजून पुष्टी नाही',structure?'Weekly Higher High + Higher Low':'Weekly रचना स्पष्ट नाही',breakout?'२० आठवड्यांचा Weekly breakout':'२० आठवड्यांचा breakout नाही',patternOk?'Bullish '+(bullishEngulfing?'Engulfing':'Hammer / Pin Bar'):'Qualifying bullish pattern नाही',volumeConfirm?'Weekly volume confirmation':'Volume confirmation नाही'].join(' · ');
   out.push({symbol,price:latest,priceDate:dailyClose.date,volumeRatio,avgTurnover,score,status,reason,pattern,structure,breakout,dailyBreakouts,monthlyTrend,monthlyBreakout});
  });
  const rank={STRONG:0,WATCH:1,WAIT:2};return out.sort((a,b)=>rank[a.status]-rank[b.status]||b.score-a.score);
 },[rows,dailyRows]);
 const visible=picks.filter(p=>p.status!=='WAIT'&&p.symbol.toUpperCase().includes(query.trim().toUpperCase())).slice(0,15);
 const money=(n:number)=>'₹'+n.toLocaleString('en-IN',{maximumFractionDigits:2});
 const formatPriceDate=(date:string)=>{const d=new Date(date+'T00:00:00');return Number.isFinite(d.getTime())?d.toLocaleDateString('mr-IN',{day:'2-digit',month:'short',year:'numeric'}):date;};
 return <div className="mx-auto max-w-7xl space-y-5">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><Activity className="h-5 w-5 text-emerald-300"/><h1 className="text-xl font-black text-white">Universal Breakout Scanner</h1></div><p className="mt-1 text-sm text-slate-400">₹१०–₹५० मधील NSE EQ शेअर्स · Monthly + Weekly Price Action · Top 15 shortlist.</p></div>
   <button onClick={()=>void runYearBackfill()} disabled={backfilling||loading} className="inline-flex items-center gap-2 rounded-lg border border-emerald-300/20 bg-emerald-300/10 px-3 py-2 text-xs font-semibold text-emerald-100 disabled:opacity-50">{backfilling?"पूर्ण वर्षाचा डेटा आणत आहे...":"डेटा पुढे सुरू करा"}</button><button onClick={()=>void refresh()} disabled={loading||backfilling} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading?'animate-spin':''}`}/> डेटा पुन्हा वाचा</button></div>
  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[['STRONG',picks.filter(x=>x.status==='STRONG').length],['WATCH',picks.filter(x=>x.status==='WATCH').length],['WAIT',picks.filter(x=>x.status==='WAIT').length],['एकूण शेअर्स',picks.length]].map(([label,value])=><div key={String(label)} className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">{label}</p><p className="mt-1 text-2xl font-black text-white">{value}</p></div>)}</div>
  <div className="rounded-xl border border-sky-300/15 bg-[#0b1421] p-4"><div className="flex items-center gap-2 text-sm font-bold text-white"><Info className="h-4 w-4 text-sky-300"/> स्कॅनरचे निकष</div><p className="mt-2 text-xs leading-5 text-slate-400">शेअर किंमत ₹१०–₹५०; अनिवार्य Daily breakout: नवीनतम Close ने मागील १०, २० आणि ३० NSE trading sessions चे High तिन्ही ओलांडलेले असणे आवश्यक (प्रत्येक कालावधीसाठी पूर्ण session data आवश्यक; एक जरी breakout नसेल/डेटा अपुरा असेल तर शेअर shortlist मधून वगळला जातो), अनिवार्य Weekly HH-HL structure आणि २० आठवड्यांचा Weekly breakout, अनिवार्य Monthly Higher High + Higher Low trend आणि मागील ६ महिन्यांचा Monthly resistance breakout, अनिवार्य Bullish Engulfing / Hammer / Pin Bar, तसेच मागील ३ आठवड्यांचे volume हे आधीच्या १० आठवड्यांच्या सरासरीपेक्षा किमान 1.2x असणे आवश्यक; यापैकी एकही अट अपूर्ण असल्यास शेअर shortlist मधून वगळला जातो. Liquidity साठी मागील १० आठवड्यांची सरासरी साप्ताहिक उलाढाल किमान ₹१० लाख. मागील १० आठवड्यांत High = Low असलेल्या २ किंवा अधिक weekly candles असल्यास संभाव्य circuit/अडकलेल्या व्यवहाराचा धोका म्हणून शेअर वगळला जातो (हा फक्त डेटा-आधारित proxy आहे; अधिकृत circuit-status नाही). किमान २१ weekly candles आणि ७ monthly candles आवश्यक. फक्त सर्वोच्च १५ STRONG/WATCH उमेदवार दाखवले जातात. SMA, RSI किंवा MACD वापरले जात नाहीत. हा फक्त technical shortlist आहे. Bhavcopy मध्ये fundamentals नसल्याने १० वर्षे hold करण्याची गुणवत्ता/हमी तपासलेली नाही; गुंतवणुकीपूर्वी debt, cash flow, earnings, governance आणि valuation स्वतंत्र तपासा. खरेदीची शिफारस नाही.</p><p className="mt-1 text-[11px] text-slate-500">Monthly + Weekly filters · डेटा अपडेट: {updated||'—'} · Penny (Swing + Smart Money) आणि Technical Wealth मधील जतन केलेल्या NSE Bhavcopy वर आधारित; थेट बाजारभाव नाही. स्रोत read-only merge आहेत.</p></div>
  <div className="rounded-xl border border-white/10 bg-[#0b1421] p-4"><p className="text-xs font-bold text-slate-300">डेटा तपासणी</p><div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3"><p className="text-slate-400">Penny Swing rows: <span className="text-white">{diagnostics.pennySwing.toLocaleString('en-IN')}</span></p><p className="text-slate-400">Penny Smart Money rows: <span className="text-white">{diagnostics.pennySmart.toLocaleString('en-IN')}</span></p><p className="text-slate-400">Technical rows: <span className="text-white">{diagnostics.technical.toLocaleString('en-IN')}</span></p><p className="text-slate-400">Fetch rows: <span className="text-white">{diagnostics.fetched.toLocaleString('en-IN')}</span></p><p className="text-slate-400">Merged rows: <span className="text-white">{diagnostics.merged.toLocaleString('en-IN')}</span></p><p className="text-slate-400">EQ rows: <span className="text-white">{diagnostics.eq.toLocaleString('en-IN')}</span></p><p className="text-slate-400">Valid OHLCV: <span className="text-white">{diagnostics.valid.toLocaleString('en-IN')}</span></p><p className="text-slate-400">21+ weekly candles symbols: <span className="text-white">{diagnostics.symbols20.toLocaleString('en-IN')}</span></p><p className="text-slate-400">₹10–₹50 symbols: <span className="text-white">{diagnostics.priceRange.toLocaleString('en-IN')}</span></p></div></div>
  <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#0b1421] px-3"><Search className="h-4 w-4 text-slate-400"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="शेअरचे नाव शोधा..." className="w-full bg-transparent py-3 text-sm text-white outline-none"/></div>
  {backfillMessage&&<p className="rounded-lg border border-emerald-300/15 bg-emerald-300/5 p-3 text-xs text-emerald-200">{backfillMessage}</p>}{error&&<p className="rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-300">{error}</p>}{sourceErrors.length>0&&<div className="rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-200"><p className="font-bold">काही डेटा स्रोत वाचता आले नाहीत; खालील आकडे फक्त यशस्वी स्रोतांचे आहेत.</p>{sourceErrors.map(item=><p key={item} className="mt-1 break-words">{item}</p>)}</div>}
  {loading?<p className="py-8 text-center text-sm text-slate-400">जतन केलेला डेटा तपासत आहे...</p>:visible.length===0?<p className="py-8 text-center text-sm text-slate-400">₹१०–₹५० किंमत, २१ weekly आणि ७ monthly candles पूर्ण करणारा STRONG/WATCH उमेदवार सापडला नाही. उपलब्ध Bhavcopy इतिहास तपासा.</p>:
   <div className="space-y-3">{visible.map(p=><div key={p.symbol} className="rounded-xl border border-white/10 bg-[#0b1421] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-black text-white">{p.symbol}</h3><p className="text-sm text-slate-300">{money(p.price)} · Long-term setup गुण {p.score}/100</p><p className="mt-1 text-[11px] text-slate-500">NSE Bhavcopy Close · {formatPriceDate(p.priceDate)}</p></div><span className={`rounded-md border px-2 py-1 text-[10px] font-bold ${p.status==='STRONG'?'border-emerald-300/20 bg-emerald-300/10 text-emerald-200':p.status==='WATCH'?'border-amber-300/20 bg-amber-300/10 text-amber-200':'border-slate-500/20 bg-slate-500/10 text-slate-300'}`}>{p.status==='STRONG'?'मजबूत सेटअप':p.status==='WATCH'?'लक्ष ठेवा':'थांबा'}</span></div>
    <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3"><div><p className="text-slate-500">Candlestick</p><p className="text-white">{p.pattern}</p></div><div><p className="text-slate-500">Volume विरुद्ध सरासरी</p><p className="text-white">{p.volumeRatio.toFixed(2)}x</p></div><div><p className="text-slate-500">सरासरी साप्ताहिक उलाढाल</p><p className="text-white">{money(p.avgTurnover)}</p></div><div><p className="text-slate-500">Daily Breakout (10D / 20D / 30D)</p><p className="text-white">{p.dailyBreakouts.map(item=>`${item.days}D: ${item.breakout?'होय':item.enough?'नाही':'डेटा अपुरा'}`).join(' · ')}</p></div><div><p className="text-slate-500">Weekly Structure</p><p className="text-white">{p.structure?'HH + HL':'स्पष्ट नाही'}</p></div><div><p className="text-slate-500">Monthly Trend / Breakout</p><p className="text-white">{p.monthlyTrend?'Trend OK':'Trend unclear'} · {p.monthlyBreakout?'Breakout':'No breakout'}</p></div></div><p className="mt-3 text-[11px] leading-5 text-slate-400">{p.reason}</p>
   </div>)}</div>}
 </div>;
};
