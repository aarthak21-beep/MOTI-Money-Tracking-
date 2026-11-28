import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Gauge, Database, Clock3, AlertTriangle } from 'lucide-react';
import { CLOUD_WORKER_URL, getCloudSessionToken } from '../services/pinAuth';

type EndpointStats = { upstreamRequests?: number; cacheHits?: number; coalesced?: number; errors?: number };
type UsageData = {
  date?: string;
  endpoints?: Record<string, EndpointStats>;
  features?: Record<string, EndpointStats>;
  requestsLastMinute?: number;
  requestsToday?: number;
  minuteLimit?: number;
  dailySafetyLimit?: number;
  updatedAt?: string | null;
};

const FEATURES = [
  { key: 'nifty-options-scanner', label: 'NIFTY Options Scanner', note: 'Option chain, Spot/VIX, VWAP आणि Futures OI' },
  { key: 'moti-tradex', label: 'MOTI Tradex', note: 'Tradex मधील option chain आणि index quotes' },
  { key: 'shared-market-data', label: 'Shared Market Data', note: 'दोन्ही screens साठी एकत्र वापरलेला Futures Chain आणि untagged calls' },
];

const ENDPOINTS = [
  { key: 'options-chain-v3', label: 'NIFTY Option Chain', note: 'प्रत्येक expiry साठी option-chain data' },
  { key: 'quotes', label: 'Spot + India VIX', note: 'NIFTY spot आणि India VIX एकाच request मध्ये' },
  { key: 'futures-chain', label: 'Futures Chain (Shared)', note: 'VWAP आणि Futures OI दोन्हीमध्ये वापरला जाणारा shared data' },
  { key: 'history', label: 'Futures VWAP Candles', note: 'VWAP साठी 1-minute history candles' },
  { key: 'depth', label: 'Futures OI / Buildup', note: 'Futures OI साठी market depth' },
];

const number = (value?: number) => (value || 0).toLocaleString('en-IN');

export const ApiUsageMonitorView: React.FC = () => {
  const [usage, setUsage] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastMonitorRefresh, setLastMonitorRefresh] = useState<Date | null>(null);

  const refresh = useCallback(async () => {
    try {
      setError('');
      const jwt = await getCloudSessionToken();
      const response = await fetch(`${CLOUD_WORKER_URL}/api/fyers/usage`, {
        headers: { authorization: `Bearer ${jwt}` },
        cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Usage data मिळू शकला नाही.');
      setUsage(result);
    } catch (err: any) {
      setError(err?.message || 'Usage data मिळवताना error आला.');
    } finally {
      setLastMonitorRefresh(new Date());
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const featureRows = useMemo(() => FEATURES.map(item => ({ ...item, stats: usage?.features?.[item.key] || {} })), [usage]);

  const endpointRows = useMemo(() => ENDPOINTS.map(item => ({
    ...item,
    stats: usage?.endpoints?.[item.key] || {},
  })), [usage]);

  const limitPercent = usage?.minuteLimit ? Math.min(100, ((usage.requestsLastMinute || 0) / usage.minuteLimit) * 100) : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-emerald-300"><Activity className="h-5 w-5" /><span className="text-xs font-bold uppercase tracking-[0.2em]">System Monitor</span></div>
          <h1 className="mt-1 text-2xl font-black text-white">FYERS API Usage</h1>
          <p className="mt-1 text-sm text-slate-400">प्रत्येक scanner आणि shared market-data service ने FYERS quota किती वापरला ते इथे दिसेल.</p>
        </div>
        <button onClick={refresh} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[#0b1421] px-3 py-2 text-sm font-semibold text-slate-200 hover:border-emerald-300/30 disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && <div className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-200">{error}</div>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/[0.08] bg-[#0b1421] p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Gauge className="h-4 w-4" /> Requests · Last 60 sec</div>
          <div className="mt-2 text-3xl font-black tabular-nums text-white">{number(usage?.requestsLastMinute)} <span className="text-sm font-semibold text-slate-500">/ {number(usage?.minuteLimit || 45)}</span></div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-800"><div className={`h-full rounded-full ${limitPercent >= 80 ? 'bg-amber-400' : 'bg-emerald-400'}`} style={{ width: `${limitPercent}%` }} /></div>
        </div>
        <div className="rounded-2xl border border-white/[0.08] bg-[#0b1421] p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Activity className="h-4 w-4" /> Requests · Last 24 hours</div>
          <div className="mt-2 text-3xl font-black tabular-nums text-white">{number(usage?.requestsToday)} <span className="text-sm font-semibold text-slate-500">/ {number(usage?.dailySafetyLimit || 4500)}</span></div>
          <p className="mt-3 text-xs text-slate-500">Coordinator कडून reserve केलेल्या मागील 24 तासांतील upstream calls.</p>
        </div>
        <div className="rounded-2xl border border-white/[0.08] bg-[#0b1421] p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400"><Clock3 className="h-4 w-4" /> Last FYERS API Call</div>
          <div className="mt-2 text-lg font-bold text-white">{usage?.updatedAt ? new Date(usage.updatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'No requests yet'}</div>
          <p className="mt-2 text-xs text-slate-500">Date: {usage?.date || '—'}</p>
          <p className="mt-1 text-xs text-slate-400">Last Monitor Refresh: {lastMonitorRefresh ? lastMonitorRefresh.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—'}</p>
          <p className="mt-1 text-xs text-slate-500">Auto refresh: every 30 sec</p>
        </div>
      </div>

      <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0b1421]">
        <div className="flex items-center gap-2 border-b border-white/[0.07] px-4 py-3"><Database className="h-4 w-4 text-emerald-300" /><h2 className="font-bold text-white">Scanner-wise Usage</h2></div>
        <div className="divide-y divide-white/[0.06]">
          {featureRows.map(row => (
            <div key={row.key} className="grid grid-cols-2 gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_repeat(4,minmax(75px,auto))] sm:items-center">
              <div className="col-span-2 sm:col-span-1"><div className="text-sm font-bold text-slate-100">{row.label}</div><div className="mt-0.5 text-xs text-slate-500">{row.note}</div></div>
              <div><div className="text-lg font-bold tabular-nums text-white">{number(row.stats.upstreamRequests)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">API Calls</div></div>
              <div><div className="text-lg font-bold tabular-nums text-emerald-300">{number(row.stats.cacheHits)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">Cache Hits</div></div>
              <div><div className="text-lg font-bold tabular-nums text-sky-300">{number(row.stats.coalesced)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">Shared Calls</div></div>
              <div><div className="text-lg font-bold tabular-nums text-rose-300">{number(row.stats.errors)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">Errors</div></div>
            </div>
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0b1421]">
        <div className="flex items-center gap-2 border-b border-white/[0.07] px-4 py-3"><Database className="h-4 w-4 text-emerald-300" /><h2 className="font-bold text-white">Endpoint Details</h2></div>
        <div className="divide-y divide-white/[0.06]">
          {endpointRows.map(row => (
            <div key={row.key} className="grid grid-cols-2 gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_repeat(4,minmax(75px,auto))] sm:items-center">
              <div className="col-span-2 sm:col-span-1">
                <div className="text-sm font-bold text-slate-100">{row.label}</div>
                <div className="mt-0.5 text-xs text-slate-500">{row.note}</div>
              </div>
              <div><div className="text-lg font-bold tabular-nums text-white">{number(row.stats.upstreamRequests)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">API Calls</div></div>
              <div><div className="text-lg font-bold tabular-nums text-emerald-300">{number(row.stats.cacheHits)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">Cache Hits</div></div>
              <div><div className="text-lg font-bold tabular-nums text-sky-300">{number(row.stats.coalesced)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">Shared Calls</div></div>
              <div><div className="text-lg font-bold tabular-nums text-rose-300">{number(row.stats.errors)}</div><div className="text-[10px] uppercase tracking-wide text-slate-500">Errors</div></div>
            </div>
          ))}
        </div>
      </section>

      <div className="flex items-start gap-2 rounded-xl border border-amber-300/15 bg-amber-300/5 p-3 text-xs leading-relaxed text-amber-100/80">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <span>Cache Hits आणि Shared Calls FYERS quota मध्ये नवीन upstream request म्हणून मोजले जात नाहीत. Futures Chain हा दोन्ही screens साठी shared म्हणून दाखवला आहे. Scanner-wise attribution हा app मधून पाठवलेल्या feature tag वर आधारित आहे; जुन्या usage history ला attribution लागू होत नाही. Deploy नंतरचेच आकडे दिसतील.</span>
      </div>
    </div>
  );
};
