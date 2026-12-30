import React, { useMemo } from 'react';

export type CommonStockRow = {
  date: string; symbol: string; series?: string; open?: number; high?: number;
  low?: number; close?: number; volume?: number;
};

type CommonSignal = {
  symbol: string; date: string; close: number; change5d?: number;
  volumeRatio?: number; resistance20d?: number; breakout20d: boolean;
  reading: 'BULLISH WATCH' | 'POSITIVE' | 'WEAK' | 'NEUTRAL';
};

const pct = (value?: number) => value === undefined || !Number.isFinite(value)
  ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;

export const CommonStockAnalysisPanel: React.FC<{ rows: CommonStockRow[]; title?: string; minPrice?: number; maxPrice?: number; minChange5d?: number }> = ({
  rows, title = 'Common Stock Analysis', minPrice = 1000, maxPrice = 2900, minChange5d
}) => {
  const signals = useMemo(() => {
    type ValidStockRow = CommonStockRow & { close: number; high: number; low: number; volume: number };
    const groups = new Map<string, ValidStockRow[]>();
    rows.filter((row): row is CommonStockRow & { close: number; high: number; low: number; volume: number } => Boolean(row && row.series !== 'BE' && row.symbol && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
      typeof row.close === 'number' && Number.isFinite(row.close) && row.close > 0 && typeof row.high === 'number' && Number.isFinite(row.high) && typeof row.low === 'number' && Number.isFinite(row.low) &&
      typeof row.volume === 'number' && Number.isFinite(row.volume) && row.volume >= 0)
    ).forEach(row => {
      const list = groups.get(row.symbol) || [];
      list.push(row);
      groups.set(row.symbol, list);
    });
    const result: CommonSignal[] = [];
    groups.forEach((history, symbol) => {
      const ordered = [...history].sort((a, b) => a.date.localeCompare(b.date));
      const latest = ordered[ordered.length - 1];
      const prior = ordered.slice(0, -1);
      const previousFive = prior.slice(-5);
      const previousTwenty = prior.slice(-20);
      const change5d = previousFive.length === 5 && previousFive[0].close > 0
        ? (latest.close / previousFive[0].close - 1) * 100 : undefined;
      const avgVolume = previousTwenty.length === 20
        ? previousTwenty.reduce((sum, row) => sum + (row.volume || 0), 0) / 20 : undefined;
      const volumeRatio = avgVolume && avgVolume > 0 && latest.volume !== undefined
        ? latest.volume / avgVolume : undefined;
      const resistance20d = previousTwenty.length === 20
        ? Math.max(...previousTwenty.map(row => row.high ?? row.close)) : undefined;
      const breakout20d = resistance20d !== undefined && latest.close > resistance20d;
      const reading: CommonSignal['reading'] = breakout20d && (volumeRatio ?? 0) >= 1.2 && (change5d ?? 0) > 0
        ? 'BULLISH WATCH' : (change5d ?? 0) > 0 ? 'POSITIVE' : (change5d ?? 0) < 0 ? 'WEAK' : 'NEUTRAL';
      // Apply the price band supplied by the parent scanner; Weekly Strong keeps its own default band.
      if (latest.close < minPrice || latest.close > maxPrice) return;
      if (minChange5d !== undefined && (change5d === undefined || change5d < minChange5d)) return;
      result.push({ symbol, date: latest.date, close: latest.close, change5d, volumeRatio, resistance20d, breakout20d, reading });
    });
    const priority = { 'BULLISH WATCH': 0, POSITIVE: 1, NEUTRAL: 2, WEAK: 3 };
    return result.sort((a, b) => priority[a.reading] - priority[b.reading] ||
      (b.change5d ?? -Infinity) - (a.change5d ?? -Infinity)).slice(0, 12);
  }, [rows, minPrice, maxPrice, minChange5d]);

  return <section className="rounded-2xl border border-cyan-300/20 bg-[#0b1421] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="font-bold text-white">{title}</h2>
        <p className="mt-1 text-xs text-slate-400">Swing आणि Smart Money मध्ये वापरलेले समान daily OHLCV नियम. {minChange5d !== undefined ? `5-session change किमान ${minChange5d}% आवश्यक.` : ''} Scanner चे मूळ scores बदलत नाहीत.</p></div>
      <span className="rounded-lg bg-cyan-300/10 px-3 py-1.5 text-xs font-bold text-cyan-200">Shared Engine</span>
    </div>
    {signals.length === 0 ? <p className="py-5 text-center text-xs text-slate-500">या price आणि 5-session change filter साठी पात्र stock उपलब्ध नाही.</p> :
      <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs">
        <thead className="border-b border-white/10 text-slate-400"><tr>
          {['Symbol','Date','Close','5-session Change','Volume vs 20D','20D Breakout','Common Reading'].map(label => <th key={label} className="px-3 py-2 font-semibold">{label}</th>)}
        </tr></thead><tbody>{signals.map(item => <tr key={item.symbol} className="border-b border-white/[0.06] last:border-0">
          <td className="px-3 py-2 font-bold text-white">{item.symbol}</td>
          <td className="px-3 py-2 text-slate-400">{item.date}</td>
          <td className="px-3 py-2 text-slate-300">₹{item.close.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>
          <td className="px-3 py-2 text-slate-300">{pct(item.change5d)}</td>
          <td className="px-3 py-2 text-slate-300">{item.volumeRatio === undefined ? 'Need 21 sessions' : item.volumeRatio.toFixed(2) + 'x'}</td>
          <td className="px-3 py-2 text-slate-300">{item.resistance20d === undefined ? 'Need 21 sessions' : item.breakout20d ? 'Confirmed' : 'No'}</td>
          <td className={`px-3 py-2 font-semibold ${item.reading === 'BULLISH WATCH' ? 'text-emerald-300' : item.reading === 'WEAK' ? 'text-rose-300' : 'text-slate-300'}`}>{item.reading}</td>
        </tr>)}</tbody>
      </table></div>}
    <p className="mt-3 text-[11px] text-slate-500">20D breakout आणि volume ratio साठी latest दिवसापूर्वीचे 20 उपलब्ध sessions आवश्यक. हे संशोधनासाठीचे समान संकेत आहेत; buy/sell call नाहीत.</p>
  </section>;
};
