import React, { useEffect, useMemo, useState } from 'react';
import { loadScannerData, saveScannerData } from '../services/cloudScannerStorage';
import { Upload, FileSpreadsheet, Search, RefreshCw, TrendingUp, TrendingDown, Activity } from 'lucide-react';

type Side = 'CE' | 'PE';
type OptionRow = { strike:number; side:Side; expiry?:string; oi?:number; oiChange?:number; volume?:number; iv?:number; ltp?:number; change?:number; bid?:number; ask?:number };
type CsvSnapshot = { id:string; uploadedAt:string; date:string; fileName:string; expiry:string; spotPrice?:string; rows:OptionRow[] };

const indiaDate=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const norm=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
const number=(s:string|undefined):number|undefined=>{ if(!s || ['-','na','n/a'].includes(s.trim().toLowerCase())) return undefined; const n=Number(s.replace(/[₹,%\s,]/g,'')); return Number.isFinite(n)?n:undefined; };
function split(line:string){const out:string[]=[];let v='',q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(q&&line[i+1]==='"'){v+='"';i++;}else q=!q;}else if(c===','&&!q){out.push(v.trim());v='';}else v+=c;}out.push(v.trim());return out;}
function parse(text:string):OptionRow[]{
 const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()); let hi=-1, headers:string[]=[];
 for(let i=0;i<Math.min(lines.length,12);i++){const h=split(lines[i]).map(norm);if(h.some(x=>x.includes('strikeprice')||x==='strike')&&(h.some(x=>x.includes('call')||x==='ceoi'||x==='ce')||h.some(x=>x==='oi')&&h.some(x=>x.includes('chnginoi')))){hi=i;headers=split(lines[i]);break;} if(h.includes('strikeprice')&&h.some(x=>x==='optiontype'||x==='instrumenttype')){hi=i;headers=split(lines[i]);break;}}
 if(hi<0) throw new Error('NIFTY option-chain CSV header सापडला नाही. Strike Price आणि CE/PE columns आवश्यक आहेत.');
 const h=headers.map(norm); const find=(...keys:string[])=>h.findIndex(x=>keys.includes(x));
 const directSide=find('optiontype','instrumenttype','cp','right');
 const strikeCol=find('strikeprice','strike','strikepr');
 const expiryCol=find('expirydate','expiry','expirationdate');
 const rows:OptionRow[]=[];
 const aliases:{key:keyof OptionRow; names:string[]}[]=[
  {key:'oi',names:['openinterest','oi']},{key:'oiChange',names:['changeinoi','chnginoi','changeoi','oichange','chginoi']},
  {key:'volume',names:['volume','tradedvolume','vol']},{key:'iv',names:['impliedvolatility','iv']},
  {key:'ltp',names:['ltp','lastprice','lasttradedprice','close']},{key:'change',names:['change','pricechange','netchange','chng']},
  {key:'bid',names:['bidprice','bid']},{key:'ask',names:['askprice','ask']}
 ];
 const paired=directSide<0;
 const colFor=(side:Side,key:keyof OptionRow)=>{
  const offsets:{[k:string]:number}={oi:10,oiChange:9,volume:8,iv:7,ltp:6,change:5,bid:3,ask:2};
  const offset=offsets[String(key)];
  if(offset!==undefined)return side==='CE'?strikeCol-offset:strikeCol+offset;
  return -1;
 };
 for(const line of lines.slice(hi+1)){const c=split(line);const strike=number(c[strikeCol]);if(strike===undefined)continue;
  const expiry=expiryCol>=0?c[expiryCol]:undefined;
  for(const side of ['CE','PE'] as Side[]){if(!paired && (c[directSide]||'').trim().toUpperCase().replace('CALL','CE').replace('PUT','PE')!==side)continue;
   const row:OptionRow={strike,side,expiry};
   for(const a of aliases){const idx=paired?colFor(side,a.key):find(...a.names); if(idx>=0) (row as any)[a.key]=number(c[idx]);}
   if(Object.keys(row).some(k=>!['strike','side','expiry'].includes(k))) rows.push(row);
  }
 }
 if(!rows.length) throw new Error('CSV मधून CE/PE option rows वाचता आले नाहीत. NSE Option Chain CSV वापरा.');
 return rows.sort((a,b)=>a.strike-b.strike||(a.side=== 'CE'?-1:1));
}
const fmt=(n?:number)=>n===undefined?'—':n.toLocaleString('en-IN',{maximumFractionDigits:2});
function expiryTime(value?:string):number {
 if(!value?.trim()) return Number.NaN;
 const s=value.trim(); const native=Date.parse(s); if(Number.isFinite(native)) return native;
 const m=s.match(/^(\d{1,2})[-\s/]+([A-Za-z]{3,}|\d{1,2})[-\s/]+(\d{4})$/);
 if(m){const month=/^\d+$/.test(m[2])?Number(m[2])-1:['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].slice(0,3).toLowerCase());if(month>=0&&month<12)return new Date(Number(m[3]),month,Number(m[1])).getTime();}
 return Number.NaN;
}
export const NiftyOptionsCsvScannerView:React.FC=()=>{
 const [rows,setRows]=useState<OptionRow[]>([]);const [history,setHistory]=useState<CsvSnapshot[]>([]);const [historyLoading,setHistoryLoading]=useState(true);const [fileName,setFileName]=useState('');const [error,setError]=useState('');const [side,setSide]=useState<'ALL'|Side>('ALL');const [query,setQuery]=useState('');const [expiry,setExpiry]=useState('');const [spotPrice,setSpotPrice]=useState('');
 useEffect(()=>{let active=true;(async()=>{try{let saved=await loadScannerData<CsvSnapshot[]>('nifty-options-csv')||[];if(!saved.length){try{const legacy=JSON.parse(localStorage.getItem('moti-nifty-options-csv-history-v1')||'[]') as CsvSnapshot[];if(Array.isArray(legacy)&&legacy.length){await saveScannerData('nifty-options-csv',legacy.slice(-40));saved=legacy.slice(-40);localStorage.removeItem('moti-nifty-options-csv-history-v1');}}catch{/* legacy browser data remains untouched unless cloud migration succeeds */}}if(!active)return;setHistory(saved);const latest=[...saved].sort((a,b)=>a.uploadedAt.localeCompare(b.uploadedAt)).at(-1);if(latest){setRows((latest.rows||[]).map(r=>({...r,expiry:latest.expiry||r.expiry})));setFileName(latest.fileName||'');setExpiry(latest.expiry==='Unknown'?'':latest.expiry);setSpotPrice(latest.spotPrice||'');}}catch(e){if(active)setError('D1 history load failed: '+(e instanceof Error?e.message:'Cloud storage error'));}finally{if(active)setHistoryLoading(false);}})();return()=>{active=false;};},[]);
 const onFile=async(file?:File)=>{if(!file)return;if(historyLoading){setError('D1 history load पूर्ण होईपर्यंत थांबा आणि CSV पुन्हा upload करा.');return;}setError('');try{const parsed=parse(await file.text());const match=file.name.match(/(\d{1,2}[-_ ](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[-_ ]\d{4})/i);const filenameExpiry=match?.[1]?.replace(/[_ ]/g,'-');const savedExpiry=filenameExpiry||parsed.find(r=>r.expiry?.trim())?.expiry?.trim()||'Unknown';const finalRows=parsed.map(r=>({...r,expiry:savedExpiry==='Unknown'?(r.expiry||undefined):savedExpiry}));setRows(finalRows);setExpiry(savedExpiry==='Unknown'?'':savedExpiry);setFileName(file.name);const uploadedAt=new Date().toISOString();const snapshot:CsvSnapshot={id:uploadedAt+'-'+file.name,date:indiaDate(),uploadedAt,fileName:file.name,expiry:savedExpiry,spotPrice,rows:finalRows};const next=[...history.filter(item=>item.id!==snapshot.id),snapshot].slice(-40);await saveScannerData('nifty-options-csv',next);setHistory(next);setExpiry(savedExpiry==='Unknown'?'':savedExpiry);}catch(e){setError(e instanceof Error?e.message:'CSV parse किंवा D1 save अयशस्वी.');}};
 const expiries=useMemo(()=>Array.from(new Set([...history.map(s=>s.expiry?.trim()),...rows.map(r=>r.expiry?.trim())].filter((x):x is string=>!!x&&x!=='Unknown'))).sort((a,b)=>{const ta=expiryTime(a),tb=expiryTime(b);return Number.isFinite(ta)&&Number.isFinite(tb)?ta-tb:a.localeCompare(b);}),[history,rows]);
 const activeExpiry=expiry||expiries.find(x=>Number.isFinite(expiryTime(x))&&expiryTime(x)>=Date.now())||expiries[0]||'';
 const expiryRows=useMemo(()=>!expiries.length?rows:rows.filter(r=>!r.expiry?.trim()||r.expiry.trim()===activeExpiry),[rows,expiries,activeExpiry]);
 const filtered=useMemo(()=>expiryRows.filter(r=>(side==='ALL'||r.side===side)&&(!query||String(r.strike).includes(query))),[expiryRows,side,query]);
 const totals=useMemo(()=>({ce:expiryRows.filter(r=>r.side==='CE').reduce((s,r)=>s+(r.oi||0),0),pe:expiryRows.filter(r=>r.side==='PE').reduce((s,r)=>s+(r.oi||0),0),vol:expiryRows.reduce((s,r)=>s+(r.volume||0),0)}),[expiryRows]);
 const maxOi=Math.max(1,...expiryRows.map(r=>r.oi||0));
 const analytics=useMemo(()=>{
  const ce=expiryRows.filter(r=>r.side==='CE'),pe=expiryRows.filter(r=>r.side==='PE');
  const sum=(list:OptionRow[],key:'oi'|'oiChange'|'volume')=>list.reduce((n,r)=>n+(r[key]||0),0);
  const maxBy=(list:OptionRow[],key:'oi'|'oiChange')=>[...list].sort((x,y)=>(y[key]||0)-(x[key]||0))[0];
  const strikes=Array.from(new Set(expiryRows.map(r=>r.strike))).sort((x,y)=>x-y);
  const pain=strikes.map(settle=>({strike:settle,pain:expiryRows.reduce((total,r)=>total+(r.side==='CE'?Math.max(0,settle-r.strike):Math.max(0,r.strike-settle))*(r.oi||0),0)})).sort((x,y)=>x.pain-y.pain)[0];
  const spot=number(spotPrice),atm=spot===undefined?undefined:strikes.reduce((best,s)=>Math.abs(s-spot)<Math.abs(best-spot)?s:best,strikes[0]||0);
  return {ceOi:sum(ce,'oi'),peOi:sum(pe,'oi'),ceVol:sum(ce,'volume'),peVol:sum(pe,'volume'),pcr:sum(ce,'oi')?sum(pe,'oi')/sum(ce,'oi'):undefined,volPcr:sum(ce,'volume')?sum(pe,'volume')/sum(ce,'volume'):undefined,callOi:maxBy(ce,'oi'),putOi:maxBy(pe,'oi'),callAdd:maxBy(ce,'oiChange'),putAdd:maxBy(pe,'oiChange'),maxPain:pain?.strike,atm,support:maxBy(pe,'oi')?.strike,resistance:maxBy(ce,'oi')?.strike};
 },[expiryRows,spotPrice]);
 const expiryHistory=useMemo(()=>history.filter(s=>s.expiry===activeExpiry).sort((a,b)=>a.uploadedAt.localeCompare(b.uploadedAt)),[history,activeExpiry]);
 const previousSnapshot=expiryHistory.length>1?expiryHistory[expiryHistory.length-2]:undefined;
 const latestSnapshot=expiryHistory.length?expiryHistory[expiryHistory.length-1]:undefined;
 const compareTotals=useMemo(()=>{if(!previousSnapshot||!latestSnapshot)return null;const sum=(list:OptionRow[],side:Side)=>list.filter(r=>r.side===side).reduce((n,r)=>n+(r.oi||0),0);const ceOld=sum(previousSnapshot.rows,'CE'),peOld=sum(previousSnapshot.rows,'PE'),ceNew=sum(latestSnapshot.rows,'CE'),peNew=sum(latestSnapshot.rows,'PE');return {ceDelta:ceNew-ceOld,peDelta:peNew-peOld};},[previousSnapshot,latestSnapshot]);
 const historyTrend=useMemo(()=>expiryHistory.map(s=>({date:s.date,ce:s.rows.filter(r=>r.side==='CE').reduce((n,r)=>n+(r.oi||0),0),pe:s.rows.filter(r=>r.side==='PE').reduce((n,r)=>n+(r.oi||0),0),pcr:(s.rows.filter(r=>r.side==='CE').reduce((n,r)=>n+(r.oi||0),0)>0?s.rows.filter(r=>r.side==='PE').reduce((n,r)=>n+(r.oi||0),0)/s.rows.filter(r=>r.side==='CE').reduce((n,r)=>n+(r.oi||0),0):0)})),[expiryHistory]);
 const chartStrikes=useMemo(()=>{const map=new Map<number,{ce:number;pe:number}>();expiryRows.forEach(r=>{const v=map.get(r.strike)||{ce:0,pe:0};if(r.side==='CE')v.ce+=r.oi||0;else v.pe+=r.oi||0;map.set(r.strike,v);});return [...map.entries()].map(([strike,v])=>({strike,...v,total:v.ce+v.pe})).sort((a,b)=>b.total-a.total).slice(0,10).sort((a,b)=>a.strike-b.strike);},[expiryRows]);
 const strikeMovements=useMemo(()=>{if(!previousSnapshot||!latestSnapshot)return [];const oldMap=new Map(previousSnapshot.rows.map(r=>[r.strike+'|'+r.side,r.oi||0]));return latestSnapshot.rows.map(r=>({strike:r.strike,side:r.side,old:oldMap.get(r.strike+'|'+r.side)||0,current:r.oi||0,delta:(r.oi||0)-(oldMap.get(r.strike+'|'+r.side)||0)})).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));},[previousSnapshot,latestSnapshot]);
 return <div className="space-y-5 moti-dashboard">
  <section className="rounded-2xl border border-emerald-300/20 bg-gradient-to-br from-[#102b30] via-[#0b1826] to-[#08111d] p-5 sm:p-7">
   <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold tracking-[.22em] text-emerald-300">MOTI · OPTIONS INTELLIGENCE</p><h1 className="mt-2 text-2xl sm:text-3xl font-black text-white">NIFTY 50 Options CSV Scanner</h1><p className="mt-2 max-w-2xl text-sm text-slate-300">फक्त NIFTY 50 index option-chain CSV. CE / PE OI, change in OI, volume, IV आणि premium एका dashboard मध्ये.</p></div><div className="rounded-xl border border-emerald-300/20 bg-emerald-300/10 p-3 text-emerald-200"><Activity className="h-7 w-7"/></div></div>
   <label className="mt-5 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-emerald-300/35 bg-black/20 px-4 py-7 text-center hover:bg-emerald-300/5">
    <Upload className="h-7 w-7 text-emerald-300"/><span className="mt-2 text-sm font-bold text-white">Upload NIFTY option-chain CSV</span><span className="mt-1 text-xs text-slate-400">NSE option chain CSV किंवा CE/PE columns असलेली CSV</span><input type="file" accept=".csv,text/csv" className="hidden" onChange={e=>onFile(e.target.files?.[0])}/>
   </label>
   <label className="mt-3 block max-w-xs text-xs text-slate-300">Upload वेळचा NIFTY Spot Price (optional)<input type="number" inputMode="decimal" value={spotPrice} onChange={e=>setSpotPrice(e.target.value)} placeholder="उदा. 24312.40" className="mt-1 block w-full rounded-lg border border-white/10 bg-[#111e2d] px-3 py-2 text-sm text-white"/></label>
   {historyLoading&&<p className="mt-3 text-xs text-slate-400">D1 मधून जुना CSV history load होत आहे…</p>}{fileName&&<p className="mt-3 flex items-center gap-2 text-xs text-emerald-300"><FileSpreadsheet className="h-4 w-4"/>{fileName} · {rows.length} option rows loaded</p>}
   {error&&<p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-400/10 p-3 text-sm text-rose-300">{error}</p>}
  </section>
  {expiries.length>0&&<section className="rounded-xl border border-emerald-300/20 bg-[#0b1421] p-4"><label className="flex flex-wrap items-center gap-3 text-sm font-semibold text-slate-300"><span className="text-emerald-200">Select Expiry</span><select value={activeExpiry} onChange={e=>{const value=e.target.value;setExpiry(value);const saved=[...history].filter(item=>item.expiry===value).sort((a,b)=>a.uploadedAt.localeCompare(b.uploadedAt)).at(-1);if(saved){setRows((saved.rows||[]).map(r=>({...r,expiry:saved.expiry||r.expiry})));setFileName(saved.fileName||'');setSpotPrice(saved.spotPrice||'');}}} className="min-w-[180px] rounded-lg border border-white/10 bg-[#111e2d] px-3 py-2 text-sm text-white">{expiries.map(x=><option key={x} value={x}>{x}</option>)}</select></label></section>}
  {rows.length>0&&<>
   <section className="rounded-2xl border border-cyan-300/20 bg-gradient-to-br from-[#102b30] via-[#0b1826] to-[#08111d] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-[11px] font-bold tracking-[.18em] text-cyan-200">MOTIQUANT · MARKET DASHBOARD</p><h2 className="mt-1 text-xl font-black text-white">NIFTY Options Intelligence</h2><p className="mt-1 text-xs text-slate-400">Expiry: {activeExpiry} · Uploaded CSV वर आधारित OI, PCR, Max Pain आणि key levels.</p><p className="mt-1 text-xs text-slate-400">Snapshot Spot Price: {spotPrice?fmt(number(spotPrice)):'नमूद केलेला नाही'}</p></div><button onClick={()=>{const csv=['Strike,Type,Expiry,OI,Change OI,Volume,IV,LTP,Change',...expiryRows.map(r=>[r.strike,r.side,activeExpiry,r.oi??'',r.oiChange??'',r.volume??'',r.iv??'',r.ltp??'',r.change??''].join(','))].join('\n');const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`NIFTY-${activeExpiry}-options.csv`;a.click();URL.revokeObjectURL(url);}} className="rounded-lg border border-cyan-300/30 px-3 py-2 text-xs font-bold text-cyan-200">Export CSV</button></div>
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Total Call OI</p><p className="mt-1 text-lg font-black text-rose-300">{fmt(analytics.ceOi)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Total Put OI</p><p className="mt-1 text-lg font-black text-emerald-300">{fmt(analytics.peOi)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Put Call Ratio (PCR)</p><p className="mt-1 text-lg font-black text-cyan-200">{analytics.pcr===undefined?"—":analytics.pcr.toFixed(2)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Volume PCR</p><p className="mt-1 text-lg font-black text-violet-200">{analytics.volPcr===undefined?"—":analytics.volPcr.toFixed(2)}</p></div>
    </div>
    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Max Pain Strike</p><p className="mt-1 text-lg font-black text-amber-200">{fmt(analytics.maxPain)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">ATM Strike</p><p className="mt-1 text-lg font-black text-white">{fmt(analytics.atm)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Support · Highest PE OI</p><p className="mt-1 text-lg font-black text-emerald-300">{fmt(analytics.support)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-[11px] text-slate-400">Resistance · Highest CE OI</p><p className="mt-1 text-lg font-black text-rose-300">{fmt(analytics.resistance)}</p></div>
    </div>
    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
     <div className="rounded-xl bg-black/20 p-3"><p className="text-xs font-bold text-rose-200">Call-side concentration</p><p className="mt-2 text-sm text-white">Highest CE OI: <b>{fmt(analytics.callOi?.strike)}</b> · {fmt(analytics.callOi?.oi)}</p><p className="mt-1 text-xs text-slate-400">Highest CE OI addition: {fmt(analytics.callAdd?.strike)} · {fmt(analytics.callAdd?.oiChange)}</p></div>
     <div className="rounded-xl bg-black/20 p-3"><p className="text-xs font-bold text-emerald-200">Put-side concentration</p><p className="mt-2 text-sm text-white">Highest PE OI: <b>{fmt(analytics.putOi?.strike)}</b> · {fmt(analytics.putOi?.oi)}</p><p className="mt-1 text-xs text-slate-400">Highest PE OI addition: {fmt(analytics.putAdd?.strike)} · {fmt(analytics.putAdd?.oiChange)}</p></div>
    </div>
    <p className="mt-3 text-[10px] leading-relaxed text-slate-500">Max Pain uploaded OI वरून theoretical calculation आहे. Support/Resistance highest OI strikes वर आधारित indicative levels आहेत. हा live market feed नाही.</p>
   </section>
   <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
    <div className="rounded-xl border border-white/10 bg-[#0b1421] p-4"><p className="text-xs text-slate-400">Total CE OI</p><p className="mt-1 text-2xl font-black text-rose-300">{fmt(totals.ce)}</p></div>
    <div className="rounded-xl border border-white/10 bg-[#0b1421] p-4"><p className="text-xs text-slate-400">Total PE OI</p><p className="mt-1 text-2xl font-black text-emerald-300">{fmt(totals.pe)}</p></div>
    <div className="rounded-xl border border-white/10 bg-[#0b1421] p-4"><p className="text-xs text-slate-400">Total option volume</p><p className="mt-1 text-2xl font-black text-cyan-200">{fmt(totals.vol)}</p></div>
   </div>
   <section className="rounded-2xl border border-white/10 bg-[#0b1421] p-4"><h2 className="font-bold text-white">OI Analysis · Top 10 strikes</h2><p className="mt-1 text-xs text-slate-400">Selected expiry मधील सर्वाधिक एकत्रित OI असलेले strikes.</p><div className="mt-3 space-y-3">{chartStrikes.map(x=><div key={x.strike}><div className="mb-1 flex justify-between text-xs"><span className="text-white">{fmt(x.strike)}</span><span className="text-slate-400">CE {fmt(x.ce)} · PE {fmt(x.pe)}</span></div><div className="flex h-2 overflow-hidden rounded-full bg-slate-700"><div className="bg-rose-400" style={{width:`${x.total?x.ce/x.total*100:0}%`}}/><div className="bg-emerald-400" style={{width:`${x.total?x.pe/x.total*100:0}%`}}/></div></div>)}</div><p className="mt-2 text-[10px] text-slate-500">लाल = CE OI · हिरवा = PE OI</p></section>
   {latestSnapshot&&<section className="rounded-2xl border border-white/10 bg-[#0b1421] p-4">
    <h2 className="font-bold text-white">Date-wise OI movement</h2>
    <p className="mt-1 text-xs text-slate-400">{expiryHistory.length} snapshots saved for {activeExpiry}. Cloudflare D1 history.</p>
    {historyTrend.length>1&&<div className="mt-3 rounded-lg bg-black/20 p-3"><p className="text-xs font-bold text-cyan-200">Multi-day OI / PCR trend</p><div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">{historyTrend.map((h,i)=><div key={i} className="rounded-md border border-white/5 p-2 text-xs"><div className="flex justify-between text-slate-300"><span>{h.date}</span><span>PCR {h.pcr.toFixed(2)}</span></div><p className="mt-1 text-emerald-300">PE OI: {fmt(h.pe)}</p><p className="text-rose-300">CE OI: {fmt(h.ce)}</p></div>)}</div></div>}
    {compareTotals?<><p className="mt-2 text-xs text-slate-400">Previous: {new Date(previousSnapshot!.uploadedAt).toLocaleString("en-IN")} · Latest: {new Date(latestSnapshot.uploadedAt).toLocaleString("en-IN")}</p>
    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
     <div className="rounded-lg bg-black/20 p-3"><p className="text-xs text-slate-400">CE OI difference</p><p className={"mt-1 text-xl font-black "+(compareTotals.ceDelta>=0?"text-emerald-300":"text-rose-300")}>{compareTotals.ceDelta>0?"+":""}{fmt(compareTotals.ceDelta)}</p><p className="text-xs text-slate-400">{compareTotals.ceDelta>0?"CE OI वाढला":compareTotals.ceDelta<0?"CE OI कमी झाला":"बदल नाही"}</p></div>
     <div className="rounded-lg bg-black/20 p-3"><p className="text-xs text-slate-400">PE OI difference</p><p className={"mt-1 text-xl font-black "+(compareTotals.peDelta>=0?"text-emerald-300":"text-rose-300")}>{compareTotals.peDelta>0?"+":""}{fmt(compareTotals.peDelta)}</p><p className="text-xs text-slate-400">{compareTotals.peDelta>0?"PE OI वाढला":compareTotals.peDelta<0?"PE OI कमी झाला":"बदल नाही"}</p></div>
    </div><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-xs"><thead><tr>{["Strike","Type","Previous OI","Latest OI","Difference","Status"].map(x=><th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody>{strikeMovements.map(m=><tr key={m.strike+"-"+m.side} className="border-t border-white/5"><td className="px-3 py-2 text-white">{fmt(m.strike)}</td><td className="px-3 py-2">{m.side}</td><td className="px-3 py-2">{fmt(m.old)}</td><td className="px-3 py-2">{fmt(m.current)}</td><td className={"px-3 py-2 font-semibold "+(m.delta>0?"text-emerald-300":m.delta<0?"text-rose-300":"text-slate-400")}>{m.delta>0?"+":""}{fmt(m.delta)}</td><td className="px-3 py-2">{m.delta>0?"वाढ":m.delta<0?"घट":"बदल नाही"}</td></tr>)}</tbody></table></div><p className="mt-2 text-xs text-slate-500">तुलना एकाच expiry च्या मागील upload शी आहे. हा OI मधील बदल आहे; एकट्या OI वरून market direction ठरत नाही.</p></>:<p className="mt-3 text-sm text-amber-200">पहिला snapshot save झाला आहे. त्याच expiry ची पुढील CSV upload केल्यावर CE/PE OI वाढ-घट दिसेल.</p>}
   </section>}
   <section className="rounded-2xl border border-white/10 bg-[#0b1421] p-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-white">Option Chain Analysis</h2><p className="text-xs text-slate-400">OI bar हा uploaded file मधील तुलनात्मक OI दाखवतो. {expiries.length>0&&<>Selected expiry: <span className="text-emerald-200">{activeExpiry}</span></>}</p></div><button onClick={()=>{setRows([]);setFileName('');setQuery('');setSide('ALL');setExpiry('');}} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300"><RefreshCw className="h-3.5 w-3.5"/>Clear CSV</button></div>
    <div className="mt-4 flex flex-wrap items-center gap-2"><div className="flex rounded-lg border border-white/10 p-1">{(['ALL','CE','PE'] as const).map(s=><button key={s} onClick={()=>setSide(s)} className={`rounded-md px-3 py-1.5 text-xs font-bold ${side===s?'bg-emerald-300/15 text-emerald-200':'text-slate-400'}`}>{s}</button>)}</div><div className="relative min-w-[150px] flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Filter strike price" className="w-full pl-9 pr-3 py-2 text-sm"/></div></div>
    <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[850px] text-left text-xs"><thead><tr>{['Strike','Type','OI','Change OI','Volume','IV','LTP','Change','OI strength'].map(x=><th key={x} className="px-3 py-3">{x}</th>)}</tr></thead><tbody>{filtered.map((r,i)=><tr key={r.strike+'-'+r.side+'-'+i} className="border-t border-white/5"><td className="px-3 py-3 font-bold text-white">{fmt(r.strike)}</td><td className={`px-3 py-3 font-bold ${r.side==='CE'?'text-rose-300':'text-emerald-300'}`}>{r.side}</td><td className="px-3 py-3">{fmt(r.oi)}</td><td className={`px-3 py-3 ${(r.oiChange||0)>=0?'text-emerald-300':'text-rose-300'}`}>{fmt(r.oiChange)}</td><td className="px-3 py-3">{fmt(r.volume)}</td><td className="px-3 py-3">{fmt(r.iv)}</td><td className="px-3 py-3 font-semibold">{fmt(r.ltp)}</td><td className={`px-3 py-3 ${(r.change||0)>=0?'text-emerald-300':'text-rose-300'}`}>{fmt(r.change)}</td><td className="px-3 py-3"><div className="h-2 w-24 overflow-hidden rounded-full bg-slate-700"><div className={`h-full ${r.side==='CE'?'bg-rose-400':'bg-emerald-400'}`} style={{width:`${Math.min(100,(r.oi||0)/maxOi*100)}%`}}/></div></td></tr>)}</tbody></table></div>
    <p className="mt-3 text-[11px] text-slate-500">CSV मधील आकडे जसेच्या तसे दाखवले आहेत. हे dashboard स्वतःहून live market data घेत नाही किंवा buy/sell call देत नाही.</p>
   </section>
  </>}
  {!rows.length&&!error&&<div className="rounded-xl border border-white/10 bg-[#0b1421] p-5 text-sm text-slate-400">CSV upload केल्यावर CE/PE strike-wise analysis इथे दिसेल.</div>}
 </div>;
};
