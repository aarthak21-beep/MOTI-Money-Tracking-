import React, { useMemo, useState } from 'react';

export type PatternOHLC = { symbol: string; date: string; open?: number; high?: number; low?: number; close: number };
type Candle = { date: string; open: number; high: number; low: number; close: number };
export const ChartPatternPanel: React.FC<{ rows: PatternOHLC[]; timeframe?: 'daily' | 'weekly'; title?: string }> = ({ rows, timeframe='daily', title='Chart Pattern Scanner' }) => {
  const [symbol,setSymbol]=useState('');
  const series = useMemo(() => {
    const grouped = new Map<string, PatternOHLC[]>();
    rows.filter(r=>r && r.symbol && r.date && Number.isFinite(r.close)).forEach(r=>{const a=grouped.get(r.symbol)||[];a.push(r);grouped.set(r.symbol,a);});
    const result = new Map<string,Candle[]>();
    grouped.forEach((items,key)=>{
      items.sort((x,y)=>x.date.localeCompare(y.date));
      let candles:Candle[];
      if(timeframe==='weekly'){
        const weeks=new Map<string,PatternOHLC[]>();
        items.forEach(r=>{const d=new Date(r.date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));const k=d.toISOString().slice(0,10);const a=weeks.get(k)||[];a.push(r);weeks.set(k,a);});
        candles=[...weeks.entries()].sort(([x],[y])=>x.localeCompare(y)).map(([date,a])=>{a.sort((x,y)=>x.date.localeCompare(y.date));return {date,open:a[0].open??a[0].close,high:Math.max(...a.map(x=>x.high??x.close)),low:Math.min(...a.map(x=>x.low??x.close)),close:a[a.length-1].close};});
      } else candles=items.map(r=>({date:r.date,open:r.open??r.close,high:r.high??r.close,low:r.low??r.close,close:r.close}));
      result.set(key,candles.slice(-60));
    });
    return result;
  },[rows,timeframe]);
  const symbols=[...series.keys()].sort();
  const selected=symbols.includes(symbol)?symbol:(symbols[0]||'');
  const candles=selected?series.get(selected)||[]:[];
  const points=candles.slice(-30);
  const min=Math.min(...points.map(c=>c.low)),max=Math.max(...points.map(c=>c.high)),span=Math.max(max-min,0.0001);
  const chartY=(price:number)=>18+(max-price)/span*158;
  const candleStep=552/Math.max(points.length,1);
  const candleWidth=Math.max(3,Math.min(12,candleStep*0.58));
  const latestCandle=points[points.length-1];
  return <section className="moti-pattern-panel rounded-2xl border border-violet-300/20 bg-[#0b1421] p-4 sm:p-5 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold text-white">{title}</h2><p className="text-xs text-slate-400">Candlestick chart · {timeframe==='weekly'?'Weekly':'Daily'} OHLC · CSV history only</p></div>
      <select value={selected} onChange={e=>setSymbol(e.target.value)} className="rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-sm text-white" aria-label="Select stock">{symbols.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
    {!candles.length ? <p className="py-5 text-center text-sm text-slate-500">Candlestick chart साठी OHLC CSV data उपलब्ध नाही.</p> : <>
      <div className="rounded-xl border border-white/[.07] bg-[#070d18] p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500"><span>{points[0]?.date}</span><span>{timeframe==='weekly'?'Weekly':'Daily'} OHLC · {points.length} candles</span><span>{points[points.length-1]?.date}</span></div>
        <div className="mb-2 flex flex-wrap items-center gap-3 text-[10px] text-slate-400"><span className="inline-flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-emerald-400"/> Bullish</span><span className="inline-flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-rose-400"/> Bearish</span><span>Wick = High / Low</span></div>
        <svg viewBox="0 0 600 200" className="h-48 w-full" role="img" aria-label={selected+' '+timeframe+' OHLC candlestick chart'}>
          {[0,1,2,3].map(i=>{const y=18+i*52;return <g key={i}><line x1="24" x2="576" y1={y} y2={y} stroke="#334155" strokeWidth="0.7" strokeDasharray="3 4"/><text x="20" y={y-3} textAnchor="end" fill="#64748b" fontSize="8">{(max-span*i/3).toFixed(1)}</text></g>})}
          {points.map((c,i)=>{const x=24+(i+0.5)*candleStep;const bullish=c.close>=c.open;const color=bullish?'#34d399':'#fb7185';const top=Math.min(chartY(c.open),chartY(c.close));const bodyHeight=Math.max(2,Math.abs(chartY(c.open)-chartY(c.close)));return <g key={c.date}><title>{c.date} | O: {c.open.toFixed(2)} H: {c.high.toFixed(2)} L: {c.low.toFixed(2)} C: {c.close.toFixed(2)}</title><line x1={x} x2={x} y1={chartY(c.high)} y2={chartY(c.low)} stroke={color} strokeWidth="1.5"/><rect x={x-candleWidth/2} y={top} width={candleWidth} height={bodyHeight} rx="1" fill={color} stroke={color}/></g>})}
          {points.map((c,i)=>i===0||i===points.length-1||i%Math.max(1,Math.ceil(points.length/6))===0?<text key={c.date+'label'} x={24+(i+0.5)*candleStep} y="194" textAnchor="middle" fill="#64748b" fontSize="8">{c.date.slice(5)}</text>:null)}
        </svg>
        {latestCandle&&<div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-white/[.06] pt-2 text-[10px]"><span className="text-slate-400">{latestCandle.date} latest</span><span className="text-slate-300">O <b className="text-white">{latestCandle.open.toFixed(2)}</b></span><span className="text-slate-300">H <b className="text-emerald-300">{latestCandle.high.toFixed(2)}</b></span><span className="text-slate-300">L <b className="text-rose-300">{latestCandle.low.toFixed(2)}</b></span><span className="text-slate-300">C <b className="text-white">{latestCandle.close.toFixed(2)}</b></span></div>}
      </div>
    </>}
    <p className="text-[10px] leading-relaxed text-slate-500">Pattern हे heuristic / possible detections आहेत; trend context, volume आणि breakout confirmation तपासा. अपूर्ण history किंवा missing OHLC मुळे detection मर्यादित असू शकते. हे buy/sell recommendation नाही.</p>
  </section>;
};
