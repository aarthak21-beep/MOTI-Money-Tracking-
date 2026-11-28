import React, { useEffect, useMemo, useState } from 'react';
import { loadScannerData } from '../services/cloudScannerStorage';
import { Activity, RefreshCw, Search, Info } from 'lucide-react';

type StockRow = {
  date: string; symbol: string; series: string; open?: number; high?: number; low?: number;
  close: number; prevClose?: number; volume: number; deliveryQty?: number; deliveryPct?: number;
};
type WeekBar = { week: string; open?: number; high: number; low: number; close: number; volume: number; deliveryQty: number; deliveryVolume: number };
type WeeklyStock = {
  symbol: string; close: number; weeklyOpen?: number; weeklyHigh: number; weeklyLow: number;
  weeklyChange?: number; volumeRatio?: number; breakout: boolean; deliveryPct?: number;
  status: 'STRONG' | 'WATCH' | 'AVOID'; score: number; week: string; newStrong: boolean;
};
const weekStart = (value: string) => {
  const d = new Date(value + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const lastCompletedWeekStart = () => {
  const d = new Date();
  const day = d.getDay();
  d.setDate(d.getDate() - ((day + 6) % 7) + (day === 0 || day === 6 ? 7 : 0));
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const pct = (v?: number) => v === undefined ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%';
const fmt = (v?: number) => v === undefined ? '—' : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const isEtf = (symbol: string) => /(?:ETF|BEES|LIQUID|GILT|GOLD|SILVER)/i.test(symbol);
export const WeeklyStrongStocksView: React.FC = () => {
  const [rows, setRows] = useState<StockRow[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'STRONG' | 'WATCH' | 'AVOID'>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState('');
  const refresh = async () => {
    setLoading(true); setError('');
    try {
      // Reuse the existing datasets from both scanners; do not call any separate market-data API.
      const [swingSaved, smartMoneySaved] = await Promise.all([
        loadScannerData<StockRow[]>('swing'),
        loadScannerData<StockRow[]>('smart-money')
      ]);
      const validRows = (saved: StockRow[] | null | undefined) =>
        Array.isArray(saved) ? saved.filter(r =>
          r && r.date && r.series === 'EQ' &&
          Number.isFinite(r.close) && Number.isFinite(r.volume) &&
          Number.isFinite(r.high) && Number.isFinite(r.low)
        ) : [];
      const merged = new Map<string, StockRow>();
      // Swing rows first, Smart Money rows second so richer delivery fields are retained when present.
      [...validRows(swingSaved), ...validRows(smartMoneySaved)].forEach(row => {
        const key = row.date + '|' + row.symbol;
        const previous = merged.get(key);
        merged.set(key, previous
          ? { ...previous, ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) }
          : row);
      });
      const valid = [...merged.values()].sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
      setRows(valid);
      setUpdated(new Date().toLocaleString('en-IN'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Weekly scanner data load झाले नाही.');
    } finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  const stocks = useMemo<WeeklyStock[]>(() => {
    const marketSessions = new Map<string, Set<string>>();
    rows.forEach(r => {
      const key = weekStart(r.date);
      const dates = marketSessions.get(key) || new Set<string>();
      dates.add(r.date); marketSessions.set(key, dates);
    });
    const grouped = new Map<string, StockRow[]>();
    rows.forEach(r => { const list = grouped.get(r.symbol) || []; list.push(r); grouped.set(r.symbol, list); });
    const cutoff = lastCompletedWeekStart();
    const result: WeeklyStock[] = [];
    grouped.forEach((history, symbol) => {
      if (isEtf(symbol)) return;
      const byWeek = new Map<string, StockRow[]>();
      history.forEach(r => { const key = weekStart(r.date); const list = byWeek.get(key) || []; list.push(r); byWeek.set(key, list); });
      const bars: WeekBar[] = [...byWeek.entries()]
        .filter(([key, days]) => key < cutoff && (marketSessions.get(key)?.size || 0) >= 3 && days.length === marketSessions.get(key)!.size)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([week, days]) => {
          const ordered = days.slice().sort((a,b) => a.date.localeCompare(b.date));
          const deliveryRows = ordered.filter(d => d.deliveryQty !== undefined || d.deliveryPct !== undefined);
          const deliveryQty = deliveryRows.reduce((sum,d) => sum + (d.deliveryQty ?? (d.deliveryPct !== undefined ? d.volume * d.deliveryPct / 100 : 0)), 0);
          const deliveryVolume = deliveryRows.reduce((sum,d) => sum + d.volume, 0);
          return { week, open: ordered[0].open ?? ordered[0].prevClose, high: Math.max(...ordered.map(d => d.high ?? d.close)), low: Math.min(...ordered.map(d => d.low ?? d.close)), close: ordered[ordered.length-1].close, volume: ordered.reduce((sum,d) => sum + d.volume, 0), deliveryQty, deliveryVolume };
        });
      if (bars.length < 5) return;
      const latest = bars[bars.length - 1];
      const previous = bars[bars.length - 2];
      const base = bars.slice(-5, -1);
      const weeklyChange = previous.close > 0 ? (latest.close / previous.close - 1) * 100 : undefined;
