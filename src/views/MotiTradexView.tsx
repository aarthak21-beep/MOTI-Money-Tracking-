import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Wallet, TrendingUp, BriefcaseBusiness, IndianRupee, FileDown } from 'lucide-react';
import { CLOUD_WORKER_URL, getCloudSessionToken } from '../services/pinAuth';
import { loadNiftyOptionsHistory } from '../services/cloudScannerStorage';

type Holding = { id: string; symbol: string; buyPrice: number; quantity: number; currentPrice: number };
type OptionTrade = { id: string; index: 'NIFTY' | 'BANKNIFTY' | 'SENSEX'; side: 'CE' | 'PE'; strike: number; expiry: string; premium: number; currentPremium: number; lots: number; lotSize: number; status?: 'OPEN' | 'CLOSED'; exitPremium?: number; closedAt?: string; strategy?: string; entryNote?: string; exitNote?: string };
const OPTIONS_KEY = 'moti_tradex_options_v1';
const STORAGE_KEY = 'moti_tradex_holdings_v1';
const STARTING_CAPITAL = 100000;
// NSE index-option market lots currently applicable (NIFTY/BANKNIFTY).
const INDEX_LOT_SIZES: Record<'NIFTY' | 'BANKNIFTY', number> = { NIFTY: 65, BANKNIFTY: 30 };
const money = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
type OptionChainData = { callOi?: number; putOi?: number; expiryData?: Array<{ date: string; expiry: string }>; indiavixData?: { ltp?: number; ltpchp?: number }; optionsChain?: Array<{ strike_price: number; option_type: string; expiry?: string; spot?: number; ltp?: number; ltpch?: number; ltpchp?: number; oi?: number; oich?: number; oichp?: number; volume?: number; bid?: number; ask?: number; greeks?: { iv?: number; delta?: number; gamma?: number; theta?: number; vega?: number } }> };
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
    try { const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); return Array.isArray(saved) ? saved as Holding[] : []; } catch { return []; }
  });
  const [options, setOptions] = useState<OptionTrade[]>(() => { try { const saved: unknown = JSON.parse(localStorage.getItem(OPTIONS_KEY) || '[]'); return Array.isArray(saved) ? saved as OptionTrade[] : []; } catch { return []; } });
  const optionsRef = useRef<OptionTrade[]>(options);
  useEffect(() => { optionsRef.current = options; }, [options]);
  const [index, setIndex] = useState<OptionTrade['index']>('NIFTY');
  const [side, setSide] = useState<OptionTrade['side']>('CE');
  const [strike, setStrike] = useState('');
  const [expiry, setExpiry] = useState('');
  const [premium, setPremium] = useState('');
  const [currentPremium, setCurrentPremium] = useState('');
  const [lots, setLots] = useState('1');
  const [lotSize, setLotSize] = useState(String(INDEX_LOT_SIZES.NIFTY));
  const [strategy, setStrategy] = useState('Breakout');
  const [entryNote, setEntryNote] = useState('');
  const [scenarioSpot, setScenarioSpot] = useState('');
  const [symbol, setSymbol] = useState('');
  const [buyPrice, setBuyPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [currentPrice, setCurrentPrice] = useState('');
  
  const [optionExpiry, setOptionExpiry] = useState('');
  const [optionChain, setOptionChain] = useState<OptionChainData | null>(null);
  const selectedExpiryRows = (optionChain?.optionsChain || []).filter(row => row.expiry === optionExpiry);
  const selectedExpirySpot = selectedExpiryRows.find(row => Number(row.spot) > 0)?.spot || 0;
  const sharedVisibleRows = selectedExpirySpot > 0 ? selectedExpiryRows.filter(row => Math.abs(row.strike_price - selectedExpirySpot) <= 1500) : selectedExpiryRows;
  const sharedCallOi = sharedVisibleRows.filter(row => row.option_type === 'CE').reduce((sum, row) => sum + (row.oi || 0), 0);
  const sharedPutOi = sharedVisibleRows.filter(row => row.option_type === 'PE').reduce((sum, row) => sum + (row.oi || 0), 0);
  const [optionChainUpdatedAt, setOptionChainUpdatedAt] = useState<string | null>(null);
  const [optionChainError, setOptionChainError] = useState('');
  const [chainRefreshKey, setChainRefreshKey] = useState(0);
  useEffect(() => {
    let active = true;
    const handleSharedUpload = () => setChainRefreshKey(value => value + 1);
    window.addEventListener('moti-nifty-options-updated', handleSharedUpload);
    (async () => {
      try {
        const history = await loadNiftyOptionsHistory<{ date: string; expiry?: string; source?: string; updatedAt?: string | null; spot: number; rows: Array<{ expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number; bid?: number; ask?: number }> }>();
        const latestByExpiry = new Map<string, (typeof history)[number]>();
        for (const snapshot of history) {
          if (snapshot.source !== 'CSV IMPORT') continue;
          const exp = String(snapshot.expiry || snapshot.rows?.[0]?.expiry || '');
          if (!exp) continue;
          const previous = latestByExpiry.get(exp);
          if (!previous || snapshot.date > previous.date) latestByExpiry.set(exp, snapshot);
        }
        const snapshots = Array.from(latestByExpiry.values());
        const chain = snapshots.flatMap(snapshot => (snapshot.rows || []).map(row => ({
          strike_price: Number(row.strike), option_type: row.type, expiry: row.expiry || snapshot.expiry,
          ltp: Number(row.ltp), oi: Number(row.oi), oich: Number(row.changeOi ?? 0),
          volume: Number(row.volume ?? 0), bid: row.bid, ask: row.ask, greeks: { iv: row.iv }
        })));
        const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
         const validSnapshots = snapshots.filter(snapshot => { const iso = expiryDateISO(String(snapshot.expiry || snapshot.rows?.[0]?.expiry || '')); return Boolean(iso) && iso > todayKey; });
         const validChain = validSnapshots.flatMap(snapshot => (snapshot.rows || []).map(row => ({
           strike_price: Number(row.strike), option_type: row.type, expiry: row.expiry || snapshot.expiry,
           spot: Number(snapshot.spot || 0), ltp: Number(row.ltp), oi: Number(row.oi), oich: Number(row.changeOi ?? 0),
           volume: Number(row.volume ?? 0), bid: row.bid, ask: row.ask, greeks: { iv: row.iv }
         })));
         const expiries = Array.from(new Set(validChain.map(row => String(row.expiry || '')))).filter(Boolean).sort();
        const timestamps = validSnapshots.map(s => s.updatedAt || (s.date ? s.date + 'T15:40:00+05:30' : '')).filter(Boolean).sort();
        if (active) {
          setOptionChain(validChain.length ? {
            optionsChain: validChain, expiryData: expiries.map(expiry => ({ date: expiry, expiry })),
            callOi: validChain.filter(row => row.option_type === 'CE').reduce((sum, row) => sum + (row.oi || 0), 0),
            putOi: validChain.filter(row => row.option_type === 'PE').reduce((sum, row) => sum + (row.oi || 0), 0)
          } : null);
          setOptionChainUpdatedAt(timestamps[timestamps.length - 1] || null);
          setOptionExpiry(current => expiries.includes(current) ? current : expiries[0] || '');
          setOptionChainError('');
        }
      } catch (error) {
        if (active) setOptionChainError(error instanceof Error ? error.message : 'Shared NSE CSV data load अयशस्वी.');
      }
    })();
    return () => { active = false; window.removeEventListener('moti-nifty-options-updated', handleSharedUpload); };
  }, [chainRefreshKey]);
  const [paperPrefillNote, setPaperPrefillNote] = useState('');
  const [tradeFilter, setTradeFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [tradeSearch, setTradeSearch] = useState('');
  const [tradeIndexFilter, setTradeIndexFilter] = useState<'ALL' | 'NIFTY' | 'BANKNIFTY' | 'SENSEX'>('ALL');
  const [dailyLossLimit, setDailyLossLimit] = useState(() => localStorage.getItem('moti_tradex_daily_loss_limit') || '5000');
  const [maxOpenTrades, setMaxOpenTrades] = useState(() => localStorage.getItem('moti_tradex_max_open_trades') || '5');
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [portfolioCloudReady, setPortfolioCloudReady] = useState(false);
  const [portfolioCloudStatus, setPortfolioCloudStatus] = useState('Cloud backup तपासत आहे…');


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

  const filteredOptions = options.filter(o => (tradeFilter === 'ALL' || (tradeFilter === 'CLOSED' ? o.status === 'CLOSED' : o.status !== 'CLOSED')) && (tradeIndexFilter === 'ALL' || o.index === tradeIndexFilter) && (!tradeSearch.trim() || `${o.index} ${o.side} ${o.strike} ${o.expiry}`.toLowerCase().includes(tradeSearch.trim().toLowerCase())));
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
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div><h2 className="text-sm font-bold text-white">NSE Option Chain · Shared Scanner Data</h2>
        <p className="mt-1 text-xs text-slate-400">NIFTY Options Scanner मधील CSV upload मधून हा data घेतला जातो. नवीन CSV तिथे upload केल्यावर इथे Refresh shared CSV करा.</p></div>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="moti-option-expiry" className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Expiry Date</label>
          <select id="moti-option-expiry" aria-label="Option expiry" value={optionExpiry} onChange={e => setOptionExpiry(e.target.value)} disabled={!optionChain?.expiryData?.length} className="min-w-44 rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-2.5 text-xs text-white disabled:opacity-50">
            {(optionChain?.expiryData || []).map(item => <option key={item.expiry} value={item.expiry}>{item.date}</option>)}
          </select>
        </div>
        <button type="button" onClick={() => window.location.reload()} className="rounded-lg border border-cyan-300/30 px-3 py-2.5 text-xs font-semibold text-cyan-200">Refresh shared CSV</button>
      </div>
      {optionChain && <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-300">
        <span>Call OI: <b className="text-emerald-300">{money(optionChain.callOi || 0)}</b></span>
        <span>Put OI: <b className="text-rose-300">{money(optionChain.putOi || 0)}</b></span>
        <span>India VIX: <b className="text-slate-400">NSE option CSV मध्ये उपलब्ध नाही</b></span>
      </div>}
      {optionChainError && <p role="alert" className="mt-3 text-xs text-rose-300">{optionChainError}</p>}
      {optionChainUpdatedAt && <p className="mt-3 text-[11px] text-slate-500">Scanner CSV updated: {new Date(optionChainUpdatedAt).toLocaleString('en-IN')} · historical/reference only</p>}
      {!optionChain && !optionChainError ? <p className="mt-4 text-xs text-slate-500">NIFTY Options Scanner मध्ये NSE Option Chain CSV upload केल्यावर इथे data दिसेल.</p> : null}
      {optionChain?.optionsChain && <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[1050px] text-right text-[11px]">
        <thead className="text-slate-400"><tr>
          <th className="p-2 text-left">CE LTP</th><th className="p-2">CE OI</th><th className="p-2">CE OI Chg</th><th className="p-2">CE Vol</th><th className="p-2">CE IV</th><th className="bg-slate-800 p-2 text-center text-white">STRIKE</th><th className="p-2">PE IV</th><th className="p-2">PE Vol</th><th className="p-2">PE OI Chg</th><th className="p-2">PE OI</th><th className="p-2 text-right">PE LTP</th>
        </tr></thead><tbody>{Array.from(new Set(sharedVisibleRows.filter(x => x.strike_price >= 0).map(x => x.strike_price))).sort((a,b) => a-b).map(price => {
          const ce = sharedVisibleRows.find(x => x.strike_price === price && x.option_type === 'CE');
          const pe = sharedVisibleRows.find(x => x.strike_price === price && x.option_type === 'PE');
          return <tr key={price} className="border-t border-slate-700/70 text-slate-200">
            <td className="p-2 text-left">{ce?.ltp == null ? '—' : <span className="px-2 py-1 font-bold text-emerald-300">{money(ce.ltp)}</span>}</td><td className="p-2">{ce?.oi == null ? '—' : money(ce.oi)}</td><td className="p-2">{ce?.oich == null ? '—' : money(ce.oich)}</td><td className="p-2">{ce?.volume == null ? '—' : money(ce.volume)}</td><td className="p-2">{ce?.greeks?.iv == null ? '—' : ce.greeks.iv.toFixed(2)}</td><td className="bg-slate-800/70 p-2 text-center font-black text-white">{money(price)}</td><td className="p-2">{pe?.greeks?.iv == null ? '—' : pe.greeks.iv.toFixed(2)}</td><td className="p-2">{pe?.volume == null ? '—' : money(pe.volume)}</td><td className="p-2">{pe?.oich == null ? '—' : money(pe.oich)}</td><td className="p-2">{pe?.oi == null ? '—' : money(pe.oi)}</td><td className="p-2 text-right">{pe?.ltp == null ? '—' : <span className="px-2 py-1 font-bold text-rose-300">{money(pe.ltp)}</span>}</td>
          </tr>;
        })}</tbody></table></div>}
      {optionChain && <p className="mt-2 text-[10px] text-slate-500">फक्त निवडलेल्या expiry चे Spot ±1,500 points मधील strikes दाखवले आहेत. Expired expiries लपवलेल्या आहेत. Snapshot upload वेळेचा आहे; live नाही.</p>}
    </section>

    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-white">Options Paper Trading</h2>
        <div className="flex gap-2">
          <button type="button" onClick={exportPaperTrades} className="rounded-lg border border-slate-600 px-3 py-2 text-xs text-slate-200">Export CSV</button>
          <button type="button" onClick={exportBackup} className="rounded-lg border border-slate-600 px-3 py-2 text-xs text-slate-200">Backup</button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl bg-slate-800/70 p-3"><p className="text-[10px] text-slate-400">Available Balance</p><p className="mt-1 text-sm font-bold text-white">₹{money(totals.available)}</p></div>
        <div className="rounded-xl bg-slate-800/70 p-3"><p className="text-[10px] text-slate-400">Open Trades</p><p className="mt-1 text-sm font-bold text-white">{openTradeCount}</p></div>
        <div className="rounded-xl bg-slate-800/70 p-3"><p className="text-[10px] text-slate-400">Realized P&L</p><p className={`mt-1 text-sm font-bold ${realizedPaperPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>₹{money(realizedPaperPnl)}</p></div>
        <div className="rounded-xl bg-slate-800/70 p-3"><p className="text-[10px] text-slate-400">Win Rate</p><p className="mt-1 text-sm font-bold text-white">{paperWinRate.toFixed(1)}%</p></div>
      </div>
      <form onSubmit={addOption} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <select value={index} onChange={e => { const v = e.target.value as OptionTrade['index']; setIndex(v); if (!lotSize) setLotSize(String(v === 'NIFTY' ? INDEX_LOT_SIZES.NIFTY : v === 'BANKNIFTY' ? INDEX_LOT_SIZES.BANKNIFTY : 20)); }} className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"><option value="NIFTY">NIFTY</option><option value="BANKNIFTY">BANKNIFTY</option><option value="SENSEX">SENSEX</option></select>
        <select value={side} onChange={e => setSide(e.target.value as OptionTrade['side'])} className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"><option value="CE">CALL (CE)</option><option value="PE">PUT (PE)</option></select>
        <input type="number" min="1" value={strike} onChange={e => setStrike(e.target.value)} placeholder="Strike" required className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
        <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} required className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
        <input type="number" min="0.01" step="0.05" value={premium} onChange={e => setPremium(e.target.value)} placeholder="Buy premium" required className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
        <input type="number" min="0" step="0.05" value={currentPremium} onChange={e => setCurrentPremium(e.target.value)} placeholder="Current premium" required className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
        <input type="number" min="1" value={lots} onChange={e => setLots(e.target.value)} placeholder="Lots" required className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
        <input type="number" min="1" value={lotSize} onChange={e => setLotSize(e.target.value)} placeholder="Lot size" required className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
        <select value={strategy} onChange={e => setStrategy(e.target.value)} className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"><option>Breakout</option><option>Trend Following</option><option>Reversal</option><option>Hedging</option><option>Other</option></select>
        <input value={entryNote} onChange={e => setEntryNote(e.target.value)} placeholder="Trade note (optional)" className="col-span-2 rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white sm:col-span-2"/>
        <button type="submit" disabled={!paperBuyAllowed} className="col-span-2 rounded-lg bg-cyan-300 px-3 py-2.5 text-xs font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40 sm:col-span-1">Add Paper Trade</button>
      </form>
      {(dailyLossLimitReached || openTradeLimitReached || !draftOptionAffordable && premium && lotSize) && <p className="text-xs text-amber-300">{dailyLossLimitReached ? 'Daily loss limit reached.' : openTradeLimitReached ? 'Maximum open trades limit reached.' : 'Trade cost available balance पेक्षा जास्त आहे.'}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select value={tradeFilter} onChange={e => setTradeFilter(e.target.value as typeof tradeFilter)} className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"><option value="ALL">All trades</option><option value="OPEN">Open</option><option value="CLOSED">Closed</option></select>
        <select value={tradeIndexFilter} onChange={e => setTradeIndexFilter(e.target.value as typeof tradeIndexFilter)} className="rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"><option value="ALL">All indices</option><option value="NIFTY">NIFTY</option><option value="BANKNIFTY">BANKNIFTY</option><option value="SENSEX">SENSEX</option></select>
        <input value={tradeSearch} onChange={e => setTradeSearch(e.target.value)} placeholder="Search trades" className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#080f1b] p-2 text-xs text-white"/>
      </div>
      {filteredOptions.length === 0 ? <p className="py-6 text-center text-xs text-slate-400">अजून paper trades नाहीत.</p> : <div className="space-y-2">
        {filteredOptions.map(trade => {
          const qty = trade.lots * trade.lotSize;
          const pnl = ((trade.status === 'CLOSED' ? (trade.exitPremium ?? trade.currentPremium) : trade.currentPremium) - trade.premium) * qty;
          return <div key={trade.id} className="rounded-xl border border-slate-700/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><p className="text-xs font-bold text-white">{trade.index} {trade.strike} {trade.side} · {trade.expiry}</p><p className="mt-1 text-[10px] text-slate-400">{trade.strategy || 'Paper trade'} · {trade.lots} lot × {trade.lotSize}</p></div>
              <p className={`text-sm font-bold ${pnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{pnl < 0 ? '-' : ''}₹{money(Math.abs(pnl))}</p>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[10px] text-slate-400"><span>Buy ₹{money(trade.premium)}</span><label>Current ₹<input aria-label="Current premium" type="number" min="0" step="0.05" disabled={trade.status === 'CLOSED'} value={trade.currentPremium} onChange={e => setOptions(old => old.map(o => o.id === trade.id ? { ...o, currentPremium: Math.max(0, Number(e.target.value) || 0) } : o))} className="ml-1 w-20 rounded border border-slate-700 bg-[#080f1b] px-2 py-1 text-white"/></label><span>{trade.status === 'CLOSED' ? 'CLOSED' : 'OPEN'}</span></div>
            {trade.status !== 'CLOSED' && <button type="button" onClick={() => closeOption(trade.id)} className="mt-2 rounded-lg border border-rose-400/40 px-3 py-1.5 text-[10px] font-semibold text-rose-300">Close Trade</button>}
          </div>;
        })}
      </div>}
    </section>

  </div>;
};
