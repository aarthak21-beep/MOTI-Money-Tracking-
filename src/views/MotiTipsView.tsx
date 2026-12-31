import React, { useEffect, useMemo, useState } from 'react';
import { FundamentalAnalysisView } from './FundamentalAnalysisView';
import { Activity, RefreshCw, Search, Info, Star, Bell, BarChart3, Trash2, Download } from 'lucide-react';
import { loadScannerData, saveScannerData, loadNseIndustryMap, deleteScannerSymbol } from '../services/cloudScannerStorage';

type Source = 'Swing' | 'Smart Money';
type Row = {
  date: string; symbol: string; series?: string; close: number; high?: number; low?: number;
  breakout10: boolean; breakout20: boolean; breakout30: boolean; historyCount: number;
  strength10?: number; strength20?: number; strength30?: number; volumeRatio?: number;
  retest: boolean; qualityScore: number; sector?: string; volume?: number; sources: Source[];
};
type Backtest = { signals: number; wins: number; avgReturn: number };
type WalletEntry = { symbol: string; entryPrice: number; entryDate: string; addedAt: string };
type LedgerEntry = { id: string; type: 'deposit' | 'buy' | 'sell'; symbol?: string; qty?: number; price?: number; amount: number; date: string; transferredToTrading?: boolean };
const LEDGER_KEY = 'moti-investment-ledger-v1';
const WALLET_KEY = 'moti-tips-wallet-v1';
const WATCH_KEY = 'moti-tips-watchlist-v1';
const num = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};
const isEquity = (row: Record<string, unknown>) =>
  String(row.series || '').trim().toUpperCase() === 'EQ' &&
  !/(?:ETF|BEES|LIQUID|GILT|GOLD|SILVER|MUTUAL|FUND)/i.test(String(row.symbol || ''));

export const MotiTipsView: React.FC = () => {
  const [showFundamentals, setShowFundamentals] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [updated, setUpdated] = useState('');
  const [sortBy, setSortBy] = useState<'qualityScore' | 'strength30' | 'strength20' | 'strength10' | 'volumeRatio' | 'close' | 'symbol'>('qualityScore');
  const [sortDirection, setSortDirection] = useState<'desc' | 'asc'>('desc');
  const [cloudWalletReady, setCloudWalletReady] = useState(false);
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(WATCH_KEY) || '[]') as string[]; } catch { return []; }
  });
  const [showWatchlist, setShowWatchlist] = useState(false);
  const [wallet, setWallet] = useState<WalletEntry[]>(() => {
    try { return JSON.parse(localStorage.getItem(WALLET_KEY) || '[]') as WalletEntry[]; } catch { return []; }
  });
  const [showWallet, setShowWallet] = useState(true);
  const [ledger, setLedger] = useState<LedgerEntry[]>(() => { try { return JSON.parse(localStorage.getItem(LEDGER_KEY) || '[]'); } catch { return []; } });
  const [kind, setKind] = useState<'deposit' | 'buy' | 'sell'>('deposit');
  const [symbolInput, setSymbolInput] = useState('');
  const [qtyInput, setQtyInput] = useState('1');
  const [priceInput, setPriceInput] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [ledgerDate, setLedgerDate] = useState(new Date().toISOString().slice(0,10));
  const [ledgerMsg, setLedgerMsg] = useState('');
  const [editingLedgerId, setEditingLedgerId] = useState<string | null>(null);

  const [backtest, setBacktest] = useState<Backtest>({ signals: 0, wins: 0, avgReturn: 0 });

  useEffect(() => { localStorage.setItem(WATCH_KEY, JSON.stringify(watchlist)); }, [watchlist]);
  useEffect(() => { localStorage.setItem(WALLET_KEY, JSON.stringify(wallet)); }, [wallet]);
  useEffect(() => { localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger)); }, [ledger]);

  // D1 is the shared source of truth for MOTI Tips wallet, ledger and watchlist.
  // If this is the first cloud save, migrate existing browser data without deleting it.
  useEffect(() => {
    let active = true;
    const loadWalletFromCloud = async () => {
      try {
        const cloud = await loadScannerData<{ wallet?: WalletEntry[]; ledger?: LedgerEntry[]; watchlist?: string[] }>('moti-tips-wallet');
        if (!active) return;
        if (cloud && typeof cloud === 'object') {
          setWallet(Array.isArray(cloud.wallet) ? cloud.wallet : []);
          setLedger(Array.isArray(cloud.ledger) ? cloud.ledger : []);
          setWatchlist(Array.isArray(cloud.watchlist) ? cloud.watchlist : []);
        } else {
          const legacyWallet = (() => { try { return JSON.parse(localStorage.getItem(WALLET_KEY) || '[]') as WalletEntry[]; } catch { return []; } })();
          const legacyLedger = (() => { try { return JSON.parse(localStorage.getItem(LEDGER_KEY) || '[]') as LedgerEntry[]; } catch { return []; } })();
          const legacyWatchlist = (() => { try { return JSON.parse(localStorage.getItem(WATCH_KEY) || '[]') as string[]; } catch { return []; } })();
          setWallet(legacyWallet);
          setLedger(legacyLedger);
          setWatchlist(legacyWatchlist);
          await saveScannerData('moti-tips-wallet', { wallet: legacyWallet, ledger: legacyLedger, watchlist: legacyWatchlist });
        }
        if (active) setCloudWalletReady(true);
      } catch (error) {
        if (active) setErrors(current => [...current, 'MOTI Tips D1 load/migration failed: ' + (error instanceof Error ? error.message : String(error))]);
      }
    };
    void loadWalletFromCloud();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!cloudWalletReady) return;
    const timer = window.setTimeout(() => {
      void saveScannerData('moti-tips-wallet', { wallet, ledger, watchlist }).catch(error => {
        setErrors(current => current.some(item => item.startsWith('MOTI Tips D1 save failed:'))
          ? current : [...current, 'MOTI Tips D1 save failed: ' + (error instanceof Error ? error.message : String(error))]);
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [cloudWalletReady, wallet, ledger, watchlist]);

  const refresh = async () => {
    setLoading(true); setErrors([]);
    const results = await Promise.allSettled([
      loadScannerData<unknown[]>('swing'), loadScannerData<unknown[]>('smart-money')
    ]);
    const names: Source[] = ['Swing', 'Smart Money'];
    const refreshErrors = results.flatMap((result, index) => result.status === 'rejected'
      ? [names[index] + ': ' + (result.reason instanceof Error ? result.reason.message : String(result.reason))] : []);
    let officialIndustryBySymbol: Record<string, string> = {};
    try {
      const classification = await loadNseIndustryMap();
      officialIndustryBySymbol = classification.sectorBySymbol || {};
    } catch (error) {
      refreshErrors.push('NSE Industry classification: ' + (error instanceof Error ? error.message : String(error)));
    }
    setErrors(refreshErrors);
    const merged = new Map<string, Row>();
    results.forEach((result, index) => {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value)) return;
      result.value.forEach(raw => {
        if (!raw || typeof raw !== 'object') return;
        const item = raw as Record<string, unknown>;
        const symbol = String(item.symbol || '').trim().toUpperCase();
        const date = String(item.date || '').trim();
        const close = num(item.close);
        if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date) || close === undefined || !isEquity(item)) return;
        const key = symbol + '|' + date;
        const old = merged.get(key);
        const source = names[index];
        merged.set(key, {
          date, symbol, series: 'EQ', close,
          high: num(item.high) ?? old?.high, low: num(item.low) ?? old?.low,
          breakout10: false, breakout20: false, breakout30: false, historyCount: 0,
          retest: false, qualityScore: 0,
          volume: num(item.volume) ?? old?.volume,
          sector: String(item.sector || item.industry || officialIndustryBySymbol[symbol] || old?.sector || '').trim() || undefined,
          sources: Array.from(new Set([...(old?.sources || []), source]))
        });
      });
    });

    const histories = new Map<string, Row[]>();
    merged.forEach(row => { const h = histories.get(row.symbol) || []; h.push(row); histories.set(row.symbol, h); });
    const latest: Row[] = [];
    histories.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      const current = history[history.length - 1];
      const previous = history.slice(0, -1);
      const strength = (days: number): number | undefined => {
        if (previous.length < days) return undefined;
        const window = previous.slice(-days);
        if (window.some(item => item.high === undefined)) return undefined;
        const ceiling = Math.max(...window.map(item => item.high as number));
        return ceiling > 0 ? (current.close / ceiling - 1) * 100 : undefined;
      };
      const strength10 = strength(10), strength20 = strength(20), strength30 = strength(30);
      const volumeWindow = previous.slice(-20);
      const avgVolume = volumeWindow.length === 20 && volumeWindow.every(item => item.volume !== undefined)
        ? volumeWindow.reduce((sum, item) => sum + (item.volume || 0), 0) / 20 : undefined;
      const volumeRatio = avgVolume && current.volume !== undefined ? current.volume / avgVolume : undefined;
      const resistanceWindow = previous.slice(-10);
      const resistance = resistanceWindow.length === 10 && resistanceWindow.every(item => item.high !== undefined)
        ? Math.max(...resistanceWindow.map(item => item.high as number)) : undefined;
      const retest = resistance !== undefined && current.low !== undefined &&
        current.low <= resistance * 1.02 && current.close >= resistance;
      const breakout10 = strength10 !== undefined && strength10 > 0;
      const breakout20 = strength20 !== undefined && strength20 > 0;
      const breakout30 = strength30 !== undefined && strength30 > 0;
      const bothSources = current.sources.includes('Swing') && current.sources.includes('Smart Money');
      const qualityScore = Math.min(100,
        (breakout10 ? 15 : 0) + (breakout20 ? 15 : 0) + (breakout30 ? 15 : 0) +
        (volumeRatio !== undefined && volumeRatio >= 1.5 ? 20 : 0) +
        (bothSources ? 15 : 0) + (retest ? 20 : 0));
      latest.push({ ...current, historyCount: previous.length, strength10, strength20, strength30,
        volumeRatio, breakout10, breakout20, breakout30, retest, qualityScore });
    });
    let btSignals = 0, btWins = 0, btTotalReturn = 0;
    histories.forEach(history => {
      history.sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 10; i + 5 < history.length; i++) {
        const prior = history.slice(i - 10, i);
        if (prior.some(item => item.high === undefined)) continue;
        const ceiling = Math.max(...prior.map(item => item.high as number));
        const signalClose = history[i].close;
        if (signalClose <= ceiling) continue;
        const forwardClose = history[i + 5].close;
        const ret = (forwardClose / signalClose - 1) * 100;
        btSignals++; btTotalReturn += ret; if (ret > 0) btWins++;
      }
    });
    setBacktest({ signals: btSignals, wins: btWins, avgReturn: btSignals ? btTotalReturn / btSignals : 0 });
    setRows(latest.sort((a, b) => a.close - b.close || a.symbol.localeCompare(b.symbol)));
    if (results.some(result => result.status === 'fulfilled')) setUpdated(new Date().toLocaleString('mr-IN'));
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const visible = useMemo(() => rows
    .filter(row => row.close >= 151 && row.close <= 199)
    .filter(row => row.symbol.includes(query.trim().toUpperCase()))
    .filter(row => !showWatchlist || watchlist.includes(row.symbol))
    .sort((a, b) => {
      const av = sortBy === 'symbol' ? a.symbol : (a[sortBy] ?? Number.NEGATIVE_INFINITY);
      const bv = sortBy === 'symbol' ? b.symbol : (b[sortBy] ?? Number.NEGATIVE_INFINITY);
      const result = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv) : Number(av) - Number(bv);
      return (sortDirection === 'desc' ? -1 : 1) * result || a.symbol.localeCompare(b.symbol);
    }), [rows, query, sortBy, sortDirection, showWatchlist, watchlist]);

  const getHoldLabel = (row: Row) => {
    if (row.qualityScore >= 70 && row.breakout20 && (row.volumeRatio ?? 0) >= 1.5) return 'TOP TECHNICAL CANDIDATE';
    if (row.qualityScore >= 45 && (row.breakout20 || row.retest)) return 'WATCH FOR ENTRY';
    return 'WAIT';
  };
  const buyCandidates = visible.filter(row => getHoldLabel(row) === 'TOP TECHNICAL CANDIDATE').sort((a,b) => b.qualityScore - a.qualityScore);

  const walletRows = useMemo(() => wallet.map(entry => {
    const latest = rows.find(row => row.symbol === entry.symbol);
    const currentPrice = latest?.close ?? entry.entryPrice;
    const pnlPct = entry.entryPrice > 0 ? ((currentPrice / entry.entryPrice) - 1) * 100 : 0;
    return { ...entry, currentPrice, pnlPct, latestDate: latest?.date };
  }).sort((a, b) => b.pnlPct - a.pnlPct), [wallet, rows]);



  const localDateKey = (d: Date) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const cashBalance = ledger.reduce((sum, x) => sum + (x.type === 'deposit' || x.type === 'sell' ? x.amount : -x.amount), 0);
  const deposits = ledger.filter(x => x.type === 'deposit').reduce((s,x) => s + x.amount, 0);
  const buys = ledger.filter(x => x.type === 'buy').reduce((s,x) => s + x.amount, 0);
  const weekKey = (v: string) => { const d = new Date(v + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay()+6)%7)); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };
  const currentWeekKey = weekKey(localDateKey(new Date()));
  const weeklyFund = ledger.filter(x => x.type === 'deposit' && weekKey(x.date) === currentWeekKey).reduce((s,x) => s + x.amount, 0);
  const weeklySpent = ledger.filter(x => x.type === 'buy' && weekKey(x.date) === currentWeekKey).reduce((s,x) => s + x.amount, 0);
  const weeklyFundRemaining = weeklyFund - weeklySpent;
  const holdings = useMemo(() => {
    const m = new Map<string, { qty: number; cost: number }>();
    [...ledger].sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).forEach(x => {
      if (!x.symbol || !x.qty || !x.price) return;
      const v = m.get(x.symbol) || { qty: 0, cost: 0 };
      if (x.type === 'buy') { v.qty += x.qty; v.cost += x.amount; }
      else if (x.type === 'sell') { const sold = Math.min(v.qty, x.qty); const avgCost = v.qty > 0 ? v.cost / v.qty : 0; v.qty -= sold; v.cost = Math.max(0, v.cost - avgCost * sold); }
      if (v.qty > 0) m.set(x.symbol,v); else m.delete(x.symbol);
    });
    return Array.from(m.entries()).filter(([,v]) => v.qty > 0).map(([symbol,v]) => {
      const latest = rows.find(r => r.symbol === symbol);
      const close = latest?.close ?? v.cost/v.qty;
      return { symbol, qty:v.qty, avg:v.cost/v.qty, close, value:close*v.qty, pnl:close*v.qty-v.cost, hasLatestPrice: Boolean(latest), latestDate: latest?.date };
    });
  }, [ledger,rows]);
  const portfolioValue = holdings.reduce((s,x) => s + x.value,0);
  const investedValue = holdings.reduce((s,x) => s + x.avg * x.qty,0);
  const pricedHoldings = holdings.filter(x => x.hasLatestPrice);
  const unrealizedPnl = pricedHoldings.reduce((s,x) => s + x.pnl,0);
  const pricedInvestedValue = pricedHoldings.reduce((s,x) => s + x.avg * x.qty,0);
  const unrealizedPnlPct = pricedInvestedValue > 0 ? unrealizedPnl / pricedInvestedValue * 100 : 0;
  // Mirror Weekly Capital Growth: carry forward the prior target, add this period's deposits,
  // calculate 10% on opening capital + additions, then compare actual capital with final target.
  const currentMonthKey = localDateKey(new Date()).slice(0, 7);
  const monthlyCapitalRows = useMemo(() => {
    const additions = new Map<string, number>();
    ledger.filter(x => x.type === 'deposit').forEach(x => {
      const key = x.date.slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(key)) additions.set(key, (additions.get(key) || 0) + x.amount);
    });
    const validMonths = ledger.map(x => x.date.slice(0, 7)).filter(key => /^\d{4}-\d{2}$/.test(key));
    validMonths.push(currentMonthKey);
    const sortedMonths = validMonths.sort();
    const firstMonth = sortedMonths[0] || currentMonthKey;
    const lastMonth = sortedMonths[sortedMonths.length - 1] || currentMonthKey;
    const months: string[] = [];
    const cursor = new Date(firstMonth + '-01T12:00:00');
    const end = new Date(lastMonth + '-01T12:00:00');
    while (cursor <= end) {
      months.push(cursor.getFullYear() + '-' + String(cursor.getMonth() + 1).padStart(2, '0'));
      cursor.setMonth(cursor.getMonth() + 1);
    }

    const realizedProfitByMonth = new Map<string, number>();
    const inventory = new Map<string, { qty: number; cost: number }>();
    [...ledger].sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).forEach(x => {
      if (!x.symbol || !x.qty || !x.price) return;
      const item = inventory.get(x.symbol) || { qty: 0, cost: 0 };
      if (x.type === 'buy') {
        item.qty += x.qty; item.cost += x.amount; inventory.set(x.symbol, item);
      } else if (x.type === 'sell') {
        const sold = Math.min(item.qty, x.qty);
        const avgCost = item.qty > 0 ? item.cost / item.qty : 0;
        const realizedProfit = Math.max(0, x.amount - avgCost * sold);
        const month = x.date.slice(0, 7);
        realizedProfitByMonth.set(month, (realizedProfitByMonth.get(month) || 0) + realizedProfit);
        item.qty -= sold; item.cost = Math.max(0, item.cost - avgCost * sold);
        if (item.qty > 0) inventory.set(x.symbol, item); else inventory.delete(x.symbol);
      }
    });

    let runningTarget = 0;
    let runningActual = 0;
    return months.map((month, index) => {
      const openingCapital = index === 0 ? 0 : runningTarget;
      const actualOpeningCapital = index === 0 ? 0 : runningActual;
      const addition = additions.get(month) || 0;
      const periodPnl = realizedProfitByMonth.get(month) || 0;
      const targetGrowth = (openingCapital + addition) * 0.10;
      const finalTarget = openingCapital + addition + targetGrowth;
      // Unsold holdings' mark-to-market losses are not deducted; only booked sell profit is added.
      const actualCapital = actualOpeningCapital + addition + periodPnl;
      const aheadShort = actualCapital - finalTarget;
      runningTarget = finalTarget;
      runningActual = actualCapital;
      return { month, openingCapital, addition, targetGrowth, finalTarget, periodPnl, actualCapital, aheadShort };
    });
  }, [ledger, currentMonthKey]);
  const monthlyLatest = monthlyCapitalRows[monthlyCapitalRows.length - 1];
  const resetLedgerForm = () => {
    setEditingLedgerId(null); setKind('deposit'); setLedgerDate(new Date().toISOString().slice(0,10));
    setAmountInput(''); setSymbolInput(''); setQtyInput('1'); setPriceInput('');
  };
  const startEditLedger = (entry: LedgerEntry) => {
    setEditingLedgerId(entry.id); setKind(entry.type); setLedgerDate(entry.date);
    setAmountInput(entry.type === 'deposit' ? String(entry.amount) : '');
    setSymbolInput(entry.symbol || ''); setQtyInput(String(entry.qty || 1));
    setPriceInput(entry.price === undefined ? '' : String(entry.price));
    setLedgerMsg('व्यवहारात बदल करा आणि Update सेव्ह करा.');
  };
  const toggleTradingTransfer = (entryId: string, transferred: boolean) => {
    setLedger(current => current.map(item => item.id === entryId ? { ...item, transferredToTrading: transferred } : item));
  };

  const deleteLedgerEntry = (entry: LedgerEntry) => {
    const label = entry.type === 'deposit' ? 'जमा' : entry.type === 'buy' ? 'खरेदी' : 'विक्री';
    if (!window.confirm(`ही transaction delete करायची का?\n${entry.date} · ${label} · ${money(entry.amount)}\nDelete केल्यावर सर्व संबंधित balances आणि reports पुन्हा calculate होतील.`)) return;
    setLedger(current => current.filter(item => item.id !== entry.id));
    if (editingLedgerId === entry.id) resetLedgerForm();
    setLedgerMsg('Transaction delete झाली. सर्व balances आणि reports पुन्हा calculate झाले.');
  };

  const addLedger = () => {
    const qty = Number(qtyInput), price = Number(priceInput);
    const amount = kind === 'deposit' ? Number(amountInput) : qty * price;
    if (!ledgerDate || !Number.isFinite(amount) || amount <= 0 || (kind !== 'deposit' && (!symbolInput.trim() || !Number.isInteger(qty) || qty <= 0 || price <= 0))) { setLedgerMsg('योग्य रक्कम / शेअर / Quantity / Price भरा.'); return; }
    if (kind === 'sell' && qty > (holdings.find(h => h.symbol === symbolInput.trim().toUpperCase())?.qty || 0)) { setLedgerMsg('Sell Quantity उपलब्ध Holdings पेक्षा जास्त आहे.'); return; }
    if (kind === 'buy') { const active = new Set(holdings.map(h => h.symbol)); if (!active.has(symbolInput.trim().toUpperCase()) && active.size >= 5) { setLedgerMsg('एकावेळी जास्तीत जास्त 5 Active Stocks ठेवता येतील.'); return; } }
    const existing = editingLedgerId ? ledger.find(x => x.id === editingLedgerId) : undefined;
    if (editingLedgerId && !existing) { setLedgerMsg('हा व्यवहार सापडला नाही. पुन्हा Transaction History मधून Edit करा.'); resetLedgerForm(); return; }
    const oldCashEffect = existing ? (existing.type === 'deposit' || existing.type === 'sell' ? existing.amount : -existing.amount) : 0;
    const newCashEffect = kind === 'deposit' || kind === 'sell' ? amount : -amount;
    if (cashBalance - oldCashEffect + newCashEffect < 0) { setLedgerMsg('या बदलानंतर Cash Balance ऋण होईल. आधी Deposit वाढवा किंवा खरेदी कमी करा.'); return; }
    const updated: LedgerEntry = {id: editingLedgerId || String(Date.now()),type:kind,symbol:kind === 'deposit' ? undefined : symbolInput.trim().toUpperCase(),qty:kind === 'deposit' ? undefined : qty,price:kind === 'deposit' ? undefined : price,amount,date:ledgerDate,transferredToTrading: kind === 'deposit' ? (existing?.transferredToTrading || false) : undefined};
    setLedger(old => existing ? old.map(x => x.id === existing.id ? updated : x) : [...old, updated]);
    setLedgerMsg(existing ? 'व्यवहार अपडेट झाला.' : 'व्यवहाराची नोंद सेव्ह झाली.');
    resetLedgerForm();
  };

  const sectorStats = useMemo(() => {
    const groups = new Map<string, { count: number; breakouts: number; score: number }>();
    rows.filter(row => row.close >= 151 && row.close <= 199).forEach(row => {
      if (!row.sector) return;
      const item = groups.get(row.sector) || { count: 0, breakouts: 0, score: 0 };
      item.count++; item.breakouts += Number(row.breakout10 || row.breakout20 || row.breakout30); item.score += row.qualityScore;
      groups.set(row.sector, item);
    });
    return Array.from(groups.entries()).map(([sector, value]) => ({ sector, ...value }))
      .sort((a, b) => b.score / b.count - a.score / a.count);
  }, [rows]);

  const money = (value: number) => '₹' + value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const dateLabel = (value: string) => new Date(value + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const toggleWatch = (symbol: string) => setWatchlist(old => old.includes(symbol) ? old.filter(item => item !== symbol) : [...old, symbol]);
  const addToWallet = (row: Row) => setWallet(old => old.some(item => item.symbol === row.symbol) ? old : [...old, { symbol: row.symbol, entryPrice: row.close, entryDate: row.date, addedAt: new Date().toISOString() }]);
  const removeFromWallet = (symbol: string) => setWallet(old => old.filter(item => item.symbol !== symbol));

  const exportFyersWatchlist = () => {
    // Match the FYERS CSV layout used by the other MOTI scanners and export
    // exactly the shares currently shown in the MOTI Tips list.
    const symbols = Array.from(new Set(visible.map(row => row.symbol.trim().toUpperCase()).filter(Boolean)));
    if (!symbols.length) { window.alert('MOTI Tips मध्ये export करण्यासाठी शेअर्स उपलब्ध नाहीत. आधी डेटा Refresh करा.'); return; }
    if (symbols.length > 500) { window.alert('FYERS मध्ये एका watchlist साठी जास्तीत जास्त 500 शेअर्स import करता येतात. सध्या ' + symbols.length + ' शेअर्स आहेत.'); return; }
    const csv = ['Symbol', ...symbols.map(symbol => 'NSE:' + symbol + '-EQ')]
      .map(value => '"' + value.replace(/"/g, '""') + '"')
      .join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'fyers-moti-tips-shares-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const deleteStock = async (symbol: string) => {
    if (!window.confirm(symbol + ' चा Swing Scanner आणि Smart Money मधील सर्व दिवसांचा इतिहास delete करायचा? ही कृती परत undo करता येणार नाही.')) return;
    setLoading(true);
    try {
      await Promise.all([deleteScannerSymbol('swing', symbol), deleteScannerSymbol('smart-money', symbol)]);
      setRows(old => old.filter(row => row.symbol !== symbol));
      setWatchlist(old => old.filter(item => item !== symbol));
      setErrors(old => old.filter(item => !item.startsWith(symbol + ' delete अयशस्वी:')));
    } catch (error) {
      setErrors(old => [...old, symbol + ' delete अयशस्वी: ' + (error instanceof Error ? error.message : String(error))]);
    } finally {
      setLoading(false);
    }
  };

  if (showFundamentals) return <FundamentalAnalysisView onBack={() => setShowFundamentals(false)} />;

  return <div className="relative mx-auto max-w-7xl space-y-6 overflow-hidden rounded-2xl bg-[#050b14] p-3 text-slate-200 sm:p-5"><div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-emerald-400/10 blur-3xl" /><div className="pointer-events-none absolute right-0 top-64 h-72 w-72 rounded-full bg-cyan-400/10 blur-3xl" /><div className="relative space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-300/15 bg-gradient-to-br from-[#102b2b] via-[#0b1925] to-[#0a1220] p-5 shadow-xl shadow-black/20">
      <div><div className="flex items-center gap-2"><span className="rounded-xl bg-emerald-300/10 p-2.5"><Activity className="h-6 w-6 text-emerald-300" /></span><h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">MOTI <span className="text-emerald-300">Tips</span></h1></div>
        <p className="mt-1 text-sm text-slate-400">Swing + Smart Money डेटामधील ₹१५१ ते ₹१९९ किंमतीचे NSE EQ शेअर्स.</p></div>
      <button onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-emerald-300/25 bg-emerald-300/10 px-4 py-2.5 text-xs font-bold text-emerald-100 shadow-lg transition hover:bg-emerald-300/20 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> डेटा पुन्हा वाचा</button>
    </div>

    <div className="flex flex-wrap gap-2">
      <a href="https://www.screener.in/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-sky-300/25 bg-sky-300/10 px-4 py-2 text-xs font-bold text-sky-100 hover:bg-sky-300/20">📊 Screener.in उघडा ↗</a>
    </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div className="rounded-2xl border border-white/[0.08] bg-gradient-to-br from-[#111f2e] to-[#0a1420] p-4 shadow-lg shadow-black/20 transition hover:-translate-y-0.5 hover:border-emerald-300/20"><p className="text-xs text-slate-400">₹१५१–₹१९९ शेअर्स</p><p className="mt-1 text-2xl font-black text-white">{visible.length}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">Watchlist</p><p className="mt-1 text-2xl font-black text-white">{watchlist.length}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">NSE Industry data</p><p className="mt-1 text-lg font-black text-white">{sectorStats.length ? sectorStats.length + ' sectors' : 'Unavailable'}</p></div>
      <div className="rounded-xl border border-white/10 bg-[#0b1421] p-3"><p className="text-xs text-slate-400">शेवटचे वाचन</p><p className="mt-1 text-sm font-bold text-white">{updated || '—'}</p></div>
    </div>


    <section className="overflow-hidden rounded-2xl border border-emerald-300/20 bg-gradient-to-br from-[#10232b] via-[#0b1724] to-[#0a1220] shadow-2xl shadow-black/30">
      <button onClick={() => setShowWallet(v => !v)} className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-white/[0.03]">
        <div><h2 className="text-sm font-black text-white">MOTI Investment Wallet</h2><p className="mt-1 text-xs text-slate-400">जुना Wallet + Real Buy/Sell व्यवहार, Holdings आणि Portfolio</p></div>
        <span className="text-xs text-emerald-300">{showWallet ? 'Hide −' : 'Open +'}</span>
      </button>
      {showWallet && <div className="space-y-5 border-t border-white/10 bg-black/10 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.045] p-3 shadow-inner"><p className="text-xs text-slate-400">एकूण जमा</p><b className="text-white">{money(deposits)}</b></div>
          <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-xs text-slate-400">एकूण खरेदी</p><b className="text-white">{money(buys)}</b></div>
          <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-xs text-slate-400">Cash Balance</p><b className="text-emerald-300">{money(cashBalance)}</b></div>
          <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-xs text-slate-400">Portfolio Value</p><b className="text-white">{money(portfolioValue)}</b></div>
          <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-xs text-slate-400">या आठवड्याचा Fund</p><b className="text-sky-200">{money(weeklyFund)}</b><p className="mt-1 text-[10px] text-slate-500">Buy: {money(weeklySpent)} · शिल्लक: {money(weeklyFundRemaining)}</p></div>
        </div>
        <section className="rounded-xl border border-cyan-300/20 bg-cyan-300/[0.04] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="text-sm font-black text-white">MONTHLY CAPITAL GROWTH</h3><p className="mt-1 text-[11px] text-slate-400">Weekly Capital Growth प्रमाणे cumulative target · दरमहा 10%</p></div>
            <span className="rounded-lg bg-cyan-300/10 px-3 py-1 text-xs font-bold text-cyan-200">10% Monthly</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-[11px] text-slate-400">Latest Final Target</p><b className="text-cyan-200">{money(monthlyLatest?.finalTarget || 0)}</b></div>
            <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-[11px] text-slate-400">Actual Capital</p><b className="text-white">{money(monthlyLatest?.actualCapital || 0)}</b></div>
            <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-[11px] text-slate-400">Ahead / Short</p><b className={(monthlyLatest?.aheadShort || 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{(monthlyLatest?.aheadShort || 0) >= 0 ? '+' : ''}{money(monthlyLatest?.aheadShort || 0)} {(monthlyLatest?.aheadShort || 0) >= 0 ? 'Ahead' : 'Short'}</b></div>
            <div className="rounded-lg bg-white/[0.04] p-3"><p className="text-[11px] text-slate-400">Current Month Addition</p><b className="text-white">{money(ledger.filter(x => x.type === 'deposit' && x.date.slice(0,7) === currentMonthKey).reduce((s,x) => s+x.amount,0))}</b></div>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[850px] border-collapse text-left text-xs">
              <thead className="text-[10px] uppercase tracking-wide text-slate-400"><tr>{['Month','Previous Capital','Extra Addition','Rate','Target Growth','Final Target','Portfolio P&L','Actual Capital','Ahead / Short'].map(label => <th key={label} className="px-2 py-2 text-right first:text-left">{label}</th>)}</tr></thead>
              <tbody>{monthlyCapitalRows.map((r, index) => <tr key={r.month} className={'border-t transition-colors ' + (r.aheadShort >= 0 ? 'border-emerald-300/30 bg-emerald-300/[0.10] shadow-[inset_3px_0_0_0_rgba(110,231,183,0.9)]' : 'border-white/[0.07]')}>
                <td className="px-2 py-2 font-bold text-cyan-200"><span className="mr-2 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-white/[0.08] px-1 text-[10px] font-black text-slate-300">{index + 1}</span>{r.month}{r.aheadShort >= 0 && <span className="ml-2 inline-flex rounded-full border border-emerald-300/30 bg-emerald-300/15 px-2 py-0.5 text-[9px] font-black tracking-wide text-emerald-200">TARGET ACHIEVED ✓</span>}</td>
                <td className="px-2 py-2 text-right">{money(r.openingCapital)}</td>
                <td className="px-2 py-2 text-right text-cyan-200">{money(r.addition)}</td>
                <td className="px-2 py-2 text-right">10%</td>
                <td className="px-2 py-2 text-right text-emerald-300">{money(r.targetGrowth)}</td>
                <td className="px-2 py-2 text-right font-bold text-cyan-200">{money(r.finalTarget)}</td>
                <td className={'px-2 py-2 text-right '+(r.periodPnl>=0?'text-emerald-300':'text-rose-300')}>{r.periodPnl>=0?'+':''}{money(r.periodPnl)}</td>
                <td className="px-2 py-2 text-right font-bold text-white">{money(r.actualCapital)}</td>
                <td className={'px-2 py-2 text-right font-semibold '+(r.aheadShort>=0?'text-emerald-300':'text-rose-300')}>{r.aheadShort>=0?'+':''}{money(r.aheadShort)} {r.aheadShort>=0?'Ahead':'Short'}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="mt-2 text-[10px] text-slate-500">Portfolio P&amp;L मध्ये closed trades चा realized P&amp;L आणि सध्याच्या holdings चा उपलब्ध scanner-close आधारित unrealized P&amp;L समाविष्ट. Scanner close live quote नाही. P&amp;L एकूण cumulative पद्धतीने पहिल्या महिन्यात दाखवला आहे; पुढील महिन्यांत actual capital carry forward होते.</p>
        </section>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-white/[0.08] bg-gradient-to-br from-white/[0.06] to-white/[0.02] p-4"><p className="text-xs text-slate-400">सध्याची गुंतवणूक (Cost)</p><b className="text-white">{money(investedValue)}</b></div>
          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3"><p className="text-xs text-slate-400">Unrealized P&amp;L · उपलब्ध Close वर</p><b className={unrealizedPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{unrealizedPnl >= 0 ? '+' : ''}{money(unrealizedPnl)} ({unrealizedPnl >= 0 ? '+' : ''}{unrealizedPnlPct.toFixed(2)}%)</b><p className="mt-1 text-[10px] text-slate-500">{pricedHoldings.length}/{holdings.length} Holdings ला scanner price उपलब्ध</p></div>
          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3"><p className="text-xs text-slate-400">Latest मूल्यांकन</p><b className="text-white">{money(portfolioValue)}</b><p className="mt-1 text-[10px] text-slate-500">ज्या शेअरचा नवीन Close नाही, त्यासाठी Avg Buy धरला आहे.</p></div>
        </div>
        <div className="rounded-2xl border border-white/[0.09] bg-[#07111d]/80 p-4 shadow-inner">
          <h3 className="mb-2 text-sm font-bold text-white">{editingLedgerId ? 'व्यवहार Edit करा' : 'नवीन व्यवहार'}</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <select value={kind} onChange={e => setKind(e.target.value as typeof kind)} className="rounded-lg bg-[#07101c] p-2 text-sm text-white"><option value="deposit">पैसे जमा</option><option value="buy">प्रत्यक्ष खरेदी</option><option value="sell">प्रत्यक्ष विक्री</option></select>
            <input type="date" value={ledgerDate} onChange={e => setLedgerDate(e.target.value)} className="rounded-lg bg-[#07101c] p-2 text-sm text-white" />
            {kind === 'deposit' ? <input type="number" min="0.01" value={amountInput} onChange={e => setAmountInput(e.target.value)} placeholder="जमा रक्कम ₹" className="rounded-lg bg-[#07101c] p-2 text-sm text-white" /> : <>
              <input value={symbolInput} onChange={e => setSymbolInput(e.target.value.toUpperCase())} placeholder="NSE Symbol" className="rounded-lg bg-[#07101c] p-2 text-sm text-white" />
              <input type="number" min="0.0001" value={qtyInput} onChange={e => setQtyInput(e.target.value)} placeholder="Quantity" className="rounded-lg bg-[#07101c] p-2 text-sm text-white" />
              <input type="number" min="0.01" value={priceInput} onChange={e => setPriceInput(e.target.value)} placeholder="प्रति शेअर भाव ₹" className="rounded-lg bg-[#07101c] p-2 text-sm text-white" />
            </>}
          </div>
          <div className="mt-3 flex flex-wrap gap-2"><button onClick={addLedger} className="rounded-lg bg-emerald-300 px-4 py-2 text-xs font-bold text-slate-950">{editingLedgerId ? 'Update सेव्ह करा' : 'नोंद सेव्ह करा'}</button>{editingLedgerId && <button onClick={resetLedgerForm} className="rounded-lg border border-white/15 px-4 py-2 text-xs font-semibold text-slate-200">Cancel</button>}</div>
          {ledgerMsg && <p className="mt-2 text-xs text-emerald-300">{ledgerMsg}</p>}
        </div>
        <div><h3 className="mb-2 text-sm font-bold text-white">माझे Holdings · +10%, +12%, +15% आणि +20% Targets</h3>
          {holdings.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-emerald-300/[0.045] [&_th]:font-semibold [&_th]:tracking-wide"><thead className="text-slate-400"><tr><th className="p-2">शेअर</th><th className="p-2">Qty</th><th className="p-2">Avg Buy</th><th className="p-2">Latest Close</th><th className="p-2">+10% Target</th><th className="p-2">+12% Target</th><th className="p-2">+15% Target</th><th className="p-2">+20% Target</th><th className="p-2">Value</th><th className="p-2">P/L</th><th className="p-2">Action</th></tr></thead><tbody>{holdings.map(h => <tr key={h.symbol} className="border-t border-white/[0.06]"><td className="p-2 font-bold text-white">{h.symbol}</td><td className="p-2">{h.qty}</td><td className="p-2">{money(h.avg)}</td><td className="p-2">{money(h.close)}</td><td className="p-2">{money(h.avg * 1.10)}</td><td className="p-2">{money(h.avg * 1.12)}</td><td className="p-2">{money(h.avg * 1.15)}</td><td className="p-2">{money(h.avg * 1.20)}</td><td className="p-2">{money(h.value)}</td><td className={"p-2 font-bold " + (h.pnl >= 0 ? "text-emerald-300" : "text-rose-300")}>{money(h.pnl)}</td><td className="p-2"><button onClick={() => { setKind("sell"); setSymbolInput(h.symbol); setQtyInput(String(h.qty)); setPriceInput(String(h.close)); setShowWallet(true); setLedgerMsg("पूर्ण विक्रीसाठी प्रत्यक्ष Sell Price तपासा आणि नोंद सेव्ह करा."); }} className="rounded-md border border-rose-300/25 px-2 py-1 text-rose-200">Full Exit</button></td></tr>)}</tbody></table></div> : <p className="text-xs text-slate-400">खरेदी नोंदवल्यावर Holdings दिसतील.</p>}
        </div>
        <div><h3 className="mb-2 text-sm font-bold text-white">Transaction History</h3>
          {ledger.length ? [...ledger].sort((a,b) => b.date.localeCompare(a.date)).map(x => <div key={x.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] py-2 text-xs"><span className="text-slate-300">{x.date} · {x.type === 'deposit' ? 'जमा' : x.type === 'buy' ? 'खरेदी' : 'विक्री'} {x.symbol || ''} {x.qty ? '× ' + x.qty : ''}{x.price !== undefined ? ' @ ' + money(x.price) : ''}</span><div className="flex flex-wrap items-center gap-3">{x.type === 'deposit' && <label className="flex items-center gap-1.5 text-[11px] text-slate-300"><input type="checkbox" checked={Boolean(x.transferredToTrading)} onChange={event => toggleTradingTransfer(x.id, event.target.checked)} className="h-4 w-4 accent-emerald-400" />{x.transferredToTrading ? 'Trading ला Transfer झाले' : 'Trading ला Transfer केले?'}</label>}<b className="text-white">{money(x.amount)}</b><button type="button" onClick={() => startEditLedger(x)} className="rounded-md border border-sky-300/25 px-2 py-1 font-semibold text-sky-200 hover:bg-sky-300/10">Edit</button><button type="button" onClick={() => deleteLedgerEntry(x)} className="rounded-md border border-rose-300/25 px-2 py-1 font-semibold text-rose-200 hover:bg-rose-300/10">Delete</button></div></div>) : <p className="text-xs text-slate-400">अजून नोंदी नाहीत.</p>}
        </div>
        <p className="text-[10px] leading-4 text-slate-500">ही Real Buy/Sell नोंदवही आहे. Broker App मध्ये केलेले व्यवहार येथे manually नोंदवा; MOTI मधून थेट ऑर्डर execute होत नाही. Latest Close हा उपलब्ध scanner data आहे, live quote नाही. Brokerage/taxes समाविष्ट नाहीत. डेटा सध्या या browser/device मध्ये localStorage मध्ये सेव्ह होतो; cloud sync नाही. आधीचा Scanner/D1 डेटा बदललेला नाही.</p>
      </div>}
    </section>
    <div className="flex items-start gap-2 rounded-xl border border-sky-300/15 bg-[#0b1421] p-3 text-xs leading-5 text-slate-400">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
      Buy & Hold shortlist हा तांत्रिक momentum filter आहे: Score 70+, 20D breakout आणि 1.5x volume. हा fundamental analysis किंवा खात्रीशीर परताव्याचा दावा नाही. Retest = मागील 10-session high जवळ low आणि close त्या पातळीवर/वर. Alerts हे स्क्रीनवरील संकेत आहेत; push notifications नाहीत. हे auto-buy किंवा वैयक्तिक गुंतवणूक सल्ला नाही; कंपनीचे fundamentals, कर्ज, नफा, liquidity आणि risk स्वतंत्र तपास.
    </div>

    {errors.length > 0 && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100"><p className="font-bold">काही डेटा स्रोत वाचता आले नाहीत</p>{errors.map(error => <p key={error} className="mt-1">{error}</p>)}</div>}

    <div className="flex flex-col gap-2 rounded-2xl border border-white/[0.08] bg-[#0b1724] p-3 shadow-lg sm:flex-row">
      <div className="relative flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="शेअरचे नाव शोधा..." className="w-full rounded-xl border border-white/10 bg-[#0b1421] py-3 pl-10 pr-3 text-sm text-white outline-none focus:border-emerald-300/40" /></div>
      <select value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)} aria-label="Sort stocks" className="rounded-xl border border-white/10 bg-[#0b1421] px-3 py-3 text-sm text-white outline-none">
        <option value="qualityScore">Quality Score</option><option value="strength30">30D Breakout</option><option value="strength20">20D Breakout</option><option value="strength10">10D Breakout</option><option value="volumeRatio">Volume ratio</option><option value="close">Share price</option><option value="symbol">Stock name</option>
      </select>
      <button onClick={() => setSortDirection(value => value === 'desc' ? 'asc' : 'desc')} className="rounded-xl border border-white/10 bg-[#0b1421] px-4 py-3 text-sm font-semibold text-white">{sortDirection === 'desc' ? 'High → Low' : 'Low → High'}</button>
      <button onClick={() => setShowWatchlist(value => !value)} className={`inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold ${showWatchlist ? 'border-amber-300/40 bg-amber-300/10 text-amber-200' : 'border-white/10 bg-[#0b1421] text-white'}`}><Star className="h-4 w-4" /> {showWatchlist ? 'सर्व शेअर्स' : 'Watchlist'}</button>
      <button onClick={exportFyersWatchlist} disabled={rows.length === 0} title="MOTI Tips मधील सर्व शेअर्स FYERS साठी export" className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-300/30 bg-gradient-to-r from-emerald-300/15 to-cyan-300/10 px-4 py-3 text-sm font-bold text-emerald-100 shadow-lg shadow-emerald-950/20 transition hover:border-emerald-200/60 hover:from-emerald-300/25 hover:to-cyan-300/20 disabled:cursor-not-allowed disabled:opacity-40"><Download className="h-4 w-4" />Export All MOTI Tips Shares → FYERS</button>
    </div>

    <section className="rounded-2xl border border-emerald-300/20 bg-gradient-to-br from-[#102b2b] via-[#0d1d29] to-[#0a1420] p-5 shadow-xl shadow-emerald-950/10">
      <div className="flex items-center justify-between gap-2"><div><h2 className="text-sm font-black text-white">Top Buy & Hold Candidates</h2><p className="mt-1 text-xs text-slate-400">Score 70+ · 20D breakout · 1.5x volume</p></div><span className="text-xs text-emerald-300">{buyCandidates.length} candidates</span></div>
      {buyCandidates.length ? <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{buyCandidates.slice(0,6).map(row => <div key={row.symbol} className="rounded-xl border border-emerald-300/15 bg-gradient-to-br from-emerald-300/[0.07] to-white/[0.015] p-4 shadow-lg transition hover:-translate-y-0.5 hover:border-emerald-300/30"><div className="flex items-center justify-between"><b className="text-white">{row.symbol}</b><b className="text-emerald-300">{row.qualityScore}/100</b></div><p className="mt-1 text-xs text-slate-300">{money(row.close)} · 20D breakout · {row.volumeRatio?.toFixed(2)}x volume</p><button onClick={() => { setKind('buy'); setSymbolInput(row.symbol); setPriceInput(String(row.close)); setLedgerMsg('Buy entry तयार आहे. प्रत्यक्ष खरेदी केल्यानंतर Quantity भरून नोंद सेव्ह कर.'); setShowWallet(true); }} className="mt-2 rounded-md border border-emerald-300/30 px-3 py-1 text-xs font-semibold text-emerald-200">Prepare Buy Entry</button></div>)}</div> : <p className="mt-3 text-xs text-slate-400">सध्याच्या डेटामध्ये सर्व निकष पूर्ण करणारा उमेदवार नाही. चुकीचे BUY signals दाखवण्यापेक्षा प्रतीक्षा योग्य.</p>}
    </section>
    <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-b from-[#101e2c] to-[#08121e] shadow-xl shadow-black/25">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><h2 className="text-sm font-bold text-white">Best Buy &amp; Hold Scanner · ₹१५१–₹१९९</h2><span className="text-xs text-slate-400">{visible.length} शेअर्स</span></div>
      {loading ? <div className="p-8 text-center text-sm text-slate-400">Swing आणि Smart Money डेटा वाचत आहे...</div> :
        visible.length === 0 ? <div className="p-8 text-center text-sm text-slate-400">या फिल्टरमध्ये शेअर्स सापडले नाहीत.</div> :
        <>
          <div className="space-y-3 p-3 sm:hidden">{visible.map(row => <article key={row.symbol} className="rounded-xl border border-white/10 bg-gradient-to-br from-[#122536] to-[#0a1420] p-3 shadow-lg">
            <div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex items-center gap-2">{showWatchlist && <span className="rounded-md bg-amber-300/10 px-2 py-0.5 text-[10px] font-black text-amber-200">#{visible.findIndex(item => item.symbol === row.symbol) + 1}</span>}<h3 className="truncate text-base font-black text-white">{row.symbol}</h3><span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] text-slate-400">{dateLabel(row.date)}</span></div><p className="mt-1 text-lg font-black text-emerald-300">{money(row.close)}</p></div><div className="flex shrink-0 items-center gap-2"><button onClick={() => toggleWatch(row.symbol)} aria-label={watchlist.includes(row.symbol) ? 'Remove from watchlist' : 'Add to watchlist'} className={watchlist.includes(row.symbol) ? 'rounded-lg bg-amber-300/10 p-2 text-amber-300' : 'rounded-lg bg-white/[0.05] p-2 text-slate-400'}><Star className="h-4 w-4" fill={watchlist.includes(row.symbol) ? 'currentColor' : 'none'} /></button><span className={`rounded-lg px-2 py-1 text-xs font-black ${row.qualityScore >= 70 ? 'bg-emerald-300/10 text-emerald-300' : row.qualityScore >= 40 ? 'bg-amber-300/10 text-amber-200' : 'bg-white/[0.06] text-slate-300'}`}>{row.qualityScore}/100</span></div></div>
            <p className="mt-2 text-[10px] font-bold tracking-wide text-slate-400">{getHoldLabel(row)}</p>
            <div className="mt-3 grid grid-cols-2 gap-2"><div className="rounded-lg bg-white/[0.04] p-2"><p className="text-[10px] text-slate-500">Breakout</p><div className="mt-1 flex gap-2 text-xs">{(['10D','20D','30D'] as const).map((label,i) => { const ok=[row.breakout10,row.breakout20,row.breakout30][i]; return <span key={label} className={ok ? 'font-bold text-emerald-300' : 'text-slate-500'}>{label}{ok ? ' ✓' : ' —'}</span>; })}</div></div><div className="rounded-lg bg-white/[0.04] p-2"><p className="text-[10px] text-slate-500">Volume ratio</p><p className={`mt-1 text-xs font-bold ${row.volumeRatio !== undefined && row.volumeRatio >= 1.5 ? 'text-emerald-300' : 'text-slate-300'}`}>{row.volumeRatio === undefined ? 'N/A' : row.volumeRatio.toFixed(2)+'x'+(row.volumeRatio >= 1.5 ? ' · SURGE' : '')}</p></div></div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"><span className={row.retest ? 'font-bold text-emerald-300' : 'text-slate-500'}>{row.retest ? 'RETEST ✓' : 'Retest —'}{(row.breakout10 || row.breakout20 || row.breakout30 || (row.volumeRatio ?? 0) >= 1.5) ? ' · Signal' : ''}</span><span className="text-slate-500">{row.sources.join(' + ')}</span></div>
            <div className="mt-3 flex gap-2">{wallet.some(item => item.symbol === row.symbol) ? <span className="flex-1 rounded-lg border border-emerald-300/20 bg-emerald-300/[0.06] px-3 py-2 text-center text-xs font-bold text-emerald-300">In Wallet ✓</span> : <button onClick={() => { setKind('buy'); setSymbolInput(row.symbol); setPriceInput(String(row.close)); setLedgerMsg('Buy entry तयार आहे. प्रत्यक्ष खरेदी केल्यानंतर Quantity भरून नोंद सेव्ह कर.'); setShowWallet(true); }} className="flex-1 rounded-lg bg-emerald-300 px-3 py-2 text-xs font-bold text-slate-950">Buy Entry</button>}<button type="button" onClick={() => void deleteStock(row.symbol)} disabled={loading} className="inline-flex items-center gap-1 rounded-lg border border-rose-300/20 px-3 py-2 text-xs font-semibold text-rose-300 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5"/>Delete</button></div>
          </article>)}</div>
          <div className="hidden overflow-x-auto sm:block"><table className="w-full min-w-[850px] text-left text-xs [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-emerald-300/[0.045] [&_th]:font-semibold [&_th]:tracking-wide">
          <thead className="bg-white/[0.03] text-slate-400"><tr>{showWatchlist && <th className="px-3 py-3">Rank</th>}<th className="px-3 py-3">★</th><th className="px-3 py-3">शेअर / Close</th><th className="px-3 py-3">Wallet</th><th className="px-3 py-3">तारीख</th><th className="px-3 py-3">Score / Status</th><th className="px-3 py-3">Breakout</th><th className="px-3 py-3">Volume alert</th><th className="px-3 py-3">Retest / Alert</th><th className="px-3 py-3">Sources</th><th className="px-3 py-3">Delete</th></tr></thead>
          <tbody>{visible.map((row, index) => <tr key={row.symbol} className="border-t border-white/[0.06]">
            {showWatchlist && <td className="px-3 py-3 font-black text-amber-200">#{index + 1}</td>}<td className="px-3 py-3"><button onClick={() => toggleWatch(row.symbol)} aria-label={watchlist.includes(row.symbol) ? 'Remove from watchlist' : 'Add to watchlist'} className={watchlist.includes(row.symbol) ? 'text-amber-300' : 'text-slate-500'}><Star className="h-4 w-4" fill={watchlist.includes(row.symbol) ? 'currentColor' : 'none'} /></button></td>
            <td className="px-3 py-3"><div className="font-bold text-white">{row.symbol}</div><div className="font-semibold text-emerald-300">{money(row.close)}</div></td>
            <td className="px-3 py-3">{wallet.some(item => item.symbol === row.symbol) ? <span className="font-bold text-emerald-300">In Wallet ✓</span> : <button onClick={() => { setKind('buy'); setSymbolInput(row.symbol); setPriceInput(String(row.close)); setLedgerMsg('Buy entry तयार आहे. प्रत्यक्ष खरेदी केल्यानंतर Quantity भरून नोंद सेव्ह कर.'); setShowWallet(true); }} className="rounded-md border border-emerald-300/30 px-2 py-1 font-semibold text-emerald-200">Buy Entry</button>}</td>
            <td className="px-3 py-3 text-slate-300">{dateLabel(row.date)}</td>
            <td className="px-3 py-3"><span className={row.qualityScore >= 70 ? 'font-black text-emerald-300' : row.qualityScore >= 40 ? 'font-bold text-amber-200' : 'text-slate-300'}>{row.qualityScore}/100</span><div className="mt-1 text-[10px] font-bold text-slate-400">{getHoldLabel(row)}</div></td>
            <td className="px-3 py-3 text-slate-300">{(['10D','20D','30D'] as const).map((label, i) => { const ok = [row.breakout10,row.breakout20,row.breakout30][i]; return <div key={label} className={ok ? 'font-bold text-emerald-300' : 'text-slate-500'}>{label} {ok ? '✓' : '—'}</div>; })}</td>
            <td className="px-3 py-3">{row.volumeRatio === undefined ? <span className="text-slate-500">N/A</span> : <span className={row.volumeRatio >= 1.5 ? 'font-bold text-emerald-300' : 'text-slate-400'}>{row.volumeRatio.toFixed(2)}x {row.volumeRatio >= 1.5 ? 'SURGE' : ''}</span>}</td>
            <td className="px-3 py-3">{row.retest ? <span className="font-bold text-emerald-300">RETEST ✓</span> : <span className="text-slate-500">—</span>}{(row.breakout10 || row.breakout20 || row.breakout30 || (row.volumeRatio ?? 0) >= 1.5) && <div className="mt-1 inline-flex items-center gap-1 text-amber-200"><Bell className="h-3 w-3" /> Signal</div>}</td>
            <td className="px-3 py-3 text-slate-400">{row.sources.join(' + ')}</td>
            <td className="px-3 py-3"><button type="button" onClick={() => void deleteStock(row.symbol)} disabled={loading} className="inline-flex items-center gap-1 rounded-md border border-rose-300/20 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-300/10 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5"/>Delete</button></td>
          </tr>)}</tbody>
        </table></div>
        </>}
    </div>

    <div className="grid gap-4 lg:grid-cols-2">
      <section className="rounded-2xl border border-white/[0.08] bg-gradient-to-br from-[#101f2d] to-[#09131f] p-5 shadow-xl shadow-black/20">
        <div className="mb-2 flex items-center gap-2"><BarChart3 className="h-4 w-4 text-sky-300" /><h3 className="text-sm font-bold text-white">Historical Backtest</h3></div>
        <div className="grid grid-cols-3 gap-2 text-center"><div><p className="text-lg font-black text-white">{backtest.signals}</p><p className="text-[11px] text-slate-400">10D signals</p></div><div><p className="text-lg font-black text-emerald-300">{backtest.signals ? ((backtest.wins / backtest.signals) * 100).toFixed(1) + '%' : '—'}</p><p className="text-[11px] text-slate-400">5-session win rate</p></div><div><p className="text-lg font-black text-white">{backtest.signals ? (backtest.avgReturn > 0 ? '+' : '') + backtest.avgReturn.toFixed(2) + '%' : '—'}</p><p className="text-[11px] text-slate-400">Avg. 5-session return</p></div></div><p className="mt-2 text-[11px] leading-5 text-slate-500">मागील 10 sessions च्या highest high पेक्षा close वर गेलेला signal; पुढील 5 उपलब्ध sessions नंतरचा close-to-close return. Costs/slippage वजा नाहीत; overlapping signals असू शकतात. पुरेसा history नसेल तर संख्या कमी/शून्य दिसेल.</p>
      </section>
      <section className="rounded-xl border border-white/10 bg-[#0b1421] p-4">
        <h3 className="mb-2 text-sm font-bold text-white">Sector / Industry Strength</h3>
        {sectorStats.length ? <div className="space-y-2">{sectorStats.slice(0,8).map(item => <div key={item.sector} className="flex justify-between gap-3 text-xs"><span className="text-slate-300">{item.sector}</span><span className="text-emerald-300">{(item.score / item.count).toFixed(0)} avg score · {item.breakouts}/{item.count} breakouts</span></div>)}</div> : <p className="text-xs leading-5 text-slate-400">NSE च्या अधिकृत index constituent CSV मधील Industry classification वापरली जाते. संबंधित NSE index lists मध्ये नसलेले शेअर्स unclassified राहतील; अंदाजाने classification जोडलेली नाही.</p>}
      </section>
    </div>
  </div></div>;
};
