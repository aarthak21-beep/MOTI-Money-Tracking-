import React, { useEffect, useMemo, useState } from 'react';
import { loadScannerData } from '../services/cloudScannerStorage';
import { RefreshCw, Search, Info } from 'lucide-react';

type StockRow = {
  date: string;
  symbol: string;
  series: string;
  open?: number;
  high?: number;
  low?: number;
  close: number;
  prevClose?: number;
  volume: number;
  deliveryQty?: number;
  deliveryPct?: number;
};

type WeekBar = {
  week: string;
  open?: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  deliveryQty: number;
  deliveryVolume: number;
};

type CandlePattern =
  | 'DOJI'
  | 'BULLISH'
  | 'BEARISH'
  | 'HAMMER'
  | 'SHOOTING STAR'
  | 'N/A';

type WeeklyStock = {
  symbol: string;
  close: number;
  weeklyOpen?: number;
  weeklyHigh: number;
  weeklyLow: number;
  weeklyChange?: number;
  weeklyCandle: CandlePattern;
  volumeRatio?: number;
  breakout: boolean;
  deliveryPct?: number;
  status: 'STRONG' | 'WATCH' | 'AVOID';
  score: number;
  week: string;
  newStrong: boolean;
};

const weekStart = (value: string) => {
  const d = new Date(value + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

const lastCompletedWeekStart = () => {
  const d = new Date();
  const day = d.getDay();

  d.setDate(
    d.getDate() -
      ((day + 6) % 7) +
      (day === 0 || day === 6 ? 7 : 0)
  );

  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
};

const pct = (v?: number) =>
  v === undefined ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + '%';

const fmt = (v?: number) =>
  v === undefined
    ? '—'
    : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });

const isEtf = (symbol: string) =>
  /(?:ETF|BEES|LIQUID|GILT|GOLD|SILVER)/i.test(symbol);

// Weekly candle pattern
const getWeeklyCandle = (
  open?: number,
  high?: number,
  low?: number,
  close?: number
): CandlePattern => {
  if (
    open === undefined ||
    high === undefined ||
    low === undefined ||
    close === undefined ||
    high <= low
  ) {
    return 'N/A';
  }

  const range = high - low;
  const body = Math.abs(close - open);
  const bodyPct = (body / range) * 100;

  if (bodyPct <= 10) return 'DOJI';

  const upperWick = high - Math.max(open, close);
  const lowerWick = Math.min(open, close) - low;

  if (
    lowerWick >= body * 2 &&
    lowerWick > upperWick * 1.5
  ) {
    return 'HAMMER';
  }

  if (
    upperWick >= body * 2 &&
    upperWick > lowerWick * 1.5
  ) {
    return 'SHOOTING STAR';
  }

  return close > open ? 'BULLISH' : 'BEARISH';
};

const candleClass = (pattern: CandlePattern) => {
  switch (pattern) {
    case 'DOJI':
      return 'bg-yellow-300 text-black border border-yellow-400';
    case 'BULLISH':
    case 'HAMMER':
      return 'bg-green-100 text-green-900 border border-green-300';
    case 'BEARISH':
    case 'SHOOTING STAR':
      return 'bg-red-100 text-red-900 border border-red-300';
    default:
      return 'bg-gray-700 text-gray-100 border border-gray-600';
  }
};

const getRowClass = (pattern: CandlePattern) => {
  switch (pattern) {
    case 'DOJI':
      return 'bg-yellow-400/20 text-yellow-100 hover:bg-yellow-400/30';
    case 'BULLISH':
    case 'HAMMER':
      return 'bg-green-500/10 text-gray-100 hover:bg-green-500/20';
    case 'BEARISH':
    case 'SHOOTING STAR':
      return 'bg-red-500/10 text-gray-100 hover:bg-red-500/20';
    default:
      return 'text-gray-100 hover:bg-white/10';
  }
};

export const WeeklyStrongStocksView: React.FC = () => {
  const [rows, setRows] = useState<StockRow[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<
    'ALL' | 'STRONG' | 'WATCH' | 'AVOID'
  >('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState('');

  const refresh = async () => {
    setLoading(true);
    setError('');

    try {
      const [swingSaved, smartMoneySaved] = await Promise.all([
        loadScannerData<StockRow[]>('swing'),
        loadScannerData<StockRow[]>('smart-money')
      ]);

      const validRows = (
        saved: StockRow[] | null | undefined
      ) =>
        Array.isArray(saved)
          ? saved.filter(
              r =>
                r &&
                r.date &&
                r.series === 'EQ' &&
                Number.isFinite(r.close) &&
                Number.isFinite(r.volume) &&
                Number.isFinite(r.high) &&
                Number.isFinite(r.low)
            )
          : [];

      const merged = new Map<string, StockRow>();

      [...validRows(swingSaved), ...validRows(smartMoneySaved)].forEach(
        row => {
          const key = row.date + '|' + row.symbol;
          const previous = merged.get(key);

          merged.set(
            key,
            previous
              ? {
                  ...previous,
                  ...Object.fromEntries(
                    Object.entries(row).filter(
                      ([, value]) => value !== undefined
                    )
                  )
                }
              : row
          );
        }
      );

      const valid = [...merged.values()].sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.symbol.localeCompare(b.symbol)
      );

      setRows(valid);
      setUpdated(new Date().toLocaleString('en-IN'));
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Weekly scanner data load झाले नाही.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const stocks = useMemo<WeeklyStock[]>(() => {
    const marketSessions = new Map<string, Set<string>>();

    rows.forEach(r => {
      const key = weekStart(r.date);
      const dates = marketSessions.get(key) || new Set<string>();
      dates.add(r.date);
      marketSessions.set(key, dates);
    });

    const grouped = new Map<string, StockRow[]>();

    rows.forEach(r => {
      const list = grouped.get(r.symbol) || [];
      list.push(r);
      grouped.set(r.symbol, list);
    });

    const cutoff = lastCompletedWeekStart();
    const result: WeeklyStock[] = [];

    grouped.forEach((history, symbol) => {
      if (isEtf(symbol)) return;

      const byWeek = new Map<string, StockRow[]>();

      history.forEach(r => {
        const key = weekStart(r.date);
        const list = byWeek.get(key) || [];
        list.push(r);
        byWeek.set(key, list);
      });

      const bars: WeekBar[] = [...byWeek.entries()]
        .filter(
          ([key, days]) =>
            key < cutoff &&
            (marketSessions.get(key)?.size || 0) >= 3 &&
            days.length === marketSessions.get(key)!.size
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([week, days]) => {
          const ordered = days
            .slice()
            .sort((a, b) => a.date.localeCompare(b.date));

          const deliveryRows = ordered.filter(
            d =>
              d.deliveryQty !== undefined ||
              d.deliveryPct !== undefined
          );

          const deliveryQty = deliveryRows.reduce(
            (sum, d) =>
              sum +
              (d.deliveryQty ??
                (d.deliveryPct !== undefined
                  ? d.volume * d.deliveryPct / 100
                  : 0)),
            0
          );

          const deliveryVolume = deliveryRows.reduce(
            (sum, d) => sum + d.volume,
            0
          );

          return {
            week,
            open: ordered[0].open ?? ordered[0].prevClose,
            high: Math.max(
              ...ordered.map(d => d.high ?? d.close)
            ),
            low: Math.min(
              ...ordered.map(d => d.low ?? d.close)
            ),
            close: ordered[ordered.length - 1].close,
            volume: ordered.reduce(
              (sum, d) => sum + d.volume,
              0
            ),
            deliveryQty,
            deliveryVolume
          };
        });

      if (bars.length < 5) return;

      const latest = bars[bars.length - 1];
      const previous = bars[bars.length - 2];
      const base = bars.slice(-5, -1);

      const weeklyChange =
        previous.close > 0
          ? (latest.close / previous.close - 1) * 100
          : undefined;

      const averageVolume =
        base.reduce((sum, b) => sum + b.volume, 0) /
        base.length;

      const volumeRatio =
        averageVolume > 0
          ? latest.volume / averageVolume
          : undefined;

      const previousHigh = Math.max(
        ...base.map(b => b.high)
      );

      const breakout = latest.close > previousHigh;

      const deliveryPct =
        latest.deliveryVolume > 0
          ? (latest.deliveryQty / latest.deliveryVolume) * 100
          : undefined;

      const weeklyCandle = getWeeklyCandle(
        latest.open,
        latest.high,
        latest.low,
        latest.close
      );

      let score = 0;

      if (weeklyChange !== undefined) {
        if (weeklyChange >= 5) score += 2;
        else if (weeklyChange > 0) score += 1;
        else if (weeklyChange < -3) score -= 2;
      }

      if (breakout) score += 2;

      if (volumeRatio !== undefined && volumeRatio >= 1.5) {
        score += 2;
      } else if (
        volumeRatio !== undefined &&
        volumeRatio >= 1
      ) {
        score += 1;
      }

      if (deliveryPct !== undefined) {
        if (deliveryPct >= 50) score += 2;
        else if (deliveryPct >= 35) score += 1;
        else if (deliveryPct < 10) score -= 2;
      }

      if (weeklyCandle === 'BULLISH') score += 1;
      if (weeklyCandle === 'HAMMER') score += 1;
      if (weeklyCandle === 'SHOOTING STAR') score -= 1;

      let status: WeeklyStock['status'] = 'AVOID';

      if (score >= 5) status = 'STRONG';
      else if (score >= 2) status = 'WATCH';

      result.push({
        symbol,
        close: latest.close,
        weeklyOpen: latest.open,
        weeklyHigh: latest.high,
        weeklyLow: latest.low,
        weeklyChange,
        weeklyCandle,
        volumeRatio,
        breakout,
        deliveryPct,
        status,
        score,
        week: latest.week,
        newStrong:
          status === 'STRONG' && previous.close <= previousHigh
      });
    });

    return result.sort((a, b) => {
      const order = {
        STRONG: 0,
        WATCH: 1,
        AVOID: 2
      };

      return (
        order[a.status] - order[b.status] ||
        b.score - a.score
      );
    });
  }, [rows]);

  const filteredStocks = useMemo(() => {
    return stocks.filter(stock => {
      const matchesFilter =
        filter === 'ALL' || stock.status === filter;

      const matchesSearch = stock.symbol
        .toLowerCase()
        .includes(query.toLowerCase());

      return matchesFilter && matchesSearch;
    });
  }, [stocks, filter, query]);

  const counts = useMemo(
    () => ({
      STRONG: stocks.filter(s => s.status === 'STRONG').length,
      WATCH: stocks.filter(s => s.status === 'WATCH').length,
      AVOID: stocks.filter(s => s.status === 'AVOID').length
    }),
    [stocks]
  );

  return (
    <div className="space-y-5 text-gray-100">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">
            Weekly Strong Stocks
          </h2>
          <p className="text-sm text-gray-300">
            फक्त पूर्ण झालेल्या आठवड्यांवर आधारित shortlist.
            Daily signals या विभागात वापरलेले नाहीत.
          </p>
        </div>

        <button
          onClick={refresh}
          disabled={loading}
          className="flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <RefreshCw
            size={16}
            className={loading ? 'animate-spin' : ''}
          />
          Refresh Weekly Data
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: 'STRONG', value: counts.STRONG },
          { label: 'WATCH', value: counts.WATCH },
          { label: 'AVOID', value: counts.AVOID },
          { label: 'Complete weekly stocks', value: stocks.length }
        ].map(item => (
          <div
            key={item.label}
            className="rounded-xl border border-gray-700 bg-gray-900/80 p-4"
          >
            <p className="text-xs font-medium text-gray-300">
              {item.label}
            </p>
            <p className="mt-1 text-2xl font-bold text-white">
              {item.value}
            </p>
          </div>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-950/50 p-3 text-sm text-red-200">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-2">
          {(['ALL', 'STRONG', 'WATCH', 'AVOID'] as const).map(
            item => (
              <button
                key={item}
                onClick={() => setFilter(item)}
                className={`rounded-lg border px-3 py-2 text-sm font-medium ${
                  filter === item
                    ? 'border-blue-400 bg-blue-600 text-white'
                    : 'border-gray-600 bg-gray-800 text-gray-200 hover:bg-gray-700'
                }`}
              >
                {item === 'ALL' ? 'All Stocks' : item}
              </button>
            )
          )}
        </div>

        <div className="relative min-w-[200px] flex-1">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
          />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search symbol..."
            className="w-full rounded-lg border border-gray-600 bg-gray-950 py-2 pl-9 pr-3 text-sm text-white placeholder:text-gray-400 focus:border-blue-400 focus:outline-none"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-700 bg-gray-950/80">
        <table className="w-full min-w-[1450px] border-collapse text-left text-sm text-gray-100">
          <thead className="bg-gray-800 text-xs uppercase tracking-wide text-gray-200">
            <tr>
              <th className="border-b border-gray-700 px-3 py-3">Symbol</th>
              <th className="border-b border-gray-700 px-3 py-3">Last complete week</th>
              <th className="border-b border-gray-700 px-3 py-3">Weekly O</th>
              <th className="border-b border-gray-700 px-3 py-3">Weekly H</th>
              <th className="border-b border-gray-700 px-3 py-3">Weekly L</th>
              <th className="border-b border-gray-700 px-3 py-3">Weekly C</th>
              <th className="border-b border-gray-700 px-3 py-3">Weekly Change</th>
              <th className="border-b border-gray-700 px-3 py-3">Weekly Candle</th>
              <th className="border-b border-gray-700 px-3 py-3">4W Breakout</th>
              <th className="border-b border-gray-700 px-3 py-3">Volume vs 4W avg</th>
              <th className="border-b border-gray-700 px-3 py-3">Delivery %</th>
              <th className="border-b border-gray-700 px-3 py-3">Status</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-gray-800">
            {filteredStocks.map(stock => (
              <tr
                key={stock.symbol}
                className={getRowClass(stock.weeklyCandle)}
              >
                <td className="whitespace-nowrap px-3 py-3 font-semibold text-white">
                  {stock.symbol}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-200">
                  {stock.week}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {fmt(stock.weeklyOpen)}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {fmt(stock.weeklyHigh)}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {fmt(stock.weeklyLow)}
                </td>

                <td className="whitespace-nowrap px-3 py-3 font-medium text-white">
                  {fmt(stock.close)}
                </td>

                <td
                  className={`whitespace-nowrap px-3 py-3 font-semibold ${
                    (stock.weeklyChange ?? 0) >= 0
                      ? 'text-green-400'
                      : 'text-red-400'
                  }`}
                >
                  {pct(stock.weeklyChange)}
                </td>

                <td className="whitespace-nowrap px-3 py-3">
                  <span
                    className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${candleClass(
                      stock.weeklyCandle
                    )}`}
                  >
                    {stock.weeklyCandle}
                  </span>
                </td>

                <td className="whitespace-nowrap px-3 py-3 font-medium text-gray-100">
                  {stock.breakout ? 'Yes' : 'No'}
                </td>

                <td className="whitespace-nowrap px-3 py-3 text-gray-100">
                  {stock.volumeRatio === undefined
                    ? '—'
                    : stock.volumeRatio.toFixed(2) + 'x'}
                </td>

                <td className="whitespace-nowrap px-3 py-3 font-medium text-gray-100">
                  {stock.deliveryPct === undefined
                    ? '—'
                    : stock.deliveryPct.toFixed(1) + '%'}
                </td>

                <td className="whitespace-nowrap px-3 py-3">
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-bold ${
                      stock.status === 'STRONG'
                        ? 'bg-green-100 text-green-900'
                        : stock.status === 'WATCH'
                          ? 'bg-yellow-100 text-yellow-900'
                          : 'bg-red-100 text-red-900'
                    }`}
                  >
                    {stock.status}
                  </span>
                </td>
              </tr>
            ))}

            {!loading && filteredStocks.length === 0 && (
              <tr>
                <td
                  colSpan={12}
                  className="px-4 py-10 text-center text-gray-300"
                >
                  No weekly stocks found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-300">
        <span>
          <Info size={13} className="mr-1 inline" />
          DOJI = Weekly candle body is 10% or less of its high-low range.
        </span>

        <span>
          {updated ? `Last refreshed: ${updated}` : ''}
        </span>
      </div>
    </div>
  );
};

export default WeeklyStrongStocksView;
