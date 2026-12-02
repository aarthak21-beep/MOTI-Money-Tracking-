import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Wallet, TrendingUp, BriefcaseBusiness, IndianRupee, FileDown, Upload } from 'lucide-react';
import { CLOUD_WORKER_URL, getCloudSessionToken } from '../services/pinAuth';

type Holding = { id: string; symbol: string; buyPrice: number; quantity: number; currentPrice: number };
type OptionTrade = { id: string; index: 'NIFTY' | 'BANKNIFTY' | 'SENSEX'; side: 'CE' | 'PE'; strike: number; expiry: string; premium: number; currentPremium: number; lots: number; lotSize: number; status?: 'OPEN' | 'CLOSED'; exitPremium?: number; closedAt?: string; strategy?: string; entryNote?: string; exitNote?: string };
const OPTIONS_KEY = 'moti_tradex_options_v1';
const STORAGE_KEY = 'moti_tradex_holdings_v1';
const STARTING_CAPITAL = 100000;
// NSE index-option market lots currently applicable (NIFTY/BANKNIFTY).
const INDEX_LOT_SIZES: Record<'NIFTY' | 'BANKNIFTY', number> = { NIFTY: 65, BANKNIFTY: 30 };
const money = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
const TRADEX_CHAIN_KEY = 'moti_tradex_nse_option_chain_v1';
const csvNormalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const csvNumber = (value?: string) => { if (!value || ['-', '—'].includes(value.trim())) return 0; const n = Number(value.replace(/[,₹%\\s]/g, '').replace(/[()]/g, '')); return Number.isFinite(n) ? n : 0; };
const csvDate = (value: string) => { const v=value.trim(); if (/^\\d{4}-\\d{2}-\\d{2}$/.test(v)) return v; const m=v.match(/^(\\d{1,2})[-/](\\d{1,2})[-/](\\d{4})$/); if(m) return m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0'); const n=v.match(/^(\\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\\d{4})$/); if(n){const months:Record<string,string>={jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'};const mm=months[n[2].toLowerCase()];if(mm)return n[3]+'-'+mm+'-'+n[1].padStart(2,'0');} return ''; };
const csvSplit = (line: string) => { const out:string[]=[]; let value='',quoted=false; for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(quoted&&line[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}else if(c===','&&!quoted){out.push(value.trim());value='';}else value+=c;}out.push(value.trim());return out; };
const parseNseTradexCsv = (rawText:string, filename:string):OptionChainData => {
 const lines=rawText.replace(/^\\uFEFF/,'').replace(/\\0/g,'').split(/\\r\\n|\\n|\\r/).filter(line=>line.trim()); if(lines.length<3) throw new Error('NSE Option Chain CSV मध्ये rows उपलब्ध नाहीत.');
 const headers=csvSplit(lines[1]).map(csvNormalize); const indexes=(key:string)=>headers.map((h,i)=>h===key?i:-1).filter(i=>i>=0);
 const strikeIndex=headers.indexOf('strike'); const expiryIndex=headers.findIndex(h=>h==='expirydate'||h==='expiry'); const oi=indexes('oi'); const coi=['chnginoi','changeinoi','chginoi'].flatMap(k=>indexes(k)).sort((a,b)=>a-b); const volume=indexes('volume'); const iv=indexes('iv'); const ltp=indexes('ltp'); const bid=indexes('bidprice'); const ask=indexes('askprice');
 if(strikeIndex<0||ltp.length<2||oi.length<2||coi.length<2||volume.length<2||iv.length<2) throw new Error('हा NSE Option Chain CSV format ओळखता आला नाही. NSE Option Chain मधील Download (.csv) वापरा.');
 const fm=filename.match(/(\\d{1,2})[-_ ]([A-Za-z]{3})[-_ ](\\d{4})/); const months:Record<string,string>={jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'}; const fallbackExpiry=fm&&months[fm[2].toLowerCase()]?fm[3]+'-'+months[fm[2].toLowerCase()]+'-'+fm[1].padStart(2,'0'):'';
 const chain:NonNullable<OptionChainData['optionsChain']>=[];
 for(const line of lines.slice(2)){const c=csvSplit(line),strike_price=csvNumber(c[strikeIndex]);const exp=expiryIndex>=0?csvDate(c[expiryIndex]||'')||fallbackExpiry:fallbackExpiry;if(!(strike_price>0)||!exp)continue;const ce=csvNumber(c[ltp[0]]),pe=csvNumber(c[ltp[ltp.length-1]]);
 if(ce>0)chain.push({strike_price,option_type:'CE',expiry:exp,ltp:ce,ltpch:csvNumber(c[ltp[0]-1]),oi:csvNumber(c[oi[0]]),oich:csvNumber(c[coi[0]]),volume:csvNumber(c[volume[0]]),bid:bid.length?csvNumber(c[bid[0]]):undefined,ask:ask.length?csvNumber(c[ask[0]]):undefined,greeks:{iv:csvNumber(c[iv[0]])}});
 if(pe>0)chain.push({strike_price,option_type:'PE',expiry:exp,ltp:pe,ltpch:csvNumber(c[ltp[ltp.length-1]-1]),oi:csvNumber(c[oi[oi.length-1]]),oich:csvNumber(c[coi[coi.length-1]]),volume:csvNumber(c[volume[volume.length-1]]),bid:bid.length?csvNumber(c[bid[bid.length-1]]):undefined,ask:ask.length?csvNumber(c[ask[ask.length-1]]):undefined,greeks:{iv:csvNumber(c[iv[iv.length-1]])}}); }
 if(!chain.length)throw new Error('CSV मध्ये CE/PE rows सापडले नाहीत. Filename मध्ये expiry DD-MMM-YYYY द्या किंवा CSV मध्ये Expiry column असू द्या.');
 const expiries=Array.from(new Set(chain.map(r=>String(r.expiry)))).sort(); return {optionsChain:chain,expiryData:expiries.map(expiry=>({date:expiry,expiry})),callOi:chain.filter(r=>r.option_type==='CE').reduce((n,r)=>n+(r.oi||0),0),putOi:chain.filter(r=>r.option_type==='PE').reduce((n,r)=>n+(r.oi||0),0)};
};
const expiryDateISO = (value: string) => {
  const normalized = String(value || '').trim().replace(/\//g, '-');
  const parts = normalized.split('-');
  if (parts.length !== 3) return '';
  if (parts[0].length === 4) return parts[0] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0');
  if (parts[2].length === 4) return parts[2] + '-' + parts[1].padStart(2, '0') + '-' + parts[0].padStart(2, '0');
  return '';
};

export const MotiTradexView: React.FC = () => {
  const [holdings, setHoldings] = useState<Holding[]>(() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as Holding[]; } catch { return []; }
  });
  const [options, setOptions] = useState<OptionTrade[]>(() => { try { return JSON.parse(localStorage.getItem(OPTIONS_KEY) || '[]') as OptionTrade[]; } catch { return []; } });
  const optionsRef = useRef<OptionTrade[]>(options);
  useEffect(() => { optionsRef.current = options; }, [options]);
  const [index, setIndex] = useState<OptionTrade['index']>('NIFTY');
  const [side, setSide] = useState<OptionTrade['side']>('CE');
  const [strike, setStrike] = useState('');
  const [expiry, setExpiry] = useState('');
  const [premium, setPremium] = useState('');
  const [currentPremium, setCurrentPremium] = useState('');
  const [lots, setLots] = useState('1');
  const [lotSize, setLotSize] = useState('');
  const [strategy, setStrategy] = useState('Breakout');
  const [entryNote, setEntryNote] = useState('');
  const [scenarioSpot, setScenarioSpot] = useState('');
  const [symbol, setSymbol] = useState('');
  const [buyPrice, setBuyPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [currentPrice, setCurrentPrice] = useState('');
  type OptionChainData = { callOi?: number; putOi?: number; expiryData?: Array<{ date: string; expiry: string }>; indiavixData?: { ltp?: number; ltpchp?: number }; optionsChain?: Array<{ strike_price: number; option_type: string; expiry?: string; ltp?: number; ltpch?: number; ltpchp?: number; oi?: number; oich?: number; oichp?: number; volume?: number; bid?: number; ask?: number; greeks?: { iv?: number; delta?: number; gamma?: number; theta?: number; vega?: number } }> };
  const [optionExpiry, setOptionExpiry] = useState('');
  const [optionChain, setOptionChain] = useState<OptionChainData | null>(() => { try { return JSON.parse(localStorage.getItem(TRADEX_CHAIN_KEY) || 'null') as OptionChainData | null; } catch { return null; } });
  const [optionChainUpdatedAt, setOptionChainUpdatedAt] = useState<string | null>(() => localStorage.getItem(TRADEX_CHAIN_KEY + '_updated_at'));
  const [optionChainError, setOptionChainError] = useState('');
  const optionChainFileRef = useRef<HTMLInputElement>(null);
  const importNseOptionChain = async (file: File) => { try { const parsed=parseNseTradexCsv(await file.text(),file.name); const updatedAt=new Date().toISOString(); setOptionChain(parsed);setOptionChainUpdatedAt(updatedAt);setOptionChainError('');setOptionExpiry(parsed.expiryData?.[0]?.expiry||'');localStorage.setItem(TRADEX_CHAIN_KEY,JSON.stringify(parsed));localStorage.setItem(TRADEX_CHAIN_KEY+'_updated_at',updatedAt); } catch(error) {setOptionChainError(error instanceof Error?error.message:'NSE CSV import अयशस्वी.');} finally {if(optionChainFileRef.current)optionChainFileRef.current.value='';} };
  const [paperPrefillNote, setPaperPrefillNote] = useState('');
  const [tradeFilter, setTradeFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [tradeSearch, setTradeSearch] = useState('');
  const [tradeIndexFilter, setTradeIndexFilter] = useState<'ALL' | 'NIFTY' | 'SENSEX'>('ALL');
  const [dailyLossLimit, setDailyLossLimit] = useState(() => localStorage.getItem('moti_tradex_daily_loss_limit') || '5000');
  const [maxOpenTrades, setMaxOpenTrades] = useState(() => localStorage.getItem('moti_tradex_max_open_trades') || '5');
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [portfolioCloudReady, setPortfolioCloudReady] = useState(false);
  const [portfolioCloudStatus, setPortfolioCloudStatus] = useState('Cloud backup तपासत आहे…');


  const fetchCachedOptionChain = async () => {
    try {
      const jwt = await getCloudSessionToken();
      const res = await fetch(`${CLOUD_WORKER_URL}/api/fyers/option-chain/cache?index=NIFTY`, {
        headers: { authorization: `Bearer ${jwt}`, 'x-finova-feature': 'moti-tradex' }, cache: 'no-store'
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Saved option chain load failed.');
      let cachedData = body.data || null;
      let cachedAt = body.updatedAt || null;
      // One-time migration: recover the legacy browser snapshot into shared D1
      // only when D1 has no saved chain yet. No market-data API request is made.
      if (!cachedData) {
        try {
          const legacyRaw = localStorage.getItem('moti_tradex_option_chain');
          if (legacyRaw) {
            const legacyData = JSON.parse(legacyRaw) as OptionChainData;
            if (legacyData && typeof legacyData === 'object' && Array.isArray(legacyData.optionsChain) && legacyData.optionsChain.length) {
              cachedAt = localStorage.getItem('moti_tradex_option_chain_updated_at') || new Date().toISOString();
              const migration = await fetch(`${CLOUD_WORKER_URL}/api/fyers/option-chain/cache?index=NIFTY`, {
                method: 'PUT',
                headers: { authorization: `Bearer ${jwt}`, 'x-finova-feature': 'moti-tradex', 'content-type': 'application/json' },
                body: JSON.stringify({ index: 'NIFTY', data: legacyData, updatedAt: cachedAt })
              });
              const migrationBody = await migration.json();
              if (!migration.ok) throw new Error(migrationBody.error || 'Legacy option chain migration failed.');
              cachedData = legacyData;
            }
          }
        } catch (migrationError) {
          console.warn('Legacy Option Chain migration skipped:', migrationError);
        }
      }
      if (cachedData) {
        setOptionChain(cachedData);
        setOptionChainUpdatedAt(cachedAt);
        const firstExpiry = cachedData.expiryData?.[0]?.expiry;
        if (firstExpiry) setOptionExpiry(String(firstExpiry));
      } else {
        setOptionChain(null);
        setOptionChainUpdatedAt(cachedAt);
      }
    } catch (error) {
      setOptionChainError(error instanceof Error ? error.message : 'Saved option chain load failed.');
    } finally {
      setOptionChainCacheChecked(true);
    }
  };


  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(holdings)); }, [holdings]);
  useEffect(() => { localStorage.setItem(OPTIONS_KEY, JSON.stringify(options)); }, [options]);
  useEffect(() => { localStorage.setItem('moti_tradex_daily_loss_limit', dailyLossLimit); }, [dailyLossLimit]);
  useEffect(() => { localStorage.setItem('moti_tradex_max_open_trades', maxOpenTrades); }, [maxOpenTrades]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const jwt = await getCloudSessionToken();
        const res = await fetch(`${CLOUD_WORKER_URL}/api/tradex/portfolio`, { headers: { authorization: `Bearer ${jwt}` }, cache: 'no-store' });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || 'Cloud backup load failed.');
        if (body.portfolio && Array.isArray(body.portfolio.holdings) && Array.isArray(body.portfolio.options)) {
          if (active) {
            setHoldings(body.portfolio.holdings);
            setOptions(body.portfolio.options);
            if (body.portfolio.settings?.dailyLossLimit != null) setDailyLossLimit(String(body.portfolio.settings.dailyLossLimit));
            if (body.portfolio.settings?.maxOpenTrades != null) setMaxOpenTrades(String(body.portfolio.settings.maxOpenTrades));
          }
        }
        if (active) setPortfolioCloudStatus(body.updatedAt ? `Cloud backup synced · ${new Date(body.updatedAt).toLocaleString('en-IN')}` : 'Cloud backup तयार आहे · पहिला sync बाकी');
      } catch (error) {
        if (active) setPortfolioCloudStatus(`Cloud sync उपलब्ध नाही · Local backup वापरात (${error instanceof Error ? error.message : 'connection error'})`);
      } finally { if (active) setPortfolioCloudReady(true); }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!portfolioCloudReady) return;
    const timer = window.setTimeout(() => {
      (async () => {
        try {
          const jwt = await getCloudSessionToken();
          const res = await fetch(`${CLOUD_WORKER_URL}/api/tradex/portfolio`, {
            method: 'PUT', headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
            body: JSON.stringify({ portfolio: { holdings, options, settings: { dailyLossLimit, maxOpenTrades } } })
          });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error || 'Cloud sync failed.');
          setPortfolioCloudStatus(`Cloud backup synced · ${new Date(body.updatedAt).toLocaleString('en-IN')}`);
        } catch (error) {
          setPortfolioCloudStatus(`Cloud sync अयशस्वी · Local backup सुरक्षित (${error instanceof Error ? error.message : 'connection error'})`);
        }
      })();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [portfolioCloudReady, holdings, options, dailyLossLimit, maxOpenTrades]);

  const filteredOptions = options.filter(o => (tradeFilter === 'ALL' || (tradeFilter === 'CLOSED' ? o.status === 'CLOSED' : o.status !== 'CLOSED')) && (o.index !== 'BANKNIFTY' && (tradeIndexFilter === 'ALL' || o.index === tradeIndexFilter)) && (!tradeSearch.trim() || `${o.index} ${o.side} ${o.strike} ${o.expiry}`.toLowerCase().includes(tradeSearch.trim().toLowerCase())));
  const closedPaperTrades = options.filter(o => o.status === 'CLOSED');
  const closedTradePnls = closedPaperTrades.map(o => ((o.exitPremium ?? o.currentPremium) - o.premium) * o.lots * o.lotSize);
  const winningPaperTrades = closedTradePnls.filter(pnl => pnl > 0).length;
  const losingPaperTrades = closedTradePnls.filter(pnl => pnl < 0).length;
  const realizedPaperPnl = closedTradePnls.reduce((sum, pnl) => sum + pnl, 0);
  const dailyPnlHistory = Object.entries(closedPaperTrades.reduce<Record<string, number>>((days, trade) => {
    if (!trade.closedAt) return days;
    const day = new Date(trade.closedAt).toLocaleDateString('en-CA');
    days[day] = (days[day] || 0) + ((trade.exitPremium ?? trade.currentPremium) - trade.premium) * trade.lots * trade.lotSize;
    return days;
  }, {})).sort(([a], [b]) => b.localeCompare(a)).slice(0, 7);
  const paperWinRate = closedPaperTrades.length ? (winningPaperTrades / closedPaperTrades.length) * 100 : 0;
  const breakevenPaperTrades = closedTradePnls.filter(pnl => pnl === 0).length;
  const averageWin = winningPaperTrades ? closedTradePnls.filter(pnl => pnl > 0).reduce((sum, pnl) => sum + pnl, 0) / winningPaperTrades : 0;
  const averageLoss = losingPaperTrades ? closedTradePnls.filter(pnl => pnl < 0).reduce((sum, pnl) => sum + pnl, 0) / losingPaperTrades : 0;
  const grossProfit = closedTradePnls.filter(pnl => pnl > 0).reduce((sum, pnl) => sum + pnl, 0);
  const grossLoss = Math.abs(closedTradePnls.filter(pnl => pnl < 0).reduce((sum, pnl) => sum + pnl, 0));
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;
  const equityCurve = [...closedPaperTrades].sort((a,b) => String(a.closedAt || '').localeCompare(String(b.closedAt || ''))).map(o => ((o.exitPremium ?? o.currentPremium) - o.premium) * o.lots * o.lotSize);
  let runningEquity = 0, equityPeak = 0, maxDrawdown = 0;
  equityCurve.forEach(pnl => { runningEquity += pnl; equityPeak = Math.max(equityPeak, runningEquity); maxDrawdown = Math.max(maxDrawdown, equityPeak - runningEquity); });
  const todayKey = new Date().toLocaleDateString('en-CA');
  const todayRealizedPnl = closedPaperTrades.filter(o => o.closedAt && new Date(o.closedAt).toLocaleDateString('en-CA') === todayKey).reduce((sum,o) => sum + ((o.exitPremium ?? o.currentPremium) - o.premium) * o.lots * o.lotSize, 0);
  const dailyLimit = Number(dailyLossLimit);
  const dailyLossLimitReached = Number.isFinite(dailyLimit) && dailyLimit > 0 && todayRealizedPnl <= -dailyLimit;
  const openTradeCount = options.filter(o => o.status !== 'CLOSED').length;
  const openTradeLimit = Number(maxOpenTrades);
  const openTradeLimitReached = Number.isFinite(openTradeLimit) && openTradeLimit > 0 && openTradeCount >= openTradeLimit;

  const totals = useMemo(() => {
    const investment = holdings.reduce((sum, h) => sum + h.buyPrice * h.quantity, 0);
    const stockMarketValue = holdings.reduce((sum, h) => sum + h.currentPrice * h.quantity, 0);
    const openOptions = options.filter(o => o.status !== 'CLOSED');
    const closedOptions = options.filter(o => o.status === 'CLOSED');
    const optionInvestment = openOptions.reduce((sum, o) => sum + o.premium * o.lots * o.lotSize, 0);
    const optionValue = openOptions.reduce((sum, o) => sum + o.currentPremium * o.lots * o.lotSize, 0);
    const realizedPnl = closedOptions.reduce((sum, o) => sum + ((o.exitPremium ?? o.currentPremium) - o.premium) * o.lots * o.lotSize, 0);
    // Closing a paper option releases its entry capital plus/minus realized P&L back to cash.
    const available = STARTING_CAPITAL - investment - optionInvestment + realizedPnl;
    const totalInvestment = investment + optionInvestment;
    const totalPnl = stockMarketValue - investment + optionValue - optionInvestment + realizedPnl;
    const portfolio = available + stockMarketValue + optionValue;
    return { investment: totalInvestment, marketValue: stockMarketValue + optionValue, available, pnl: totalPnl, portfolio };
  }, [holdings, options]);

  const draftOptionCost = Number(premium) * Number(lots) * Number(lotSize);
  const scenarioSpotValue = Number(scenarioSpot);
  const scenarioInputsValid = Number.isFinite(scenarioSpotValue) && scenarioSpotValue > 0 && Number(strike) > 0 && Number(premium) > 0 && Number(lots) > 0 && Number(lotSize) > 0;
  const scenarioIntrinsic = scenarioInputsValid ? (side === 'CE' ? Math.max(scenarioSpotValue - Number(strike), 0) : Math.max(Number(strike) - scenarioSpotValue, 0)) : 0;
  const scenarioPnl = scenarioInputsValid ? (scenarioIntrinsic - Number(premium)) * Number(lots) * Number(lotSize) : 0;
  const scenarioBreakeven = side === 'CE' ? Number(strike) + Number(premium) : Number(strike) - Number(premium);
  const draftOptionValid = Boolean(expiry) && Number(strike) > 0 && Number(premium) > 0 && Number(currentPremium) >= 0 && Number(lots) > 0 && Number(lotSize) > 0 && [strike, premium, currentPremium, lots, lotSize].every(value => value.trim() !== '' && Number.isFinite(Number(value)));
  const draftOptionAffordable = draftOptionValid && draftOptionCost <= totals.available;
  const paperBuyAllowed = draftOptionAffordable && !dailyLossLimitReached && !openTradeLimitReached;

  const addHolding = (e: React.FormEvent) => {
    e.preventDefault();
    const b = Number(buyPrice), q = Number(quantity), c = Number(currentPrice);
    if (!symbol.trim() || !Number.isFinite(b) || !Number.isFinite(q) || !Number.isFinite(c) || b <= 0 || q <= 0 || c < 0) return;
    if (b * q > totals.available) { alert('Available balance पुरेसा नाही.'); return; }
    setHoldings(old => [...old, { id: crypto.randomUUID(), symbol: symbol.trim().toUpperCase(), buyPrice: b, quantity: q, currentPrice: c }]);
    setSymbol(''); setBuyPrice(''); setQuantity(''); setCurrentPrice('');
  };

  const updatePrice = (id: string, value: string) => {
    const price = Number(value);
    if (!Number.isFinite(price) || price < 0) return;
    setHoldings(old => old.map(h => h.id === id ? { ...h, currentPrice: price } : h));
  };

  const closeOption = (id: string) => {
    setOptions(old => old.map(o => o.id === id && o.status !== 'CLOSED'
      ? { ...o, status: 'CLOSED', exitPremium: o.currentPremium, closedAt: new Date().toISOString() }
      : o));
  };
  const updateTradeJournal = (id: string, field: 'strategy' | 'entryNote' | 'exitNote', value: string) => {
    setOptions(old => old.map(o => o.id === id ? { ...o, [field]: value } : o));
  };
  const addOption = (e: React.FormEvent) => {
    e.preventDefault();
    const s = Number(strike), p = Number(premium), cp = Number(currentPremium), l = Number(lots), ls = Number(lotSize);
    if (!expiry || !Number.isFinite(s) || !Number.isFinite(p) || !Number.isFinite(cp) || !Number.isFinite(l) || !Number.isFinite(ls) || s <= 0 || p <= 0 || cp < 0 || l <= 0 || ls <= 0) return;
    if (p * l * ls > totals.available) { alert('Available balance पुरेसा नाही.'); return; }
    if (dailyLossLimitReached) { alert('आजची Daily Loss Limit पूर्ण झाली आहे. नवीन Paper Trade घेता येणार नाही.'); return; }
    if (openTradeLimitReached) { alert('Maximum Open Trades limit पूर्ण झाली आहे. आधी एखादा trade close करा.'); return; }
    setOptions(old => [...old, { id: crypto.randomUUID(), index, side, strike: s, expiry, premium: p, currentPremium: cp, lots: l, lotSize: ls, status: 'OPEN', strategy, entryNote: entryNote.trim() }]);
    setStrike(''); setExpiry(''); setPremium(''); setCurrentPremium(''); setLots('1'); setLotSize(''); setEntryNote('');
  };
  const exportBackup = () => {
    const payload = { version: 1, exportedAt: new Date().toISOString(), holdings, options, settings: { dailyLossLimit, maxOpenTrades } };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = `moti-tradex-backup-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  };
  const importBackup = async (file: File) => {
    try {
      const payload = JSON.parse(await file.text());
      if (payload?.version !== 1 || !Array.isArray(payload.holdings) || !Array.isArray(payload.options)) throw new Error('Backup file format योग्य नाही.');
      const validHoldings = payload.holdings.every((h: any) => h && typeof h.id === 'string' && typeof h.symbol === 'string' && [h.buyPrice,h.quantity,h.currentPrice].every((v: any) => Number.isFinite(Number(v))));
      const validOptions = payload.options.every((o: any) => o && typeof o.id === 'string' && ['NIFTY','BANKNIFTY','SENSEX'].includes(o.index) && ['CE','PE'].includes(o.side) && [o.strike,o.premium,o.currentPremium,o.lots,o.lotSize].every((v: any) => Number.isFinite(Number(v))) && (o.status == null || ['OPEN','CLOSED'].includes(o.status)));
      if (!validHoldings || !validOptions) throw new Error('Backup मधील काही नोंदी वैध नाहीत.');
      if (!window.confirm(`${payload.holdings.length} holdings आणि ${payload.options.length} trades सध्याच्या डेटाच्या जागी restore करायचे?`)) return;
      setHoldings(payload.holdings); setOptions(payload.options);
      if (payload.settings?.dailyLossLimit != null) setDailyLossLimit(String(payload.settings.dailyLossLimit));
      if (payload.settings?.maxOpenTrades != null) setMaxOpenTrades(String(payload.settings.maxOpenTrades));
      alert('Backup restore झाले.');
    } catch (error) { alert(error instanceof Error ? error.message : 'Backup restore करता आले नाही.'); }
    finally { if (backupInputRef.current) backupInputRef.current.value = ''; }
  };

  const exportPaperTrades = () => {
    const headers = ['Index', 'Option Type', 'Strike', 'Expiry', 'Strategy', 'Entry Note', 'Exit Note', 'Buy Premium', 'Current Premium', 'Exit Premium', 'Lots', 'Lot Size', 'Investment', 'P&L', 'P&L %', 'Status', 'Closed At'];
    const rows = options.map(o => {
      const qty = o.lots * o.lotSize;
      const exit = o.status === 'CLOSED' ? (o.exitPremium ?? o.currentPremium) : '';
      const pnl = ((o.status === 'CLOSED' ? Number(exit) : o.currentPremium) - o.premium) * qty;
      return [o.index, o.side, o.strike, o.expiry, o.strategy || '', o.entryNote || '', o.exitNote || '', o.premium, o.currentPremium, exit, o.lots, o.lotSize, o.premium * qty, pnl, (pnl / (o.premium * qty)) * 100, o.status === 'CLOSED' ? 'CLOSED' : 'OPEN', o.closedAt ? new Date(o.closedAt).toLocaleString('en-IN') : ''];
    });
    const csvCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const csv = '\uFEFF' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `moti-paper-trades-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const cards = [
    { label: 'Portfolio Value', value: totals.portfolio, icon: BriefcaseBusiness, color: 'text-cyan-300' },
    { label: 'Available Balance', value: totals.available, icon: Wallet, color: 'text-emerald-300' },
    { label: 'Total Investment', value: totals.investment, icon: IndianRupee, color: 'text-amber-300' },
    { label: 'Total P&L', value: totals.pnl, icon: TrendingUp, color: totals.pnl >= 0 ? 'text-emerald-300' : 'text-rose-300' },
  ];

  return <div className="space-y-5">
    <section className="rounded-2xl border border-cyan-300/20 bg-gradient-to-br from-[#10243b] via-[#0d1928] to-[#0d1527] p-5 sm:p-7">
      <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-300">MOTI · TRADEX</div>
      <h1 className="mt-2 text-2xl font-black text-white sm:text-3xl">MOTI TRADEX Portfolio</h1>
      <p className="mt-2 text-sm text-slate-300">Starting capital ₹1,00,000 · NSE Option Chain CSV import करा आणि तुमचा portfolio track करा.</p>
    </section>
    <section className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 px-4 py-3"><p className="text-xs text-emerald-200">{portfolioCloudStatus}</p></section>
    <section className="rounded-xl border border-amber-300/20 bg-amber-300/5 px-4 py-3">
      <p className="text-xs font-semibold text-amber-200">NSE CSV IMPORT MODE · Live market feed नाही. Option Chain साठी NSE वरून CSV download करून upload करा.</p>
    </section>
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div><h2 className="text-sm font-bold text-white">NSE Option Chain · CSV Import</h2>
        <p className="mt-1 text-xs text-slate-400">NSE website वरून NIFTY Option Chain → Download (.csv) करून इथे upload करा. Data या browser मध्ये save राहील; live refresh नाही.</p></div>
      <div className="mt-4 flex flex-wrap items-end gap-4"><div className="flex flex-wrap items-center gap-2">
        <input ref={optionChainFileRef} type="file" accept=".csv,text/csv" onChange={e => { const file=e.target.files?.[0]; if(file) void importNseOptionChain(file); }} className="max-w-[220px] text-xs text-slate-300 file:mr-2 file:rounded-lg file:border-0 file:bg-cyan-300 file:px-3 file:py-2 file:text-xs file:font-bold file:text-slate-950" aria-label="Upload NSE Option Chain CSV" />
        <a href="https://www.nseindia.in/option-chain" target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg border border-cyan-300/30 px-3 py-2 text-xs font-semibold text-cyan-200"><Upload className="h-3 w-3"/>NSE Option Chain</a>
      </div><div>
        <label htmlFor="moti-option-expiry" className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Expiry Date</label>
        <select id="moti-option-expiry" aria-label="Option expiry" value={optionExpiry} onChange={e => setOptionExpiry(e.target.value)} disabled={!optionChain?.expiryData?.length} className="min-w-44 rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-2.5 text-xs text-white disabled:opacity-50">
          {(optionChain?.expiryData || []).map(item => <option key={item.expiry} value={item.expiry}>{item.date}</option>)}
        </select>
      </div></div>
      {optionChain && <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-300">
        <span>Call OI: <b className="text-emerald-300">{money((optionChain.callOi || 0))}</b></span>
        <span>Put OI: <b className="text-rose-300">{money((optionChain.putOi || 0))}</b></span>
        <span>India VIX: <b className="text-slate-400">NSE option CSV मध्ये उपलब्ध नाही</b></span>
      </div>}
      {optionChainError && <p role="alert" className="mt-3 text-xs text-rose-300">{optionChainError}</p>}
      {optionChainUpdatedAt && <p className="mt-3 text-[11px] text-slate-500">CSV uploaded: {new Date(optionChainUpdatedAt).toLocaleString('en-IN')} · NSE source · historical/reference only</p>}
      {!optionChain && !optionChainError && !optionChainCacheChecked ? <p className="mt-4 text-xs text-slate-500">NSE Option Chain CSV upload करा.</p> : null}
      {!optionChain && !optionChainError && optionChainCacheChecked ? <p className="mt-4 text-xs text-amber-300">अजून NSE Option Chain CSV upload केलेली नाही.</p> : null}
      {optionChain?.optionsChain && <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[1050px] text-right text-[11px]">
        <thead className="text-slate-400"><tr>
          <th className="p-2 text-left">CE LTP</th><th className="p-2">CE Chg (₹)</th><th className="p-2">CE OI</th><th className="p-2">CE OI Chg</th><th className="p-2">CE Vol</th><th className="p-2">CE IV</th><th className="bg-slate-800 p-2 text-center text-white">STRIKE</th><th className="p-2">PE IV</th><th className="p-2">PE Vol</th><th className="p-2">PE OI Chg</th><th className="p-2">PE OI</th><th className="p-2">PE Chg (₹)</th><th className="p-2 text-right">PE LTP</th>
        </tr></thead><tbody>{Array.from(new Set(optionChain.optionsChain.filter(x => x.strike_price >= 0).map(x => x.strike_price))).sort((a,b) => a-b).map(price => {
          const ce = optionChain.optionsChain?.find(x => x.strike_price === price && x.option_type === 'CE');
          const pe = optionChain.optionsChain?.find(x => x.strike_price === price && x.option_type === 'PE');
          return <tr key={price} className="border-t border-slate-700/70 text-slate-200">
            <td className="p-2 text-left">{ce?.ltp == null ? '—' : <span className="px-2 py-1 font-bold text-emerald-300">{money(ce.ltp)}</span>}</td><td className="p-2">{ce?.ltpch == null ? '—' : '₹'+money(ce.ltpch)}</td><td className="p-2">{ce?.oi == null ? '—' : money(ce.oi)}</td><td className="p-2">{ce?.oich == null ? '—' : money(ce.oich)}</td><td className="p-2">{ce?.volume == null ? '—' : money(ce.volume)}</td><td className="p-2">{ce?.greeks?.iv == null ? '—' : ce.greeks.iv.toFixed(2)}</td><td className="bg-slate-800/70 p-2 text-center font-black text-white">{money(price)}</td><td className="p-2">{pe?.greeks?.iv == null ? '—' : pe.greeks.iv.toFixed(2)}</td><td className="p-2">{pe?.volume == null ? '—' : money(pe.volume)}</td><td className="p-2">{pe?.oich == null ? '—' : money(pe.oich)}</td><td className="p-2">{pe?.oi == null ? '—' : money(pe.oi)}</td><td className="p-2">{pe?.ltpch == null ? '—' : '₹'+money(pe.ltpch)}</td><td className="p-2 text-right">{pe?.ltp == null ? '—' : <span className="px-2 py-1 font-bold text-rose-300">{money(pe.ltp)}</span>}</td>
          </tr>;
        })}</tbody></table></div>}
      {optionChain && <p className="mt-2 text-[10px] text-slate-500">NSE CSV मधील OI आणि Volume थेट contracts मध्ये दाखवले आहेत. Bid/Ask उपलब्ध असल्यासच दिसतील. Snapshot upload वेळेचा आहे; live नाही.</p>}
    </section>

    <section className="rounded-2xl border border-white/10 bg-[#0d1527] p-4 sm:p-5">
      <h2 className="text-sm font-bold text-white">Add Investment</h2>
      <form onSubmit={addHolding} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <input value={symbol} onChange={e=>setSymbol(e.target.value)} placeholder="Stock / Symbol" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="0.01" step="0.01" value={buyPrice} onChange={e=>setBuyPrice(e.target.value)} placeholder="Buy Price ₹" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="1" step="1" value={quantity} onChange={e=>setQuantity(e.target.value)} placeholder="Quantity" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="0" step="0.01" value={currentPrice} onChange={e=>setCurrentPrice(e.target.value)} placeholder="Current Price ₹" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <button type="submit" className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-300 px-4 py-3 text-sm font-bold text-slate-950"><Plus className="h-4 w-4"/>Add Holding</button>
      </form>
      <p className="mt-2 text-[11px] text-slate-500">हे manual portfolio tracker आहे; broker शी जोडलेले नाही.</p>
    </section>
    <section className="rounded-2xl border border-white/10 bg-[#0d1527] p-4 sm:p-5">
      <h2 className="text-sm font-bold text-white">My Portfolio</h2>
      {holdings.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">अजून investment add केलेली नाही. वरून पहिली holding add करा.</p> :
      <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[680px] text-left text-xs">
        <thead className="text-slate-400"><tr>{['Stock','Buy Price','Qty','Current Price','Investment','P&L',''].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead>
        <tbody>{holdings.map(h=>{const pnl=(h.currentPrice-h.buyPrice)*h.quantity;return <tr key={h.id} className="border-t border-slate-700 text-slate-200">
          <td className="p-2 font-bold text-white">{h.symbol}</td><td className="p-2">₹{money(h.buyPrice)}</td><td className="p-2">{h.quantity}</td>
          <td className="p-2"><input aria-label={h.symbol+' current price'} type="number" min="0" step="0.01" value={h.currentPrice} onChange={e=>updatePrice(h.id,e.target.value)} className="w-28 rounded bg-[#080f1b] px-2 py-1 text-white"/></td>
          <td className="p-2">₹{money(h.buyPrice*h.quantity)}</td><td className={`p-2 font-bold ${pnl>=0?'text-emerald-300':'text-rose-300'}`}>{pnl<0?'-':''}₹{money(Math.abs(pnl))}</td>
          <td className="p-2"><button type="button" onClick={()=>{if(window.confirm(h.symbol+' ही holding काढायची?'))setHoldings(old=>old.filter(x=>x.id!==h.id));}} aria-label={'Remove '+h.symbol} className="rounded p-1 text-rose-300 hover:bg-rose-400/10"><Trash2 className="h-4 w-4"/></button></td>
        </tr>;})}</tbody>
      </table></div>}
    </section>
  </div>;
};
