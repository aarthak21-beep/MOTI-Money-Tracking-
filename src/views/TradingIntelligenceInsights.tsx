import React, { useMemo } from 'react';
import { Activity, CalendarDays, Layers3, Target, TrendingDown, TrendingUp } from 'lucide-react';
import { StockTrade } from '../types';
import { formatINR } from '../utils/exportUtils';

interface TradingIntelligenceInsightsProps { trades: StockTrade[]; }
const money = (value: number) => `${value < 0 ? '-₹' : '₹'}${formatINR(Math.abs(value))}`;
const toIso = (value?: string) => {
  if (!value) return '';
  const [day, month, year] = value.split('-');
  return day && month && year ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` : '';
};

export const TradingIntelligenceInsights: React.FC<TradingIntelligenceInsightsProps> = ({ trades }) => {
  const data = useMemo(() => {
    const closed = trades.filter(t => t.status === 'CLOSED' && toIso(t.exitDate))
      .map(t => ({ ...t, iso: toIso(t.exitDate), pnl: Number(t.netPnl ?? t.actualPnl) || 0 }))
      .sort((a, b) => a.iso.localeCompare(b.iso) || a.id.localeCompare(b.id));
    let cumulative = 0, peak = 0, maxDrawdown = 0, wins = 0, losses = 0, grossWins = 0, grossLosses = 0;
    let currentStreak = 0, bestWinStreak = 0, worstLossStreak = 0, lastSign = 0;
    const curve = closed.map(t => {
      cumulative += t.pnl;
      peak = Math.max(peak, cumulative);
      maxDrawdown = Math.max(maxDrawdown, peak - cumulative);
      if (t.pnl > 0) { wins++; grossWins += t.pnl; currentStreak = lastSign === 1 ? currentStreak + 1 : 1; bestWinStreak = Math.max(bestWinStreak, currentStreak); lastSign = 1; }
      else if (t.pnl < 0) { losses++; grossLosses += Math.abs(t.pnl); currentStreak = lastSign === -1 ? currentStreak + 1 : 1; worstLossStreak = Math.max(worstLossStreak, currentStreak); lastSign = -1; }
      return { ...t, cumulative };
    });
    const months = new Map<string, number>();
    closed.forEach(t => { const key = t.iso.slice(0, 7); months.set(key, (months.get(key) || 0) + t.pnl); });
    const monthRows = Array.from(months.entries()).sort((a,b) => a[0].localeCompare(b[0])).slice(-12);
    const openBySector = new Map<string, { invested: number; marketValue: number; symbols: Set<string> }>();
    trades.filter(t => t.status === 'OPEN').forEach(t => {
      const sector = (t.sector || '').trim() || 'Unclassified';
      const row = openBySector.get(sector) || { invested: 0, marketValue: 0, symbols: new Set<string>() };
      row.invested += Number(t.totalInvestment) || 0;
      const cmp = Number(t.currentMarketPrice) > 0 ? Number(t.currentMarketPrice) : Number(t.entryPrice) || 0;
      row.marketValue += cmp * (Number(t.quantity) || 0);
      row.symbols.add(t.stockName.trim().toUpperCase());
      openBySector.set(sector, row);
    });
    const sectors = Array.from(openBySector.entries()).map(([sector, row]) => ({ sector, ...row })).sort((a,b) => b.invested - a.invested);
    const totalInvested = sectors.reduce((s,r) => s + r.invested, 0);
    return { closed, curve, months: monthRows, maxDrawdown, wins, losses, grossWins, grossLosses, expectancy: closed.length ? closed.reduce((s,t) => s+t.pnl,0)/closed.length : 0, profitFactor: grossLosses ? grossWins/grossLosses : null, bestWinStreak, worstLossStreak, sectors, totalInvested };
  }, [trades]);

  const chartPoints = data.curve.slice(-30);
  const maxAbs = Math.max(1, ...chartPoints.map(p => Math.abs(p.cumulative)));
  return <div className="space-y-6">
    <section className="space-y-4 rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="flex items-center gap-2"><Activity className="h-5 w-5 text-cyan-300"/><div><h2 className="text-sm font-black text-white">EQUITY CURVE & DRAWDOWN</h2><p className="mt-1 text-[10px] text-slate-400">Cumulative realized P&L from closed trades · last 30 trades</p></div></div>
      {chartPoints.length ? <div className="space-y-2">
        <div className="flex items-end gap-1 h-28 rounded-xl bg-[#070d18] p-3">
          {chartPoints.map((p,i) => <div key={p.id} title={`${p.stockName}: ${money(p.cumulative)}`} className={`flex-1 rounded-t-sm ${p.cumulative >= 0 ? 'bg-emerald-400' : 'bg-rose-400'}`} style={{height:`${Math.max(5, Math.abs(p.cumulative)/maxAbs*100)}%`, opacity:0.45 + (i/chartPoints.length)*0.55, alignSelf:p.cumulative >= 0 ? 'end' : 'end'}}/>)}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="CUMULATIVE NET P&L" value={money(data.curve[data.curve.length-1].cumulative)}/>
          <Metric label="MAX DRAWDOWN" value={money(data.maxDrawdown)} tone="loss"/>
          <Metric label="EXPECTANCY / TRADE" value={money(data.expectancy)} tone={data.expectancy >= 0 ? 'gain' : 'loss'}/>
          <Metric label="PROFIT FACTOR" value={data.profitFactor === null ? '—' : data.profitFactor.toFixed(2)}/>
        </div>
      </div> : <Empty text="Closed trades with a valid exit date will build your equity curve."/>}
      <p className="text-[10px] text-slate-500">Curve starts at ₹0 realized P&L, not your account balance. Drawdown is measured from the running realized-P&L peak; open P&L is excluded.</p>
    </section>

    <section className="space-y-4 rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="flex items-center gap-2"><CalendarDays className="h-5 w-5 text-amber-300"/><div><h2 className="text-sm font-black text-white">MONTHLY PERFORMANCE HEATMAP</h2><p className="mt-1 text-[10px] text-slate-400">Monthly realized net P&L · latest 12 active months</p></div></div>
      {data.months.length ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {data.months.map(([month,pnl]) => <div key={month} className={`rounded-xl border p-3 ${pnl > 0 ? 'border-emerald-500/30 bg-emerald-500/10' : pnl < 0 ? 'border-rose-500/30 bg-rose-500/10' : 'border-[#263858] bg-[#070d18]'}`}><p className="text-[10px] font-bold text-slate-400">{new Date(month+'-02T12:00:00').toLocaleDateString('en-IN',{month:'short',year:'numeric'})}</p><p className={`mt-1 text-base font-black ${pnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{money(pnl)}</p></div>)}
      </div> : <Empty text="Monthly heatmap will appear after the first closed trade with an exit date."/>}
    </section>

    <section className="space-y-4 rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="flex items-center gap-2"><Target className="h-5 w-5 text-violet-300"/><div><h2 className="text-sm font-black text-white">TRADING STREAK & EXPECTANCY</h2><p className="mt-1 text-[10px] text-slate-400">Break-even trades do not extend win or loss streaks</p></div></div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label="WINNING TRADES" value={String(data.wins)} tone="gain"/>
        <Metric label="LOSING TRADES" value={String(data.losses)} tone="loss"/>
        <Metric label="BEST WIN STREAK" value={String(data.bestWinStreak)} tone="gain"/>
        <Metric label="WORST LOSS STREAK" value={String(data.worstLossStreak)} tone="loss"/>
      </div>
      <p className="text-[10px] text-slate-500">Expectancy is average realized net P&L per closed trade with a valid exit date. Profit factor = gross wins ÷ gross losses.</p>
    </section>

    <section className="space-y-4 rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="flex items-center gap-2"><Layers3 className="h-5 w-5 text-amber-300"/><div><h2 className="text-sm font-black text-white">SECTOR & STOCK EXPOSURE</h2><p className="mt-1 text-[10px] text-slate-400">Open positions grouped by the optional sector saved on each trade</p></div></div>
      {data.sectors.length ? <div className="space-y-3">{data.sectors.map(row => <div key={row.sector}><div className="flex justify-between gap-2 text-xs"><span className="font-bold text-slate-200">{row.sector} <span className="text-slate-500">· {row.symbols.size} stocks</span></span><span className="text-slate-300">{money(row.invested)} · {data.totalInvested ? (row.invested/data.totalInvested*100).toFixed(1) : '0.0'}%</span></div><div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-cyan-300" style={{width:`${data.totalInvested ? row.invested/data.totalInvested*100 : 0}%`}}/></div></div>)}</div> : <Empty text="No open holdings to analyse."/>}
      {data.sectors.some(row => row.sector === 'Unclassified') && <p className="text-[10px] text-amber-300">Some holdings have no sector saved and are shown as Unclassified. Add a sector in the trade form to classify them; no sector is guessed.</p>}
    </section>
  </div>;
};

const Metric: React.FC<{label:string;value:string;tone?:'gain'|'loss'}> = ({label,value,tone}) => <div className="rounded-xl border border-[#1e2e4f] bg-[#070d18] p-3"><p className="text-[9px] text-slate-400">{label}</p><p className={`mt-1 text-base font-black ${tone === 'gain' ? 'text-emerald-300' : tone === 'loss' ? 'text-rose-300' : 'text-white'}`}>{value}</p></div>;
const Empty: React.FC<{text:string}> = ({text}) => <p className="rounded-xl border border-dashed border-[#263858] p-5 text-center text-xs text-slate-500">{text}</p>;
