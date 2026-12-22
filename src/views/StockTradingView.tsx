import React, { useState, useMemo, useEffect } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Plus,
  Search,
  Filter,
  Download,
  Printer,
  Trash2,
  Edit2,
  CheckCircle,
  XCircle,
  AlertCircle,
  DollarSign,
  ArrowUpDown,
  RefreshCw
} from 'lucide-react';
import { StockTrade, UserProfile } from '../types';
import { formatINR, downloadCSV, printFinancialReport } from '../utils/exportUtils';
import { TradingAnalyticsView } from './TradingAnalyticsView';
import { EquityRiskCalculator } from './EquityRiskCalculator';
import { EquityTradeCalendar } from './EquityTradeCalendar';
import { MonthlyTradingReview } from './MonthlyTradingReview';
import { OpenPortfolioAllocation } from './OpenPortfolioAllocation';

interface StockTradingViewProps {
  trades: StockTrade[];
  profile: UserProfile;
  onSaveTrades: (trades: StockTrade[]) => void;
}

// Consolidate duplicate OPEN entries for the same equity into one weighted-average position.
const consolidateOpenPositions = (items: StockTrade[]): StockTrade[] => {
  const result: StockTrade[] = [];
  const openIndexBySymbol = new Map<string, number>();

  for (const trade of items) {
    const symbol = trade.stockName.trim().toUpperCase();
    if (trade.source === 'ZERODHA' || trade.status !== 'OPEN') {
      result.push(trade);
      continue;
    }

    const existingIndex = openIndexBySymbol.get(symbol);
    if (existingIndex === undefined) {
      openIndexBySymbol.set(symbol, result.length);
      result.push({ ...trade, stockName: symbol });
      continue;
    }

    const existing = result[existingIndex];
    const quantity = existing.quantity + trade.quantity;
    const investment = existing.totalInvestment + trade.totalInvestment;
    const averageEntry = quantity > 0 ? investment / quantity : existing.entryPrice;
    result[existingIndex] = {
      ...existing,
      entryPrice: averageEntry,
      quantity,
      totalInvestment: investment,
      currentMarketPrice: trade.currentMarketPrice || existing.currentMarketPrice || averageEntry,
      targetEarnings: trade.targetEarnings ?? existing.targetEarnings,
      notes: [existing.notes, trade.notes].filter(Boolean).join(' | '),
    };
  }

  return result.map((trade, index) => {
    const legacy = trade as StockTrade & { brokerage?: number; otherCharges?: number; chargesKnown?: boolean };
    const { brokerage: _brokerage, otherCharges: _otherCharges, chargesKnown: _chargesKnown, ...cleanTrade } = legacy;
    return {
      ...cleanTrade,
      serialNumber: index + 1,
      ...(trade.status === 'CLOSED' && typeof trade.actualPnl === 'number'
        ? { netPnl: trade.actualPnl, pnlPercentage: trade.totalInvestment > 0 ? trade.actualPnl / trade.totalInvestment * 100 : 0 }
        : {}),
    };
  });
};

export const StockTradingView: React.FC<StockTradingViewProps> = ({
  trades,
  profile,
  onSaveTrades,
}) => {
  const [activeTab, setActiveTab] = useState<'overview' | 'OPEN' | 'CLOSED' | 'tools'>('overview');
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 25;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTrade, setEditingTrade] = useState<StockTrade | null>(null);

  // Form State
  const [entryDate, setEntryDate] = useState('');
  const [tradeType, setTradeType] = useState<'BUY' | 'SELL'>('BUY');
  const [stockName, setStockName] = useState('');
  const [entryPrice, setEntryPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [exitDate, setExitDate] = useState('');
  const [exitPrice, setExitPrice] = useState('');
  const [targetEarnings, setTargetEarnings] = useState('');
  const [tradeStatus, setTradeStatus] = useState<'OPEN' | 'CLOSED'>('OPEN');
  const [currentMarketPrice, setCurrentMarketPrice] = useState('');
  const [notes, setNotes] = useState('');
  const [strategy, setStrategy] = useState('');
  type WeeklyFundEntry = { id: string; amount: number; date: string };
  const WEEKLY_FUND_KEY = 'moti-equity-weekly-fund-v1';
  const [weeklyFundEntries, setWeeklyFundEntries] = useState<WeeklyFundEntry[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(WEEKLY_FUND_KEY) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  });
  const [weeklyFundAmount, setWeeklyFundAmount] = useState('1500');
  const [weeklyFundDate, setWeeklyFundDate] = useState(() => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  });
  const WEEKLY_TARGET_PERCENT = 3;

  useEffect(() => {
    localStorage.setItem(WEEKLY_FUND_KEY, JSON.stringify(weeklyFundEntries));
  }, [weeklyFundEntries]);

  // One-time cleanup on load: legacy duplicate OPEN entries become one weighted-average position.
  useEffect(() => {
    const consolidated = consolidateOpenPositions(trades);
    const changed = consolidated.length !== trades.length ||
      consolidated.some((trade, index) =>
        trade.id !== trades[index]?.id ||
        trade.quantity !== trades[index]?.quantity ||
        trade.entryPrice !== trades[index]?.entryPrice ||
        trade.totalInvestment !== trades[index]?.totalInvestment ||
        (trade.status === 'CLOSED' && trade.actualPnl !== undefined && trade.netPnl !== trade.actualPnl) ||
        ['brokerage', 'otherCharges', 'chargesKnown'].some((field) => Object.prototype.hasOwnProperty.call(trade, field))
      );
    if (changed) onSaveTrades(consolidated);
  }, [trades, onSaveTrades]);

  // Parse the app's DD-MM-YYYY dates using local calendar values (not UTC).
  const isTradeFromToday = (value?: string) => {
    if (!value) return false;
    const [day, month, year] = value.split('-').map(Number);
    if (!day || !month || !year) return false;
    const now = new Date();
    return day === now.getDate() && month === now.getMonth() + 1 && year === now.getFullYear();
  };

  const dateToIso = (value?: string) => {
    if (!value) return '';
    const [day, month, year] = value.split('-');
    return day && month && year ? year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0') : '';
  };
  const mondayKey = (isoDate: string) => {
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(isoDate)) return '';
    const date = new Date(isoDate + 'T12:00:00');
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  };
  const todayIso = (() => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  })();
  const currentWeekKey = mondayKey(todayIso);
  const thisWeekFundEntries = weeklyFundEntries.filter(entry => mondayKey(entry.date) === currentWeekKey);
  const thisWeekFund = thisWeekFundEntries.reduce((sum, entry) => sum + entry.amount, 0);
  const thisWeekTarget = thisWeekFund * WEEKLY_TARGET_PERCENT / 100;
  const thisWeekClosedTrades = trades.filter(trade =>
    trade.status === 'CLOSED' && mondayKey(dateToIso(trade.exitDate)) === currentWeekKey
  );
  const thisWeekRealizedPnl = thisWeekClosedTrades.reduce(
    (sum, trade) => sum + (Number(trade.netPnl ?? trade.actualPnl) || 0), 0
  );
  const targetProgress = thisWeekTarget > 0 ? thisWeekRealizedPnl / thisWeekTarget * 100 : 0;
  const targetRemaining = thisWeekTarget - thisWeekRealizedPnl;
  const addWeeklyFund = () => {
    const amount = Number(weeklyFundAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !weeklyFundDate) return;
    setWeeklyFundEntries(old => [...old, { id: String(Date.now()), amount, date: weeklyFundDate }]);
    setWeeklyFundAmount('1500');
  };

  // Performance analytics
  const metrics = useMemo(() => {
    let openInvestment = 0;
    let closedInvestment = 0;
    let realizedGrossPnl = 0;
    let realizedNetPnl = 0;
    let unrealizedGrossPnl = 0;
    let unrealizedNetPnl = 0;
    let winCount = 0;
    let lossCount = 0;
    let bestTrade: StockTrade | null = null;
    let worstTrade: StockTrade | null = null;

    for (const t of trades) {
      if (t.status === 'OPEN') {
        openInvestment += t.totalInvestment;
        if (t.currentMarketPrice && t.currentMarketPrice > 0) {
          const gross = (t.currentMarketPrice - t.entryPrice) * t.quantity;
          unrealizedGrossPnl += gross;
          unrealizedNetPnl += gross;
        }
      } else {
        closedInvestment += t.totalInvestment;
        const net = Number(t.actualPnl ?? t.netPnl) || 0;
        const gross = t.actualPnl || 0;
        realizedGrossPnl += gross;
        realizedNetPnl += net;
        if (net > 0) winCount++;
        else if (net < 0) lossCount++;

        if (!bestTrade || net > (Number(bestTrade.actualPnl ?? bestTrade.netPnl) || 0)) {
          bestTrade = t;
        }
        // Worst Trade should only represent an actual losing trade.
        if (net < 0 && (!worstTrade || net < (Number(worstTrade.actualPnl ?? worstTrade.netPnl) || 0))) {
          worstTrade = t;
        }
      }
    }

    const totalClosed = winCount + lossCount;
    const winRate = totalClosed > 0 ? (winCount / totalClosed) * 100 : 0;

    return {
      openInvestment,
      closedInvestment,
      realizedGrossPnl,
      realizedNetPnl,
      unrealizedGrossPnl,
      unrealizedNetPnl,
      winCount,
      lossCount,
      winRate,
      bestTrade,
      worstTrade,
    };
  }, [trades]);

  // Open tab shows one weighted-average position per equity symbol, regardless of exchange.
  // Overview and Closed Trades retain the original individual execution-lot records.
  const filteredTrades = useMemo(() => {
    const matchesSearch = (t: StockTrade) =>
      t.stockName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      t.entryDate.includes(searchTerm) ||
      (t.notes && t.notes.toLowerCase().includes(searchTerm.toLowerCase()));

    if (activeTab === 'OPEN') {
      const openRows = trades.filter((t) => t.status === 'OPEN');
      return openRows.filter(matchesSearch);
    }

    return trades.filter((t) => {
      const matchesTab = activeTab === 'overview' || activeTab === 'tools' || t.status === activeTab;
      // The main Trade History overview is today's activity only. Full history
      // remains stored and is still used by analytics.
      const matchesToday = activeTab !== 'overview' || isTradeFromToday(t.entryDate) || isTradeFromToday(t.exitDate);
      return matchesTab && matchesToday && matchesSearch(t);
    });
  }, [trades, activeTab, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredTrades.length / pageSize));
  const pageTrades = filteredTrades.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchTerm]);

  // Open Add/Edit Modal
  const handleOpenModal = (trade?: StockTrade) => {
    if (trade) {
      setEditingTrade(trade);
      setEntryDate(trade.entryDate);
      setTradeType(trade.tradeType || 'BUY');
      setStockName(trade.stockName);
      setEntryPrice(String(trade.entryPrice));
      setQuantity(String(trade.quantity));
      setExitDate(trade.exitDate || '');
      setExitPrice(trade.exitPrice ? String(trade.exitPrice) : '');
      setTargetEarnings(trade.targetEarnings ? String(trade.targetEarnings) : '');
      setTradeStatus(trade.status);
      setCurrentMarketPrice(trade.currentMarketPrice ? String(trade.currentMarketPrice) : '');
      setNotes(trade.notes || '');
      setStrategy(trade.strategy || '');
    } else {
      const today = new Date();
      const formatted = `${String(today.getDate()).padStart(2, '0')}-${String(
        today.getMonth() + 1
      ).padStart(2, '0')}-${today.getFullYear()}`;
      setEditingTrade(null);
      setEntryDate(formatted);
      setTradeType('BUY');
      setStockName('');
      setEntryPrice('');
      setQuantity('');
      setExitDate('');
      setExitPrice('');
      setTargetEarnings('');
      setTradeStatus('OPEN');
      setCurrentMarketPrice('');
      setNotes('');
      setStrategy('');
    }
    setIsModalOpen(true);
  };

  // Save BUY entries as holdings; SELL entries reduce holdings and create a realized trade.
  const handleSaveTrade = (e: React.FormEvent) => {
    e.preventDefault();
    const ep = Number(entryPrice);
    const qty = Number(quantity);
    const symbol = stockName.trim().toUpperCase();

    if (!symbol || !Number.isFinite(ep) || ep <= 0 || !Number.isInteger(qty) || qty <= 0) {
      window.alert('Enter a valid stock name, positive price and whole-share quantity.');
      return;
    }

    // A saved SELL changes the holding balance. Editing it in place could desync
    // inventory, so require deleting and re-entering it instead.
    if (editingTrade && (editingTrade.tradeType === 'SELL' || tradeType === 'SELL')) {
      window.alert('To change a saved SELL, delete that sell record and enter it again.');
      return;
    }

    const totalInvestment = ep * qty;
    const cmp = currentMarketPrice ? Number(currentMarketPrice) : ep;

    if (!editingTrade && tradeType === 'SELL') {
      const openPositions = trades.filter(
        (trade) => trade.status === 'OPEN' && trade.stockName.trim().toUpperCase() === symbol
      );
      const availableQty = openPositions.reduce((sum, trade) => sum + trade.quantity, 0);

      if (availableQty <= 0) {
        window.alert(`No open ${symbol} shares found. Add a BUY trade first.`);
        return;
      }
      if (qty > availableQty) {
        window.alert(`You have only ${availableQty} ${symbol} shares available to sell.`);
        return;
      }

      const totalCost = openPositions.reduce(
        (sum, trade) => sum + (trade.totalInvestment || trade.entryPrice * trade.quantity), 0
      );
      const averageCost = totalCost / availableQty;
      const remainingQty = availableQty - qty;
      const sellPnl = (ep - averageCost) * qty;
      const sellRecord: StockTrade = {
        id: `trade_${Date.now()}`,
        serialNumber: trades.length + 1,
        // Keep the original BUY date on the realized SELL record; exitDate is the SELL date.
        entryDate: openPositions[0].entryDate,
        tradeType: 'SELL',
        stockName: symbol,
        entryPrice: averageCost,
        quantity: qty,
        totalInvestment: averageCost * qty,
        exitDate: entryDate,
        exitPrice: ep,
        actualPnl: sellPnl,
        netPnl: sellPnl,
        pnlPercentage: averageCost > 0 ? (sellPnl / (averageCost * qty)) * 100 : 0,
        status: 'CLOSED',
        currentMarketPrice: ep,
      };

      const openIds = new Set(openPositions.map((trade) => trade.id));
      const retained = trades.filter((trade) => !openIds.has(trade.id));
      if (remainingQty > 0) {
        const primary = openPositions[0];
        retained.push({
          ...primary,
          quantity: remainingQty,
          entryPrice: averageCost,
          totalInvestment: averageCost * remainingQty,
          currentMarketPrice: primary.currentMarketPrice || averageCost,
        });
      }
      retained.push(sellRecord);
      onSaveTrades(retained.map((trade, index) => ({ ...trade, serialNumber: index + 1 })));
      setIsModalOpen(false);
      return;
    }

    const target = targetEarnings ? Number(targetEarnings) : undefined;
    let actualPnl: number | undefined;
    let netPnl: number | undefined;
    let pnlPercentage: number | undefined;
    const isClosed = tradeStatus === 'CLOSED' && Number(exitPrice) > 0;

    if (isClosed) {
      actualPnl = (Number(exitPrice) - ep) * qty;
      netPnl = actualPnl;
      pnlPercentage = totalInvestment > 0 ? (netPnl / totalInvestment) * 100 : 0;
    }

    if (editingTrade) {
      const updated = trades.map((t) =>
        t.id === editingTrade.id
          ? {
              ...t,
              entryDate,
              tradeType: 'BUY' as const,
              stockName: symbol,
              entryPrice: ep,
              quantity: qty,
              totalInvestment,
              exitDate: isClosed ? exitDate || entryDate : undefined,
              exitPrice: isClosed ? Number(exitPrice) : undefined,
              targetEarnings: target,
              actualPnl,
              netPnl,
              pnlPercentage,
              status: isClosed ? ('CLOSED' as const) : ('OPEN' as const),
              currentMarketPrice: cmp,
              notes,
              strategy: strategy || undefined,
            }
          : t
      );
      onSaveTrades(updated);
    } else {
      const newTrade: StockTrade = {
        id: `trade_${Date.now()}`,
        serialNumber: trades.length + 1,
        entryDate,
        tradeType: 'BUY',
        stockName: symbol,
        entryPrice: ep,
        quantity: qty,
        totalInvestment,
        exitDate: isClosed ? exitDate || entryDate : undefined,
        exitPrice: isClosed ? Number(exitPrice) : undefined,
        targetEarnings: target,
        actualPnl,
        netPnl,
        pnlPercentage,
        status: isClosed ? ('CLOSED' as const) : ('OPEN' as const),
        currentMarketPrice: cmp,
        notes,
        strategy: strategy || undefined,
      };
      if (newTrade.status === 'OPEN') {
        const existingIndex = trades.findIndex(
          (trade) => trade.status === 'OPEN' && trade.stockName.trim().toUpperCase() === symbol
        );

        if (existingIndex >= 0) {
          const existing = trades[existingIndex];
          const combinedQuantity = existing.quantity + newTrade.quantity;
          const combinedInvestment = existing.totalInvestment + newTrade.totalInvestment;
          const weightedAverageEntry = combinedQuantity > 0 ? combinedInvestment / combinedQuantity : ep;
          const updated = trades.map((trade, index) => index === existingIndex
            ? {
                ...trade,
                entryPrice: weightedAverageEntry,
                quantity: combinedQuantity,
                totalInvestment: combinedInvestment,
                currentMarketPrice: currentMarketPrice ? cmp : (trade.currentMarketPrice || weightedAverageEntry),
                targetEarnings: target ?? trade.targetEarnings,
                notes: [trade.notes, notes].filter(Boolean).join(' | '),
              }
            : trade
          );
          onSaveTrades(updated.map((trade, index) => ({ ...trade, serialNumber: index + 1 })));
        } else {
          onSaveTrades([...trades, newTrade]);
        }
      } else {
        onSaveTrades([...trades, newTrade]);
      }
    }

    setIsModalOpen(false);
  };

  // Delete trade with confirmation
  const handleDeleteTrade = (id: string, name: string) => {
    if (window.confirm(`Are you sure you want to delete the trade for ${name}?`)) {
      const updated = trades
        .filter((t) => t.id !== id)
        .map((t, idx) => ({ ...t, serialNumber: idx + 1 }));
      onSaveTrades(updated);
    }
  };

  // Quick Close Trade from Table
  const handleQuickClose = (trade: StockTrade) => {
    const exitVal = prompt(
      `Enter Exit Price for ${trade.stockName} (Entry: ₹${trade.entryPrice}):`,
      String(trade.currentMarketPrice || trade.entryPrice)
    );
    if (!exitVal || isNaN(Number(exitVal))) return;

    const xp = Number(exitVal);
    const today = new Date();
    const formatted = `${String(today.getDate()).padStart(2, '0')}-${String(
      today.getMonth() + 1
    ).padStart(2, '0')}-${today.getFullYear()}`;

    const gross = (xp - trade.entryPrice) * trade.quantity;
    const net = gross;
    const pct = trade.totalInvestment > 0 ? (net / trade.totalInvestment) * 100 : 0;

    const updated = trades.map((t) =>
      t.id === trade.id
        ? {
            ...t,
            status: 'CLOSED' as const,
            exitDate: formatted,
            exitPrice: xp,
            actualPnl: gross,
            netPnl: net,
            pnlPercentage: pct,
          }
        : t
    );
    onSaveTrades(updated);
  };

  // Export CSV
  const handleExportCSV = () => {
    const headers = [
      'S.No',
      'Entry Date',
      'Stock Name',
      'Entry Price',
      'Quantity',
      'Total Investment',
      'Exit Date',
      'Exit Price',
      'Target Earnings',
      'Gross P&L',
      'Net P&L',
      'P&L %',
      'Status',
      'Notes',
    ];

    const rows = filteredTrades.map((t) => [
      t.serialNumber,
      t.entryDate,
      t.stockName,
      t.entryPrice,
      t.quantity,
      t.totalInvestment,
      t.exitDate || '-',
      t.exitPrice || '-',
      t.targetEarnings || '-',
      t.actualPnl !== undefined ? t.actualPnl : '-',
      t.netPnl !== undefined ? t.netPnl : '-',
      t.pnlPercentage !== undefined ? `${t.pnlPercentage.toFixed(2)}%` : '-',
      t.status,
      t.notes || '',
    ]);

    downloadCSV('MOTI_Stock_Trades_Ledger', headers, rows);
  };

  return (
    <div className="moti-dashboard space-y-6 pb-12">
      {/* Header Bar */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center border-b border-[#1e2e4f] pb-4">
        <div>
          <div className="flex items-center space-x-2">
            <h1 className="text-2xl font-black text-white sm:text-3xl">EQUITY TRADING JOURNAL</h1>
            <span className="rounded bg-emerald-300/10 px-2 py-0.5 text-xs font-bold text-cyan-300 border border-cyan-300/20">
              EQUITY ONLY
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            NSE/BSE equity cash executions · F&O excluded.
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={handleExportCSV}
            className="flex items-center space-x-1.5 rounded-xl border border-[#1e2e4f] bg-[#0d1527] px-3 py-2 text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-500 transition-colors cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">Export CSV</span>
          </button>
          <button
            onClick={() => printFinancialReport('Stock Trading Ledger')}
            className="flex items-center space-x-1.5 rounded-xl border border-[#1e2e4f] bg-[#0d1527] px-3 py-2 text-xs font-semibold text-slate-300 hover:text-white hover:border-slate-500 transition-colors cursor-pointer"
          >
            <Printer className="h-4 w-4" />
            <span className="hidden sm:inline">Print PDF</span>
          </button>
          <button
            onClick={() => handleOpenModal()}
            className="flex items-center space-x-1.5 rounded-xl bg-gradient-to-r from-emerald-300 to-cyan-300 px-4 py-2 text-xs font-bold text-slate-950 shadow-lg shadow-emerald-400/15 hover:from-emerald-200 hover:to-cyan-200 transition-all cursor-pointer"
          >
            <Plus className="h-4 w-4 stroke-[3]" />
            <span>New Trade</span>
          </button>
        </div>
      </div>

      {activeTab === 'OPEN' && (
        <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] px-4 py-3">
          <p className="text-sm font-bold text-white">Open Positions</p>
          <p className="mt-1 text-xs text-slate-400">Only currently held Equity Delivery positions. Close or edit a position from its row.</p>
        </div>
      )}
      {activeTab === 'CLOSED' && (
        <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] px-4 py-3">
          <p className="text-sm font-bold text-white">Closed Trades</p>
          <p className="mt-1 text-xs text-slate-400">Your completed trades and realized performance history.</p>
        </div>
      )}
      {activeTab !== 'tools' && (
        <div className="relative w-full sm:max-w-sm">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Search stock, date, notes..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full rounded-xl border border-[#1e2e4f] bg-[#0d1527] pl-9 pr-4 py-2.5 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-300"
          />
        </div>
      )}

      {activeTab === 'overview' && (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        <div className="rounded-2xl border border-emerald-500/30 bg-[#0d1527] p-3.5">
          <span className="text-[11px] font-semibold text-slate-400">Realized P&L</span>
          <div
            className={`mt-1 text-lg font-black ${
              metrics.realizedNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {metrics.realizedNetPnl >= 0 ? '+' : ''}₹{formatINR(metrics.realizedNetPnl)}
          </div>
          <p className="text-[10px] text-slate-500">Gross P&L: ₹{formatINR(metrics.realizedGrossPnl)}</p>
        </div>

        <div className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-3.5">
          <span className="text-[11px] font-semibold text-slate-400">Open Capital</span>
          <div className="mt-1 text-lg font-black text-cyan-300">
            ₹{formatINR(metrics.openInvestment)}
          </div>
          <p className="text-[10px] text-slate-500">Across open holdings</p>
        </div>

        <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-3.5">
          <span className="text-[11px] font-semibold text-slate-400">Unrealized P&L</span>
          <div
            className={`mt-1 text-lg font-black ${
              metrics.unrealizedNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {metrics.unrealizedNetPnl >= 0 ? '+' : ''}₹{formatINR(metrics.unrealizedNetPnl)}
          </div>
          <p className="text-[10px] text-slate-500">Based on CMP</p>
        </div>

        <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-3.5">
          <span className="text-[11px] font-semibold text-slate-400">Win Rate %</span>
          <div className="mt-1 text-lg font-black text-white">
            {metrics.winRate.toFixed(1)}%
          </div>
          <p className="text-[10px] text-slate-500">
            {metrics.winCount} W / {metrics.lossCount} L
          </p>
        </div>

        <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-3.5">
          <span className="text-[11px] font-semibold text-slate-400">Best Trade</span>
          <div className="mt-1 text-xs font-bold text-emerald-400 truncate">
            {metrics.bestTrade ? `${metrics.bestTrade.stockName} (+₹${formatINR(metrics.bestTrade.netPnl || 0)})` : 'None'}
          </div>
          <p className="text-[10px] text-slate-500">
            {metrics.bestTrade?.pnlPercentage ? `+${metrics.bestTrade.pnlPercentage.toFixed(1)}%` : '-'}
          </p>
        </div>

        <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-3.5">
          <span className="text-[11px] font-semibold text-slate-400">Worst Trade</span>
          <div className="mt-1 text-xs font-bold text-rose-400 truncate">
            {metrics.worstTrade ? `${metrics.worstTrade.stockName} (₹${formatINR(metrics.worstTrade.netPnl || 0)})` : 'None'}
          </div>
          <p className="text-[10px] text-slate-500">
            {metrics.worstTrade?.pnlPercentage ? `${metrics.worstTrade.pnlPercentage.toFixed(1)}%` : '-'}
          </p>
        </div>
      </div>
      )}

      {activeTab === 'overview' && (
        <section className="space-y-4 rounded-2xl border border-emerald-300/20 bg-gradient-to-br from-[#102b2b] via-[#0b1925] to-[#0a1220] p-4 shadow-xl shadow-black/20 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-300">Weekly fund discipline</div>
              <h2 className="mt-1 text-lg font-black text-white">WEEKLY FUND & 3% TARGET</h2>
              <p className="mt-1 text-xs text-slate-400">या आठवड्यात जमा केलेल्या Fund वर 3% target. फक्त closed trades चा realized Net P&L मोजला जातो.</p>
            </div>
            <span className="rounded-full border border-emerald-300/20 bg-emerald-300/10 px-3 py-1 text-[10px] font-bold text-emerald-200">Mon – Sun</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">या आठवड्याचा Fund</p><p className="mt-1 text-xl font-black text-white">₹{formatINR(thisWeekFund)}</p></div>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">3% Weekly Target</p><p className="mt-1 text-xl font-black text-cyan-300">₹{formatINR(thisWeekTarget)}</p></div>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">या आठवड्याचा Net P&L</p><p className={`mt-1 text-xl font-black ${thisWeekRealizedPnl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{thisWeekRealizedPnl >= 0 ? '+' : '-'}₹{formatINR(Math.abs(thisWeekRealizedPnl))}</p></div>
            <div className="rounded-xl border border-white/10 bg-black/20 p-3"><p className="text-[10px] text-slate-400">{targetRemaining <= 0 && thisWeekTarget > 0 ? 'Target Status' : 'Target बाकी'}</p><p className={`mt-1 text-xl font-black ${targetRemaining <= 0 && thisWeekTarget > 0 ? 'text-emerald-300' : 'text-amber-300'}`}>{thisWeekTarget > 0 ? (targetRemaining <= 0 ? 'Completed' : '₹' + formatINR(targetRemaining)) : 'Fund add करा'}</p></div>
          </div>
          <div>
            <div className="mb-1.5 flex justify-between text-[10px] text-slate-400"><span>Weekly target progress</span><span>{thisWeekTarget > 0 ? targetProgress.toFixed(1) + '%' : '0%'}</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-300 transition-all" style={{ width: Math.max(0, Math.min(100, targetProgress)) + '%' }} /></div>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <label className="text-[10px] font-semibold text-slate-400">ADD WEEKLY FUND (₹)<input type="number" min="1" step="0.01" value={weeklyFundAmount} onChange={e => setWeeklyFundAmount(e.target.value)} placeholder="1500" className="mt-1 w-full rounded-lg border border-[#263858] bg-[#070d18] px-3 py-2.5 text-sm font-bold text-white outline-none focus:border-emerald-300" /></label>
            <label className="text-[10px] font-semibold text-slate-400">DEPOSIT DATE<input type="date" value={weeklyFundDate} onChange={e => setWeeklyFundDate(e.target.value)} className="mt-1 w-full rounded-lg border border-[#263858] bg-[#070d18] px-3 py-2.5 text-sm font-bold text-white [color-scheme:dark] outline-none focus:border-emerald-300" /></label>
            <button type="button" onClick={addWeeklyFund} className="self-end rounded-lg bg-emerald-300 px-4 py-2.5 text-xs font-black text-slate-950 transition hover:bg-emerald-200">+ Add Fund</button>
          </div>
          {thisWeekFundEntries.length > 0 && <div className="flex flex-wrap gap-2 text-[10px] text-slate-400"><span className="font-bold text-slate-300">या आठवड्यातील deposits:</span>{thisWeekFundEntries.map(entry => <span key={entry.id} className="rounded-lg border border-white/10 bg-black/20 px-2 py-1">₹{formatINR(entry.amount)} · {entry.date}</span>)}</div>}
          <p className="text-[10px] leading-relaxed text-slate-500">उदाहरण: ₹1,500 Fund × 3% = ₹45 target. पुढील आठवड्यात जमा केलेल्या रकमेवर नवीन target आपोआप मोजला जाईल. Open positions चा unrealized P&L target मध्ये धरलेला नाही. Fund नोंदी या browser/device च्या local storage मध्ये सेव्ह होतात; broker/bank शी sync होत नाहीत. हा target tracker आहे, guaranteed return नाही.</p>
        </section>
      )}

      {/* Equity Trading workspace navigation - placed directly above the trade ledger */}
      <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-2.5 shadow-lg shadow-black/10">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-3">
          {([
            { id: 'overview', label: 'Overview', count: trades.length },
            { id: 'OPEN', label: 'Open Positions', count: trades.filter((t) => t.status === 'OPEN').length },
            { id: 'CLOSED', label: 'Closed Trades', count: trades.filter((t) => t.status === 'CLOSED').length },
            { id: 'tools', label: 'Reports & Tools' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[58px] rounded-xl border px-3 py-2.5 text-left transition-all focus:outline-none focus:ring-2 focus:ring-emerald-300/60 ${activeTab === tab.id ? 'border-emerald-300 bg-emerald-300 text-[#04110d] shadow-md shadow-emerald-400/10' : 'border-[#1e2e4f] bg-[#070d18] text-slate-300 hover:border-slate-500 hover:bg-[#131f38] hover:text-white'}`}
            >
              <span className="block text-xs font-bold leading-tight">{tab.label}</span>
              {'count' in tab && <span className={`mt-1 block text-[10px] ${activeTab === tab.id ? 'text-slate-700' : 'text-slate-500'}`}>{tab.count} records</span>}
            </button>
          ))}
        </div>
      </div>

      {activeTab !== 'tools' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black uppercase tracking-wide text-white">
              {activeTab === 'OPEN' ? 'Current Holdings' : activeTab === 'CLOSED' ? 'Trade History' : 'All Trades'}
            </h2>
            <span className="text-[10px] text-slate-500">{filteredTrades.length} shown</span>
          </div>
      {/* Trade ledger */}
      <div className="max-h-[72vh] overflow-auto rounded-2xl border border-[#1e2e4f] bg-[#0d1527] shadow-xl">
        <table className="w-full text-left border-collapse min-w-[1250px]">
          <thead className="sticky top-0 z-20">
            <tr className="border-b border-[#1e2e4f] bg-[#0a101f] text-[11px] font-bold text-slate-400 uppercase tracking-wider">
              <th className="py-3 px-3">Sr No.</th>
              <th className="py-3 px-3">Date</th>
              <th className="py-3 px-3">Stock</th>
              <th className="py-3 px-3 text-right">Entry</th>
              <th className="py-3 px-3 text-right">Qty</th>
              <th className="py-3 px-3 text-right">Investment</th>
              <th className="py-3 px-3">Exit Date</th>
              <th className="py-3 px-3 text-right">Exit</th>
              <th className="py-3 px-3 text-right">CMI</th>
              <th className="py-3 px-3 text-right">Target Earn</th>
              <th className="py-3 px-3 text-right">Net P&amp;L</th>
              <th className="py-3 px-3 text-right">Total P&amp;L</th>
              <th className="py-3 px-3 text-right">%</th>
              <th className="py-3 px-3 text-center">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1e2e4f]/50 text-xs">
            {filteredTrades.length === 0 ? (
              <tr><td colSpan={14} className="py-8 text-center text-slate-500">No stock trades yet. Add your first trade.</td></tr>
            ) : (
              filteredTrades.map((t) => {
                const closed = t.status === 'CLOSED' && Number(t.exitPrice) > 0;
                const exit = closed ? Number(t.exitPrice) : 0;
                const targetEarn = closed ? exit - t.entryPrice : 0;
                const grossPnl = closed ? (exit - t.entryPrice) * t.quantity : 0;
                const pnl = closed ? grossPnl : 0;
                const pct = t.entryPrice > 0 && closed ? (pnl / (t.entryPrice * t.quantity)) * 100 : 0;
                const totalPnl = trades.slice(0, trades.indexOf(t) + 1)
                  .reduce((sum, trade) => sum + (trade.status === 'CLOSED' ? (Number(trade.actualPnl ?? trade.netPnl) || 0) : 0), 0);
                return (
                  <tr key={t.id} className="hover:bg-[#131f38]/50 transition-colors">
                    <td className="py-3 px-3 font-mono text-slate-500 font-bold">{t.serialNumber}</td>
                    <td className="py-3 px-3 whitespace-nowrap text-slate-300">{t.entryDate}</td>
                    <td className="py-3 px-3 font-extrabold text-white">{t.stockName}</td>
                    <td className="py-3 px-3 text-right text-slate-200">₹{formatINR(t.entryPrice)}</td>
                    <td className="py-3 px-3 text-right font-bold text-white">{t.quantity}</td>
                    <td className="py-3 px-3 text-right font-bold text-cyan-300">₹{formatINR(t.totalInvestment)}</td>
                    <td className="py-3 px-3 whitespace-nowrap text-slate-300">{closed ? (t.exitDate || '-') : '-'}</td>
                    <td className="py-3 px-3 text-right font-bold text-white">{closed ? '₹' + formatINR(exit) : '-'}</td>
                    <td className="py-3 px-3 text-right text-slate-400">{closed ? "₹" + formatINR(exit * t.quantity) : "-"}</td>
                    <td className="py-3 px-3 text-right text-slate-200">{closed ? '₹' + formatINR(targetEarn) : '-'}</td>
                    <td className={`py-3 px-3 text-right font-bold ${pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{closed ? (pnl >= 0 ? '+' : '-') + '₹' + formatINR(Math.abs(pnl)) : '-'}</td>
                    <td className="py-3 px-3 text-right font-black text-white">{closed ? '₹' + formatINR(totalPnl) : '-'}</td>
                    <td className={`py-3 px-3 text-right font-bold ${pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{closed ? pct.toFixed(2) + '%' : '-'}</td>
                    <td className="py-3 px-3 text-center">
                      <div className="flex items-center justify-center space-x-1.5">
                        {!closed && <button onClick={() => handleQuickClose(t)} title="Exit Trade" className="rounded-lg p-1.5 text-emerald-400 hover:bg-emerald-500/20 cursor-pointer"><CheckCircle className="h-4 w-4" /></button>}
                        <button onClick={() => handleOpenModal(t)} title="Edit Trade" className="rounded-lg p-1.5 text-slate-400 hover:bg-[#1e2e4f] hover:text-white cursor-pointer"><Edit2 className="h-3.5 w-3.5" /></button>
                        <button onClick={() => handleDeleteTrade(t.id, t.stockName)} title="Delete Trade" className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-400 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
          {filteredTrades.length > pageSize && (
            <div className="flex flex-col gap-2 rounded-xl border border-[#1e2e4f] bg-[#0d1527] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-xs text-slate-400">
                Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredTrades.length)} of {filteredTrades.length} trades
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                  disabled={currentPage === 1}
                  className="rounded-lg border border-[#1e2e4f] px-3 py-1.5 text-xs font-semibold text-slate-300 disabled:opacity-40"
                >Previous</button>
                <span className="text-xs text-slate-400">Page {currentPage} of {totalPages}</span>
                <button
                  onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                  disabled={currentPage === totalPages}
                  className="rounded-lg border border-[#1e2e4f] px-3 py-1.5 text-xs font-semibold text-slate-300 disabled:opacity-40"
                >Next</button>
              </div>
            </div>
          )}
        </div>
      )}


      {activeTab === 'tools' && (
        <div className="reports-tools-page space-y-6">
          <div className="reports-tools-hero">
            <div className="reports-tools-orb reports-tools-orb-one" />
            <div className="reports-tools-orb reports-tools-orb-two" />
            <div className="relative z-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-emerald-300/20 bg-emerald-300/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-300 shadow-[0_0_10px_#6ee7b7]" /> Trading intelligence
                </div>
                <h2 className="text-2xl font-black tracking-tight text-white sm:text-3xl">Reports <span className="text-emerald-300">&</span> Tools</h2>
                <p className="mt-2 max-w-xl text-xs leading-5 text-slate-300 sm:text-sm">Your trading performance, monthly discipline, portfolio exposure and risk planning — all in one place.</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-slate-950/40 px-4 py-2.5 backdrop-blur">
                <p className="text-[9px] font-bold uppercase tracking-[0.16em] text-slate-400">Workspace</p>
                <p className="mt-1 text-xs font-semibold text-cyan-200">Equity delivery · Read only</p>
              </div>
            </div>
          </div>
          <div className="reports-tools-content space-y-6">
            {/* Detailed trading performance analytics; read-only and never mutates saved trades */}
            <TradingAnalyticsView trades={trades} />
            <EquityTradeCalendar trades={trades} />
            <MonthlyTradingReview trades={trades} />
            <OpenPortfolioAllocation trades={trades} />
            <EquityRiskCalculator />
          </div>
        </div>
      )}

      {/* Add / Edit Trade Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl border border-[#1e2e4f] bg-[#0d1527] p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#1e2e4f] pb-3">
              <h3 className="text-base font-bold text-white">
                {editingTrade ? 'Edit Stock Trade' : 'Record New Stock Trade'}
              </h3>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveTrade} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-300">Trade Type</label>
                <div className="mt-1 grid grid-cols-2 gap-3">
                  <button type="button" onClick={() => setTradeType('BUY')} className={`rounded-xl border py-2.5 text-xs font-bold ${tradeType === 'BUY' ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300' : 'border-[#1e2e4f] bg-[#070d18] text-slate-400'}`}>BUY</button>
                  <button type="button" onClick={() => setTradeType('SELL')} className={`rounded-xl border py-2.5 text-xs font-bold ${tradeType === 'SELL' ? 'border-rose-400 bg-rose-500/20 text-rose-300' : 'border-[#1e2e4f] bg-[#070d18] text-slate-400'}`}>SELL</button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300">Date</label>
                <input type="date" required value={entryDate ? entryDate.split("-").reverse().join("-") : ""} onChange={(e) => setEntryDate(e.target.value ? e.target.value.split("-").reverse().join("-") : "")} className="mt-1 w-full rounded-xl border border-[#1e2e4f] bg-[#070d18] px-3 py-2 text-xs text-white [color-scheme:dark] focus:border-emerald-300 outline-none" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300">Stock Name</label>
                <input type="text" required placeholder="RELIANCE, INFY" value={stockName} onChange={(e) => setStockName(e.target.value)} className="mt-1 w-full rounded-xl border border-[#1e2e4f] bg-[#070d18] px-3 py-2 text-xs uppercase font-bold text-white focus:border-emerald-300 outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300">Price (₹)</label>
                  <input type="number" min="0" step="any" required value={entryPrice} onChange={(e) => setEntryPrice(e.target.value)} className="mt-1 w-full rounded-xl border border-[#1e2e4f] bg-[#070d18] px-3 py-2 text-xs font-bold text-white focus:border-emerald-300 outline-none" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300">Quantity</label>
                  <input type="number" min="1" step="1" required value={quantity} onChange={(e) => setQuantity(e.target.value)} className="mt-1 w-full rounded-xl border border-[#1e2e4f] bg-[#070d18] px-3 py-2 text-xs font-bold text-white focus:border-emerald-300 outline-none" />
                </div>
              </div>
              <button type="submit" className="mt-3 w-full rounded-xl bg-gradient-to-r from-emerald-300 to-cyan-300 py-3 text-xs font-bold text-slate-950 shadow-lg hover:from-emerald-200 hover:to-cyan-200 transition-all cursor-pointer">
                {editingTrade ? 'Save Trade' : 'Save Trade'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
