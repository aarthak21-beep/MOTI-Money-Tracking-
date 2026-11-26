import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Wallet, TrendingUp, BriefcaseBusiness, IndianRupee, Link2, RefreshCw, FileDown } from 'lucide-react';
import { CLOUD_WORKER_URL, getAppwriteJwt } from '../services/appwriteAuth';

type Holding = { id: string; symbol: string; buyPrice: number; quantity: number; currentPrice: number };
type OptionTrade = { id: string; index: 'NIFTY' | 'BANKNIFTY' | 'SENSEX'; side: 'CE' | 'PE'; strike: number; expiry: string; premium: number; currentPremium: number; lots: number; lotSize: number; status?: 'OPEN' | 'CLOSED'; exitPremium?: number; closedAt?: string; strategy?: string; entryNote?: string; exitNote?: string };
const OPTIONS_KEY = 'moti_tradex_options_v1';
const STORAGE_KEY = 'moti_tradex_holdings_v1';
const STARTING_CAPITAL = 100000;
// NSE index-option market lots currently applicable (NIFTY/BANKNIFTY).
const INDEX_LOT_SIZES: Record<'NIFTY' | 'BANKNIFTY', number> = { NIFTY: 65, BANKNIFTY: 30 };
const money = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);

const NSE_HOLIDAYS_2026 = new Set(['2026-01-15', '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03', '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14', '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25']);
const isIndianMarketOpenNow = () => {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value || '';
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return !NSE_HOLIDAYS_2026.has(date) && ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(get('weekday')) && minutes >= 9 * 60 + 15 && minutes < 15 * 60 + 30;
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
  const [fyersConnected, setFyersConnected] = useState<boolean | null>(null);
  const [fyersConnectedAt, setFyersConnectedAt] = useState<string | null>(null);
  const [fyersBusy, setFyersBusy] = useState(false);
  const [fyersError, setFyersError] = useState('');

  type IndexQuote = { symbol: string; ltp: number | null; change: number | null; changePercent: number | null; open: number | null; high: number | null; low: number | null; previousClose: number | null; error?: string };
  const [indexQuotes, setIndexQuotes] = useState<Record<string, IndexQuote>>({});
  const [quoteUpdatedAt, setQuoteUpdatedAt] = useState<string | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  type OptionChainData = { callOi?: number; putOi?: number; expiryData?: Array<{ date: string; expiry: string }>; indiavixData?: { ltp?: number; ltpchp?: number }; optionsChain?: Array<{ strike_price: number; option_type: string; ltp?: number; ltpch?: number; ltpchp?: number; oi?: number; oich?: number; oichp?: number; volume?: number; bid?: number; ask?: number; greeks?: { iv?: number; delta?: number; gamma?: number; theta?: number; vega?: number } }> };
  const optionIndex = 'NIFTY' as const;
  const [optionExpiry, setOptionExpiry] = useState('');
  const [optionChain, setOptionChain] = useState<OptionChainData | null>(null);
  // FYERS index option-chain OI/volume values are quantity units; show NSE-style contracts.
  const optionChainLotSize = 65;
  const [optionChainUpdatedAt, setOptionChainUpdatedAt] = useState<string | null>(null);
  const [optionChainBusy, setOptionChainBusy] = useState(false);
  const [optionChainError, setOptionChainError] = useState('');
  const [optionChainCacheChecked, setOptionChainCacheChecked] = useState(false);
  const optionChainRequestId = useRef(0);
  const niftyExpiryRotation = useRef<string[]>([]);
  const niftyExpiryCursor = useRef(0);
  const optionChainAbort = useRef<AbortController | null>(null);
  const [paperPrefillNote, setPaperPrefillNote] = useState('');
  const [tradeFilter, setTradeFilter] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [tradeSearch, setTradeSearch] = useState('');
  const [tradeIndexFilter, setTradeIndexFilter] = useState<'ALL' | 'NIFTY' | 'SENSEX'>('ALL');
  const [dailyLossLimit, setDailyLossLimit] = useState(() => localStorage.getItem('moti_tradex_daily_loss_limit') || '5000');
  const [maxOpenTrades, setMaxOpenTrades] = useState(() => localStorage.getItem('moti_tradex_max_open_trades') || '5');
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [portfolioCloudReady, setPortfolioCloudReady] = useState(false);
  const [portfolioCloudStatus, setPortfolioCloudStatus] = useState('Cloud backup तपासत आहे…');


  const refreshFyersStatus = async () => {
    setFyersBusy(true); setFyersError('');
    try {
      const jwt = await getAppwriteJwt();
      const res = await fetch(`${CLOUD_WORKER_URL}/api/fyers/status`, { headers: { authorization: `Bearer ${jwt}`, 'x-finova-feature': 'moti-tradex' }, cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'FYERS status check failed.');
      setFyersConnected(Boolean(body.connected)); setFyersConnectedAt(body.connectedAt || null);
    } catch (error) { setFyersError(error instanceof Error ? error.message : 'FYERS status check failed.'); }
    finally { setFyersBusy(false); }
  };


  const fetchIndexQuotes = async () => {
    if (quoteBusy || !fyersConnected || !isIndianMarketOpenNow()) return;
    setQuoteBusy(true); setQuoteError('');
    try {
      const jwt = await getAppwriteJwt();
      const res = await fetch(`${CLOUD_WORKER_URL}/api/fyers/quote`, { headers: { authorization: `Bearer ${jwt}`, 'x-finova-feature': 'moti-tradex' }, cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Index quotes fetch failed.');
      setIndexQuotes(body.quotes || {});
      setQuoteUpdatedAt(body.updatedAt || new Date().toISOString());
      const failed = Object.values(body.quotes || {}).filter((q: any) => q.error);
      if (failed.length) setQuoteError(failed.map((q: any) => q.error).join(' '));
    } catch (error) {
      setQuoteError(error instanceof Error ? error.message : 'Index quotes fetch failed.');
    } finally { setQuoteBusy(false); }
  };

  const fetchCachedOptionChain = async () => {
    try {
      const jwt = await getAppwriteJwt();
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

  const fetchOptionChain = async (requestExpiry: string = optionExpiry, force = false) => {
    // Try FYERS Option Chain even after market hours; if FYERS returns data,
    // the Worker persists it to D1. If it fails, the last D1 snapshot stays visible.
    if (!fyersConnected) return;
    if (optionChainAbort.current && !force) return;
    optionChainAbort.current?.abort();
    const controller = new AbortController();
    optionChainAbort.current = controller;
    const requestId = ++optionChainRequestId.current;
    setOptionChainBusy(true);
    setOptionChainError('');
    try {
      const jwt = await getAppwriteJwt();
      if (controller.signal.aborted || requestId !== optionChainRequestId.current) return;
      const params = new URLSearchParams({ index: 'NIFTY', strikecount: '10' });
      if (requestExpiry) params.set('timestamp', requestExpiry);
      const res = await fetch(`${CLOUD_WORKER_URL}/api/fyers/option-chain?${params.toString()}`, {
        headers: { authorization: `Bearer ${jwt}`, 'x-finova-feature': 'moti-tradex' }, cache: 'no-store', signal: controller.signal
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Option chain fetch failed.');
      if (controller.signal.aborted || requestId !== optionChainRequestId.current) return;
      setOptionChain(body.data || null);
      // This timestamp is when MOTI received the response, not an exchange tick timestamp.
      const receivedAt = body.updatedAt || new Date().toISOString();
      setOptionChainUpdatedAt(receivedAt);
      const expiries = body.data?.expiryData || [];
      {
        // Rotate through the nearest five expiries in chronological order, then
        // append any OPEN paper-position expiry that falls outside those five.
        // Keeping the nearest expiries first prevents the first rotation tick
        // from skipping the next expiry when an OPEN position is prioritized.
        const openPositionExpiries = optionsRef.current
          .filter(trade => trade.status !== 'CLOSED' && trade.index === 'NIFTY')
          .map(trade => trade.expiry);
        const positionExpiryKeys = openPositionExpiries
          .map(iso => expiries.find((item: { date: string; expiry: string }) => {
            const parts = String(item.date || '').split('-');
            const itemISO = parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : '';
            return itemISO === iso;
          })?.expiry)
          .filter((value): value is string => Boolean(value));
        const rotationKeys = expiries.slice(0, 5).map((item: { expiry: string }) => String(item.expiry));
        niftyExpiryRotation.current = [...new Set([...rotationKeys, ...positionExpiryKeys.map(String)])];
        const activePosition = niftyExpiryRotation.current.indexOf(String(requestExpiry));
        if (activePosition >= 0) niftyExpiryCursor.current = activePosition;
        else if (!requestExpiry && positionExpiryKeys.length) niftyExpiryCursor.current = niftyExpiryRotation.current.length - 1;
      }
      const activeExpiry = expiries.find((item: { date: string; expiry: string }) => String(item.expiry) === requestExpiry)
        || (!requestExpiry ? expiries[0] : undefined);
      if (!requestExpiry && expiries.length) setOptionExpiry(String(expiries[0].expiry));
      // Never apply a fallback expiry's prices to positions from a different selected expiry.
      if (activeExpiry?.date) {
        const parts = activeExpiry.date.split('-');
        const expiryISO = parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : '';
        const rows = body.data?.optionsChain || [];
        if (expiryISO && rows.length) setOptions(old => old.map(trade => {
          if (trade.status === 'CLOSED' || trade.index !== 'NIFTY' || trade.expiry !== expiryISO) return trade;
          // FYERS payloads may encode strike/LTP as strings; normalize before matching/updating.
          const quote = rows.find((row: { strike_price: number | string; option_type: string; ltp?: number | string }) =>
            Number(row.strike_price) === Number(trade.strike) && String(row.option_type).toUpperCase() === trade.side
          );
          const livePremium = Number(quote?.ltp);
          return Number.isFinite(livePremium) && livePremium > 0
            ? { ...trade, currentPremium: livePremium }
            : trade;
        }));
      }
    } catch (error) {
      if (!controller.signal.aborted && requestId === optionChainRequestId.current) {
        setOptionChainError(error instanceof Error ? error.message : 'Option chain fetch failed.');
      }
    } finally {
      if (requestId === optionChainRequestId.current) {
        optionChainAbort.current = null;
        setOptionChainBusy(false);
      }
    }
  };

  const prefillPaperTrade = (contractSide: 'CE' | 'PE', strikePrice: number, ltp: number) => {
    const selectedExpiry = optionChain?.expiryData?.find(item => item.expiry === optionExpiry);
    const dateParts = selectedExpiry?.date?.split('-') || [];
    const isoExpiry = dateParts.length === 3 ? `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}` : '';
    setIndex('NIFTY');
    setSide(contractSide);
    setStrike(String(strikePrice));
    setExpiry(isoExpiry);
    setPremium(String(ltp));
    setCurrentPremium(String(ltp));
    setLots('1');
    setLotSize(String(INDEX_LOT_SIZES.NIFTY));
    setPaperPrefillNote(`NIFTY ${strikePrice} ${contractSide} निवडले. Premium आणि lot size (${INDEX_LOT_SIZES.NIFTY}) auto-fill झाले.`);
    document.getElementById('moti-paper-trade-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const connectFyers = async () => {
    setFyersBusy(true); setFyersError('');
    try {
      const jwt = await getAppwriteJwt();
      const res = await fetch(`${CLOUD_WORKER_URL}/api/fyers/login`, { headers: { authorization: `Bearer ${jwt}` }, cache: 'no-store' });
      const body = await res.json();
      if (!res.ok || !body.loginUrl) throw new Error(body.error || 'Could not start FYERS login.');
      window.location.assign(body.loginUrl);
    } catch (error) { setFyersError(error instanceof Error ? error.message : 'Could not start FYERS login.'); setFyersBusy(false); }
  };

  useEffect(() => { void refreshFyersStatus(); }, []);

  useEffect(() => {
    if (!fyersConnected) return;
    if (isIndianMarketOpenNow()) void fetchIndexQuotes();
    const timer = window.setInterval(() => { if (isIndianMarketOpenNow()) void fetchIndexQuotes(); }, 60000);
    return () => window.clearInterval(timer);
  }, [fyersConnected]);

  useEffect(() => {
    // Always hydrate the shared D1 snapshot first, even before FYERS status resolves
    // or when FYERS is disconnected. This keeps the last saved chain visible.
    void fetchCachedOptionChain();
    // Wait for the cloud portfolio to finish hydrating before applying live quotes.
    // Otherwise an early quote can be overwritten by the later cloud setOptions().
    if (!fyersConnected || !portfolioCloudReady) return;
    void fetchOptionChain(optionExpiry, true);
    const refreshMs = 60 * 1000;
    const timer = window.setInterval(() => {
      if (!fyersConnected || !portfolioCloudReady) return;
      // Keep every OPEN NIFTY paper position priced: fetch its exact expiry on
      // every cycle instead of waiting for it to come around in the five-expiry rotation.
      const openTradeExpiry = optionsRef.current.find(
        trade => trade.status !== 'CLOSED' && trade.index === 'NIFTY'
      )?.expiry;
      if (openTradeExpiry) {
        const matchingExpiry = (optionChain?.expiryData || []).find(item => {
          const parts = String(item.date || '').split('-');
          return parts.length === 3 && `${parts[2]}-${parts[1]}-${parts[0]}` === openTradeExpiry;
        })?.expiry;
        if (matchingExpiry) {
          void fetchOptionChain(String(matchingExpiry));
          return;
        }
      }
      if (optionIndex === 'NIFTY') {
        const expiries = niftyExpiryRotation.current;
        if (expiries.length > 1) {
          niftyExpiryCursor.current = (niftyExpiryCursor.current + 1) % expiries.length;
          void fetchOptionChain(expiries[niftyExpiryCursor.current]);
          return;
        }
      }
      void fetchOptionChain(optionExpiry);
    }, refreshMs);
    return () => {
      window.clearInterval(timer);
      optionChainAbort.current?.abort();
      optionChainRequestId.current += 1;
      optionChainAbort.current = null;
      setOptionChainBusy(false);
    };
  }, [fyersConnected, portfolioCloudReady, optionIndex, optionExpiry]);

  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(holdings)); }, [holdings]);
  useEffect(() => { localStorage.setItem(OPTIONS_KEY, JSON.stringify(options)); }, [options]);
  useEffect(() => { localStorage.setItem('moti_tradex_daily_loss_limit', dailyLossLimit); }, [dailyLossLimit]);
  useEffect(() => { localStorage.setItem('moti_tradex_max_open_trades', maxOpenTrades); }, [maxOpenTrades]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const jwt = await getAppwriteJwt();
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
          const jwt = await getAppwriteJwt();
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
  const optionChainAgeMs = optionChainUpdatedAt ? Date.now() - new Date(optionChainUpdatedAt).getTime() : Number.POSITIVE_INFINITY;
  const optionChainStale = Boolean(fyersConnected) && (!Number.isFinite(optionChainAgeMs) || optionChainAgeMs > 120000);
  const draftOptionValid = Boolean(expiry) && Number(strike) > 0 && Number(premium) > 0 && Number(currentPremium) >= 0 && Number(lots) > 0 && Number(lotSize) > 0 && [strike, premium, currentPremium, lots, lotSize].every(value => value.trim() !== '' && Number.isFinite(Number(value)));
  const draftOptionAffordable = draftOptionValid && draftOptionCost <= totals.available;
  const paperBuyAllowed = draftOptionAffordable && !dailyLossLimitReached && !openTradeLimitReached && !optionChainStale;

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
    if (optionChainStale) { alert('FYERS Option Chain डेटा 2 मिनिटांपेक्षा जुना आहे. Refresh होईपर्यंत नवीन Paper Buy बंद आहे.'); return; }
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
      <p className="mt-2 text-sm text-slate-300">Starting capital ₹1,00,000 · तुमचे holdings आणि P&L इथे track करा. Prices manually update करा.</p>
    </section>
    <section className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 px-4 py-3"><p className="text-xs text-emerald-200">{portfolioCloudStatus}</p></section>
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-sm font-bold text-white">FYERS Market Data Connection</h2>
          <p className="mt-1 text-xs text-slate-400">फक्त market data access. MOTI मधून कोणतेही broker orders place केले जाणार नाहीत.</p>
          <p className={`mt-2 text-xs ${fyersConnected ? "text-emerald-300" : "text-amber-300"}`}>{fyersConnected === null ? "Status तपासत आहे…" : fyersConnected ? "FYERS connected" : "FYERS not connected"}</p>
          {fyersConnectedAt && <p className="mt-1 text-[11px] text-slate-500">Connected: {new Date(fyersConnectedAt).toLocaleString("en-IN")}</p>}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void refreshFyersStatus()} disabled={fyersBusy} className="inline-flex items-center gap-2 rounded-xl border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"><RefreshCw className="h-4 w-4"/>Refresh</button>
          <button type="button" onClick={() => void connectFyers()} disabled={fyersBusy} className="inline-flex items-center gap-2 rounded-xl bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50"><Link2 className="h-4 w-4"/>Connect FYERS</button>
        </div>
      </div>
      {fyersError && <p role="alert" className="mt-3 text-xs text-rose-300">{fyersError}</p>}
      <p className="mt-3 text-[11px] text-slate-500">FYERS login पूर्ण झाल्यावर MOTI मध्ये परत येऊन Refresh दाबा. Daily token expiry मुळे पुन्हा login लागू शकतो.</p>
    </section>

    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-sm font-bold text-white">NIFTY 50 · FYERS Quotes</h2>
          <p className="mt-1 text-xs text-slate-400">NIFTY market-data quote snapshot. दर 60 सेकंदांनी automatic refresh; order placement नाही.</p>
        </div>
        <button type="button" onClick={() => void fetchIndexQuotes()} disabled={quoteBusy || !fyersConnected || !isIndianMarketOpenNow()} className="rounded-xl bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">{quoteBusy ? 'Fetching…' : 'Refresh Quotes'}</button>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        {([{ key: 'NSE:NIFTY50-INDEX', label: 'NIFTY 50' }] as const).map(item => {
          const q = indexQuotes[item.key];
          return <div key={item.key} className="rounded-xl border border-white/10 bg-[#080f1b] p-3">
            <p className="text-xs font-bold text-cyan-300">{item.label}</p>
            {q ? <>
              <p className="mt-2 text-2xl font-black text-white">{q.ltp == null ? '—' : money(q.ltp)}</p>
              <p className={`mt-1 text-xs font-bold ${(q.change ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{q.error || (q.change == null ? '—' : `${q.change} (${q.changePercent ?? 0}%)`)}</p>
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div><p className="text-slate-500">Day High / Low</p><p className="mt-1 text-slate-200">{q.high == null ? '—' : money(q.high)} / {q.low == null ? '—' : money(q.low)}</p></div><div><p className="text-slate-500">Previous Close</p><p className="mt-1 text-slate-200">{q.previousClose == null ? '—' : money(q.previousClose)}</p></div></div>
            </> : <p className="mt-3 text-xs text-slate-500">{fyersConnected ? 'Quote मिळवत आहे…' : 'FYERS connect करा.'}</p>}
          </div>;
        })}
      </div>
      {quoteError && <p role="alert" className="mt-3 text-xs text-rose-300">{quoteError}</p>}
      {quoteUpdatedAt && <p className="mt-3 text-[11px] text-slate-500">Last checked: {new Date(quoteUpdatedAt).toLocaleString('en-IN')} · Auto refresh: 60 sec</p>}
    </section>

    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white">Live Option Chain · FYERS</h2>
          <p className="mt-1 text-xs text-slate-400">NIFTY: 5 expiry rotation (दर 1 मिनिटाला पुढची expiry) · ATM ±10 strikes.</p>
        </div>
        <button type="button" onClick={() => void fetchOptionChain(optionExpiry, true)} disabled={optionChainBusy || !fyersConnected || !isIndianMarketOpenNow()} className="rounded-xl bg-cyan-300 px-3 py-2 text-xs font-bold text-slate-950 disabled:opacity-50">{optionChainBusy ? 'Fetching…' : 'Refresh Chain'}</button>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="moti-option-expiry" className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Expiry Date</label>
          <select id="moti-option-expiry" aria-label="Option expiry" value={optionExpiry} onChange={e => setOptionExpiry(e.target.value)} disabled={!optionChain?.expiryData?.length} className="min-w-44 rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-2.5 text-xs text-white disabled:opacity-50">
            {(optionChain?.expiryData || []).map(item => <option key={item.expiry} value={item.expiry}>{item.date}</option>)}
          </select>
        </div>
      </div>
      {optionChain && <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-300">
        <span>Call OI: <b className="text-emerald-300">{money(Math.round((optionChain.callOi || 0) / optionChainLotSize))}</b></span>
        <span>Put OI: <b className="text-rose-300">{money(Math.round((optionChain.putOi || 0) / optionChainLotSize))}</b></span>
        {optionChain.indiavixData?.ltp != null && <span>India VIX: <b className="text-white">{money(optionChain.indiavixData.ltp)}</b></span>}
      </div>}
      {optionChainError && <p role="alert" className="mt-3 text-xs text-rose-300">{optionChainError}</p>}
      {optionChainUpdatedAt && Date.now() - new Date(optionChainUpdatedAt).getTime() > 120000 && <p role="status" className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">Option Chain डेटा 2 मिनिटांपेक्षा जुना आहे. Refresh करा; जुना premium पाहून trade घेऊ नका.</p>}
      {!optionChain && !optionChainError && !optionChainCacheChecked ? <p className="mt-4 text-xs text-slate-500">D1 मधून saved Option Chain load होत आहे…</p> : null}
      {!optionChain && !optionChainError && optionChainCacheChecked ? <p className="mt-4 text-xs text-amber-300">D1 मध्ये अजून saved Option Chain उपलब्ध नाही. Market open असताना FYERS कडून पहिला successful fetch झाला की डेटा इथे save होईल.</p> : null}
      {optionChain?.optionsChain && <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[1050px] text-right text-[11px]">
          <thead className="text-slate-400"><tr>
            <th className="p-2 text-left">CE LTP</th><th className="p-2">CE Chg (₹)</th><th className="p-2">CE OI</th><th className="p-2">CE OI Chg</th><th className="p-2">CE Vol</th><th className="p-2">CE IV</th>
            <th className="bg-slate-800 p-2 text-center text-white">STRIKE</th>
            <th className="p-2">PE IV</th><th className="p-2">PE Vol</th><th className="p-2">PE OI Chg</th><th className="p-2">PE OI</th><th className="p-2">PE Chg (₹)</th><th className="p-2 text-right">PE LTP</th>
          </tr></thead>
          <tbody>{Array.from(new Set(optionChain.optionsChain.filter(x => x.strike_price >= 0).map(x => x.strike_price))).sort((a,b) => a-b).map(price => {
            const ce = optionChain.optionsChain?.find(x => x.strike_price === price && x.option_type === 'CE');
            const pe = optionChain.optionsChain?.find(x => x.strike_price === price && x.option_type === 'PE');
            return <tr key={price} className="border-t border-slate-700/70 text-slate-200">
              <td className="p-2 text-left">{ce?.ltp == null ? '—' : <button type="button" title="Paper trade this CE" onClick={() => prefillPaperTrade('CE', price, ce.ltp!)} className="rounded-lg px-2 py-1 font-bold text-emerald-300 hover:bg-emerald-300/10 hover:underline">{money(ce.ltp)}</button>}</td><td className="p-2">{ce?.ltpch == null ? '—' : '₹'+money(ce.ltpch)}</td><td className="p-2">{ce?.oi == null ? '—' : money(Math.round(ce.oi / optionChainLotSize))}</td><td className="p-2">{ce?.oich == null ? '—' : money(Math.round(ce.oich / optionChainLotSize))}</td><td className="p-2">{ce?.volume == null ? '—' : money(Math.round(ce.volume / optionChainLotSize))}</td><td className="p-2">{ce?.greeks?.iv == null ? '—' : ce.greeks.iv.toFixed(2)}</td>
              <td className="bg-slate-800/70 p-2 text-center font-black text-white">{money(price)}</td>
              <td className="p-2">{pe?.greeks?.iv == null ? '—' : pe.greeks.iv.toFixed(2)}</td><td className="p-2">{pe?.volume == null ? '—' : money(Math.round(pe.volume / optionChainLotSize))}</td><td className="p-2">{pe?.oich == null ? '—' : money(Math.round(pe.oich / optionChainLotSize))}</td><td className="p-2">{pe?.oi == null ? '—' : money(Math.round(pe.oi / optionChainLotSize))}</td><td className="p-2">{pe?.ltpch == null ? '—' : '₹'+money(pe.ltpch)}</td><td className="p-2 text-right">{pe?.ltp == null ? '—' : <button type="button" title="Paper trade this PE" onClick={() => prefillPaperTrade('PE', price, pe.ltp!)} className="rounded-lg px-2 py-1 font-bold text-rose-300 hover:bg-rose-300/10 hover:underline">{money(pe.ltp)}</button>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {optionChain && <p className="mt-2 text-[10px] text-slate-500">OI आणि Volume Contracts मध्ये दाखवले आहेत (FYERS quantity ÷ {optionChainLotSize} lot size). LTP, Change% आणि IV मध्ये conversion नाही.</p>}
      {optionChainUpdatedAt && <p className="mt-3 text-[11px] text-slate-500">MOTI response received: {new Date(optionChainUpdatedAt).toLocaleString('en-IN')} · Auto refresh: 5 expiry rotation / 60 sec · Exchange tick-time may differ</p>}
    </section>

    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(card => { const Icon = card.icon; return <div key={card.label} className="rounded-2xl border border-white/10 bg-[#0d1527] p-4">
        <div className="flex items-center justify-between"><p className="text-xs text-slate-400">{card.label}</p><Icon className={`h-4 w-4 ${card.color}`} /></div>
        <p className={`mt-3 text-xl font-black ${card.color}`}>₹{money(card.value)}</p>
      </div>; })}
    </div>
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
    <section id="moti-paper-trade-form" className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-sm font-bold text-white">Paper Trading · Buy Index Options</h2><div className="flex flex-wrap items-center gap-2"><button type="button" onClick={exportPaperTrades} disabled={options.length === 0} className="inline-flex items-center gap-2 rounded-lg border border-cyan-300/40 px-3 py-1.5 text-[11px] font-bold text-cyan-200 disabled:opacity-40"><FileDown className="h-3.5 w-3.5"/>Export CSV</button><div className="flex gap-2" role="group" aria-label="Paper trade filter">{([{key:'ALL',label:`All (${options.length})`},{key:'OPEN',label:`Open (${options.filter(o=>o.status !== 'CLOSED').length})`},{key:'CLOSED',label:`Closed (${options.filter(o=>o.status === 'CLOSED').length})`}] as const).map(item=><button key={item.key} type="button" aria-pressed={tradeFilter===item.key} onClick={()=>setTradeFilter(item.key)} className={`rounded-lg border px-3 py-1.5 text-[11px] font-bold ${tradeFilter===item.key?'border-cyan-300 bg-cyan-300 text-slate-950':'border-slate-700 text-slate-300'}`}>{item.label}</button>)}</div></div></div>
      {paperPrefillNote && <p className="mt-2 rounded-lg border border-cyan-300/20 bg-cyan-300/5 px-3 py-2 text-xs text-cyan-200">{paperPrefillNote}</p>}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><span className="block text-[10px] text-slate-400">Daily Loss Limit (₹)</span><input type="number" min="1" value={dailyLossLimit} onChange={e=>setDailyLossLimit(e.target.value)} className="mt-1 w-full bg-transparent text-sm font-bold text-white outline-none" /></label>
        <label className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><span className="block text-[10px] text-slate-400">Maximum Open Trades</span><input type="number" min="1" step="1" value={maxOpenTrades} onChange={e=>setMaxOpenTrades(e.target.value)} className="mt-1 w-full bg-transparent text-sm font-bold text-white outline-none" /></label>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">आजचा Realized P&amp;L</p><p className={`mt-1 text-sm font-bold ${todayRealizedPnl>=0?'text-emerald-300':'text-rose-300'}`}>₹{money(todayRealizedPnl)}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Risk Status</p><p className={`mt-1 text-sm font-bold ${dailyLossLimitReached||openTradeLimitReached?'text-rose-300':'text-emerald-300'}`}>{dailyLossLimitReached?'Daily limit reached':openTradeLimitReached?'Open trade limit reached':'Within limits'}</p></div>
      </div>
      <div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={exportBackup} className="rounded-lg border border-emerald-300/40 px-3 py-1.5 text-[11px] font-bold text-emerald-200">Backup JSON</button><button type="button" onClick={()=>backupInputRef.current?.click()} className="rounded-lg border border-slate-600 px-3 py-1.5 text-[11px] font-bold text-slate-200">Restore Backup</button><input ref={backupInputRef} type="file" accept="application/json,.json" className="hidden" onChange={e=>{const file=e.target.files?.[0];if(file)void importBackup(file);}} /></div>
      {dailyPnlHistory.length > 0 && <div className="mt-3 rounded-xl border border-white/10 bg-[#080f1b] p-3"><h3 className="text-xs font-bold text-white">Daily P&amp;L History · Last 7 active days</h3><div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">{dailyPnlHistory.map(([day, pnl])=><div key={day} className="rounded-lg border border-white/5 bg-[#0d1527] p-2"><p className="text-[10px] text-slate-400">{new Date(`${day}T00:00:00`).toLocaleDateString('en-IN',{day:'2-digit',month:'short'})}</p><p className={`mt-1 text-xs font-bold ${pnl>=0?'text-emerald-300':'text-rose-300'}`}>{pnl<0?'-':''}₹{money(Math.abs(pnl))}</p></div>)}</div></div>}
      {closedPaperTrades.length > 0 && <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Realized P&amp;L</p><p className={`mt-1 text-sm font-bold ${realizedPaperPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{realizedPaperPnl < 0 ? '-' : ''}₹{money(Math.abs(realizedPaperPnl))}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Win Rate</p><p className="mt-1 text-sm font-bold text-white">{paperWinRate.toFixed(1)}%</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Winning Trades</p><p className="mt-1 text-sm font-bold text-emerald-300">{winningPaperTrades}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Losing Trades</p><p className="mt-1 text-sm font-bold text-rose-300">{losingPaperTrades}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Breakeven Trades</p><p className="mt-1 text-sm font-bold text-white">{breakevenPaperTrades}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Average Win</p><p className="mt-1 text-sm font-bold text-emerald-300">₹{money(averageWin)}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Average Loss</p><p className="mt-1 text-sm font-bold text-rose-300">₹{money(Math.abs(averageLoss))}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Profit Factor</p><p className="mt-1 text-sm font-bold text-white">{Number.isFinite(profitFactor) ? profitFactor.toFixed(2) : '∞'}</p></div>
        <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Max Drawdown</p><p className="mt-1 text-sm font-bold text-rose-300">₹{money(maxDrawdown)}</p></div>
      </div>}
      <section className="mt-4 rounded-2xl border border-violet-300/25 bg-gradient-to-br from-violet-300/10 to-[#0d1527] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><h3 className="text-sm font-black text-white">Expiry Payoff Simulator</h3><p className="mt-1 text-[11px] text-slate-400">Market बंद असतानाही expiry scenario तपासा · Long CE / PE</p></div>
          <span className="rounded-full border border-violet-300/30 px-2.5 py-1 text-[10px] font-bold text-violet-200">WHAT-IF</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Contract</p><p className="mt-1 text-sm font-bold text-white">{index} {strike || '—'} {side}</p></div>
          <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Entry Cost / Max Loss</p><p className="mt-1 text-sm font-bold text-rose-300">₹{money(Number.isFinite(draftOptionCost) ? draftOptionCost : 0)}</p></div>
          <label className="col-span-2 rounded-xl border border-violet-300/30 bg-[#080f1b] p-3 sm:col-span-1"><span className="block text-[10px] text-slate-400">Expiry ला Index Level</span><input aria-label="Expiry index level scenario" type="number" min="0.05" step="0.05" value={scenarioSpot} onChange={e=>setScenarioSpot(e.target.value)} placeholder="उदा. 25300" className="mt-1 w-full bg-transparent text-sm font-bold text-white outline-none placeholder:text-slate-600" /></label>
          <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Breakeven</p><p className="mt-1 text-sm font-bold text-white">{scenarioInputsValid ? money(scenarioBreakeven) : '—'}</p></div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-white/10 bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Expiry Intrinsic Value</p><p className="mt-1 text-sm font-bold text-white">{scenarioInputsValid ? '₹'+money(scenarioIntrinsic) : '—'}</p></div>
          <div className={`rounded-xl border p-3 ${!scenarioInputsValid ? 'border-white/10 bg-[#080f1b]' : scenarioPnl >= 0 ? 'border-emerald-300/30 bg-emerald-300/5' : 'border-rose-300/30 bg-rose-300/5'}`}><p className="text-[10px] text-slate-400">Estimated Expiry P&amp;L</p><p className={`mt-1 text-lg font-black ${!scenarioInputsValid ? 'text-slate-400' : scenarioPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{scenarioInputsValid ? (scenarioPnl < 0 ? '-' : '+')+'₹'+money(Math.abs(scenarioPnl)) : 'तपशील भरा'}</p></div>
        </div>
        <p className="mt-2 text-[10px] text-slate-500">हा अंदाज expiry intrinsic value वर आहे. Brokerage, STT, taxes, slippage आणि expiry पूर्वीचा time value यात धरलेला नाही. Long option मध्ये कमाल तोटा भरलेला premium असतो; हा simulator paper planning साठी आहे, market prediction नाही.</p>
      </section>
      <form onSubmit={addOption} className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <select value={index} onChange={e=>setIndex(e.target.value as OptionTrade['index'])} className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white"><option>NIFTY</option><option>SENSEX</option></select>
        <select value={side} onChange={e=>setSide(e.target.value as OptionTrade['side'])} className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white"><option value="CE">CE</option><option value="PE">PE</option></select>
        <input type="number" min="1" step="0.05" value={strike} onChange={e=>setStrike(e.target.value)} placeholder="Strike Price" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="date" value={expiry} onChange={e=>setExpiry(e.target.value)} required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="0.01" step="0.05" value={premium} onChange={e=>setPremium(e.target.value)} placeholder="Buy Premium ₹" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="0" step="0.05" value={currentPremium} onChange={e=>setCurrentPremium(e.target.value)} placeholder="Current Premium ₹" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="1" step="1" value={lots} onChange={e=>setLots(e.target.value)} placeholder="Lots" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <input type="number" min="1" step="1" value={lotSize} onChange={e=>setLotSize(e.target.value)} placeholder="Lot Size" required className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white" />
        <select value={strategy} onChange={e=>setStrategy(e.target.value)} className="rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white"><option>Breakout</option><option>Pullback</option><option>Reversal</option><option>Trend Following</option><option>Support / Resistance</option><option>Hedging</option><option>Other</option></select>
        <input value={entryNote} onChange={e=>setEntryNote(e.target.value)} maxLength={240} placeholder="Entry reason / setup note (optional)" className="col-span-2 rounded-xl border border-slate-700 bg-[#080f1b] px-3 py-3 text-sm text-white sm:col-span-3" />
        <button type="submit" disabled={!paperBuyAllowed} className="col-span-2 inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-300 px-4 py-3 text-sm font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40 sm:col-span-4"><Plus className="h-4 w-4"/>Paper Buy</button>
      </form>
      <div className="mt-3 rounded-xl border border-white/10 bg-[#080f1b] p-3 text-xs">
        <div className="flex flex-wrap justify-between gap-2"><span className="text-slate-400">या trade ची एकूण गुंतवणूक</span><b className="text-white">₹{money(Number.isFinite(draftOptionCost) ? draftOptionCost : 0)}</b></div>
        <div className="mt-1 flex flex-wrap justify-between gap-2"><span className="text-slate-400">Trade नंतर उपलब्ध शिल्लक (अंदाजे)</span><b className={draftOptionCost <= totals.available ? 'text-emerald-300' : 'text-rose-300'}>₹{money(totals.available - (Number.isFinite(draftOptionCost) ? draftOptionCost : 0))}</b></div>
        {optionChainStale ? <p className="mt-2 text-amber-300">FYERS Option Chain डेटा 2 मिनिटांपेक्षा जुना आहे. नवीन डेटा येईपर्यंत Paper Buy बंद आहे.</p> : dailyLossLimitReached ? <p className="mt-2 text-rose-300">Daily Loss Limit पूर्ण झाली आहे. आज नवीन Paper Buy बंद आहे.</p> : openTradeLimitReached ? <p className="mt-2 text-rose-300">Maximum Open Trades limit पूर्ण झाली आहे.</p> : !draftOptionValid ? <p className="mt-2 text-slate-500">Paper Buy करण्यापूर्वी सर्व तपशील भरा.</p> : !draftOptionAffordable ? <p className="mt-2 text-rose-300">Available balance अपुरा आहे. Lots किंवा Lot Size कमी करा.</p> : <p className="mt-2 text-emerald-300">Balance पुरेसा आहे. हा simulated paper trade असेल.</p>}
      </div>
      <p className="mt-2 text-[11px] text-slate-500">Option Chain मधील निवडलेल्या index आणि expiry शी जुळणाऱ्या paper trades चे Current Premium chain refresh वर आपोआप update होईल. इतर expiry/index साठी price manually update करा. ही फक्त simulated paper trade आहे; कोणताही broker order जात नाही.</p>
      {options.length > 0 && <div className="mt-3 flex flex-wrap gap-2"><input value={tradeSearch} onChange={e=>setTradeSearch(e.target.value)} placeholder="Search index / CE-PE / strike / expiry" className="min-w-56 flex-1 rounded-lg border border-slate-700 bg-[#080f1b] px-3 py-2 text-xs text-white"/><select value={tradeIndexFilter} onChange={e=>setTradeIndexFilter(e.target.value as typeof tradeIndexFilter)} className="rounded-lg border border-slate-700 bg-[#080f1b] px-3 py-2 text-xs text-white"><option value="ALL">All Indices</option><option value="NIFTY">NIFTY</option><option value="SENSEX">SENSEX</option></select></div>}
      {options.length > 0 && <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[980px] text-left text-xs"><thead className="text-slate-400"><tr>{['Contract','Strike','Expiry','Strategy','Entry Note','Exit Note','Buy Premium','Current Premium','Exit Premium','Lots × Lot Size','Investment','P&L','P&L %','Status','Closed At',''].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{filteredOptions.map(o=>{const qty=o.lots*o.lotSize;const pnl=((o.status === 'CLOSED' ? (o.exitPremium ?? o.currentPremium) : o.currentPremium)-o.premium)*qty;return <tr key={o.id} className="border-t border-slate-700 text-slate-200"><td className="p-2 font-bold text-white">{o.index} {o.side}</td><td className="p-2">{money(o.strike)}</td><td className="p-2">{o.expiry}</td><td className="p-2"><select aria-label="Trade strategy" value={o.strategy || 'Other'} onChange={e=>updateTradeJournal(o.id,'strategy',e.target.value)} className="max-w-32 rounded bg-[#080f1b] px-2 py-1 text-white"><option>Breakout</option><option>Pullback</option><option>Reversal</option><option>Trend Following</option><option>Support / Resistance</option><option>Hedging</option><option>Other</option></select></td><td className="p-2"><input aria-label="Entry note" maxLength={240} value={o.entryNote || ''} onChange={e=>updateTradeJournal(o.id,'entryNote',e.target.value)} placeholder="Why entered?" className="w-36 rounded bg-[#080f1b] px-2 py-1 text-white" /></td><td className="p-2"><input aria-label="Exit note" maxLength={240} value={o.exitNote || ''} onChange={e=>updateTradeJournal(o.id,'exitNote',e.target.value)} placeholder="Exit lesson" className="w-36 rounded bg-[#080f1b] px-2 py-1 text-white" /></td><td className="p-2">₹{money(o.premium)}</td><td className="p-2"><input aria-label="Current option premium" type="number" min="0" step="0.05" value={o.currentPremium} disabled={o.status === 'CLOSED'} onChange={e=>{const v=Number(e.target.value);if(Number.isFinite(v)&&v>=0)setOptions(old=>old.map(x=>x.id===o.id?{...x,currentPremium:v}:x));}} className="w-24 rounded bg-[#080f1b] px-2 py-1 text-white disabled:opacity-60" /></td><td className="p-2">{o.status === 'CLOSED' ? `₹${money(o.exitPremium ?? o.currentPremium)}` : '—'}</td><td className="p-2">{o.lots} × {o.lotSize}</td><td className="p-2">₹{money(o.premium*qty)}</td><td className={`p-2 font-bold ${pnl>=0?'text-emerald-300':'text-rose-300'}`}>{pnl<0?'-':''}₹{money(Math.abs(pnl))}</td><td className={`p-2 font-semibold ${pnl>=0?'text-emerald-300':'text-rose-300'}`}>{((pnl/(o.premium*qty))*100).toFixed(2)}%</td><td className="p-2"><span className={`rounded-full px-2 py-1 text-[10px] font-bold ${o.status === 'CLOSED' ? 'bg-slate-700 text-slate-300' : 'bg-emerald-300/10 text-emerald-300'}`}>{o.status === 'CLOSED' ? 'CLOSED' : 'OPEN'}</span></td><td className="p-2 whitespace-nowrap">{o.closedAt ? new Date(o.closedAt).toLocaleString('en-IN') : '—'}</td><td className="p-2"><div className="flex items-center gap-2">{o.status !== 'CLOSED' && <button type="button" onClick={()=>{if(window.confirm('या trade ला current premium वर close करायचे?'))closeOption(o.id);}} className="rounded px-2 py-1 text-amber-200 hover:bg-amber-300/10">Close</button>}<button type="button" onClick={()=>{if(window.confirm('हा trade history मधून कायमचा काढायचा?'))setOptions(old=>old.filter(x=>x.id!==o.id));}} aria-label="Remove option" className="rounded p-1 text-rose-300"><Trash2 className="h-4 w-4"/></button></div></td></tr>;})}</tbody></table>{filteredOptions.length === 0 && <p className="py-5 text-center text-xs text-slate-400">या filter मध्ये कोणतेही trades नाहीत.</p>}</div>}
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
