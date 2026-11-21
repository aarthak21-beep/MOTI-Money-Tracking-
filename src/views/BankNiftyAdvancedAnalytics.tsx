import React, { useEffect, useMemo, useState } from 'react';
import { loadScannerData, saveScannerData } from '../services/cloudScannerStorage';

type Row = { expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi: number; volume: number; iv?: number; spot: number };
type Snapshot = { date: string; expiry?: string; kind?: 'DAILY' | 'EOD'; spot: number; rows: Row[] };
const CHAIN_KEY = 'banknifty-options';
const HISTORY_KEY = 'banknifty-history';
const STRATEGIES_KEY = 'banknifty-strategies';
const PAPER_TRADES_KEY = 'banknifty-paper-trades';
type PaperTrade = { id:string; date:string; expiry:string; strike:number; type:'CE'|'PE'; entry:number; qty:number; status:'OPEN'|'CLOSED'; exit?:number; closedAt?:string };
type StrategyKind = 'BULL_CALL' | 'BEAR_PUT' | 'STRADDLE' | 'STRANGLE' | 'IRON_CONDOR';
type StrategyLeg = { side: 'BUY' | 'SELL'; type: 'CE' | 'PE'; strike: number; premium: number };
type SavedStrategy = { id: string; date: string; expiry: string; kind: StrategyKind; lots: number; legs: StrategyLeg[]; spot: number; };
const LOT_SIZE = 30;
const fmt = (v: number) => Number.isFinite(v) ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
const panel = 'rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5';
const input = 'rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white';

export const BankNiftyAdvancedAnalytics: React.FC = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [savedStrategies, setSavedStrategies] = useState<SavedStrategy[]>([]);
  const [paperTrades, setPaperTrades] = useState<PaperTrade[]>([]);
  const [estimatedCharges, setEstimatedCharges] = useState('0');
  const [strategyKind, setStrategyKind] = useState<StrategyKind>('BULL_CALL');
  const [strategyLots, setStrategyLots] = useState('1');
  const [strategySaveStatus, setStrategySaveStatus] = useState('');
  const [scenarioSpot, setScenarioSpot] = useState('');
  const [scenarioStrike, setScenarioStrike] = useState('');
  const [scenarioPremium, setScenarioPremium] = useState('');
  const [scenarioType, setScenarioType] = useState<'CE' | 'PE'>('CE');
  const [scenarioLots, setScenarioLots] = useState('1');

  useEffect(() => {
    let active = true;
    const reload = async () => {
      try {
        const [chainData, historyData, strategyData, paperTradeData] = await Promise.all([
          loadScannerData<Row[]>(CHAIN_KEY),
          loadScannerData<Snapshot[]>(HISTORY_KEY),
          loadScannerData<SavedStrategy[]>(STRATEGIES_KEY),
          loadScannerData<PaperTrade[]>(PAPER_TRADES_KEY),
        ]);
        if (!active) return;
        setRows(chainData || []);
        setHistory(historyData || []);
        setSavedStrategies(strategyData || []);
        setPaperTrades(paperTradeData || []);
      } catch { if (active) { setRows([]); setHistory([]); setSavedStrategies([]); setPaperTrades([]); } }
    };
    void reload();
    const timer = window.setInterval(() => { void reload(); }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const expiries = useMemo(() => Array.from(new Set(rows.map(r => r.expiry))).sort(), [rows]);
  const [expiry, setExpiry] = useState('');
  const selectedExpiry = expiries.includes(expiry) ? expiry : expiries[0] || '';
  const chain = useMemo(() => rows.filter(r => r.expiry === selectedExpiry && r.ltp > 0 && r.ltp <= 300), [rows, selectedExpiry]);
  const spot = chain[0]?.spot || 0;
  const ceOi = chain.filter(r => r.type === 'CE').reduce((s, r) => s + r.oi, 0);
  const peOi = chain.filter(r => r.type === 'PE').reduce((s, r) => s + r.oi, 0);
  const pcr = ceOi > 0 ? peOi / ceOi : 0;
  const snapshots = useMemo(() => {
    const relevant = history.filter(h => h.expiry === selectedExpiry || (!h.expiry && h.rows?.some(r => r.expiry === selectedExpiry)));
    const byDay = new Map<string, Snapshot>();
    relevant.forEach(snapshot => { const day = snapshot.date.slice(0, 10); const existing = byDay.get(day); if (!existing || snapshot.kind === 'EOD') byDay.set(day, snapshot); });
    return Array.from(byDay.values()).sort((a,b) => a.date.localeCompare(b.date));
  }, [history, selectedExpiry]);
  const latest = snapshots[snapshots.length - 1];
  const previous = snapshots.length > 1 ? snapshots[snapshots.length - 2] : undefined;

  const maxPain = useMemo(() => {
    const strikes = Array.from(new Set(chain.map(r => r.strike))).sort((a,b) => a-b);
    if (!strikes.length) return null;
    const points = strikes.map(candidate => {
      const payout = chain.reduce((sum, r) => sum + (r.type === 'CE'
        ? Math.max(0, candidate - r.strike) * r.oi
        : Math.max(0, r.strike - candidate) * r.oi), 0);
      return { strike: candidate, payout };
    }).sort((a,b) => a.payout - b.payout);
    return points[0];
  }, [chain]);

  const oiShift = useMemo(() => {
    if (!latest || !previous) return [];
    const oldMap = new Map(previous.rows.filter(r => r.expiry === selectedExpiry).map(r => [r.strike + '|' + r.type, r]));
    return latest.rows.filter(r => r.expiry === selectedExpiry && r.ltp > 0 && r.ltp <= 300).map(r => {
      const old = oldMap.get(r.strike + '|' + r.type);
      return old ? { ...r, delta: r.oi - old.oi } : null;
    }).filter((r): r is Row & {delta:number} => Boolean(r)).sort((a,b) => Math.abs(b.delta)-Math.abs(a.delta)).slice(0,12);
  }, [latest, previous, selectedExpiry]);

  const buildupSignals = useMemo(() => {
    if (!latest || !previous) return [];
    const oldMap = new Map(previous.rows.filter(r => r.expiry === selectedExpiry && r.ltp > 0 && r.ltp <= 300).map(r => [r.strike + '|' + r.type, r]));
    return latest.rows.filter(r => r.expiry === selectedExpiry && r.ltp > 0 && r.ltp <= 300).flatMap(r => {
      const old = oldMap.get(r.strike + '|' + r.type);
      if (!old || !(old.ltp > 0)) return [];
      const priceUp = r.ltp > old.ltp, priceDown = r.ltp < old.ltp;
      const oiUp = r.oi > old.oi, oiDown = r.oi < old.oi;
      const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
      const pricePct = (r.ltp-old.ltp)/old.ltp*100;
      const oiPct = old.oi > 0 ? (r.oi-old.oi)/old.oi*100 : 0;
      return signal === 'NO CLEAR CHANGE' ? [] : [{...r, signal, pricePct, oiPct}];
    }).sort((a,b) => Math.abs(b.oiPct)+Math.abs(b.pricePct)-Math.abs(a.oiPct)-Math.abs(a.pricePct)).slice(0,20);
  }, [latest, previous, selectedExpiry]);

  const pcrTrend = useMemo(() => snapshots.map(s => {
    const ce = s.rows.filter(r => r.expiry === selectedExpiry && r.type === 'CE').reduce((n,r) => n+r.oi, 0);
    const pe = s.rows.filter(r => r.expiry === selectedExpiry && r.type === 'PE').reduce((n,r) => n+r.oi, 0);
    return { date: s.date, kind: s.kind || 'DAILY', pcr: ce > 0 ? pe / ce : 0, ce, pe };
  }), [snapshots, selectedExpiry]);

  const liquidity = useMemo(() => chain.map(r => ({...r, volumeOi: r.oi > 0 ? r.volume/r.oi : 0}))
    .sort((a,b) => b.volumeOi-a.volumeOi).slice(0,10), [chain]);

  const sentiment = useMemo(() => {
    let score = 0;
    const reasons: string[] = [];
    if (pcr >= 1.2) { score += 25; reasons.push('PCR 1.20 पेक्षा जास्त: PE OI तुलनेने जास्त'); }
    else if (pcr > 0 && pcr <= 0.8) { score -= 25; reasons.push('PCR 0.80 किंवा कमी: CE OI तुलनेने जास्त'); }
    const ceChange = chain.filter(r => r.type === 'CE').reduce((s,r) => s+r.changeOi,0);
    const peChange = chain.filter(r => r.type === 'PE').reduce((s,r) => s+r.changeOi,0);
    if (peChange > ceChange && peChange > 0) { score += 20; reasons.push('PE side Change OI जास्त'); }
    else if (ceChange > peChange && ceChange > 0) { score -= 20; reasons.push('CE side Change OI जास्त'); }
    const longs = buildupSignals.filter(r => r.signal === 'LONG BUILDUP' || r.signal === 'SHORT COVERING').length;
    const shorts = buildupSignals.filter(r => r.signal === 'SHORT BUILDUP' || r.signal === 'LONG UNWINDING').length;
    if (longs > shorts) { score += 20; reasons.push('मागील snapshot मध्ये bullish price/OI patterns जास्त'); }
    else if (shorts > longs) { score -= 20; reasons.push('मागील snapshot मध्ये bearish price/OI patterns जास्त'); }
    score = Math.max(-100, Math.min(100, score));
    return { score, label: score >= 30 ? 'BULLISH' : score <= -30 ? 'BEARISH' : 'NEUTRAL', reasons };
  }, [pcr, chain, buildupSignals]);
  const smartAlerts = useMemo(() => {
    const alerts: Array<{level:'HIGH'|'INFO'; title:string; detail:string}> = [];
    if (pcr >= 1.3) alerts.push({level:'INFO',title:'PCR bullish zone',detail:'PCR '+pcr.toFixed(2)+' आहे; PE OI तुलनेने जास्त.'});
    if (pcr > 0 && pcr <= 0.7) alerts.push({level:'INFO',title:'PCR bearish zone',detail:'PCR '+pcr.toFixed(2)+' आहे; CE OI तुलनेने जास्त.'});
    const strongest = buildupSignals.find(r => Math.abs(r.oiPct) >= 10 && Math.abs(r.pricePct) >= 3);
    if (strongest) alerts.push({level:'HIGH',title:strongest.signal+' · '+fmt(strongest.strike)+' '+strongest.type,detail:'Price '+(strongest.pricePct>0?'+':'')+strongest.pricePct.toFixed(1)+'% · OI '+(strongest.oiPct>0?'+':'')+strongest.oiPct.toFixed(1)+'% vs previous saved snapshot.'});
    const active = liquidity.filter(r => r.volumeOi >= 0.5 && r.volume >= 1000).slice(0,3);
    if (active.length) alerts.push({level:'INFO',title:'High activity contracts',detail:active.map(r=>fmt(r.strike)+' '+r.type).join(', ')+' · Volume/OI 50%+.'});
    if (!previous) alerts.push({level:'INFO',title:'Historical comparison unavailable',detail:'OI buildup alerts साठी किमान दोन वेगवेगळ्या दिवसांचे saved snapshots आवश्यक.'});
    return alerts;
  }, [pcr, buildupSignals, liquidity, previous]);
  // Score a saved directional signal against the next available day's BANKNIFTY spot move.
  const historicalBacktest = useMemo(() => {
    const ordered = snapshots.filter(s => s.spot > 0).sort((a,b) => a.date.localeCompare(b.date));
    const tests: Array<{date:string; signal:string; direction:1|-1; movePct:number; correct:boolean; bullish:number; bearish:number}> = [];
    for (let i=1;i<ordered.length-1;i++) {
      const before=ordered[i-1], signalDay=ordered[i], outcome=ordered[i+1];
      const oldMap=new Map(before.rows.filter(r=>r.expiry===selectedExpiry&&r.ltp>0&&r.ltp<=300).map(r=>[r.strike+'|'+r.type,r]));
      let bullish=0,bearish=0;
      for (const r of signalDay.rows.filter(r=>r.expiry===selectedExpiry&&r.ltp>0&&r.ltp<=300)) {
        const old=oldMap.get(r.strike+'|'+r.type); if(!old||!(old.ltp>0)) continue;
        const up=r.ltp>old.ltp,down=r.ltp<old.ltp,oiUp=r.oi>old.oi,oiDown=r.oi<old.oi;
        const pattern=up&&oiUp?'LONG':down&&oiUp?'SHORT':up&&oiDown?'COVER':down&&oiDown?'UNWIND':'';
        if(!pattern) continue;
        const bull=r.type==='CE'?(pattern==='LONG'||pattern==='COVER'):(pattern==='SHORT'||pattern==='UNWIND');
        if(bull) bullish++; else bearish++;
      }
      if(bullish===bearish) continue;
      const direction:1|-1=bullish>bearish?1:-1;
      const movePct=(outcome.spot-signalDay.spot)/signalDay.spot*100;
      if(!Number.isFinite(movePct)||movePct===0) continue;
      tests.push({date:signalDay.date,signal:direction===1?'BULLISH':'BEARISH',direction,movePct,correct:direction===1?movePct>0:movePct<0,bullish,bearish});
    }
    const wins=tests.filter(t=>t.correct).length;
    return {tests:tests.slice(-15).reverse(),total:tests.length,accuracy:tests.length?wins/tests.length*100:0,avgMove:tests.length?tests.reduce((s,t)=>s+t.direction*t.movePct,0)/tests.length:0};
  },[snapshots,selectedExpiry]);
  const supportResistance = useMemo(() => {
    const historyByDay = snapshots;
    const buildSide = (type: 'CE' | 'PE') => {
      const current = new Map<number, Row[]>();
      chain.filter(r => r.type === type && r.ltp > 0 && r.ltp <= 300 && Math.abs(r.strike - spot) <= 1200)
        .forEach(r => current.set(r.strike, [...(current.get(r.strike) || []), r]));
      const candidates = Array.from(current.entries()).map(([strike, items]) => {
        const oi = items.reduce((n, r) => n + r.oi, 0);
        const changeOi = items.reduce((n, r) => n + r.changeOi, 0);
        const volume = items.reduce((n, r) => n + r.volume, 0);
        const priorDays = historyByDay.filter(day => day.rows.some(r => r.expiry === selectedExpiry && r.type === type && r.strike === strike && r.ltp > 0 && r.ltp <= 300)).length;
        const oiDays = historyByDay.filter(day => day.rows.some(r => r.expiry === selectedExpiry && r.type === type && r.strike === strike && r.ltp > 0 && r.ltp <= 300 && r.oi > 0)).length;
        return { strike, oi, changeOi, volume, days: oiDays, observations: priorDays + 1 };
      });
      const maxOi = Math.max(1, ...candidates.map(r => r.oi));
      const maxPositiveChange = Math.max(1, ...candidates.map(r => Math.max(0, r.changeOi)));
      const maxVolume = Math.max(1, ...candidates.map(r => r.volume));
      return candidates.map(r => {
        const persistence = Math.min(1, r.days / 3);
        const oiScore = r.oi / maxOi * 35;
        const changeScore = Math.max(0, r.changeOi) / maxPositiveChange * 30;
        const volumeScore = r.volume / maxVolume * 15;
        const persistenceScore = persistence * 20;
        const score = Math.round(oiScore + changeScore + volumeScore + persistenceScore);
        return { ...r, score, persistenceDays: r.days };
      }).sort((a, b) => b.score - a.score).slice(0, 5);
    };
    return { resistance: buildSide('CE'), support: buildSide('PE') };
  }, [chain, snapshots, selectedExpiry, spot]);

  const breakoutWarning = useMemo(() => {
    const priorRows = latest?.rows.filter(r => r.expiry === selectedExpiry) || [];
    const priorMap = new Map(priorRows.map(r => [r.strike + '|' + r.type, r]));
    const assess = (level: {strike:number; score:number} | undefined, type:'CE'|'PE') => {
      if (!level || !spot) return null;
      const current = chain.find(r => r.strike === level.strike && r.type === type);
      const prior = priorMap.get(level.strike + '|' + type);
      const oiPct = prior && prior.oi > 0 ? (current ? current.oi - prior.oi : 0) / prior.oi * 100 : null;
      const volumeRatio = prior && prior.volume > 0 && current ? current.volume / prior.volume : null;
      const distancePct = Math.abs(spot - level.strike) / level.strike * 100;
      const crossed = type === 'CE' ? spot >= level.strike : spot <= level.strike;
      const oiUnwinding = oiPct !== null && oiPct <= -3;
      const volumeSurge = volumeRatio !== null && volumeRatio >= 1.2;
      const near = distancePct <= 0.4;
      const confirmed = crossed && oiUnwinding && volumeSurge;
      return { strike:level.strike, score:level.score, distancePct, oiPct, volumeRatio, near, crossed, confirmed, status: confirmed ? (type === 'CE' ? 'POSSIBLE BREAKOUT' : 'POSSIBLE BREAKDOWN') : near || crossed ? 'WATCH' : 'WAIT' };
    };
    const resistance = assess(supportResistance.resistance.find(r => r.strike >= spot), 'CE');
    const support = assess(supportResistance.support.filter(r => r.strike <= spot).sort((a,b) => b.strike-a.strike)[0], 'PE');
    return { resistance, support };
  }, [chain, latest, selectedExpiry, spot, supportResistance]);

  const strategyLegs = useMemo<StrategyLeg[]>(() => {
    const contract = (type:'CE'|'PE', strike:number): StrategyLeg | null => {
      const row = chain.find(r => r.type === type && r.strike === strike && r.ltp > 0 && r.ltp <= 300);
      return row ? { side:'BUY', type, strike, premium:row.ltp } : null;
    };
    const ceStrikes = Array.from(new Set(chain.filter(r=>r.type==='CE').map(r=>r.strike))).sort((a,b)=>a-b);
    const peStrikes = Array.from(new Set(chain.filter(r=>r.type==='PE').map(r=>r.strike))).sort((a,b)=>a-b);
    const shared = ceStrikes.filter(k=>peStrikes.includes(k));
    const nearest = (values:number[], target:number) => values.length ? values.reduce((best,v)=>Math.abs(v-target)<Math.abs(best-target)?v:best,values[0]) : undefined;
    const atm = nearest(shared,spot);
    const ceAt = nearest(ceStrikes.filter(k=>k>=spot),spot);
    const peAt = nearest(peStrikes.filter(k=>k<=spot),spot);
    const ceHigher = ceAt===undefined?undefined:ceStrikes.find(k=>k>ceAt);
    const peLower = peAt===undefined?undefined:peStrikes.filter(k=>k<peAt).sort((a,b)=>b-a)[0];
    const peWing = peLower===undefined?undefined:peStrikes.filter(k=>k<peLower).sort((a,b)=>b-a)[0];
    const ceWing = ceHigher===undefined?undefined:ceStrikes.find(k=>k>ceHigher);
    const buy = (type:'CE'|'PE', strike:number|undefined) => strike===undefined?null:contract(type,strike);
    const sell = (type:'CE'|'PE', strike:number|undefined) => { const leg=buy(type,strike); return leg?{...leg,side:'SELL' as const}:null; };
    let legs:(StrategyLeg|null)[]=[];
    if(strategyKind==='BULL_CALL') legs=[buy('CE',ceAt),sell('CE',ceHigher)];
    if(strategyKind==='BEAR_PUT') legs=[buy('PE',peAt),sell('PE',peLower)];
    if(strategyKind==='STRADDLE') legs=[buy('CE',atm),buy('PE',atm)];
    if(strategyKind==='STRANGLE') legs=[buy('PE',peAt===undefined?undefined:peLower),buy('CE',ceAt===undefined?undefined:ceHigher)];
    if(strategyKind==='IRON_CONDOR') legs=[sell('PE',peAt),buy('PE',peWing),sell('CE',ceAt),buy('CE',ceWing)];
    return legs.filter((leg):leg is StrategyLeg=>Boolean(leg));
  },[chain,spot,strategyKind]);
  const lotsForStrategy = Math.max(1,Math.floor(Number(strategyLots)||1));
  const strategyPayoff = useMemo(() => {
    if (!strategyLegs.length || strategyLegs.length < (strategyKind==='IRON_CONDOR'?4:2)) return null;
    const payoffAt = (underlying:number) => strategyLegs.reduce((sum,leg) => {
      const intrinsic=leg.type==='CE'?Math.max(0,underlying-leg.strike):Math.max(0,leg.strike-underlying);
      return sum+(leg.side==='BUY'?intrinsic-leg.premium:leg.premium-intrinsic);
    },0)*LOT_SIZE*lotsForStrategy;
    const strikes=Array.from(new Set(strategyLegs.map(l=>l.strike))).sort((a,b)=>a-b);
    const high=Math.max(spot*1.25,(strikes[strikes.length-1]||spot)+2000);
    const points=Array.from(new Set([0,...strikes,high])).sort((a,b)=>a-b).map(x=>({spot:x,pnl:payoffAt(x)}));
    const breakevens:number[]=[];
    for(let i=0;i<points.length-1;i++){
      const a=points[i],b=points[i+1];
      if(a.pnl===0) breakevens.push(a.spot);
      else if(a.pnl*b.pnl<0) breakevens.push(a.spot+(0-a.pnl)*(b.spot-a.spot)/(b.pnl-a.pnl));
    }
    if(points[points.length-1].pnl===0) breakevens.push(points[points.length-1].spot);
    const unlimited=strategyKind==='STRADDLE'||strategyKind==='STRANGLE';
    return { payoffAt, points, maxLoss:Math.min(...points.map(p=>p.pnl)), maxProfit:unlimited?null:Math.max(...points.map(p=>p.pnl)), breakevens:Array.from(new Set(breakevens.map(x=>Math.round(x*100)/100))), netPremium:strategyLegs.reduce((n,l)=>n+(l.side==='BUY'?l.premium:-l.premium),0)*LOT_SIZE*lotsForStrategy };
  },[strategyLegs,strategyKind,lotsForStrategy,spot]);
  const saveCurrentStrategy = async () => {
    if (!strategyPayoff || !selectedExpiry) return;
    setStrategySaveStatus('Cloud मध्ये save होत आहे…');
    const item:SavedStrategy={id:Date.now().toString(),date:new Date().toISOString(),expiry:selectedExpiry,kind:strategyKind,lots:lotsForStrategy,legs:strategyLegs,spot};
    try {
      const next=[item,...savedStrategies].slice(0,50);
      await saveScannerData(STRATEGIES_KEY,next);
      setSavedStrategies(next);
      setStrategySaveStatus('Cloud मध्ये save झाले.');
    } catch { setStrategySaveStatus('Cloud save अयशस्वी. Login/connection तपासा; local copy ठेवलेली नाही.'); }
  };

  const riskAnalysis = useMemo(() => {
    if (!strategyPayoff || !strategyLegs.length || !spot) return null;
    const risk = Math.max(0, Math.abs(Math.min(0, strategyPayoff.maxLoss)));
    const reward = strategyPayoff.maxProfit;
    const rr = reward === null ? null : risk > 0 ? reward / risk : null;
    const debit = Math.max(0, strategyPayoff.netPremium);
    const payoffAt = (underlying:number) => strategyLegs.reduce((sum,leg) => {
      const intrinsic=leg.type==='CE'?Math.max(0,underlying-leg.strike):Math.max(0,leg.strike-underlying);
      return sum+(leg.side==='BUY'?intrinsic-leg.premium:leg.premium-intrinsic);
    },0)*LOT_SIZE*lotsForStrategy;
    const scenarios=[-500,-200,-100,0,100,200,500].map(delta=>({delta,level:Math.max(0,spot+delta),pnl:payoffAt(Math.max(0,spot+delta))}));
    const levels=Array.from(new Set([0,spot*2,...strategyLegs.map(l=>l.strike)])).sort((a,b)=>a-b);
    const sampled=levels.map(payoffAt);
    return {risk,reward,rr,debit,scenarios,maxProfitSampled:Math.max(...sampled),maxLossSampled:Math.min(...sampled)};
  },[strategyPayoff,strategyLegs,spot,lotsForStrategy]);
  const savedStrategyComparison = useMemo(() => savedStrategies.slice(0,10).map(item => {
    const payoffAt=(underlying:number)=>item.legs.reduce((sum,leg)=>{
      const intrinsic=leg.type==='CE'?Math.max(0,underlying-leg.strike):Math.max(0,leg.strike-underlying);
      return sum+(leg.side==='BUY'?intrinsic-leg.premium:leg.premium-intrinsic);
    },0)*LOT_SIZE*item.lots;
    const points=Array.from(new Set([0,item.spot*2,...item.legs.map(l=>l.strike)])).map(payoffAt);
    return {...item,maxProfit:Math.max(...points),maxLoss:Math.min(...points),netPremium:item.legs.reduce((n,l)=>n+(l.side==='BUY'?l.premium:-l.premium),0)*LOT_SIZE*item.lots};
  }),[savedStrategies]);
  const journalStats = useMemo(() => {
    const closed=paperTrades.filter(t=>t.status==='CLOSED'&&Number.isFinite(t.exit)&&Number.isFinite(t.entry)&&t.qty>0);
    const open=paperTrades.filter(t=>t.status==='OPEN');
    const chargesPerTrade=Math.max(0,Number(estimatedCharges)||0);
    const results=closed.map(t=>({trade:t,gross:((t.exit||0)-t.entry)*t.qty,net:((t.exit||0)-t.entry)*t.qty-chargesPerTrade}));
    const wins=results.filter(x=>x.net>0),losses=results.filter(x=>x.net<0);
    const grossProfit=wins.reduce((n,x)=>n+x.net,0),grossLoss=Math.abs(losses.reduce((n,x)=>n+x.net,0));
    const sorted=[...results].sort((a,b)=>(a.trade.closedAt||a.trade.date).localeCompare(b.trade.closedAt||b.trade.date));
    let streak=0,maxStreak=0; sorted.forEach(x=>{if(x.net<0){streak++;maxStreak=Math.max(maxStreak,streak);}else if(x.net>0)streak=0;});
    const dailyMap=new Map<string,number>(); results.forEach(x=>{const day=x.trade.closedAt||x.trade.date;dailyMap.set(day,(dailyMap.get(day)||0)+x.net);});
    const daily=Array.from(dailyMap.entries()).map(([date,pnl])=>({date,pnl})).sort((a,b)=>b.date.localeCompare(a.date));
    const byType=(type:'CE'|'PE')=>results.filter(x=>x.trade.type===type).reduce((n,x)=>n+x.net,0);
    return {closed:closed.length,open:open.length,wins:wins.length,losses:losses.length,winRate:closed.length?wins.length/closed.length*100:0,net:results.reduce((n,x)=>n+x.net,0),gross:results.reduce((n,x)=>n+x.gross,0),avgWin:wins.length?grossProfit/wins.length:0,avgLoss:losses.length?grossLoss/losses.length:0,profitFactor:grossLoss>0?grossProfit/grossLoss:grossProfit>0?null:0,maxLossStreak:maxStreak,daily,cePnl:byType('CE'),pePnl:byType('PE'),openRisk:open.reduce((n,t)=>n+t.entry*t.qty,0),charges:closed.length*chargesPerTrade};
  },[paperTrades,estimatedCharges]);
  const ivRows = useMemo(() => chain.filter(r => Number.isFinite(r.iv) && (r.iv || 0) > 0).sort((a,b) => Math.abs(a.strike-spot)-Math.abs(b.strike-spot)), [chain, spot]);
  const atmIv = useMemo(() => ({ ce: ivRows.find(r => r.type === 'CE'), pe: ivRows.find(r => r.type === 'PE') }), [ivRows]);
  const ivSkew = atmIv.ce && atmIv.pe ? (atmIv.pe.iv || 0) - (atmIv.ce.iv || 0) : null;

  const chosenStrike = Number(scenarioStrike);
  const chosenPremium = Number(scenarioPremium);
  const chosenSpot = Number(scenarioSpot);
  const lots = Math.max(0, Math.floor(Number(scenarioLots) || 0));
  const intrinsic = scenarioType === 'CE' ? Math.max(0, chosenSpot-chosenStrike) : Math.max(0, chosenStrike-chosenSpot);
  const pnl = (intrinsic-chosenPremium)*LOT_SIZE*lots;
  const scenarioValid = chosenSpot > 0 && chosenStrike > 0 && chosenPremium >= 0 && lots > 0;

  useEffect(() => {
    if (!chain.length) return;
    const atm = chain.reduce((best, r) => Math.abs(r.strike-spot) < Math.abs(best.strike-spot) ? r : best, chain[0]);
    setScenarioStrike(String(atm.strike));
    setScenarioPremium(String(atm.ltp));
    setScenarioType(atm.type);
    setScenarioSpot(String(spot));
  }, [selectedExpiry, chain.length]);

  return <div className="mt-6 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-black text-white">BANKNIFTY · Advanced Analytics</h2><p className="mt-1 text-xs text-slate-400">CSV आणि जतन केलेल्या daily snapshots वर आधारित स्वतंत्र analytics.</p></div>
      <select className={input} value={selectedExpiry} onChange={e => setExpiry(e.target.value)} disabled={!expiries.length}>
        {expiries.map(e => <option key={e} value={e}>{e}</option>)}
      </select>
    </div>
    {!chain.length ? <div className={panel}><p className="text-sm text-amber-200">Advanced analytics साठी BANKNIFTY Option Chain CSV upload करा.</p></div> : <>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">Support–Resistance Strength Map</h3>
        <p className="mt-1 text-xs text-slate-400">CE OI = संभाव्य Resistance · PE OI = संभाव्य Support. Score हा OI, सकारात्मक Change OI, Volume आणि saved snapshots मधील सातत्य यांचा heuristic आहे.</p>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-bold text-rose-200">Resistance · CE</p>
            {supportResistance.resistance.length ? supportResistance.resistance.slice(0,3).map(r => <div key={r.strike} className="mb-2 rounded-lg bg-[#080f1b] p-3"><div className="flex items-center justify-between text-xs"><b className="text-white">{fmt(r.strike)} CE</b><b className="text-rose-200">{r.score}/100</b></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-700"><div className="h-full bg-rose-400" style={{width:r.score+'%'}} /></div><p className="mt-1 text-[10px] text-slate-400">OI {fmt(r.oi)} · Change OI {fmt(r.changeOi)} · {r.persistenceDays} prior days</p></div>) : <p className="text-xs text-slate-500">पुरेसा CE डेटा उपलब्ध नाही.</p>}
          </div>
          <div>
            <p className="mb-2 text-xs font-bold text-emerald-200">Support · PE</p>
            {supportResistance.support.length ? supportResistance.support.slice(0,3).map(r => <div key={r.strike} className="mb-2 rounded-lg bg-[#080f1b] p-3"><div className="flex items-center justify-between text-xs"><b className="text-white">{fmt(r.strike)} PE</b><b className="text-emerald-200">{r.score}/100</b></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-700"><div className="h-full bg-emerald-400" style={{width:r.score+'%'}} /></div><p className="mt-1 text-[10px] text-slate-400">OI {fmt(r.oi)} · Change OI {fmt(r.changeOi)} · {r.persistenceDays} prior days</p></div>) : <p className="text-xs text-slate-500">पुरेसा PE डेटा उपलब्ध नाही.</p>}
          </div>
        </div>
        <p className="mt-2 text-[10px] text-slate-500">Score हा तुलना करण्यासाठीचा heuristic आहे, statistical probability किंवा guaranteed support/resistance नाही. उपलब्ध strikes आणि ₹300 पर्यंतचे LTP contracts यांपुरतेच.</p>
      </section>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">Breakout / Breakdown Early Warning</h3>
        <p className="mt-1 text-xs text-slate-400">Nearest saved resistance/support जवळ Spot आणि latest saved snapshot मधील OI/Volume बदल तपासतो.</p>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {([{label:'Resistance · CE',item:breakoutWarning.resistance,kind:'CE'},{label:'Support · PE',item:breakoutWarning.support,kind:'PE'}] as const).map(({label,item,kind}) => <div key={label} className="rounded-xl bg-[#080f1b] p-3">
            <p className="text-xs font-bold text-slate-300">{label}</p>
            {!item ? <p className="mt-2 text-xs text-slate-500">संबंधित Strike उपलब्ध नाही.</p> : <>
              <div className="mt-2 flex items-center justify-between gap-2"><b className="text-lg text-white">{fmt(item.strike)}</b><b className={item.confirmed ? (kind==='CE'?'text-emerald-300':'text-rose-300') : item.status==='WATCH'?'text-amber-200':'text-slate-400'}>{item.status}</b></div>
              <p className="mt-1 text-xs text-slate-400">Spot पासून अंतर {item.distancePct.toFixed(2)}% · Strength {item.score}/100</p>
              <p className="mt-1 text-xs text-slate-400">OI बदल {item.oiPct===null?'—':item.oiPct.toFixed(1)+'%'} · Volume ratio {item.volumeRatio===null?'—':item.volumeRatio.toFixed(2)+'x'}</p>
            </>}
          </div>)}
        </div>
        <p className="mt-2 text-[10px] text-slate-500">POSSIBLE BREAKOUT साठी Resistance cross + CE OI किमान 3% घट + Volume 1.2x; Breakdown साठी Support cross + PE OI घट + Volume surge. Prior snapshot नसल्यास confirmation उपलब्ध नाही. हा heuristic alert आहे, entry signal नाही.</p>
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">1 · Max Pain Calculator</h3>
          <p className="mt-1 text-xs text-slate-400">सध्याच्या uploaded OI वरून प्रत्येक उपलब्ध strike वरील एकूण intrinsic payout मोजून किमान payout असलेला strike.</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Max Pain Strike</p><p className="mt-1 text-2xl font-black text-cyan-200">{maxPain ? fmt(maxPain.strike) : '—'}</p></div>
            <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Spot Difference</p><p className="mt-1 text-2xl font-black text-white">{maxPain ? fmt(maxPain.strike-spot) : '—'}</p></div>
          </div>
          <p className="mt-3 text-[10px] text-slate-500">हा OI-आधारित theoretical estimate आहे; expiry settlement किंवा spot prediction नाही. उपलब्ध CSV मधील strikes/OI पुरतेच गणित.</p>
        </section>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">2 · OI Shift Tracker</h3>
          <p className="mt-1 text-xs text-slate-400">प्रत्येक trading day चा EOD snapshot उपलब्ध असल्यास तो; अन्यथा त्या दिवसाचा पहिला saved snapshot वापरून strike-wise OI बदल.</p>
          {!previous ? <p className="mt-4 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-200">किमान दोन वेगवेगळ्या दिवसांचे snapshots आवश्यक. सध्या पुरेसा prior data नाही.</p> : <div className="mt-3 space-y-2">{oiShift.slice(0,8).map(r => <div key={r.strike+r.type} className="flex items-center justify-between gap-2 rounded-lg bg-[#080f1b] px-3 py-2 text-xs"><span className="font-bold text-white">{r.strike} {r.type}</span><span className={r.delta >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{r.delta >= 0 ? '+' : ''}{fmt(r.delta)} OI</span></div>)}</div>}
        </section>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">1 · OI Build-up Signals</h3>
          <p className="mt-1 text-xs text-slate-400">₹300 पर्यंतचे contracts; latest आणि previous saved snapshot मधील LTP + OI बदलावरून classification.</p>
          {!previous ? <p className="mt-3 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-200">दोन वेगवेगळ्या दिवसांचे snapshots नसल्याने buildup classification उपलब्ध नाही.</p> : !buildupSignals.length ? <p className="mt-3 text-xs text-slate-400">या snapshot pair मध्ये स्पष्ट price/OI buildup pattern नाही.</p> : <div className="mt-3 max-h-64 overflow-auto"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-[#0d1527] text-[10px] text-slate-500"><tr><th className="py-2">Contract</th><th>Pattern</th><th>LTP Δ</th><th>OI Δ</th></tr></thead><tbody>{buildupSignals.slice(0,12).map(r=><tr key={r.strike+r.type} className="border-t border-slate-800"><td className="py-2 font-bold text-white">{fmt(r.strike)} {r.type}</td><td className={r.signal.includes('LONG')||r.signal==='SHORT COVERING'?'text-emerald-300':'text-rose-300'}>{r.signal}</td><td>{r.pricePct>0?'+':''}{r.pricePct.toFixed(1)}%</td><td>{r.oiPct>0?'+':''}{r.oiPct.toFixed(1)}%</td></tr>)}</tbody></table></div>}
          <p className="mt-2 text-[10px] text-slate-500">हे फक्त दोन saved snapshots मधील pattern आहे; intraday/live tick signal नाही.</p>
        </section>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">3 · Liquidity Checker</h3>
          <p className="mt-1 text-xs text-slate-400">Volume/OI ratio आणि traded volume वरून activity proxy.</p>
          <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-[10px] uppercase text-slate-500"><tr><th className="py-2">Contract</th><th>Volume</th><th>Vol/OI</th><th>Activity</th></tr></thead><tbody>{liquidity.map(r => <tr key={r.strike+r.type} className="border-t border-slate-800"><td className="py-2 font-bold text-white">{r.strike} {r.type}</td><td>{fmt(r.volume)}</td><td>{(r.volumeOi*100).toFixed(1)}%</td><td className={r.volumeOi >= 1 ? 'text-emerald-300' : r.volumeOi >= .25 ? 'text-amber-200' : 'text-slate-400'}>{r.volumeOi >= 1 ? 'HIGH' : r.volumeOi >= .25 ? 'MEDIUM' : 'LOW'}</td></tr>)}</tbody></table></div>
          <p className="mt-2 text-[10px] text-slate-500">CSV parser मध्ये Bid/Ask spread उपलब्ध नाही; म्हणून हा activity proxy आहे, spread/liquidity guarantee नाही.</p>
        </section>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">6 · IV Analysis</h3>
          <p className="mt-1 text-xs text-slate-400">CSV मधील उपलब्ध implied volatility वरून ATM जवळचे CE/PE IV आणि skew.</p>
          {!ivRows.length ? <p className="mt-3 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-200">या CSV मध्ये valid IV values उपलब्ध नाहीत. IV analysis दाखवता येणार नाही.</p> : <>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Nearest CE IV</p><p className="mt-1 text-lg font-bold text-white">{atmIv.ce ? fmt(atmIv.ce.iv || 0)+'%' : '—'}</p></div>
              <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Nearest PE IV</p><p className="mt-1 text-lg font-bold text-white">{atmIv.pe ? fmt(atmIv.pe.iv || 0)+'%' : '—'}</p></div>
              <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">PE − CE Skew</p><p className="mt-1 text-lg font-bold text-cyan-200">{ivSkew === null ? '—' : (ivSkew > 0 ? '+' : '')+fmt(ivSkew)+' pp'}</p></div>
            </div>
            <div className="mt-3 max-h-64 overflow-auto"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-[#0d1527] text-[10px] text-slate-500"><tr><th className="py-2">Strike</th><th>CE IV</th><th>PE IV</th></tr></thead><tbody>{Array.from(new Set(ivRows.map(r=>r.strike))).sort((a,b)=>Math.abs(a-spot)-Math.abs(b-spot)).slice(0,15).map(k=>{const ce=ivRows.find(r=>r.strike===k&&r.type==='CE');const pe=ivRows.find(r=>r.strike===k&&r.type==='PE');return <tr key={k} className="border-t border-slate-800"><td className="py-2 font-bold text-white">{fmt(k)}</td><td>{ce ? fmt(ce.iv||0)+'%' : '—'}</td><td>{pe ? fmt(pe.iv||0)+'%' : '—'}</td></tr>})}</tbody></table></div>
          </>}
          <p className="mt-2 text-[10px] text-slate-500">Skew हा nearest available CE आणि PE IV मधील फरक आहे; IV Rank/Percentile नाही. CSV मधील IV values वर अवलंबून.</p>
        </section>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">4 · PCR Trend & OI History</h3>
          <p className="mt-1 text-xs text-slate-400">प्रत्येक trading day चा PCR; EOD snapshot उपलब्ध असल्यास तो वापरला जातो.</p>
          {!pcrTrend.length ? <p className="mt-3 text-xs text-amber-200">PCR history उपलब्ध नाही.</p> : <div className="mt-3 space-y-2">{pcrTrend.map(p => <div key={p.date} className="grid grid-cols-[1fr_auto_auto] gap-3 rounded-lg bg-[#080f1b] px-3 py-2 text-xs"><span className="text-slate-300">{p.date} {p.kind === 'EOD' ? <b className="ml-1 text-cyan-200">EOD</b> : null}</span><span className="text-white">PCR <b>{p.pcr.toFixed(2)}</b></span><span className="text-slate-400">CE {fmt(p.ce)} · PE {fmt(p.pe)}</span></div>)}</div>}
          <p className="mt-2 text-[10px] text-slate-500">आताचा PCR: {pcr ? pcr.toFixed(2) : '—'} · इतिहास वाढवण्यासाठी वेगवेगळ्या दिवशी CSV snapshot save करा.</p>
        </section>
      </div>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">4 · Smart Alerts</h3>
          <p className="mt-1 text-xs text-slate-400">CSV मधील PCR, OI/price changes आणि Volume/OI वर आधारित rule alerts.</p>
          {!smartAlerts.length ? <p className="mt-3 text-xs text-slate-400">सध्याच्या data वर alert trigger झालेला नाही.</p> : <div className="mt-3 space-y-2">{smartAlerts.map((a,i)=><div key={i} className="rounded-lg bg-[#080f1b] p-3"><div className="flex items-center gap-2"><span className={a.level==='HIGH'?'text-rose-300':'text-cyan-200'}>{a.level}</span><b className="text-xs text-white">{a.title}</b></div><p className="mt-1 text-xs text-slate-400">{a.detail}</p></div>)}</div>}
          <p className="mt-2 text-[10px] text-slate-500">Alerts या page वरच दिसतात; browser push notification किंवा broker action नाही.</p>
        </section>
        <section className={panel}>
          <h3 className="text-sm font-bold text-white">8 · Market Sentiment Score</h3>
          <p className="mt-1 text-xs text-slate-400">PCR + Change OI + previous snapshot price/OI pattern यांचे transparent rule-based score.</p>
          <div className="mt-3 flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs text-slate-400">Sentiment</p><p className={'text-2xl font-black '+(sentiment.score>=30?'text-emerald-300':sentiment.score<=-30?'text-rose-300':'text-amber-200')}>{sentiment.label}</p></div><div className="text-right"><p className="text-xs text-slate-400">Score</p><p className="text-3xl font-black text-white">{sentiment.score>0?'+':''}{sentiment.score}/100</p></div></div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-700"><div className="h-full rounded-full bg-cyan-400" style={{width:((sentiment.score+100)/2)+'%'}} /></div>
          <div className="mt-3 space-y-1">{sentiment.reasons.length ? sentiment.reasons.map((reason,i)=><p key={i} className="text-xs text-slate-300">• {reason}</p>) : <p className="text-xs text-slate-400">Directional factors स्पष्ट नाहीत.</p>}</div>
          <p className="mt-2 text-[10px] text-slate-500">हा custom heuristic score आहे; probability, guaranteed accuracy किंवा trade recommendation नाही.</p>
        </section>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">BANKNIFTY · Option Strategy Builder (Paper)</h3>
        <p className="mt-1 text-xs text-slate-400">FYERS/CSV chain मधील उपलब्ध ₹300 पर्यंतच्या LTP वरून expiry payoff. कोणतेही broker orders नाहीत.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <select className={input} value={strategyKind} onChange={e=>setStrategyKind(e.target.value as StrategyKind)}>
            <option value="BULL_CALL">Bull Call Spread</option><option value="BEAR_PUT">Bear Put Spread</option><option value="STRADDLE">Long Straddle</option><option value="STRANGLE">Long Strangle</option><option value="IRON_CONDOR">Iron Condor</option>
          </select>
          <label className="flex items-center gap-2 text-xs text-slate-300">Lots <input className={input+' w-20'} type="number" min="1" max="20" value={strategyLots} onChange={e=>setStrategyLots(e.target.value)} /></label>
          <button type="button" className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-40" disabled={!strategyPayoff} onClick={()=>void saveCurrentStrategy()}>Save to Cloud</button>
        </div>
        {!strategyPayoff ? <p className="mt-3 text-xs text-amber-200">या strategy साठी आवश्यक CE/PE strikes आणि valid LTP उपलब्ध नाहीत. दुसरी strategy किंवा expiry निवडा.</p> : <>
          <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-[10px] text-slate-500"><tr><th className="py-2">Action</th><th>Contract</th><th>Premium</th></tr></thead><tbody>{strategyLegs.map((leg,i)=><tr key={i} className="border-t border-slate-800"><td className={leg.side==='BUY'?'py-2 text-emerald-300':'py-2 text-rose-300'}>{leg.side}</td><td className="text-white">{fmt(leg.strike)} {leg.type}</td><td>₹{fmt(leg.premium)}</td></tr>)}</tbody></table></div>
          <div className="mt-3 grid gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Net Premium</p><b className="text-white">₹{fmt(strategyPayoff.netPremium)}</b></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Max Loss (sampled)</p><b className="text-rose-200">₹{fmt(Math.abs(Math.min(0,strategyPayoff.maxLoss)))}</b></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Max Profit</p><b className="text-emerald-200">{strategyPayoff.maxProfit===null?'Unlimited':'₹'+fmt(strategyPayoff.maxProfit)}</b></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Breakeven(s)</p><b className="text-cyan-200">{strategyPayoff.breakevens.length?strategyPayoff.breakevens.map(fmt).join(' / '):'—'}</b></div>
          </div>
          <div className="mt-3"><p className="mb-2 text-xs font-bold text-slate-300">Expiry Payoff at key Spot levels</p><div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{strategyPayoff.points.map(p=><div key={p.spot} className="rounded-lg bg-[#080f1b] p-2 text-xs"><span className="text-slate-400">Spot {fmt(p.spot)}</span><b className={'block '+(p.pnl>=0?'text-emerald-200':'text-rose-200')}>{p.pnl>=0?'+':''}₹{fmt(p.pnl)}</b></div>)}</div></div>
        </>}
        <p className="mt-2 text-[10px] text-slate-500">Max Profit/Max Loss expiry payoff curve वर आधारित; Long Straddle/Strangle मध्ये upside theoretically unlimited. Charges, STT, slippage, margin आणि early exit/time value समाविष्ट नाही. Strategy फक्त cloud मध्ये save होते; localStorage नाही.</p>
        {strategySaveStatus ? <p className="mt-2 text-xs text-cyan-200">{strategySaveStatus}</p> : null}
        {savedStrategies.length ? <div className="mt-3"><p className="mb-2 text-xs font-bold text-slate-300">Saved Cloud Strategies · {savedStrategies.length}</p><div className="space-y-1">{savedStrategies.slice(0,5).map(item=><div key={item.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-[#080f1b] px-3 py-2 text-xs"><span className="text-white">{item.kind.replace('_',' ')} · {item.expiry} · {item.lots} lot(s)</span><span className="text-slate-400">{new Date(item.date).toLocaleString('en-IN')}</span></div>)}</div></div>:null}
      </section>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">BANKNIFTY · Paper Trade Journal & Performance</h3>
        <p className="mt-1 text-xs text-slate-400">Scanner मधील Cloud Paper Journal वरून realized performance.</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-slate-400">Estimated charges / closed trade (₹)<input className={input+' w-44'} type="number" min="0" step="1" value={estimatedCharges} onChange={e=>setEstimatedCharges(e.target.value)} /></label>
          <span className="text-[10px] text-slate-500">तुमचा अंदाज; actual brokerage/STT auto-fetch होत नाही. फक्त dashboard गणनेसाठी.</span>
        </div>
        <div className="mt-3 grid gap-2 grid-cols-2 sm:grid-cols-4">
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Closed / Open</p><b className="text-white">{journalStats.closed} / {journalStats.open}</b></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Net Realized P&amp;L</p><b className={journalStats.net>=0?'text-emerald-200':'text-rose-200'}>₹{fmt(journalStats.net)}</b></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Win Rate</p><b className="text-white">{journalStats.closed?journalStats.winRate.toFixed(1)+'%':'—'}</b></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Profit Factor</p><b className="text-white">{journalStats.profitFactor===null?'∞':journalStats.closed?fmt(journalStats.profitFactor):'—'}</b></div>
        </div>
        <div className="mt-2 grid gap-2 grid-cols-2 sm:grid-cols-4">
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Average Win</p><b className="text-emerald-200">₹{fmt(journalStats.avgWin)}</b></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Average Loss</p><b className="text-rose-200">₹{fmt(journalStats.avgLoss)}</b></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Max Consecutive Losses</p><b className="text-white">{journalStats.maxLossStreak}</b></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Open Premium Exposure</p><b className="text-amber-200">₹{fmt(journalStats.openRisk)}</b></div>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2"><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-xs text-slate-400">CE realized P&amp;L</p><b className={journalStats.cePnl>=0?'text-emerald-200':'text-rose-200'}>₹{fmt(journalStats.cePnl)}</b></div><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-xs text-slate-400">PE realized P&amp;L</p><b className={journalStats.pePnl>=0?'text-emerald-200':'text-rose-200'}>₹{fmt(journalStats.pePnl)}</b></div></div>
        <div className="mt-4"><p className="mb-2 text-xs font-bold text-slate-300">Daily Realized P&amp;L</p>
          {!journalStats.daily.length ? <p className="text-xs text-amber-200">Cloud Paper Journal मध्ये अजून closed trades नाहीत.</p> : <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-[10px] text-slate-500"><tr><th className="py-2">Closed Date</th><th>Net P&amp;L</th></tr></thead><tbody>{journalStats.daily.map(day=><tr key={day.date} className="border-t border-slate-800"><td className="py-2">{day.date}</td><td className={day.pnl>=0?'text-emerald-200':'text-rose-200'}>₹{fmt(day.pnl)}</td></tr>)}</tbody></table></div>}
        </div>
        <p className="mt-3 text-[10px] text-slate-500">Journal मध्ये स्वतंत्र strategy label नाही; म्हणून CE/PE breakdown आहे, strategy-wise नाही. Net P&amp;L = gross realized P&amp;L − estimated charges/trade. Open trades चे floating P&amp;L नाही. डेटा Cloud मधून; localStorage नाही.</p>
      </section>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">BANKNIFTY · Strategy Risk Analyzer</h3>
        <p className="mt-1 text-xs text-slate-400">निवडलेल्या Paper Strategy साठी risk/reward, premium capital estimate आणि Spot what-if.</p>
        {!riskAnalysis ? <p className="mt-3 text-xs text-amber-200">आधी Strategy Builder मध्ये valid legs निवडा.</p> : <>
          <div className="mt-3 grid gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Risk / Reward</p><b className="text-white">{riskAnalysis.rr===null?'Unlimited / —':'1 : '+fmt(riskAnalysis.rr)}</b></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Max Loss · sampled</p><b className="text-rose-200">₹{fmt(Math.abs(riskAnalysis.maxLossSampled))}</b></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Max Profit · sampled</p><b className="text-emerald-200">₹{fmt(riskAnalysis.maxProfitSampled)}</b></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Premium Debit</p><b className="text-cyan-200">₹{fmt(riskAnalysis.debit)}</b></div>
          </div>
          <p className="mt-2 text-[10px] text-slate-500">Premium Debit म्हणजे net premium outlay (credit असल्यास ₹0). Exchange/broker margin येथे calculate केलेले नाही.</p>
          <div className="mt-4"><p className="mb-2 text-xs font-bold text-slate-300">Spot What-if · Expiry P&amp;L</p><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-[10px] text-slate-500"><tr><th className="py-2">Spot Change</th><th>Scenario Spot</th><th>Expiry P&amp;L</th><th>Risk State</th></tr></thead><tbody>{riskAnalysis.scenarios.map(row=><tr key={row.delta} className="border-t border-slate-800"><td className="py-2">{row.delta>0?'+':''}{row.delta}</td><td>{fmt(row.level)}</td><td className={row.pnl>=0?'text-emerald-200':'text-rose-200'}>{row.pnl>0?'+':''}₹{fmt(row.pnl)}</td><td className={row.pnl<0?'text-rose-200':'text-slate-300'}>{row.pnl<0?'LOSS ZONE':row.pnl>0?'PROFIT ZONE':'BREAKEVEN'}</td></tr>)}</tbody></table></div></div>
          <p className="mt-3 text-[10px] text-slate-500">Expiry intrinsic model; charges, STT, slippage, IV/time value, early exit, assignment आणि margin changes समाविष्ट नाहीत. Short legs मध्ये margin/assignment risk असू शकतो.</p>
        </>}
        {savedStrategyComparison.length ? <div className="mt-4"><p className="mb-2 text-xs font-bold text-slate-300">Saved Strategy Comparison · Cloud</p><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-[10px] text-slate-500"><tr><th className="py-2">Strategy</th><th>Lots</th><th>Net Premium</th><th>Sampled Max P&amp;L</th></tr></thead><tbody>{savedStrategyComparison.map(item=><tr key={item.id} className="border-t border-slate-800"><td className="py-2 text-white">{item.kind.replace('_',' ')}</td><td>{item.lots}</td><td>₹{fmt(item.netPremium)}</td><td className="text-cyan-200">+₹{fmt(item.maxProfit)} / {item.maxLoss<0?'-':''}₹{fmt(Math.abs(item.maxLoss))}</td></tr>)}</tbody></table></div></div>:null}
      </section>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">9 · Historical Signal Backtest</h3>
        <p className="mt-1 text-xs text-slate-400">प्रत्येक दिवसासाठी EOD snapshot उपलब्ध असल्यास त्यावर तयार झालेला directional bias पुढील trading day च्या BANKNIFTY Spot move विरुद्ध तपासला जातो. ₹300 पर्यंतचे contracts वापरले आहेत.</p>
        {historicalBacktest.total < 1 ? <p className="mt-3 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-200">किमान 3 वेगवेगळ्या तारखांचे saved snapshots आवश्यक (signal साठी 2 आणि पुढील दिवसाचा outcome तपासण्यासाठी 1). सध्या {snapshots.length} snapshots उपलब्ध.</p> : <>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Signals Tested</p><p className="mt-1 text-2xl font-black text-white">{historicalBacktest.total}</p></div>
            <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Historical Hit Rate</p><p className="mt-1 text-2xl font-black text-cyan-200">{historicalBacktest.accuracy.toFixed(1)}%</p></div>
            <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Avg. Directional Spot Move</p><p className={'mt-1 text-2xl font-black '+(historicalBacktest.avgMove>=0?'text-emerald-300':'text-rose-300')}>{historicalBacktest.avgMove>0?'+':''}{historicalBacktest.avgMove.toFixed(2)}%</p></div>
          </div>
          <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-[10px] text-slate-500"><tr><th className="py-2">Signal Date</th><th>Bias</th><th>Next Spot Move</th><th>Result</th><th>Bull/Bear votes</th></tr></thead><tbody>{historicalBacktest.tests.map(t=><tr key={t.date} className="border-t border-slate-800"><td className="py-2 text-slate-300">{t.date}</td><td className={t.direction===1?'text-emerald-300':'text-rose-300'}>{t.signal}</td><td>{t.movePct>0?'+':''}{t.movePct.toFixed(2)}%</td><td className={t.correct?'text-emerald-300':'text-rose-300'}>{t.correct?'HIT':'MISS'}</td><td className="text-slate-400">{t.bullish} / {t.bearish}</td></tr>)}</tbody></table></div>
        </>}
        <p className="mt-2 text-[10px] text-slate-500">हा historical heuristic आहे; future prediction किंवा guaranteed accuracy नाही. एकाच दिवसाचे पुन्हा upload केलेले CSV वेगळा trading day मानले जात नाही. निकाल उपलब्ध snapshots आणि Spot quality वर अवलंबून आहे.</p>
      </section>
      <section className={panel}>
        <h3 className="text-sm font-bold text-white">5 · Spot Scenario Analyzer · Expiry Payoff</h3>
        <p className="mt-1 text-xs text-slate-400">निवडलेल्या long CE/PE चा expiry intrinsic payoff. हा what-if calculator आहे, forecast नाही.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="flex flex-col gap-1 text-xs text-slate-400">Scenario Spot<input className={input} type="number" value={scenarioSpot} onChange={e=>setScenarioSpot(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">Strike<input className={input} type="number" value={scenarioStrike} onChange={e=>setScenarioStrike(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">Option Type<select className={input} value={scenarioType} onChange={e=>setScenarioType(e.target.value as 'CE'|'PE')}><option value="CE">CE</option><option value="PE">PE</option></select></label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">Entry Premium<input className={input} type="number" value={scenarioPremium} onChange={e=>setScenarioPremium(e.target.value)} /></label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">Lots<input className={input} type="number" min="1" value={scenarioLots} onChange={e=>setScenarioLots(e.target.value)} /></label>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Expiry Intrinsic</p><p className="mt-1 text-xl font-black text-white">₹{fmt(intrinsic)}</p></div>
          <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Estimated P&amp;L</p><p className={'mt-1 text-xl font-black '+(scenarioValid && pnl >= 0 ? 'text-emerald-300' : 'text-rose-300')}>{scenarioValid ? (pnl>=0?'+':'')+'₹'+fmt(pnl) : '—'}</p></div>
          <div className="rounded-xl bg-[#080f1b] p-3"><p className="text-xs text-slate-400">Max Premium Risk</p><p className="mt-1 text-xl font-black text-amber-200">{scenarioValid ? '₹'+fmt(chosenPremium*LOT_SIZE*lots) : '—'}</p></div>
        </div>
        <p className="mt-2 text-[10px] text-slate-500">Lot size {LOT_SIZE}; charges, taxes, slippage आणि expiry पूर्वीचा time value बदल समाविष्ट नाही. Long option मध्ये premium पूर्ण गमावण्याचा धोका.</p>
      </section>
    </>}
  </div>;
};
