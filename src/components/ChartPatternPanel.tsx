import React, { useMemo, useState } from 'react';

export type PatternOHLC = { symbol: string; date: string; open?: number; high?: number; low?: number; close: number };
type Candle = { date: string; open: number; high: number; low: number; close: number };
type Finding = { name: string; kind: 'Bullish' | 'Bearish' | 'Neutral'; detail: string };

const detectCandles = (a: Candle[]): Finding[] => {
  const out: Finding[] = [];
  // Scan every available candle for single-candle patterns, not only the latest one.
  a.forEach((c, i) => {
    const range = Math.max(0, c.high - c.low), body = Math.abs(c.close - c.open);
    if (!range) return;
    const upper = c.high - Math.max(c.open, c.close), lower = Math.min(c.open, c.close) - c.low;
    const add = (name: string, kind: Finding['kind'], detail: string) => {
      out.push({ name: `${name} · ${c.date}`, kind, detail });
    };
    if (body / range <= 0.12) add('Doji', 'Neutral', 'Body एकूण candle range च्या 12% किंवा कमी — Open आणि Close जवळपास समान; confirmation आवश्यक.');
    else if (body / range <= 0.30 && upper >= body && lower >= body && Math.min(upper, lower) / Math.max(upper, lower) >= 0.70) add('Spinning Top', 'Neutral', 'Body 12–30% आणि वरची-खालची wick साधारण समान (फरक 30% च्या आत) — indecision.');
    if (body > 0 && lower >= body * 2 && upper <= body * 0.6 && c.close >= c.open)
      add('Hammer', 'Bullish', 'लांब lower wick; downtrend context आणि पुढील bullish confirmation आवश्यक.');
    if (body > 0 && upper >= body * 2 && lower <= body * 0.6 && c.close <= c.open)
      add('Shooting Star', 'Bearish', 'लांब upper wick; uptrend context आणि पुढील bearish confirmation आवश्यक.');
    const p = a[i - 1];
    if (p) {
      if (p.close < p.open && c.close > c.open && c.open <= p.close && c.close >= p.open)
        add('Bullish Engulfing', 'Bullish', 'नवीन bullish body ने मागील bearish body व्यापली.');
      if (p.close > p.open && c.close < c.open && c.open >= p.close && c.close <= p.open)
        add('Bearish Engulfing', 'Bearish', 'नवीन bearish body ने मागील bullish body व्यापली.');
    }
    const q = a[i - 2];
    if (p && q) {
      if (q.close < q.open && body > Math.abs(q.close-q.open)*0.8 && c.close > (q.open+q.close)/2 && c.close > c.open && p.close < p.open)
        add('Morning Star (approx.)', 'Bullish', 'तीन-candle reversal रचना; gap-based textbook confirmation नाही.');
      if (q.close > q.open && body > Math.abs(q.close-q.open)*0.8 && c.close < (q.open+q.close)/2 && c.close < c.open && p.close > p.open)
        add('Evening Star (approx.)', 'Bearish', 'तीन-candle reversal रचना; gap-based textbook confirmation नाही.');
    }
  });
  return out.slice(-24);
};

const detectFormations = (a: Candle[]): Finding[] => {
  if (a.length < 12) return [];
  const recent = a.slice(-30), highs = recent.map(x=>x.high), lows = recent.map(x=>x.low), last = recent[recent.length-1];
  const pivH: {i:number;v:number}[] = [], pivL: {i:number;v:number}[] = [];
  for (let i=2;i<recent.length-2;i++) {
    if (highs[i] >= Math.max(...highs.slice(i-2,i+3))) pivH.push({i,v:highs[i]});
    if (lows[i] <= Math.min(...lows.slice(i-2,i+3))) pivL.push({i,v:lows[i]});
  }
  const out: Finding[] = [], tol = 0.018;
  const lastHigh = Math.max(...highs.slice(0,-1)), lastLow = Math.min(...lows.slice(0,-1));
  if (last.close > lastHigh) out.push({name:'Resistance Breakout',kind:'Bullish',detail:'Latest close मागील 29 candles च्या high वर.'});
  if (last.close < lastLow) out.push({name:'Support Breakdown',kind:'Bearish',detail:'Latest close मागील 29 candles च्या low खाली.'});
  if (pivH.length >= 2) {
    const x=pivH[pivH.length-2], y=pivH[pivH.length-1];
    if (y.i-x.i>=4 && Math.abs(y.v-x.v)/Math.max(x.v,y.v)<=tol) out.push({name:'Double Top (possible)',kind:'Bearish',detail:'दोन जवळपास समान swing highs; neckline break अजून confirm असणे आवश्यक.'});
  }
  if (pivL.length >= 2) {
    const x=pivL[pivL.length-2], y=pivL[pivL.length-1];
    if (y.i-x.i>=4 && Math.abs(y.v-x.v)/Math.max(x.v,y.v)<=tol) out.push({name:'Double Bottom (possible)',kind:'Bullish',detail:'दोन जवळपास समान swing lows; neckline breakout confirm असणे आवश्यक.'});
  }
  if (pivH.length>=3 && pivL.length>=2) {
    const h=pivH.slice(-3), l=pivL.slice(-2);
    const shoulderTol=Math.abs(h[0].v-h[2].v)/Math.max(h[0].v,h[2].v);
    if (h[1].v>h[0].v*1.015 && h[1].v>h[2].v*1.015 && shoulderTol<=0.035 && h[0].i<h[1].i && h[1].i<h[2].i)
      out.push({name:'Head & Shoulders (possible)',kind:'Bearish',detail:'तीन swing highs मध्ये मधला high मोठा; neckline breakdown ची वाट पहा.'});
  }
  if (pivH.length>=3 && pivL.length>=3) {
    const hh=pivH.slice(-3), ll=pivL.slice(-3);
    if (hh[2].v < hh[0].v*0.99 && ll[2].v > ll[0].v*1.01) out.push({name:'Symmetrical Triangle (possible)',kind:'Neutral',detail:'Lower highs आणि higher lows — breakout direction अजून ठरलेली नाही.'});
    else if (hh[2].v <= hh[0].v*1.005 && ll[2].v > ll[0].v*1.01) out.push({name:'Ascending Triangle (possible)',kind:'Bullish',detail:'Resistance जवळ flat highs आणि higher lows.'});
    else if (hh[2].v < hh[0].v*0.99 && ll[2].v >= ll[0].v*0.995) out.push({name:'Descending Triangle (possible)',kind:'Bearish',detail:'Support जवळ flat lows आणि lower highs.'});
  }
  return out;
};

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
  const findings=[...detectCandles(candles),...detectFormations(candles)];
  const points=candles.slice(-30);
  const min=Math.min(...points.map(c=>c.low)),max=Math.max(...points.map(c=>c.high)),span=Math.max(max-min,0.0001);
  const chartY=(price:number)=>18+(max-price)/span*158;
  const candleStep=552/Math.max(points.length,1);
  const candleWidth=Math.max(3,Math.min(12,candleStep*0.58));
  const latestCandle=points[points.length-1];
  return <section className="moti-pattern-panel rounded-2xl border border-violet-300/20 bg-[#0b1421] p-4 sm:p-5 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold text-white">{title}</h2><p className="text-xs text-slate-400">Candlestick + chart formations · {timeframe==='weekly'?'Weekly':'Daily'} OHLC · CSV history only</p></div>
      <select value={selected} onChange={e=>setSymbol(e.target.value)} className="rounded-lg border border-white/10 bg-[#070d18] px-3 py-2 text-sm text-white" aria-label="Select stock">{symbols.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
    {!candles.length ? <p className="py-5 text-center text-sm text-slate-500">Pattern तपासण्यासाठी पुरेसा OHLC CSV data उपलब्ध नाही.</p> : <>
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
      <div className="flex flex-wrap items-center gap-2"><span className="text-xs font-semibold text-slate-300">Detected patterns</span><span className="text-[10px] text-slate-500">{candles.length} candles analysed · minimum 12 for formations</span></div>
      {findings.length ? <div className="grid gap-2 sm:grid-cols-2">{findings.map((f,i)=><div key={f.name+i} className="rounded-lg border border-white/[.08] bg-white/[.025] p-3"><div className="flex items-center justify-between gap-2"><span className="text-sm font-bold text-white">{f.name}</span><span className={`rounded px-2 py-1 text-[10px] font-bold ${f.kind==='Bullish'?'bg-emerald-300/10 text-emerald-300':f.kind==='Bearish'?'bg-rose-300/10 text-rose-300':'bg-amber-300/10 text-amber-200'}`}>{f.kind}</span></div><p className="mt-1 text-xs text-slate-400">{f.detail}</p></div>)}</div> : <p className="rounded-lg bg-white/[.03] p-3 text-xs text-slate-400">या उपलब्ध candles मध्ये ठरवलेल्या निकषांनुसार स्पष्ट pattern सापडला नाही.</p>}
    </>}
    <p className="text-[10px] leading-relaxed text-slate-500">Pattern हे heuristic / possible detections आहेत; trend context, volume आणि breakout confirmation तपासा. अपूर्ण history किंवा missing OHLC मुळे detection मर्यादित असू शकते. हे buy/sell recommendation नाही.</p>
  </section>;
};
