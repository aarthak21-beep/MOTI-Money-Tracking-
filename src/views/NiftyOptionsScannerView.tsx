import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getCloudSessionToken } from '../services/pinAuth';
import { loadScannerData, saveScannerData, deleteScannerData, loadNiftyOptionsHistory, saveNiftyOptionsSnapshot } from '../services/cloudScannerStorage';
import { Activity, Upload, Download, AlertTriangle, CalendarClock } from 'lucide-react';

type OptionRow = {
  expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number;
  oi: number; changeOi: number; volume: number; iv?: number; bid?: number; ask?: number; spot: number;
  source?: 'FYERS LIVE' | 'CSV IMPORT' | 'HISTORICAL SNAPSHOT'; sourceUpdatedAt?: string; spotSource?: 'FYERS LIVE' | 'CHAIN UNDERLYING' | 'ESTIMATED' | 'CSV IMPORT' | 'OLD DATA';
};
const STORAGE_KEY = 'moti_nifty_options_chain_v1';
const HISTORY_KEY = 'moti_nifty_options_history_v1';
type DailySnapshot = { date: string; expiry?: string; spot: number; updatedAt?: string | null; source?: 'FYERS LIVE' | 'CSV IMPORT'; rows: Array<{ expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number }> };
const normalize = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
const number = (v?: string) => {
  if (!v || v.trim() === '-' || v.trim() === '—') return 0;
  const n = Number(v.replace(/[,₹%\s]/g, '').replace(/[()]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const parseDate = (v: string) => {
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const numeric = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (numeric) return `${numeric[3]}-${numeric[2].padStart(2, '0')}-${numeric[1].padStart(2, '0')}`;
  const named = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{4})$/);
  if (named) {
    const months: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
    const month = months[named[2].toLowerCase()];
    if (month) return `${named[3]}-${month}-${named[1].padStart(2, '0')}`;
  }
  return '';
};
const expiryFromFilename = (filename: string) => {
  const match = filename.match(/(\d{1,2})[-_ ]([A-Za-z]{3})[-_ ](\d{4})/);
  if (!match) return '';
  const months: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  const month = months[match[2].toLowerCase()];
  return month ? `${match[3]}-${month}-${match[1].padStart(2, '0')}` : '';
};
const strikeFromFilename = (filename: string) => {
  const tagged = filename.match(/(?:strike|strk)[-_ ]?(\d{1,3}(?:,\d{3})+|\d{4,6})(?:\.\d+)?/i);
  const grouped = filename.match(/(\d{1,3},\d{3})(?:\.\d+)?/);
  const raw = tagged?.[1] || grouped?.[1];
  return raw ? number(raw) : 0;
};
const csvLines = (text: string) => text.replace(/^\uFEFF/, '').replace(/\0/g, '').split(/\r\n|\n|\r/).filter(x => x.trim());
const splitCsvLine = (line: string) => {
  const out: string[] = []; let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (quoted && line[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
    else if (c === ',' && !quoted) { out.push(value.trim()); value = ''; } else value += c;
  }
  out.push(value.trim()); return out;
};
const estimateSpot = (samples: Array<{ strike: number; ce: number; pe: number }>) => {
  const values = samples.filter(x => x.ce > 5 && x.pe > 5).map(x => x.strike + x.ce - x.pe).filter(x => x > 0).sort((a, b) => a - b);
  if (!values.length) return 0;
  return values[Math.floor(values.length / 2)];
};
const parseNseOptionChain = (text: string, filename: string, fallbackSpot = 0): OptionRow[] => {
  const lines = csvLines(text);
  if (lines.length < 3) throw new Error('NSE Option Chain CSV मध्ये पुरेशा rows नाहीत.');
  const headers = splitCsvLine(lines[1]).map(normalize);
  const strikeIndex = headers.indexOf('strike');
  const expiryIndex = headers.findIndex(h => h === 'expirydate' || h === 'expiry');
  const selectedStrike = strikeFromFilename(filename);
  const fullChain = strikeIndex >= 0 && headers.length >= 18;
  const selectedStrikeFile = strikeIndex < 0 && expiryIndex >= 0 && headers.length >= 18 && selectedStrike > 0;
  if (!fullChain && !selectedStrikeFile) {
    throw new Error('NSE CSV format ओळखता आला नाही. NSE मधील पूर्ण Option Chain CSV वापरा किंवा CSV Template मधील columns वापरा.');
  }
  // NSE exports contain duplicate OI / Change in OI / Volume / IV / LTP headers.
  // Resolve the CE-side first occurrence and PE-side last occurrence instead of hard-coded positions.
  const indexes = (key: string) => headers.map((h, i) => h === key ? i : -1).filter(i => i >= 0);
  const oiIndexes = indexes('oi');
  const changeOiIndexes = headers.map((h, i) => ['chnginoi', 'changeinoi', 'chginoi'].includes(h) ? i : -1).filter(i => i >= 0);
  const volumeIndexes = indexes('volume');
  const ivIndexes = indexes('iv');
  const ltpIndexes = indexes('ltp');
  const ceLtpIndex = ltpIndexes[0] ?? -1;
  const peLtpIndex = ltpIndexes[ltpIndexes.length - 1] ?? -1;
  if (fullChain && (ceLtpIndex < 0 || peLtpIndex < 0 || oiIndexes.length < 2 || changeOiIndexes.length < 2 || volumeIndexes.length < 2 || ivIndexes.length < 2)) {
    throw new Error('NSE CSV मध्ये CE/PE LTP किंवा OI columns सापडले नाहीत. मूळ NSE Option Chain CSV पुन्हा डाउनलोड करा.');
  }
  const defaultExpiry = expiryFromFilename(filename);
  const raw: Array<{ strike: number; expiry: string; ce: number; pe: number; rows: OptionRow[] }> = [];
  for (const line of lines.slice(2)) {
    const c = splitCsvLine(line);
    const strike = fullChain ? number(c[strikeIndex]) : selectedStrike;
    const expiry = fullChain
      ? (expiryIndex >= 0 ? (parseDate(c[expiryIndex] || '') || defaultExpiry) : defaultExpiry)
      : parseDate(c[expiryIndex] || '') || defaultExpiry;
    if (!(strike > 0) || !expiry) continue;
    const ceLtp = number(c[ceLtpIndex]);
    const peLtp = number(c[peLtpIndex]);
    const rows: OptionRow[] = [];
    if (ceLtp > 0) rows.push({
      expiry, strike, type: 'CE', ltp: ceLtp,
      oi: number(c[oiIndexes[0]]), changeOi: number(c[changeOiIndexes[0]]),
      volume: number(c[volumeIndexes[0]]), iv: number(c[ivIndexes[0]]) || undefined, spot: 0
    });
    if (peLtp > 0) rows.push({
      expiry, strike, type: 'PE', ltp: peLtp,
      oi: number(c[oiIndexes[oiIndexes.length - 1]]),
      changeOi: number(c[changeOiIndexes[changeOiIndexes.length - 1]]),
      volume: number(c[volumeIndexes[volumeIndexes.length - 1]]),
      iv: number(c[ivIndexes[ivIndexes.length - 1]]) || undefined, spot: 0
    });
    if (rows.length) raw.push({ strike, expiry, ce: ceLtp, pe: peLtp, rows });
  }
  if (!raw.length) throw new Error('या NSE CSV मध्ये वाचता येणारे CE/PE rows सापडले नाहीत. Expiry filename मध्ये DD-MMM-YYYY स्वरूपात द्या किंवा CSV मध्ये Expiry column ठेवा.');
  const spot = fallbackSpot > 0 ? fallbackSpot : estimateSpot(raw);
  if (!(spot > 0)) throw new Error('NIFTY Spot काढता आला नाही. वर Manual NIFTY Spot भरा आणि CSV पुन्हा upload करा.');
  return raw.flatMap(x => x.rows.map(r => ({ ...r, spot })));
};
const parseCsv = (text: string, filename = '', fallbackSpot = 0): OptionRow[] => {
  const lines = csvLines(text);
  if (lines.length < 2) throw new Error('CSV मध्ये option rows नाहीत.');
  const headers = splitCsvLine(lines[0]).map(normalize);
  const find = (...keys: string[]) => headers.findIndex(h => keys.includes(h));
  const expiry = find('expiry', 'expirydate', 'expdate');
  const strike = find('strike', 'strikeprice', 'strikepr');
  const type = find('optiontype', 'type', 'cepe', 'instrumenttype', 'right');
  const ltp = find('ltp', 'lastprice', 'lasttradedprice', 'close');
  const oi = find('oi', 'openinterest', 'openint');
  const coi = find('changeoi', 'changeinopeninterest', 'chginoi');
  const volume = find('volume', 'totaltradedvolume', 'tradedvolume', 'vol');
  const iv = find('iv', 'impliedvolatility');
  const spot = find('underlyingvalue', 'underlying', 'spot', 'underlyingprice', 'indexvalue');
  if ([expiry, strike, type, ltp, oi, coi, volume, spot].some(i => i < 0)) return parseNseOptionChain(text, filename, fallbackSpot);
  const parsed = lines.slice(1).flatMap(line => {
    const c = splitCsvLine(line);
    const exp = parseDate(c[expiry] || '');
    const rawType = (c[type] || '').trim().toUpperCase();
    const optType = rawType.includes('CE') || rawType === 'CALL' ? 'CE' : rawType.includes('PE') || rawType === 'PUT' ? 'PE' : '';
    const row: OptionRow = {
      expiry: exp, strike: number(c[strike]), type: optType as 'CE' | 'PE',
      ltp: number(c[ltp]), oi: number(c[oi]), changeOi: number(c[coi]),
      volume: number(c[volume]), iv: iv >= 0 ? number(c[iv]) : undefined,
      spot: number(c[spot]) || fallbackSpot
    };
    return exp && optType && row.strike > 0 && row.ltp > 0 && row.spot > 0 ? [row] : [];
  });
  if (!parsed.length) throw new Error('CSV मधून वैध CE/PE rows मिळाले नाहीत. Expiry, Strike, OptionType, LTP, OI, ChangeOI, Volume आणि Spot तपासा.');
  return parsed;
};
const csvTemplate = 'Expiry,Strike,OptionType,LTP,OI,ChangeOI,Volume,IV,UnderlyingValue\n2026-12-03,26000,CE,150,120000,15000,45000,14.2,25950\n2026-12-03,26000,PE,175,145000,22000,51000,14.8,25950';
const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const localDateKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const today = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const expiryDaysAway = (expiry: string) => {
  const [year, month, day] = expiry.split('-').map(Number);
  if (!year || !month || !day) return Number.NaN;
  const expiryDate = new Date(year, month - 1, day);
  return Math.round((expiryDate.getTime() - today().getTime()) / 86400000);
};
const getExpiryBucket = (expiry: string): 'next' | 'two-weeks' | 'three-weeks' | 'four-weeks' | 'five-plus' | '' => {
  const daysAway = expiryDaysAway(expiry);
  if (!Number.isFinite(daysAway) || daysAway < 7) return '';
  if (daysAway <= 13) return 'next';
  if (daysAway <= 20) return 'two-weeks';
  if (daysAway <= 27) return 'three-weeks';
  if (daysAway <= 34) return 'four-weeks';
  return 'five-plus';
};
const isEligiblePositionalExpiry = (expiry: string) => Boolean(getExpiryBucket(expiry));

const normalCdf = (x: number) => {
  const ax = Math.abs(x), t = 1 / (1 + 0.2316419 * ax);
  const density = Math.exp(-ax * ax / 2) / Math.sqrt(2 * Math.PI);
  const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
};
// Black-Scholes theta estimate per calendar day, using only uploaded EOD CSV values.
const estimateDailyTheta = (row: OptionRow) => {
  const iv = Number(row.iv), days = expiryDaysAway(row.expiry);
  if (!(iv > 0) || !(row.spot > 0) || !(row.strike > 0) || !(row.ltp > 0) || !(days > 0)) return null;
  const sigma = iv > 1 ? iv / 100 : iv;
  if (!(sigma > 0 && sigma < 5)) return null;
  const t = days / 365, rate = 0.065;
  const d1 = (Math.log(row.spot / row.strike) + (rate + sigma * sigma / 2) * t) / (sigma * Math.sqrt(t));
  const d2 = d1 - sigma * Math.sqrt(t), pdf = Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI);
  const common = -(row.spot * pdf * sigma) / (2 * Math.sqrt(t) * 365);
  const theta = row.type === 'CE'
    ? common - rate * row.strike * Math.exp(-rate * t) * normalCdf(d2) / 365
    : common + rate * row.strike * Math.exp(-rate * t) * normalCdf(-d2) / 365;
  const daily = Math.max(0, -theta);
  return { daily, pct: daily / row.ltp * 100, iv: sigma * 100, days };
};


export const NiftyOptionsScannerView: React.FC = () => {
  const [rows, setRows] = useState<OptionRow[]>(() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as OptionRow[]; } catch { return []; }
  });
  const [message, setMessage] = useState('');
  const [manualSpot, setManualSpot] = useState('');
  const [history, setHistory] = useState<DailySnapshot[]>(() => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') as DailySnapshot[]; } catch { return []; } });
  const [todayKey, setTodayKey] = useState(localDateKey);
  useEffect(() => {
    let active = true;
    loadScannerData<OptionRow[]>('nifty-options').then(async data => {
      if (!active || !data) return;
      // Remove expired/near-expiry chain rows from cloud storage (< 7 days left).
      // Historical daily snapshots are intentionally kept separately.
      const eligibleRows = data.filter(row => isEligiblePositionalExpiry(row.expiry));
      const nearestExpiryDates = Array.from(new Set(eligibleRows.map(row => row.expiry))).sort().slice(0, 5);
      const retainedRows = eligibleRows.filter(row => nearestExpiryDates.includes(row.expiry));
      if (retainedRows.length !== data.length) {
        await saveScannerData('nifty-options', retainedRows);
      }
      if (active) {
        setRows(retainedRows);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(retainedRows));
      }
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : 'Cloud data load failed.'); });
    loadNiftyOptionsHistory<DailySnapshot>().then(async cloudHistory => {
      if (!active) return;
      if (!cloudHistory.length) {
        let localHistory: DailySnapshot[] = [];
        try { localHistory = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') as DailySnapshot[]; } catch { localHistory = []; }
        for (const snapshot of localHistory.slice(-30)) {
          if (!active) return;
          await saveNiftyOptionsSnapshot(snapshot);
        }
        if (localHistory.length) cloudHistory = await loadNiftyOptionsHistory<DailySnapshot>();
      }
      if (active) {
        const next = [...cloudHistory].sort((a, b) => a.date.localeCompare(b.date)).slice(-30);
        setHistory(next);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      }
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : 'NIFTY history cloud load failed.'); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let lastDate = todayKey;
    const interval = window.setInterval(() => {
      const currentDate = localDateKey();
      if (currentDate === lastDate) return;
      lastDate = currentDate;
      setTodayKey(currentDate);
      // Reclassify and prune cloud chain data when the local calendar day changes.
      void loadScannerData<OptionRow[]>('nifty-options').then(async data => {
        if (!data) return;
        const eligibleRows = data.filter(row => isEligiblePositionalExpiry(row.expiry));
        const nearestExpiryDates = Array.from(new Set(eligibleRows.map(row => row.expiry))).sort().slice(0, 5);
        const retainedRows = eligibleRows.filter(row => nearestExpiryDates.includes(row.expiry));
        if (retainedRows.length !== data.length) await saveScannerData('nifty-options', retainedRows);
        setRows(retainedRows);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(retainedRows));
      }).catch(e => setError(e instanceof Error ? e.message : 'Cloud data refresh failed.'));
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [todayKey]);
  const [error, setError] = useState('');
  const [stopPct, setStopPct] = useState(20);
  const [targetPct, setTargetPct] = useState(35);
  const [lotSize, setLotSize] = useState(65);
  const [capital, setCapital] = useState(6500);
  const [expiryChoice, setExpiryChoice] = useState('');
  const [tradeContractKey, setTradeContractKey] = useState('');
  const [expiryGroup, setExpiryGroup] = useState<'next' | 'two-weeks' | 'three-weeks' | 'four-weeks' | 'five-plus'>('next');
  const [loading, setLoading] = useState(false);
  const [strategyType, setStrategyType] = useState<'BULL_CALL_SPREAD' | 'BEAR_PUT_SPREAD' | 'IRON_CONDOR'>('BULL_CALL_SPREAD');
  const [strategyWidth, setStrategyWidth] = useState(100);
  const [paperTrades, setPaperTrades] = useState<Array<{id:string;date:string;expiry:string;strike:number;type:'CE'|'PE';entry:number;qty:number;status:'OPEN'|'CLOSED';exit?:number;closedAt?:string}>>(() => { try { return JSON.parse(localStorage.getItem('moti_nifty_paper_trades_v1') || '[]'); } catch { return []; } });

  const [connectionStatus, setConnectionStatus] = useState('FYERS connection status तपासत आहे…');
  const [liveStatus, setLiveStatus] = useState('LIVE REFRESH अजून झालेला नाही · FYERS refresh ची वाट पाहत आहे…');
  const [liveUpdatedAt, setLiveUpdatedAt] = useState<string | null>(null);
  const [fyersExpiryDates, setFyersExpiryDates] = useState<string[]>([]);
  const [liveDiagnostics, setLiveDiagnostics] = useState<Record<string, string>>({ chain: 'Waiting for refresh', quote: 'Waiting for refresh', vwap: 'Waiting for refresh', buildup: 'Waiting for refresh' });
  const [indiaVix, setIndiaVix] = useState<{ value: number; updatedAt: string } | null>(null);
  const [futuresVwap, setFuturesVwap] = useState<{ value: number; symbol: string; updatedAt: string; lastCandleAt: number } | null>(null);
  const [futuresBuildup, setFuturesBuildup] = useState<{ symbol: string; ltp: number; priceChange: number; priceChangePct: number; oi: number; previousOi: number; oiChange: number; oiChangePct: number; classification: string; label: string; lastTradeAt: number } | null>(null);
  const [intradayPreviousRows, setIntradayPreviousRows] = useState<OptionRow[]>(() => { try { return JSON.parse(localStorage.getItem('moti_nifty_intraday_previous_v1') || '[]') as OptionRow[]; } catch { return []; } });
  const liveRequestBusy = useRef(false);
  const lastLiveRequestKey = useRef('');
  const selectedExpiryForLiveRef = useRef('');

  // NIFTY Options Scanner: cloud-backed FYERS refresh every 15 minutes during NSE market hours.
  // Browser timers can pause when the tab is suspended; the next eligible check catches up.
  useEffect(() => {
    let active = true;
    let connected = false;
    const workerUrl = 'https://moti-cloud-storage.motidiagnostics.workers.dev';
    const getIndiaTime = () => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
        weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date());
      const value = (key: string) => parts.find(p => p.type === key)?.value || '';
      return { date: value('year') + '-' + value('month') + '-' + value('day'), weekday: value('weekday'), hour: Number(value('hour')), minute: Number(value('minute')) };
    };
    const refreshLiveChain = async (hourKey: string) => {
      if (!active || !connected || liveRequestBusy.current) return;
      // Always allow one refresh after this component mounts, even if a previous
      // tab session stored the same 15-minute slot in localStorage.
      if (lastLiveRequestKey.current === hourKey) return;
      liveRequestBusy.current = true;
      lastLiveRequestKey.current = hourKey;
      localStorage.setItem('moti_nifty_live_15m_request_v1', hourKey);
      setLiveStatus('FYERS कडून NIFTY option chain घेत आहे…');
      try {
        const jwt = await getCloudSessionToken();
        const headers = { authorization: `Bearer ${jwt}`, 'x-finova-feature': 'nifty-options-scanner' };
        const [chainResponse, quoteResponse, vwapResponse, buildupResponse] = await Promise.all([
          fetch(`${workerUrl}/api/fyers/option-chain?index=NIFTY&strikecount=50`, { headers, cache: 'no-store' }).catch(() => null),
          fetch(`${workerUrl}/api/fyers/quote`, { headers, cache: 'no-store' }).catch(() => null),
          fetch(`${workerUrl}/api/fyers/vwap`, { headers, cache: 'no-store' }).catch(() => null),
          fetch(`${workerUrl}/api/fyers/futures-buildup`, { headers, cache: 'no-store' }).catch(() => null)
        ]);
        const vwapBody = vwapResponse ? await vwapResponse.json().catch(() => ({})) : {};
        const vwapValue = Number(vwapBody.vwap || 0);
        setFuturesVwap(vwapResponse?.ok && vwapValue > 0 && Number(vwapBody.lastCandleAt) > 0 ? { value: vwapValue, symbol: String(vwapBody.symbol || ''), updatedAt: String(vwapBody.updatedAt || ''), lastCandleAt: Number(vwapBody.lastCandleAt) } : null);
        const buildupBody = buildupResponse ? await buildupResponse.json().catch(() => ({})) : {};
        setFuturesBuildup(buildupResponse?.ok && Number(buildupBody.ltp) > 0 && Number(buildupBody.lastTradeAt) > 0 ? { symbol: String(buildupBody.symbol || ''), ltp: Number(buildupBody.ltp), priceChange: Number(buildupBody.priceChange || 0), priceChangePct: Number(buildupBody.priceChangePct || 0), oi: Number(buildupBody.oi || 0), previousOi: Number(buildupBody.previousOi || 0), oiChange: Number(buildupBody.oiChange || 0), oiChangePct: Number(buildupBody.oiChangePct || 0), classification: String(buildupBody.classification || 'NEUTRAL'), label: String(buildupBody.label || 'Neutral / mixed'), lastTradeAt: Number(buildupBody.lastTradeAt) } : null);
        const firstBody = chainResponse ? await chainResponse.json().catch(() => ({})) : {};
        const quoteBody = quoteResponse ? await quoteResponse.json().catch(() => ({})) : {};
        const diagnostic = (response: Response | null, body: any, label: string) => !response ? `${label}: NETWORK ERROR / no response` : response.ok ? `${label}: HTTP ${response.status} · OK` : `${label}: HTTP ${response.status} · ${String(body?.error || body?.message || response.statusText || 'Request failed')}`;
        setLiveDiagnostics({ chain: diagnostic(chainResponse, firstBody, 'Option chain'), quote: diagnostic(quoteResponse, quoteBody, 'Spot / VIX'), vwap: diagnostic(vwapResponse, vwapBody, 'VWAP'), buildup: diagnostic(buildupResponse, buildupBody, 'Futures OI') });
        const vixValue = Number(quoteBody.quotes?.['NSE:INDIAVIX-INDEX']?.ltp || 0);
        setIndiaVix(vixValue > 0 ? { value: vixValue, updatedAt: String(quoteBody.updatedAt || new Date().toISOString()) } : null);
        if (!chainResponse) throw new Error('Option chain: network error / no response.');
        if (!quoteResponse) throw new Error('Spot / VIX: network error / no response.');
        if (!chainResponse.ok) throw new Error(firstBody.error || 'FYERS NIFTY option-chain request failed.');
        if (!quoteResponse.ok) throw new Error(quoteBody.error || 'FYERS NIFTY spot quote request failed.');
        const expiryData = Array.isArray(firstBody.data?.expiryData) ? firstBody.data.expiryData : [];
        const eligibleExpiries = expiryData
          .map((item: { date?: string; expiry?: string }) => ({ date: parseDate(String(item.date || '')), timestamp: String(item.expiry || '') }))
          .filter((item: { date: string; timestamp: string }) => item.date && item.timestamp && isEligiblePositionalExpiry(item.date))
          .sort((a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date))
          .slice(0, 5);
        if (active) setFyersExpiryDates(eligibleExpiries.map((item: { date: string }) => item.date));
        const requestedExpiry = selectedExpiryForLiveRef.current;
        const eligibleExpiry = eligibleExpiries.find((item: { date: string }) => item.date === requestedExpiry) || eligibleExpiries[0];
        if (!eligibleExpiry) throw new Error('FYERS कडून eligible NIFTY expiry मिळाली नाही.');
        const firstExpiry = expiryData[0] ? parseDate(String(expiryData[0].date || '')) : '';
        const liveTimestamp = new Date().toISOString();
        const expiryChains: { expiry: string; spot: number; rows: OptionRow[] }[] = [];
        for (let expiryIndex = 0; expiryIndex < eligibleExpiries.length; expiryIndex += 1) {
          const expiry = eligibleExpiries[expiryIndex];
          if (expiryIndex > 0) await new Promise(resolve => window.setTimeout(resolve, 450));
          let chainData = firstBody.data;
          if (firstExpiry !== expiry.date) {
            const params = new URLSearchParams({ index: 'NIFTY', strikecount: '50', timestamp: expiry.timestamp });
            const response = await fetch(`${workerUrl}/api/fyers/option-chain?${params.toString()}`, { headers, cache: 'no-store' });
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || `NIFTY ${expiry.date} expiry request failed.`);
            chainData = body.data;
          }
          const spotQuote = Number(quoteBody.quotes?.['NSE:NIFTY50-INDEX']?.ltp || 0);
          const chainUnderlyingSpot = Number(chainData?.underlyingValue || 0);
          const rawOptions = Array.isArray(chainData?.optionsChain) ? chainData.optionsChain : [];
          const converted: OptionRow[] = rawOptions.flatMap((item: any) => {
            const optionType = String(item.option_type || '').toUpperCase();
            const ltp = Number(item.ltp || 0);
            const strike = Number(item.strike_price || 0);
            if (!['CE', 'PE'].includes(optionType) || !(ltp > 0) || !(strike > 0)) return [];
            // FYERS returns OI/volume in quantity units; scanner's NSE CSV values are lot counts.
            return [{
              expiry: expiry.date, strike, type: optionType as 'CE' | 'PE', ltp,
              oi: Math.round(Number(item.oi || 0) / 65),
              changeOi: Math.round(Number(item.oich || 0) / 65),
              volume: Math.round(Number(item.volume || 0) / 65),
              iv: Number(item.greeks?.iv || item.iv || 0) || undefined,
              bid: Number(item.bid ?? item.bid_price ?? item.bidPrice ?? 0) || undefined,
              ask: Number(item.ask ?? item.ask_price ?? item.askPrice ?? 0) || undefined,
              spot: spotQuote > 0 ? spotQuote : chainUnderlyingSpot
            }];
          });
          const parityEstimatedSpot = estimateSpot(Array.from(new Set(converted.map(r => r.strike))).map(strike => ({
            strike,
            ce: converted.find(r => r.strike === strike && r.type === 'CE')?.ltp || 0,
            pe: converted.find(r => r.strike === strike && r.type === 'PE')?.ltp || 0
          })));
          const spotSource: OptionRow['spotSource'] = spotQuote > 0 ? 'FYERS LIVE' : chainUnderlyingSpot > 0 ? 'CHAIN UNDERLYING' : 'ESTIMATED';
          const estimatedSpot = spotQuote > 0 ? spotQuote : chainUnderlyingSpot > 0 ? chainUnderlyingSpot : parityEstimatedSpot;
          if (!(estimatedSpot > 0) || !converted.length) throw new Error(`FYERS ${expiry.date} expiry मध्ये वैध option rows मिळाले नाहीत.`);
          const liveRows = converted.map(row => ({ ...row, spot: estimatedSpot, source: 'FYERS LIVE' as const, sourceUpdatedAt: liveTimestamp, spotSource }));
          expiryChains.push({ expiry: expiry.date, spot: estimatedSpot, rows: liveRows });
        }
        const liveRows = expiryChains.flatMap(item => item.rows);
        const selectedExpiryChain = expiryChains.find(item => item.expiry === eligibleExpiry.date);
        if (!selectedExpiryChain) throw new Error('Selected NIFTY expiry data unavailable.');
        const estimatedSpot = selectedExpiryChain.spot;
        let previousLiveRows: OptionRow[] = [];
        try { previousLiveRows = JSON.parse(localStorage.getItem('moti_nifty_intraday_previous_v1') || '[]') as OptionRow[]; } catch { previousLiveRows = []; }
        setIntradayPreviousRows(previousLiveRows.filter(row => row.expiry === eligibleExpiry.date));
        localStorage.setItem('moti_nifty_intraday_previous_v1', JSON.stringify(liveRows.filter(row => row.expiry === eligibleExpiry.date)));
        const cloudRows = await loadScannerData<OptionRow[]>('nifty-options');
        const refreshedExpiryDates = new Set(eligibleExpiries.map((item: { date: string }) => item.date));
        const activeExpiryDates = new Set(eligibleExpiries.map((item: { date: string }) => item.date));
        const existing = (cloudRows || rows).filter(row => activeExpiryDates.has(row.expiry) && !refreshedExpiryDates.has(row.expiry));
        const merged = [...existing, ...liveRows].sort((a, b) => a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.type.localeCompare(b.type));
        await saveScannerData('nifty-options', merged);
        if (!active) return;
        setRows(merged);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        const now = new Date();
        const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
        // Intraday refresh updates the live chain only. Persist one Daily Snapshot
        // per expiry only during the dedicated post-market EOD refresh.
        const isEodRefresh = hourKey.endsWith('-EOD');
        if (isEodRefresh) {
          await Promise.all(expiryChains.map(item => saveNiftyOptionsSnapshot({
            date: dateParts, expiry: item.expiry, spot: item.spot, source: 'FYERS LIVE', updatedAt: liveTimestamp,
            rows: item.rows.map(r => ({ expiry: r.expiry, strike: r.strike, type: r.type, ltp: r.ltp, oi: r.oi, changeOi: r.changeOi, volume: r.volume, iv: r.iv }))
          })));
        }
        const cloudHistory = await loadNiftyOptionsHistory<DailySnapshot>();
        const nextHistory = [...cloudHistory].sort((a, b) => a.date.localeCompare(b.date) || String(a.expiry || '').localeCompare(String(b.expiry || ''))).slice(-30);
        if (active) {
          setHistory(nextHistory);
          localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
          setLiveUpdatedAt(new Date().toISOString());
          setLiveStatus(`LIVE REFRESH यशस्वी · ${eligibleExpiries.length} expiries · ${liveRows.length} rows · पुढील refresh 15 मिनिटांत · ${isEodRefresh ? 'आजचा DAILY SNAPSHOT save केला' : 'Daily Snapshot फक्त 15:35 नंतर save होईल'}`);
          setMessage('NIFTY Scanner cloud data FYERS वरून update झाला.');
        }
      } catch (e) {
        if (active) {
          localStorage.removeItem('moti_nifty_live_15m_request_v1');
          lastLiveRequestKey.current = '';
          const failure = e instanceof Error ? e.message : 'FYERS live update failed.';
          setLiveDiagnostics(current => ({
            chain: current.chain === 'Waiting for refresh' ? `FAILED · ${failure}` : current.chain,
            quote: current.quote === 'Waiting for refresh' ? `FAILED · ${failure}` : current.quote,
            vwap: current.vwap === 'Waiting for refresh' ? `FAILED · ${failure}` : current.vwap,
            buildup: current.buildup === 'Waiting for refresh' ? `FAILED · ${failure}` : current.buildup
          }));
          setLiveStatus(failure);
          setError(failure);
        }
      } finally {
        liveRequestBusy.current = false;
      }
    };
    const checkHourlyWindow = () => {
      const now = getIndiaTime();
      if (!['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(now.weekday)) return;
      const minuteOfDay = now.hour * 60 + now.minute;
      const marketOpen = 9 * 60 + 15;
      const marketClose = 15 * 60 + 30;
      // During market hours refresh every 15 minutes. After the close, make
      // one final EOD refresh (15:35 IST) so tomorrow's study has a closing snapshot.
      if (minuteOfDay >= marketOpen && minuteOfDay < marketClose) {
        const refreshMinute = Math.floor(minuteOfDay / 15) * 15;
        const slotKey = `${now.date}-${String(refreshMinute).padStart(4, '0')}`;
        void refreshLiveChain(slotKey);
        return;
      }
      if (minuteOfDay >= 15 * 60 + 35 && minuteOfDay < 16 * 60) {
        void refreshLiveChain(`${now.date}-EOD`);
      }
    };
    const connectAndStart = async () => {
      try {
        const jwt = await getCloudSessionToken();
        const response = await fetch(`${workerUrl}/api/fyers/status`, { headers: { authorization: `Bearer ${jwt}` }, cache: 'no-store' });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'FYERS connection status unavailable.');
        connected = Boolean(body.connected);
        if (!active) return;
        setConnectionStatus(connected ? 'FYERS CONNECTED' : 'FYERS NOT CONNECTED · Connect FYERS करा.');
        if (connected) checkHourlyWindow();
      } catch (e) {
        if (active) setConnectionStatus(`FYERS STATUS CHECK FAILED · ${e instanceof Error ? e.message : 'Unknown error'}`);
      }
    };
    void connectAndStart();
    const timer = window.setInterval(() => { void connectAndStart(); checkHourlyWindow(); }, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);



  const [liveFreshnessNow, setLiveFreshnessNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setLiveFreshnessNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  // Main scanner analytics must use only verified FYERS rows refreshed within 20 minutes.
  // Stored CSV rows and stale FYERS rows remain archived but cannot drive live decisions.
  const freshLiveRows = useMemo(() => rows.filter(r => {
    if (r.source !== 'FYERS LIVE' || !r.sourceUpdatedAt) return false;
    const age = liveFreshnessNow - new Date(r.sourceUpdatedAt).getTime();
    return Number.isFinite(age) && age >= 0 && age <= 20 * 60 * 1000;
  }), [rows, liveFreshnessNow]);
  // Keep eligible expiry choices visible from saved chain rows even when the live feed is stale.
  // The actual analytics chain below still uses freshLiveRows only, so stale rows never drive signals.
  const expiries = useMemo(() => Array.from(new Set([...fyersExpiryDates, ...rows.filter(r => isEligiblePositionalExpiry(r.expiry)).map(r => r.expiry), ...history.flatMap(h => h.rows.map(r => r.expiry))].filter(isEligiblePositionalExpiry))).sort().slice(0, 5), [fyersExpiryDates, rows, history, todayKey]);
  const groupExpiries = useMemo(() => {
    // Classify every expiry by its actual calendar distance, not by its position in the uploaded file.
    return expiries.filter(expiry => getExpiryBucket(expiry) === expiryGroup);
  }, [expiries, expiryGroup, todayKey]);
  const selectedExpiry = groupExpiries.includes(expiryChoice) ? expiryChoice : groupExpiries[0] || '';
  selectedExpiryForLiveRef.current = selectedExpiry;
  const selectedLiveRows = useMemo(() => freshLiveRows.filter(r => r.expiry === selectedExpiry), [freshLiveRows, selectedExpiry]);
  const selectedHistoricalSnapshot = useMemo(() => history.filter(h => (h.expiry === selectedExpiry || (!h.expiry && h.rows.some(r => r.expiry === selectedExpiry))) && h.rows.some(r => r.expiry === selectedExpiry)).sort((a, b) => (b.updatedAt || b.date).localeCompare(a.updatedAt || a.date))[0] || null, [history, selectedExpiry]);
  const historicalRows = useMemo(() => selectedHistoricalSnapshot ? selectedHistoricalSnapshot.rows.filter(r => r.expiry === selectedExpiry).map(r => ({ ...r, changeOi: r.changeOi || 0, volume: r.volume || 0, spot: selectedHistoricalSnapshot.spot, source: 'HISTORICAL SNAPSHOT' as const, sourceUpdatedAt: selectedHistoricalSnapshot.updatedAt || selectedHistoricalSnapshot.date, spotSource: 'OLD DATA' as const })) : [], [selectedHistoricalSnapshot, selectedExpiry]);
  const chain = selectedLiveRows.length ? selectedLiveRows : historicalRows;
  // Keep the entire analytics dashboard in one data mode for the selected expiry.
  // If the selected expiry has fresh FYERS rows, use only live rows across all expiries.
  // Otherwise use only the latest saved snapshot per expiry; never combine live + historical rows.
  const analyticsRows = useMemo(() => {
    if (selectedLiveRows.length) return freshLiveRows.filter(row => expiries.includes(row.expiry));
    if (!historicalRows.length) return [];
    const latestByExpiry = new Map<string, DailySnapshot>();
    history.forEach(snapshot => snapshot.rows.forEach(row => {
      if (!expiries.includes(row.expiry)) return;
      const current = latestByExpiry.get(row.expiry);
      if (!current || (snapshot.updatedAt || snapshot.date) > (current.updatedAt || current.date)) latestByExpiry.set(row.expiry, snapshot);
    }));
    return Array.from(latestByExpiry.entries()).flatMap(([expiry, snapshot]) =>
      snapshot.rows.filter(row => row.expiry === expiry).map(row => ({
        ...row, changeOi: row.changeOi || 0, volume: row.volume || 0, spot: snapshot.spot,
        source: 'HISTORICAL SNAPSHOT' as const, sourceUpdatedAt: snapshot.updatedAt || snapshot.date,
        spotSource: 'OLD DATA' as const
      }))
    );
  }, [selectedLiveRows, historicalRows, freshLiveRows, history, expiries]);
  const oiIncreaseLeaders = useMemo(() => {
    const grouped = new Map<string, { expiry: string; strike: number; type: 'CE' | 'PE'; oi: number; changeOi: number; volume: number; spot: number; source?: string; updatedAt?: string }>();
    analyticsRows.forEach(row => {
      const key = row.expiry + '|' + row.strike + '|' + row.type;
      const item = grouped.get(key) || { expiry: row.expiry, strike: row.strike, type: row.type, oi: 0, changeOi: 0, volume: 0, spot: row.spot, source: row.source, updatedAt: row.sourceUpdatedAt };
      item.oi += row.oi; item.changeOi += row.changeOi || 0; item.volume += row.volume || 0;
      grouped.set(key, item);
    });
    return Array.from(grouped.values()).filter(x => x.changeOi > 0).sort((a, b) => b.changeOi - a.changeOi).slice(0, 20);
  }, [analyticsRows]);
  const usingHistoricalSnapshot = !selectedLiveRows.length && historicalRows.length > 0;
  const selectedExpirySource = useMemo(() => {
    const timestamps = chain.map(r => r.sourceUpdatedAt || '').filter(Boolean).sort();
    const source = chain[0]?.source;
    const updatedAt = timestamps[timestamps.length - 1] || '';
    const ageMs = updatedAt ? Date.now() - new Date(updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const storedSpotSource = chain[0]?.spotSource;
    const spotSource = source === 'HISTORICAL SNAPSHOT' ? 'OLD DATA' : ageMs > 20 * 60 * 1000 ? 'OLD DATA' : storedSpotSource || (source === 'CSV IMPORT' ? 'CSV IMPORT' : source === 'FYERS LIVE' ? 'FYERS LIVE' : 'OLD DATA');
    return { source: source || 'LEGACY / UNKNOWN', updatedAt, spotSource };
  }, [chain]);
  const summary = useMemo(() => {
    const ce = chain.filter(r => r.type === 'CE');
    const pe = chain.filter(r => r.type === 'PE');
    const ceOi = ce.reduce((s, r) => s + r.oi, 0);
    const peOi = pe.reduce((s, r) => s + r.oi, 0);
    const ceChg = ce.reduce((s, r) => s + r.changeOi, 0);
    const peChg = pe.reduce((s, r) => s + r.changeOi, 0);
    const pcr = ceOi ? peOi / ceOi : 0;
    const bias = pcr >= 1.1 && peChg > ceChg ? 'BULLISH' : pcr <= 0.9 && ceChg > peChg ? 'BEARISH' : 'WAIT';
    const spot = chain.length ? chain[0].spot : 0;
    return { ceOi, peOi, ceChg, peChg, pcr, bias, spot };
  }, [chain]);
  const rangeRows = useMemo(() => chain.filter(r => r.strike >= summary.spot - 600 && r.strike <= summary.spot + 600), [chain, summary.spot]);
  const maxPainAnalytics = useMemo(() => {
    const grouped = new Map<number, { ceOi: number; peOi: number }>();
    chain.forEach(row => { const value = grouped.get(row.strike) || { ceOi: 0, peOi: 0 }; if (row.type === 'CE') value.ceOi += Math.max(0, row.oi); else value.peOi += Math.max(0, row.oi); grouped.set(row.strike, value); });
    const strikes = Array.from(grouped.keys()).sort((a, b) => a - b);
    const paired = strikes.filter(strike => (grouped.get(strike)?.ceOi || 0) > 0 && (grouped.get(strike)?.peOi || 0) > 0);
    const candidates = strikes.map(settlement => ({ strike: settlement, pain: strikes.reduce((total, optionStrike) => { const oi = grouped.get(optionStrike)!; return total + Math.max(0, settlement - optionStrike) * oi.ceOi + Math.max(0, optionStrike - settlement) * oi.peOi; }, 0) })).sort((a, b) => a.pain - b.pain);
    const nearest = strikes.slice().sort((a, b) => Math.abs(a - summary.spot) - Math.abs(b - summary.spot)).slice(0, 5);
    const atmCeOi = chain.filter(row => nearest.includes(row.strike) && row.type === 'CE').reduce((sum, row) => sum + Math.max(0, row.oi), 0);
    const atmPeOi = chain.filter(row => nearest.includes(row.strike) && row.type === 'PE').reduce((sum, row) => sum + Math.max(0, row.oi), 0);
    const timestamps = chain.map(row => row.sourceUpdatedAt || '').filter(Boolean).sort();
    const updatedAt = timestamps[timestamps.length - 1] || '';
    const ageMs = updatedAt ? Date.now() - new Date(updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const fresh = ageMs >= 0 && ageMs <= 20 * 60 * 1000 && Boolean(summary.spot);
    const historical = chain[0]?.source === 'HISTORICAL SNAPSHOT';
    const ready = (fresh || historical) && paired.length >= 5 && candidates.length >= 5;
    return { maxPain: ready ? candidates[0]?.strike || 0 : 0, gap: ready ? (candidates[0]?.strike || 0) - summary.spot : 0, pairedStrikes: paired.length, atmPcr: atmCeOi > 0 ? atmPeOi / atmCeOi : 0, atmCeOi, atmPeOi, nearestStrikes: nearest.sort((a, b) => a - b), fresh, historical, ready, updatedAt };
  }, [chain, summary.spot]);
  const expirySnapshots = useMemo(() => history.filter(h => h.expiry === selectedExpiry || (!h.expiry && h.rows.some(r => r.expiry === selectedExpiry))), [history, selectedExpiry]);
  const latestSnapshot = expirySnapshots.slice().sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const previousSnapshot = latestSnapshot
    ? expirySnapshots.filter(h => h.date < latestSnapshot.date).sort((a, b) => b.date.localeCompare(a.date))[0] || null
    : null;
  const comparisonSnapshot = expirySnapshots.filter(h => h.date < localDateKey()).sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const activeExpirySet = useMemo(() => new Set(expiries), [expiries]);
  const activeHistory = useMemo(() => history.filter(snapshot => snapshot.rows.some(row => activeExpirySet.has(row.expiry))), [history, activeExpirySet]);
  const historyDays = useMemo(() => new Set(activeHistory.map(h => h.date)).size, [activeHistory]);
  const historySourceCounts = useMemo(() => ({ live: activeHistory.filter(h => h.source === 'FYERS LIVE').length, csv: activeHistory.filter(h => h.source === 'CSV IMPORT').length, legacy: activeHistory.filter(h => !h.source).length }), [activeHistory]);
  const intradayComparisonRows = useMemo(() => intradayPreviousRows.filter(r => r.expiry === selectedExpiry), [intradayPreviousRows, selectedExpiry]);
  const priceOiComparisonLabel = intradayComparisonRows.length
    ? 'LIVE REFRESH vs मागील LIVE REFRESH'
    : 'LIVE DATA · PRIOR LIVE REFRESH उपलब्ध नाही';
  const priorByContract = useMemo(() => new Map(intradayComparisonRows.map(r => [`${r.strike}-${r.type}`, r])), [intradayComparisonRows]);
  const priceOiSignals = useMemo(() => chain.map(r => {
    const old = priorByContract.get(`${r.strike}-${r.type}`);
    const peerVolumes = chain.filter(x => x.type === r.type && x.volume > 0).map(x => x.volume).sort((a, b) => a - b);
    const medianVolume = peerVolumes.length ? peerVolumes[Math.floor(peerVolumes.length / 2)] : 0;
    const volumeConfirmed = r.volume > 0 && medianVolume > 0 && r.volume >= medianVolume;
    if (!old) return { ...r, signal: 'NO PRIOR SNAPSHOT', signalType: 'neutral', oldLtp: undefined as number | undefined, oldOi: undefined as number | undefined, priceChangePct: undefined as number | undefined, oiDeltaSinceSnapshot: undefined as number | undefined, oiChangePct: undefined as number | undefined, strength: 'UNCONFIRMED', strengthScore: 0, volumeConfirmed: false, medianVolume, confidence: 'NO PRIOR DATA' };
    const priceUp = r.ltp > old.ltp; const priceDown = r.ltp < old.ltp;
    const oiUp = r.oi > old.oi; const oiDown = r.oi < old.oi;
    const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
    const signalType = priceUp && oiUp || priceUp && oiDown ? 'bullish' : priceDown && oiUp || priceDown && oiDown ? 'bearish' : 'neutral';
    const priceChangePct = old.ltp > 0 ? (r.ltp - old.ltp) / old.ltp * 100 : 0;
    const oiDeltaSinceSnapshot = r.oi - old.oi;
    const oiChangePct = old.oi > 0 ? oiDeltaSinceSnapshot / old.oi * 100 : 0;
    const priceScore = Math.min(35, Math.abs(priceChangePct) / 1 * 35);
    const oiScore = Math.min(35, Math.abs(oiChangePct) / 5 * 35);
    const volumeScore = medianVolume > 0 ? Math.min(30, r.volume / medianVolume * 30) : 0;
    const strengthScore = Math.round(priceScore + oiScore + volumeScore);
    const thresholdsMet = Math.abs(priceChangePct) >= 0.25 && Math.abs(oiChangePct) >= 1;
    const strength = signal === 'NO CLEAR CHANGE' ? 'NO CLEAR CHANGE' : !thresholdsMet || r.volume <= 0 ? 'WEAK' : strengthScore >= 75 && volumeConfirmed ? 'STRONG' : strengthScore >= 50 ? 'MEDIUM' : 'WEAK';
    const confidence = volumeConfirmed ? 'VOLUME CONFIRMED' : r.volume > 0 ? 'BELOW MEDIAN VOLUME' : 'NO VOLUME';
    return { ...r, signal, signalType, oldLtp: old.ltp, oldOi: old.oi, priceChangePct, oiDeltaSinceSnapshot, oiChangePct, strength, strengthScore, volumeConfirmed, medianVolume, confidence };
  }), [chain, priorByContract]);
  const pcrHistory = useMemo(() => [...history].sort((a, b) => a.date.localeCompare(b.date)).map(h => { const ce = h.rows.filter(r => r.expiry === selectedExpiry && r.type === 'CE').reduce((s, r) => s + r.oi, 0); const pe = h.rows.filter(r => r.expiry === selectedExpiry && r.type === 'PE').reduce((s, r) => s + r.oi, 0); return { date: h.date, pcr: ce ? pe / ce : 0 }; }).filter(x => x.pcr > 0).slice(-7), [history, selectedExpiry]);
  const strikeStats = useMemo(() => {
    const grouped = new Map<number, { strike: number; ceOi: number; peOi: number; ceChange: number; peChange: number; ceVol: number; peVol: number }>();
    for (const r of rangeRows) {
      const v = grouped.get(r.strike) || { strike: r.strike, ceOi: 0, peOi: 0, ceChange: 0, peChange: 0, ceVol: 0, peVol: 0 };
      if (r.type === 'CE') { v.ceOi += r.oi; v.ceChange += r.changeOi; v.ceVol += r.volume; }
      else { v.peOi += r.oi; v.peChange += r.changeOi; v.peVol += r.volume; }
      grouped.set(r.strike, v);
    }
    return Array.from(grouped.values()).sort((a, b) => a.strike - b.strike);
  }, [rangeRows]);
  const classifiedStrikes = strikeStats.map(s => ({ ...s, signal: s.peChange > 0 && s.ceChange < 0 ? 'BULLISH · PE OI वाढ / CE OI कमी' : s.ceChange > 0 && s.peChange < 0 ? 'BEARISH · CE OI वाढ / PE OI कमी' : s.ceChange > 0 && s.peChange > 0 ? 'MIXED · दोन्ही OI वाढ' : s.ceChange < 0 && s.peChange < 0 ? 'UNWINDING · दोन्ही OI कमी' : 'NEUTRAL · स्पष्ट संकेत नाही', signalType: s.peChange > 0 && s.ceChange < 0 ? 'bullish' : s.ceChange > 0 && s.peChange < 0 ? 'bearish' : 'neutral' }));
  const maxCe = [...strikeStats].sort((a, b) => b.ceOi - a.ceOi)[0];
  const maxPe = [...strikeStats].sort((a, b) => b.peOi - a.peOi)[0];
  const candidates = useMemo(() => {
    if (!chain.length || summary.bias === 'WAIT') return [];
    const type = summary.bias === 'BULLISH' ? 'CE' : 'PE';
    return rangeRows.filter(r => r.type === type).sort((a, b) => b.changeOi - a.changeOi).slice(0, 5);
  }, [chain, rangeRows, summary]);
  const tradeContracts = useMemo(() => rangeRows.filter(r => r.ltp > 0 && r.ltp * lotSize <= 10000).slice().sort((a, b) => Math.abs(a.strike - summary.spot) - Math.abs(b.strike - summary.spot) || a.type.localeCompare(b.type)), [rangeRows, summary.spot, lotSize]);
  const tradeLotRows = tradeContracts.map(r => { const perLotRisk = r.ltp * (stopPct / 100) * lotSize; const premiumPerLot = r.ltp * lotSize; const riskLots = perLotRisk > 0 ? Math.floor(1500 / perLotRisk) : 0; const capitalLots = premiumPerLot > 0 ? Math.floor(capital / premiumPerLot) : 0; return { ...r, perLotRisk, premiumPerLot, maxLots: Math.min(riskLots, capitalLots) }; }).filter(r => r.maxLots > 0 && r.perLotRisk <= 1500 && r.premiumPerLot <= capital);
  const selectedTradeContract = tradeLotRows.find(r => `${r.expiry}|${r.strike}|${r.type}` === tradeContractKey) || null;
  const proRadar = useMemo(() => {
    // Build the radar independently for every expiry currently loaded in the scanner.
    return expiries.flatMap(expiry => {
      const expiryRows = analyticsRows.filter(r => r.expiry === expiry);
      const spot = expiryRows[0]?.spot || 0;
      if (!expiryRows.length || !spot) return [];
      const expiryChain = expiryRows;
      const ceRows = expiryChain.filter(r => r.type === 'CE');
      const peRows = expiryChain.filter(r => r.type === 'PE');
      const ceOi = ceRows.reduce((sum, r) => sum + r.oi, 0);
      const peOi = peRows.reduce((sum, r) => sum + r.oi, 0);
      const ceChg = ceRows.reduce((sum, r) => sum + r.changeOi, 0);
      const peChg = peRows.reduce((sum, r) => sum + r.changeOi, 0);
      const pcr = ceOi ? peOi / ceOi : 0;
      const bias = pcr >= 1.1 && peChg > ceChg ? 'BULLISH' : pcr <= 0.9 && ceChg > peChg ? 'BEARISH' : 'WAIT';
      const expiryRangeRows = expiryChain.filter(r => r.strike >= spot - 600 && r.strike <= spot + 600);
      const priorSnapshots = history.filter(h => h.expiry === expiry || (!h.expiry && h.rows.some(r => r.expiry === expiry))).sort((a, b) => b.date.localeCompare(a.date));
      const previous = priorSnapshots.find(h => h.date < localDateKey());
      const previousByContract = new Map((previous?.rows || []).filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      const intradayByContract = new Map(intradayPreviousRows.filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      const types: ('CE' | 'PE')[] = bias === 'BULLISH' ? ['CE'] : bias === 'BEARISH' ? ['PE'] : ['CE', 'PE'];
      return types.flatMap(type => {
        const eligibleOptions = expiryRangeRows.filter(r => r.type === type && r.ltp > 0 && r.ltp * lotSize <= 10000);
        const maxVolume = Math.max(1, ...eligibleOptions.map(r => r.volume));
        const supportiveOi = type === 'CE' ? peChg > 0 && ceChg <= 0 : ceChg > 0 && peChg <= 0;
        return eligibleOptions.map(option => {
          const distance = Math.abs(option.strike - spot) / spot * 100;
          const nearAtmScore = Math.max(0, 10 - distance * 8);
          const pcrScore = type === 'CE' ? (pcr >= 1.2 ? 15 : pcr >= 1.05 ? 10 : 0) : (pcr <= 0.8 ? 15 : pcr <= 0.95 ? 10 : 0);
          const oiScore = supportiveOi ? 20 : 0;
          const volumeScore = Math.min(15, option.volume / maxVolume * 15);
          const dailyOld = previousByContract.get(`${option.strike}-${option.type}`);
          const liveOld = intradayByContract.get(`${option.strike}-${option.type}`);
          const old = liveOld || dailyOld;
          const priceUp = Boolean(old && option.ltp > old.ltp);
          const oiUp = Boolean(old && option.oi > old.oi);
          const priceDown = Boolean(old && option.ltp < old.ltp);
          const oiDown = Boolean(old && option.oi < old.oi);
          const signal = !old ? 'PRIOR SNAPSHOT नाही' : priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
          const priceChangePct = old && old.ltp > 0 ? (option.ltp - old.ltp) / old.ltp * 100 : 0;
          const oiChangePct = old && old.oi > 0 ? (option.oi - old.oi) / old.oi * 100 : 0;
          const mid = option.bid && option.ask ? (option.bid + option.ask) / 2 : 0;
          const spreadPct = mid > 0 && option.ask! >= option.bid! ? ((option.ask! - option.bid!) / mid) * 100 : null;
          const ivValid = Number(option.iv) >= 5 && Number(option.iv) <= 50;
          const spreadValid = spreadPct !== null && spreadPct <= 2;
          const typeVolumes = expiryChain.filter(r => r.type === option.type && r.volume > 0).map(r => r.volume).sort((a, b) => a - b);
          const medianVolume = typeVolumes.length ? typeVolumes[Math.floor(typeVolumes.length / 2)] : 0;
          const volumeConfirmed = option.volume > 0 && medianVolume > 0 && option.volume >= medianVolume;
          const momentumScore = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING' ? 20 : 0;
          const biasScore = bias === 'WAIT' ? 0 : 20;
          const rawScore = Math.round(nearAtmScore + pcrScore + oiScore + volumeScore + momentumScore + biasScore);
          const hasPriorSnapshot = Boolean(old);
          const score = hasPriorSnapshot ? Math.min(100, rawScore) : Math.min(60, rawScore);
          const strengthScore = Math.round(Math.min(35, Math.abs(priceChangePct) / 1 * 35) + Math.min(35, Math.abs(oiChangePct) / 5 * 35) + (medianVolume > 0 ? Math.min(30, option.volume / medianVolume * 30) : 0));
          const thresholdsMet = Math.abs(priceChangePct) >= 0.25 && Math.abs(oiChangePct) >= 1;
          const strength = !hasPriorSnapshot ? 'UNCONFIRMED' : signal === 'NO CLEAR CHANGE' ? 'NO CLEAR CHANGE' : !thresholdsMet || option.volume <= 0 ? 'WEAK' : strengthScore >= 75 && volumeConfirmed ? 'STRONG' : strengthScore >= 50 ? 'MEDIUM' : 'WEAK';
          const premiumPerLot = option.ltp * lotSize;
          const perLotRisk = option.ltp * (stopPct / 100) * lotSize;
          const maxLots = Math.min(Math.floor(capital / premiumPerLot), Math.floor(1500 / perLotRisk));
          const alignedMomentum = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING';
          const liveDataFresh = Boolean(option.sourceUpdatedAt && Date.now() - new Date(option.sourceUpdatedAt).getTime() <= 20 * 60 * 1000);
          const decision = !liveDataFresh || !hasPriorSnapshot || bias === 'WAIT' || !volumeConfirmed || !spreadValid || !ivValid || !alignedMomentum || maxLots <= 0 || score < 75 ? (maxLots <= 0 || (spreadPct !== null && spreadPct > 3) || (option.iv && option.iv > 60) ? 'AVOID' : 'WAIT') : 'BUY';
          return { ...option, bias, score, distance, premiumPerLot, perLotRisk, maxLots, withinRiskLimit: maxLots > 0, signal, hasPriorSnapshot, priceChangePct, oiChangePct, medianVolume, volumeConfirmed, strength, strengthScore, spreadPct, spreadValid, ivValid, decision, intradayCompared: Boolean(liveOld) };
        }).sort((a, b) => b.score - a.score).slice(0, 3).map(option => ({ ...option, expiry }));
      });
    });
  }, [expiries, analyticsRows, history, capital, lotSize, stopPct, intradayPreviousRows, liveUpdatedAt]);
  const allExpiryAnalytics = useMemo(() => expiries.map(expiry => {
    const expiryRows = analyticsRows.filter(r => r.expiry === expiry);
    const spot = expiryRows[0]?.spot || 0;
    const ceRows = expiryRows.filter(r => r.type === 'CE'), peRows = expiryRows.filter(r => r.type === 'PE');
    const ceOi = ceRows.reduce((v,r)=>v+r.oi,0), peOi = peRows.reduce((v,r)=>v+r.oi,0);
    const ceChange = ceRows.reduce((v,r)=>v+r.changeOi,0), peChange = peRows.reduce((v,r)=>v+r.changeOi,0);
    const pcr = ceOi ? peOi/ceOi : 0;
    const grouped = new Map<number,{strike:number;ceOi:number;peOi:number}>();
    expiryRows.filter(r=>r.strike>=spot-600&&r.strike<=spot+600).forEach(r=>{const x=grouped.get(r.strike)||{strike:r.strike,ceOi:0,peOi:0};if(r.type==='CE')x.ceOi+=r.oi;else x.peOi+=r.oi;grouped.set(r.strike,x);});
    const strikes=Array.from(grouped.values()), resistance=strikes.slice().sort((a,b)=>b.ceOi-a.ceOi)[0], support=strikes.slice().sort((a,b)=>b.peOi-a.peOi)[0];
    const snapshots=history.filter(h=>h.expiry===expiry||(!h.expiry&&h.rows.some(r=>r.expiry===expiry))).sort((a,b)=>b.date.localeCompare(a.date));
    const latest=snapshots[0], previous=snapshots.find(h=>h.date<(latest?.date||localDateKey()));
    const oldMap=new Map((previous?.rows||[]).filter(r=>r.expiry===expiry).map(r=>[`${r.strike}-${r.type}`,r]));
    const buildup={long:0,short:0,covering:0,unwinding:0};
    if(previous)expiryRows.forEach(r=>{const old=oldMap.get(`${r.strike}-${r.type}`);if(!old)return;const up=r.ltp>old.ltp,down=r.ltp<old.ltp,oiUp=r.oi>old.oi,oiDown=r.oi<old.oi;if(up&&oiUp)buildup.long++;else if(down&&oiUp)buildup.short++;else if(up&&oiDown)buildup.covering++;else if(down&&oiDown)buildup.unwinding++;});
    const oldCe=previous?.rows.filter(r=>r.expiry===expiry&&r.type==='CE').reduce((v,r)=>v+r.oi,0)||0,oldPe=previous?.rows.filter(r=>r.expiry===expiry&&r.type==='PE').reduce((v,r)=>v+r.oi,0)||0;
    const previousPcr=oldCe?oldPe/oldCe:0,pcrTrend=previousPcr?(pcr>previousPcr?'UP':pcr<previousPcr?'DOWN':'FLAT'):'NO PRIOR DATA';
    const bias=pcr>=1.1&&peChange>ceChange?'BULLISH':pcr<=0.9&&ceChange>peChange?'BEARISH':'NEUTRAL';
    const heatmap=strikes.filter(x=>x.ceOi>0||x.peOi>0).sort((a,b)=>(b.ceOi+b.peOi)-(a.ceOi+a.peOi)).slice(0,12).sort((a,b)=>a.strike-b.strike);
    return {expiry,spot,ceOi,peOi,ceChange,peChange,pcr,previousPcr,pcrTrend,resistance,support,buildup,hasPrevious:Boolean(previous),rowCount:expiryRows.length,bias,heatmap};
  }).filter(x=>x.rowCount>0),[expiries,analyticsRows,history]);
  // Market Pulse uses only the five nearest eligible expiries; distant contracts
  // with negligible OI must not distort the combined PCR / directional read.
  const marketPulseExpiries = useMemo(() => allExpiryAnalytics.slice(0, 5), [allExpiryAnalytics]);
  const overallMarketDirection = useMemo(() => {
    const ceOi = marketPulseExpiries.reduce((v, x) => v + x.ceOi, 0);
    const peOi = marketPulseExpiries.reduce((v, x) => v + x.peOi, 0);
    const ceChange = marketPulseExpiries.reduce((v, x) => v + x.ceChange, 0);
    const peChange = marketPulseExpiries.reduce((v, x) => v + x.peChange, 0);
    const pcr = ceOi > 0 ? peOi / ceOi : 0;
    const bias = pcr >= 1.1 && peChange > ceChange ? 'BULLISH' : pcr <= 0.9 && ceChange > peChange ? 'BEARISH' : 'NEUTRAL';
    return { ceOi, peOi, ceChange, peChange, pcr, bias,
      bullish: marketPulseExpiries.filter(x => x.bias === 'BULLISH').length,
      bearish: marketPulseExpiries.filter(x => x.bias === 'BEARISH').length,
      neutral: marketPulseExpiries.filter(x => x.bias === 'NEUTRAL').length };
  }, [marketPulseExpiries]);
  const momentumAlerts = useMemo(() => {
    // Compare only the selected expiry against its latest prior-day snapshot.
    return (selectedExpiry ? [selectedExpiry] : []).flatMap(expiry => {
      const snapshots = history
        .filter(h => h.expiry === expiry || (!h.expiry && h.rows.some(r => r.expiry === expiry)))
        .filter(h => h.date < localDateKey())
        .sort((a, b) => b.date.localeCompare(a.date));
      const previous = snapshots[0];
      if (!previous) return [];
      const oldMap = new Map(previous.rows.filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      return freshLiveRows.filter(r => r.expiry === expiry).flatMap(r => {
        const old = oldMap.get(`${r.strike}-${r.type}`);
        if (!old) return [];
        const priceUp = r.ltp > old.ltp, priceDown = r.ltp < old.ltp;
        const oiUp = r.oi > old.oi, oiDown = r.oi < old.oi;
        const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : '';
        if (!signal) return [];
        return [{ ...r, previousDate: previous.date, previousLtp: old.ltp, previousOi: old.oi, priceChangePct: old.ltp > 0 ? (r.ltp - old.ltp) / old.ltp * 100 : 0, oiDelta: r.oi - old.oi, signal, signalType: signal === 'LONG BUILDUP' || signal === 'SHORT COVERING' ? 'bullish' : 'bearish' }];
      });
    }).sort((a, b) => Math.abs(b.oiDelta) - Math.abs(a.oiDelta));
  }, [selectedExpiry, freshLiveRows, history]);
  const momentumSummary = useMemo(() => ({
    long: momentumAlerts.filter(x => x.signal === 'LONG BUILDUP').length,
    short: momentumAlerts.filter(x => x.signal === 'SHORT BUILDUP').length,
    covering: momentumAlerts.filter(x => x.signal === 'SHORT COVERING').length,
    unwinding: momentumAlerts.filter(x => x.signal === 'LONG UNWINDING').length,
  }), [momentumAlerts]);
  // Daily-only historical signal evaluation using three consecutive saved snapshot dates (FYERS LIVE or CSV IMPORT).
  const dailyAccuracy = useMemo(() => {
    const byExpiry = new Map<string, DailySnapshot[]>();
    for (const snapshot of history) for (const expiry of new Set(snapshot.rows.map(r => r.expiry).filter(expiry => activeExpirySet.has(expiry)))) {
      const list = byExpiry.get(expiry) || [];
      list.push({ ...snapshot, rows: snapshot.rows.filter(r => r.expiry === expiry) });
      byExpiry.set(expiry, list);
    }
    const stats: Record<string, { total: number; correct: number; moveSum: number }> = {
      'LONG BUILDUP': { total: 0, correct: 0, moveSum: 0 }, 'SHORT BUILDUP': { total: 0, correct: 0, moveSum: 0 },
      'SHORT COVERING': { total: 0, correct: 0, moveSum: 0 }, 'LONG UNWINDING': { total: 0, correct: 0, moveSum: 0 },
    };
    for (const snapshots of byExpiry.values()) {
      const ordered = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 1; i < ordered.length - 1; i++) {
        const prev = new Map(ordered[i - 1].rows.map(r => [String(r.strike) + '|' + r.type, r]));
        const next = new Map(ordered[i + 1].rows.map(r => [String(r.strike) + '|' + r.type, r]));
        for (const current of ordered[i].rows) {
          const old = prev.get(String(current.strike) + '|' + current.type);
          const future = next.get(String(current.strike) + '|' + current.type);
          if (!old || !future || old.ltp <= 0 || current.ltp <= 0 || future.ltp === current.ltp) continue;
          const up = current.ltp > old.ltp, down = current.ltp < old.ltp;
          const oiUp = current.oi > old.oi, oiDown = current.oi < old.oi;
          const signal = up && oiUp ? 'LONG BUILDUP' : down && oiUp ? 'SHORT BUILDUP' : up && oiDown ? 'SHORT COVERING' : down && oiDown ? 'LONG UNWINDING' : '';
          if (!signal) continue;
          const move = (future.ltp - current.ltp) / current.ltp * 100;
          const bullish = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING';
          stats[signal].total++;
          stats[signal].moveSum += move;
          if (bullish ? move > 0 : move < 0) stats[signal].correct++;
        }
      }
    }
    const signals = Object.entries(stats).map(([signal, v]) => ({ signal, ...v, accuracy: v.total ? v.correct / v.total * 100 : 0, avgMove: v.total ? v.moveSum / v.total : 0 }));
    const total = signals.reduce((n, x) => n + x.total, 0);
    const correct = signals.reduce((n, x) => n + x.correct, 0);
    return { signals, total, correct, accuracy: total ? correct / total * 100 : 0 };
  }, [history, activeExpirySet]);

  const handleUpload = async (file?: File) => {
    if (!file) return;
    setLoading(true); setError(''); setMessage('');
    try {
      const suppliedSpot = Number(manualSpot.replace(/[,₹\s]/g, ''));
      if (manualSpot.trim() && (!Number.isFinite(suppliedSpot) || suppliedSpot <= 0)) throw new Error('NIFTY Spot योग्य आकड्यात भरा.');
      const parsedRows = parseCsv(await file.text(), file.name, suppliedSpot);
      if (!parsedRows.length) throw new Error('वाचता येणाऱ्या NIFTY option rows सापडल्या नाहीत.');
      const csvTimestamp = new Date().toISOString();
      const parsed = parsedRows.map(r => ({ ...r, ...(suppliedSpot > 0 ? { spot: suppliedSpot } : {}), source: 'CSV IMPORT' as const, sourceUpdatedAt: csvTimestamp }));

      // Keep other expiries already uploaded today; replace only expiries present in this CSV.
      const cloudRows = await loadScannerData<OptionRow[]>('nifty-options');
      const existingRows = (cloudRows || rows).filter(row => isEligiblePositionalExpiry(row.expiry));
      const eligibleParsed = parsed.filter(row => isEligiblePositionalExpiry(row.expiry));
      const retainedExpiryDates = new Set([...existingRows, ...eligibleParsed].map(row => row.expiry).sort().slice(0, 5));
      const retainedExistingRows = existingRows.filter(row => retainedExpiryDates.has(row.expiry));
      const retainedParsedRows = eligibleParsed.filter(row => retainedExpiryDates.has(row.expiry));
      const uploadedExpiries = new Set(retainedParsedRows.map(r => r.expiry));
      const mergedByContract = new Map<string, OptionRow>();
      for (const row of retainedExistingRows) {
        if (!uploadedExpiries.has(row.expiry)) mergedByContract.set(`${row.expiry}|${row.strike}|${row.type}`, row);
      }
      for (const row of retainedParsedRows) mergedByContract.set(`${row.expiry}|${row.strike}|${row.type}`, row);
      const mergedRows = Array.from(mergedByContract.values()).sort((a, b) =>
        a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.type.localeCompare(b.type)
      );
      await saveScannerData('nifty-options', mergedRows);
      setRows(mergedRows);
      const now = new Date();
      const snapshotDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
      const snapshot: DailySnapshot = { date: snapshotDate, spot: parsed[0]?.spot || 0, source: 'CSV IMPORT', rows: retainedParsedRows.map(r => ({ expiry: r.expiry, strike: r.strike, type: r.type, ltp: r.ltp, oi: r.oi, changeOi: r.changeOi, volume: r.volume, iv: r.iv })) };
      // Worker stores each expiry independently under (upload date + expiry).
      await saveNiftyOptionsSnapshot(snapshot);
      const cloudHistory = await loadNiftyOptionsHistory<DailySnapshot>();
      const nextHistory = [...cloudHistory].sort((a, b) => a.date.localeCompare(b.date) || String(a.expiry || '').localeCompare(String(b.expiry || '')));
      setHistory(nextHistory);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedRows));
      setExpiryChoice('');
      setMessage(`${retainedParsedRows.length} option rows nearest 5 expiries मध्ये save केले; Main Scanner update झाला. ${suppliedSpot > 0 ? `तुम्ही दिलेला NIFTY Spot ₹${fmt(suppliedSpot)} वापरला.` : 'NIFTY Spot CE-PE premium parity वरून अंदाजे काढला आहे.'} Daily snapshot save झाला.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'CSV वाचता आला नाही.'); }
    finally { setLoading(false); }
  };
  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([csvTemplate], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'moti-nifty-option-chain-template.csv'; a.click(); URL.revokeObjectURL(url);
  };

  const savePaperTrade = (contract: OptionRow) => {
    const trade = { id: `${Date.now()}-${contract.strike}-${contract.type}`, date: localDateKey(), expiry: contract.expiry, strike: contract.strike, type: contract.type, entry: contract.ltp, qty: lotSize, status: 'OPEN' as const };
    const next = [trade, ...paperTrades].slice(0, 200);
    setPaperTrades(next); localStorage.setItem('moti_nifty_paper_trades_v1', JSON.stringify(next));
    setMessage(`Paper trade saved: ${contract.strike} ${contract.type} @ ₹${fmt(contract.ltp)}`);
  };
  const closePaperTrade = (id: string, liveExit: number) => {
    if (!(liveExit > 0) || !Number.isFinite(liveExit)) { setError('या contract चा fresh FYERS LTP उपलब्ध नाही; trade बंद केलेला नाही.'); return; }
    const next = paperTrades.map(t => t.id === id ? { ...t, status: 'CLOSED' as const, exit: liveExit, closedAt: localDateKey() } : t);
    setPaperTrades(next); localStorage.setItem('moti_nifty_paper_trades_v1', JSON.stringify(next));
    setMessage(`Paper trade FYERS LTP ₹${fmt(liveExit)} वर close केला.`);
  };
  const downloadCsv = (filename: string, content: string) => {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
  };
  const exportPaperJournal = () => {
    const header = 'Date,Expiry,Strike,Type,Entry,Exit,Quantity,Status,PnL\\n';
    const body = paperTrades.map(t => [t.date,t.expiry,t.strike,t.type,t.entry,t.exit ?? '',t.qty,t.status,t.exit !== undefined ? ((t.exit-t.entry)*t.qty).toFixed(2) : ''].join(',')).join('\\n');
    downloadCsv('moti-nifty-paper-trade-journal.csv', header + body);
  };
  const exportDailyReport = () => {
    const lines = [
      'Metric,Value',
      `Snapshot Date,${localDateKey()}`,
      `Selected Expiry,${selectedExpiry}`,
      `NIFTY Spot,${summary.spot}`,
      `PCR,${summary.pcr.toFixed(3)}`,
      `Bias,${summary.bias}`,
      `Highest CE OI Resistance,${maxCe?.strike ?? ''}`,
      `Highest PE OI Support,${maxPe?.strike ?? ''}`,
      `Historical Signal Accuracy,${dailyAccuracy.accuracy.toFixed(2)}%`,
      `Backtest Samples,${dailyAccuracy.total}`,
      '',
      'Strike,CE OI,CE Change OI,CE Volume,PE OI,PE Change OI,PE Volume'
    ];
    strikeStats.forEach(x => lines.push([x.strike,x.ceOi,x.ceChange,x.ceVol,x.peOi,x.peChange,x.peVol].join(',')));
    downloadCsv('moti-nifty-eod-report.csv', lines.join('\\n'));
  };
  const strategyLegs = useMemo(() => {
    const sorted = [...new Set(rangeRows.map(r => r.strike))].sort((a,b)=>a-b);
    if (!sorted.length) return [];
    const atm = sorted.reduce((best,x)=>Math.abs(x-summary.spot)<Math.abs(best-summary.spot)?x:best,sorted[0]);
    const upper = sorted.find(x=>x>=atm+strategyWidth) ?? sorted[sorted.length-1];
    const lower = [...sorted].reverse().find(x=>x<=atm-strategyWidth) ?? sorted[0];
    const premium = (strike:number,type:'CE'|'PE') => rangeRows.find(r=>r.strike===strike&&r.type===type)?.ltp || 0;
    if (strategyType==='BULL_CALL_SPREAD') return [{strike:atm,type:'CE' as const,side:1,premium:premium(atm,'CE')},{strike:upper,type:'CE' as const,side:-1,premium:premium(upper,'CE')}];
    if (strategyType==='BEAR_PUT_SPREAD') return [{strike:atm,type:'PE' as const,side:1,premium:premium(atm,'PE')},{strike:lower,type:'PE' as const,side:-1,premium:premium(lower,'PE')}];
    return [{strike:upper,type:'CE' as const,side:-1,premium:premium(upper,'CE')},{strike:upper+strategyWidth,type:'CE' as const,side:1,premium:premium(upper+strategyWidth,'CE')},{strike:lower,type:'PE' as const,side:-1,premium:premium(lower,'PE')},{strike:Math.max(1,lower-strategyWidth),type:'PE' as const,side:1,premium:premium(Math.max(1,lower-strategyWidth),'PE')}];
  },[rangeRows,summary.spot,strategyType,strategyWidth]);
  const strategyMetrics = useMemo(() => {
    if (!strategyLegs.length || strategyLegs.some(x=>x.premium<=0)) return null;
    const netDebit = strategyLegs.reduce((v,x)=>v+x.side*x.premium,0);
    const points = Array.from({length:21},(_,i)=>summary.spot*(0.9+i*0.01));
    const payoff = (spot:number) => strategyLegs.reduce((v,x)=>v+x.side*((x.type==='CE'?Math.max(0,spot-x.strike):Math.max(0,x.strike-spot))-x.premium)*lotSize,0);
    const outcomes = points.map(spot=>({spot,pnl:payoff(spot)}));
    return { netDebit, maxProfit:Math.max(...outcomes.map(x=>x.pnl)), maxLoss:Math.min(...outcomes.map(x=>x.pnl)), breakevens:outcomes.filter((x,i)=>i>0&&Math.sign(x.pnl)!==Math.sign(outcomes[i-1].pnl)).map(x=>x.spot), outcomes };
  },[strategyLegs,summary.spot,lotSize]);
  const greeksRows = useMemo(() => rangeRows.map(r => {
    const days=expiryDaysAway(r.expiry), sigma=(Number(r.iv)||0)/100, t=days/365;
    if (!(sigma>0&&t>0&&r.spot>0&&r.strike>0)) return {...r,delta:null as number|null,gamma:null,vega:null};
    const d1=(Math.log(r.spot/r.strike)+(0.065+sigma*sigma/2)*t)/(sigma*Math.sqrt(t));
    const pdf=Math.exp(-d1*d1/2)/Math.sqrt(2*Math.PI);
    const delta=r.type==='CE'?normalCdf(d1):normalCdf(d1)-1;
    const gamma=pdf/(r.spot*sigma*Math.sqrt(t));
    const vega=r.spot*pdf*Math.sqrt(t)/100;
    return {...r,delta,gamma,vega};
  }).filter(r=>r.delta!==null).sort((a,b)=>b.volume-a.volume).slice(0,30),[rangeRows]);
  const scannerAlerts = useMemo(() => {
    const alerts:string[]=[];
    if(summary.pcr>=1.2) alerts.push('PCR 1.20 पेक्षा जास्त: PE OI positioning मजबूत; bullish confirmation स्वतंत्रपणे तपासा.');
    if(summary.pcr>0&&summary.pcr<=0.8) alerts.push('PCR 0.80 किंवा कमी: CE OI positioning मजबूत; bearish confirmation स्वतंत्रपणे तपासा.');
    if(maxCe&&Math.abs(maxCe.strike-summary.spot)<=100) alerts.push(`Potential resistance जवळ: ${fmt(maxCe.strike)}`);
    if(maxPe&&Math.abs(maxPe.strike-summary.spot)<=100) alerts.push(`Potential support जवळ: ${fmt(maxPe.strike)}`);
    if(momentumAlerts.length) alerts.push(`${momentumAlerts.length} contracts मध्ये मागील snapshot पासून Price + OI momentum बदल दिसतो.`);
    return alerts;
  },[summary.pcr,summary.spot,maxCe,maxPe,momentumAlerts]);
  const vwapFresh = Boolean(futuresVwap && Date.now() - (futuresVwap.lastCandleAt + 60) * 1000 >= 0 && Date.now() - (futuresVwap.lastCandleAt + 60) * 1000 <= 180_000);
  const vwapSpotFresh = selectedExpirySource.spotSource === 'FYERS LIVE' && Boolean(selectedExpirySource.updatedAt) && Date.now() - new Date(selectedExpirySource.updatedAt).getTime() >= 0 && Date.now() - new Date(selectedExpirySource.updatedAt).getTime() <= 20 * 60 * 1000;
  const marketContext = useMemo(() => {
    const now = Date.now();
    const chainTimes = chain.map(row => row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt).getTime() : 0);
    const chainFresh = selectedExpirySource.source === 'FYERS LIVE' && chain.length > 0 && chainTimes.every(ts => ts > 0 && now - ts >= 0 && now - ts <= 20 * 60 * 1000);
    const spotFresh = chainFresh && selectedExpirySource.spotSource === 'FYERS LIVE' && summary.spot > 0;
    const vixAge = indiaVix ? now - new Date(indiaVix.updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const vixFresh = vixAge >= 0 && vixAge <= 20 * 60 * 1000;
    const buildupAge = futuresBuildup ? now - futuresBuildup.lastTradeAt * 1000 : Number.POSITIVE_INFINITY;
    const buildupFresh = buildupAge >= 0 && buildupAge <= 180_000;
    const vwapConfirmed = vwapFresh && vwapSpotFresh && spotFresh && Boolean(futuresVwap);
    const votes: Array<{ name: string; side: 'BULLISH' | 'BEARISH'; detail: string }> = [];
    if (chainFresh && maxPainAnalytics.ready && maxPainAnalytics.atmCeOi > 0) {
      if (summary.bias === 'BULLISH') votes.push({ name: 'ATM PCR + Options OI', side: 'BULLISH', detail: 'PCR ' + maxPainAnalytics.atmPcr.toFixed(2) + ' · PE OI change तुलनेने जास्त' });
      else if (summary.bias === 'BEARISH') votes.push({ name: 'ATM PCR + Options OI', side: 'BEARISH', detail: 'PCR ' + maxPainAnalytics.atmPcr.toFixed(2) + ' · CE OI change तुलनेने जास्त' });
    }
    if (buildupFresh && futuresBuildup) {
      if (futuresBuildup.classification === 'LONG_BUILDUP' || futuresBuildup.classification === 'SHORT_COVERING') votes.push({ name: 'Futures daily OI buildup', side: 'BULLISH', detail: futuresBuildup.label + ' · daily OI basis' });
      else if (futuresBuildup.classification === 'SHORT_BUILDUP' || futuresBuildup.classification === 'LONG_UNWINDING') votes.push({ name: 'Futures daily OI buildup', side: 'BEARISH', detail: futuresBuildup.label + ' · daily OI basis' });
    }
    if (vwapConfirmed && futuresVwap) {
      if (summary.spot > futuresVwap.value) votes.push({ name: 'Spot vs Futures VWAP', side: 'BULLISH', detail: 'Spot VWAP च्या वर · cross-instrument basis लक्षात घ्या' });
      else if (summary.spot < futuresVwap.value) votes.push({ name: 'Spot vs Futures VWAP', side: 'BEARISH', detail: 'Spot VWAP च्या खाली · cross-instrument basis लक्षात घ्या' });
    }
    const bullish = votes.filter(v => v.side === 'BULLISH').length;
    const bearish = votes.filter(v => v.side === 'BEARISH').length;
    const label = bullish > bearish ? 'BULLISH CONTEXT' : bearish > bullish ? 'BEARISH CONTEXT' : bullish + bearish > 0 ? 'MIXED' : 'NO CONFIRMATION';
    return {
      label, bullish, bearish, votes,
      chainFresh, spotFresh, vwapConfirmed, buildupFresh, vixFresh,
      maxPainText: maxPainAnalytics.ready ? '₹' + fmt(maxPainAnalytics.maxPain) + ' · Spot पासून ' + (maxPainAnalytics.gap > 0 ? '+' : '') + fmt(maxPainAnalytics.gap) + ' pts' : 'Unavailable / stale',
      vixText: vixFresh && indiaVix ? indiaVix.value.toFixed(2) + ' · volatility only' : 'Unavailable / stale'
    };
  }, [chain, selectedExpirySource, summary, maxPainAnalytics, indiaVix, futuresBuildup, vwapFresh, vwapSpotFresh, futuresVwap]);
  const paperTradeLiveQuotes = useMemo(() => {
    const quotes = new Map<string, OptionRow>();
    for (const trade of paperTrades) {
      if (trade.status !== 'OPEN') continue;
      const quote = freshLiveRows.find(row => row.expiry === trade.expiry && row.strike === trade.strike && row.type === trade.type && row.ltp > 0);
      if (quote) quotes.set(trade.id, quote);
    }
    return quotes;
  }, [paperTrades, freshLiveRows]);
  const paperStats = useMemo(() => {
    const closed = paperTrades.filter(t => t.status === 'CLOSED' && t.exit !== undefined);
    const open = paperTrades.filter(t => t.status === 'OPEN');
    const realisedPnl = closed.reduce((v,t) => v + ((t.exit || 0) - t.entry) * t.qty, 0);
    const unrealisedPnl = open.reduce((v,t) => {
      const quote = paperTradeLiveQuotes.get(t.id);
      return v + (quote ? (quote.ltp - t.entry) * t.qty : 0);
    }, 0);
    return { open: open.length, closed: closed.length, pnl: realisedPnl, unrealisedPnl, wins: closed.filter(t => ((t.exit || 0) - t.entry) > 0).length };
  }, [paperTrades, paperTradeLiveQuotes]);

  const clearData = () => {
    if (window.confirm('Saved NIFTY option-chain data delete करायचा?')) {
      void (async () => { try { await deleteScannerData('nifty-options'); setRows([]); localStorage.removeItem(STORAGE_KEY); setMessage('Option-chain data clear केला.'); } catch (e) { setError(e instanceof Error ? e.message : 'Cloud delete failed.'); } })();
    }
  };

  return <div className="space-y-5">
    <div className="rounded-2xl border border-cyan-300/20 bg-gradient-to-br from-[#10243b] via-[#0d1928] to-[#0d1527] p-5 sm:p-7">
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-300"><Activity className="h-4 w-4" /> MOTI · Separate Options Module</div>
      <h1 className="mt-3 text-2xl font-black text-white sm:text-3xl">NIFTY Options Positional Scanner</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-300">Positional Scanner · या आठवड्याची expiry वगळली आहे. पुढील 1, 2, 3 किंवा 4 आठवड्यांतील expiry स्वतंत्रपणे निवडा; त्यापुढील expiry 5+ Weeks मध्ये दिसेल. OI हे positioning data आहे; ते एकटे buy signal नाही.</p>
      <div className="mt-3 rounded-xl border border-cyan-300/20 bg-[#080f1b] px-3 py-2 text-[11px] text-cyan-100">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-bold">🟢 LIVE DATA · FYERS Auto Refresh · 15 min · 09:15–15:30 IST</span><span className="flex flex-col gap-1"><span className="text-slate-300">{connectionStatus}</span><span>{liveStatus}</span></span></div>
        {liveUpdatedAt && <p className="mt-1 text-[10px] text-slate-400">Last response: {new Date(liveUpdatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · Cloud saved</p>}
        <p className="mt-1 text-[10px] text-slate-500">LIVE DATA = प्रत्येक 15 मिनिटांनी refresh होणारा current chain. Scanner tab उघडा असणे आवश्यक; browser बंद / suspended असल्यास refresh थांबतो.</p>
        <p className={`mt-1 text-[10px] font-bold ${selectedLiveRows.length ? 'text-emerald-300' : 'text-rose-300'}`}>{selectedLiveRows.length ? `LIVE ANALYSIS ACTIVE · ${selectedLiveRows.length} fresh FYERS rows · 20 मिनिटांच्या आत` : usingHistoricalSnapshot ? `HISTORICAL ANALYSIS ACTIVE · ${historicalRows.length} saved rows · ${selectedHistoricalSnapshot?.date || ''} · Live signals disabled` : 'LIVE DATA STALE / UNAVAILABLE · मुख्य Scanner analysis, Radar आणि strike signals थांबवले आहेत. Fresh FYERS refresh ची वाट पाहत आहे.'}</p>
        <p className="mt-1 text-[10px] text-amber-200">🟡 DAILY SNAPSHOT = दिवसातून एकदाच, market close नंतर 15:35–16:00 IST दरम्यान save करण्याचा प्रयत्न. हा historical comparison साठी आहे; live feed नाही.</p>
        <div className="mt-2 grid gap-1 border-t border-slate-700 pt-2 sm:grid-cols-2">{(['chain', 'quote', 'vwap', 'buildup'] as const).map(key => <p key={key} className="text-[10px] leading-4 text-slate-300">{liveDiagnostics[key]}</p>)}</div>
      </div>
      <div className="mt-3 rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">India VIX · FYERS LIVE</p><p className="mt-1 text-xl font-black text-white">{indiaVix ? indiaVix.value.toFixed(2) : '—'}</p></div>
          <span className={`rounded-md px-2 py-1 text-[10px] font-bold ${indiaVix && Date.now() - new Date(indiaVix.updatedAt).getTime() <= 20 * 60 * 1000 ? 'bg-emerald-300/15 text-emerald-300' : 'bg-amber-300/10 text-amber-200'}`}>{indiaVix && Date.now() - new Date(indiaVix.updatedAt).getTime() <= 20 * 60 * 1000 ? 'FRESH' : 'UNAVAILABLE / STALE'}</span>
        </div>
        <p className="mt-2 text-[10px] leading-5 text-slate-500">VIX हा volatility context आहे; direction किंवा BUY/SELL signal नाही. FYERS quote नसल्यास value दाखवली जाणार नाही.</p>
        <div className="mt-2 border-t border-slate-700 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">NIFTY Futures VWAP · FYERS 1-min candles</p><p className="mt-1 text-xl font-black text-white">{vwapFresh && futuresVwap ? '₹' + fmt(futuresVwap.value) : '—'}</p></div>
            <span className={`rounded-md px-2 py-1 text-[10px] font-bold ${vwapFresh ? 'bg-emerald-300/15 text-emerald-300' : 'bg-amber-300/10 text-amber-200'}`}>{vwapFresh ? 'DATA FRESH' : 'UNAVAILABLE / STALE'}</span>
          </div>
          <p className="mt-1 text-[10px] text-slate-500">{futuresVwap ? futuresVwap.symbol + ' · completed candles only' : 'Verified live futures candles मिळाल्यावरच VWAP दाखवला जाईल.'}</p>
          <p className={`mt-2 text-xs font-bold ${vwapFresh && vwapSpotFresh && summary.spot > 0 ? (summary.spot > futuresVwap!.value ? 'text-emerald-300' : summary.spot < futuresVwap!.value ? 'text-rose-300' : 'text-slate-300') : 'text-slate-400'}`}>{vwapFresh && vwapSpotFresh && futuresVwap && summary.spot > 0 ? (summary.spot > futuresVwap.value ? 'Spot VWAP च्या वर · Bullish context' : summary.spot < futuresVwap.value ? 'Spot VWAP च्या खाली · Bearish context' : 'Spot VWAP जवळ · Neutral context')  : 'Trend confirmation unavailable (Spot/VWAP stale)'}</p>
          <p className="mt-1 text-[10px] leading-5 text-slate-500">VWAP हा चालू सत्रातील Futures typical-price × volume वर आधारित context आहे. तो standalone BUY/SELL signal नाही; stale/missing data ला confirmation मानले जात नाही.</p>
        </div>
        <div className="mt-3 border-t border-slate-700 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Futures OI · Price + OI Buildup</p><p className="mt-1 text-lg font-black text-white">{futuresBuildup && Date.now() - futuresBuildup.lastTradeAt * 1000 >= 0 && Date.now() - futuresBuildup.lastTradeAt * 1000 <= 180_000 ? futuresBuildup.label : '—'}</p></div>
            <span className={`rounded-md px-2 py-1 text-[10px] font-bold ${futuresBuildup && Date.now() - futuresBuildup.lastTradeAt * 1000 >= 0 && Date.now() - futuresBuildup.lastTradeAt * 1000 <= 180_000 ? 'bg-emerald-300/15 text-emerald-300' : 'bg-amber-300/10 text-amber-200'}`}>{futuresBuildup && Date.now() - futuresBuildup.lastTradeAt * 1000 >= 0 && Date.now() - futuresBuildup.lastTradeAt * 1000 <= 180_000 ? 'FRESH' : 'UNAVAILABLE / STALE'}</span>
          </div>
          <p className="mt-1 text-[10px] text-slate-500">{futuresBuildup?.symbol || 'Active NIFTY Futures contract · FYERS Market Depth'}</p>
          {futuresBuildup && Date.now() - futuresBuildup.lastTradeAt * 1000 >= 0 && Date.now() - futuresBuildup.lastTradeAt * 1000 <= 180_000 && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <div className="rounded-lg bg-slate-800/70 p-2"><p className="text-[10px] text-slate-400">Futures Price Change</p><p className={`mt-1 text-sm font-bold ${futuresBuildup.priceChange >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{futuresBuildup.priceChange >= 0 ? '+' : ''}{fmt(futuresBuildup.priceChange)} ({futuresBuildup.priceChangePct >= 0 ? '+' : ''}{futuresBuildup.priceChangePct.toFixed(2)}%)</p></div>
              <div className="rounded-lg bg-slate-800/70 p-2"><p className="text-[10px] text-slate-400">Open Interest Change</p><p className={`mt-1 text-sm font-bold ${futuresBuildup.oiChange >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{futuresBuildup.oiChange >= 0 ? '+' : ''}{fmt(futuresBuildup.oiChange)} ({futuresBuildup.oiChangePct >= 0 ? '+' : ''}{futuresBuildup.oiChangePct.toFixed(2)}%)</p></div>
            </div>
          )}
          <p className="mt-2 text-[10px] leading-5 text-slate-500">Price ↑ + OI ↑ = Long Buildup; Price ↓ + OI ↑ = Short Buildup; Price ↑ + OI ↓ = Short Covering; Price ↓ + OI ↓ = Long Unwinding. OI = current OI vs previous-day OI from FYERS. Stale/missing data असल्यास निष्कर्ष नाही. हा BUY/SELL signal नाही.</p>
        </div>
      </div>
      <section className="mt-4 rounded-xl border border-violet-300/25 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-wider text-violet-200">Unified Market Context · Selected Expiry</p><p className="mt-1 text-lg font-black text-white">{marketContext.label}</p></div><span className="rounded-md bg-slate-700/70 px-2 py-1 text-[10px] font-bold text-slate-200">{marketContext.bullish} Bullish · {marketContext.bearish} Bearish votes</span></div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg bg-slate-900/80 p-3"><p className="text-[10px] font-bold text-slate-300">Directional evidence</p>{marketContext.votes.length ? marketContext.votes.map(v => <p key={v.name} className="mt-2 text-[11px] text-slate-200"><b>{v.side}</b> · {v.name}<span className="block text-[10px] text-slate-400">{v.detail}</span></p>) : <p className="mt-2 text-[11px] text-amber-200">सध्या ताज्या आणि वैध directional inputs मधून पुष्टी मिळालेली नाही.</p>}</div>
          <div className="rounded-lg bg-slate-900/80 p-3"><p className="text-[10px] font-bold text-slate-300">Input quality / non-directional context</p>
            <p className="mt-2 text-[11px] text-slate-300">Options chain + Spot: <b className={marketContext.spotFresh ? 'text-emerald-300' : 'text-amber-200'}>{marketContext.spotFresh ? 'FRESH' : 'UNAVAILABLE / STALE'}</b></p>
            <p className="mt-1 text-[11px] text-slate-300">Futures VWAP: <b className={marketContext.vwapConfirmed ? 'text-emerald-300' : 'text-amber-200'}>{marketContext.vwapConfirmed ? 'DATA + TREND CONFIRMED' : vwapFresh ? 'DATA FRESH · TREND UNCONFIRMED' : 'UNAVAILABLE / STALE'}</b></p>
            <p className="mt-1 text-[11px] text-slate-300">Futures OI: <b className={marketContext.buildupFresh ? 'text-emerald-300' : 'text-amber-200'}>{marketContext.buildupFresh ? 'FRESH' : 'UNAVAILABLE / STALE'}</b></p>
            <p className="mt-1 text-[11px] text-slate-300">India VIX: <b className={marketContext.vixFresh ? 'text-emerald-300' : 'text-amber-200'}>{marketContext.vixText}</b></p>
            <p className="mt-1 text-[11px] text-slate-300">Estimated Max Pain: <b className="text-slate-100">{marketContext.maxPainText}</b></p>
          </div>
        </div>
        <p className="mt-3 text-[10px] leading-5 text-slate-500">Directional context फक्त ताज्या Options PCR/OI, Futures daily OI आणि Spot-vs-Futures VWAP वरून. VIX फक्त volatility दर्शवतो; Max Pain हा OI payoff estimate आहे—दोन्ही directional votes नाहीत. Spot आणि Futures VWAP वेगवेगळ्या instruments चे असल्याने basis फरक संभवतो. Missing/stale input ला vote दिलेला नाही. हा BUY/SELL signal किंवा automatic trade नाही.</p>
      </section>
      <div className="mt-4 rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md bg-emerald-300/15 px-2 py-1 font-black text-emerald-300">PRIMARY · FYERS LIVE</span>
          <span className="text-slate-300">Scanner चा मुख्य डेटा FYERS API मधून आपोआप येतो.</span>
        </div>
        <details className="mt-3 rounded-lg border border-slate-700/80 p-3">
          <summary className="cursor-pointer text-xs font-bold text-slate-300">Backup only · CSV Import (FYERS unavailable असल्यास)</summary>
          <p className="mt-2 text-[10px] leading-5 text-slate-400">CSV हा फक्त fallback आहे; रोजचा मुख्य data source नाही. FYERS connect होत नसेल किंवा live refresh उपलब्ध नसेल तेव्हाच manual import करा. CSV import केल्यावर त्या CSV मधील expiry चा saved chain data replace होऊ शकतो.</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">NIFTY Spot (optional)
              <input type="number" min="1" step="0.05" value={manualSpot} onChange={e => setManualSpot(e.target.value)} placeholder="उदा. 25144.30" className="w-44 rounded-xl border border-slate-600 bg-[#080f1b] px-3 py-3 text-sm text-white placeholder:text-slate-500" />
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-cyan-300 px-4 py-3 text-xs font-black text-slate-950 hover:bg-cyan-200">
              <Upload className="h-4 w-4" /> {loading ? 'Reading CSV...' : 'Import Backup CSV'}
              <input type="file" accept=".csv,text/csv" className="hidden" disabled={loading} onChange={e => { handleUpload(e.target.files?.[0]); e.currentTarget.value = ''; }} />
            </label>
            <button onClick={downloadTemplate} className="inline-flex items-center gap-2 rounded-xl border border-slate-600 px-4 py-3 text-xs font-bold text-slate-200 hover:bg-white/5"><Download className="h-4 w-4" /> CSV Template</button>
          </div>
          <p className="mt-2 text-[10px] text-slate-500">Spot रिकामा ठेवल्यास CE-PE premium parity वरून अंदाज वापरला जाईल. Full Option Chain CSV मध्ये सर्व strikes scan होतात. अंदाजित Spot ला FYERS LIVE म्हणून दाखवले जाणार नाही.</p>
        </details>
      </div>
    </div>


    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-sm font-bold text-white">Expiry Selection · या आठवड्याची expiry वगळलेली</h2><p className="mt-1 text-[11px] text-slate-400">या आठवड्याची expiry वगळली आहे. Expiry अंतरानुसार Next Week, 2 Weeks, 3 Weeks, 4 Weeks आणि 5+ Weeks असे स्वतंत्र गट आहेत.</p></div>
        <div className="flex flex-wrap gap-2">
          {([{ id: 'next', label: 'Next Week' }, { id: 'two-weeks', label: '2 Weeks Ahead' }, { id: 'three-weeks', label: '3 Weeks Ahead' }, { id: 'four-weeks', label: '4 Weeks Ahead' }, { id: 'five-plus', label: '5+ Weeks Ahead' }] as const).map(g => <button key={g.id} onClick={() => { setExpiryGroup(g.id); setExpiryChoice(''); }} className={'rounded-lg border px-3 py-2 text-xs font-bold ' + (expiryGroup === g.id ? 'border-cyan-300 bg-cyan-300 text-slate-950' : 'border-slate-600 text-slate-200 hover:bg-white/5')}>{g.label}</button>)}
          <select value={selectedExpiry} onChange={e => setExpiryChoice(e.target.value)} className="rounded-lg border border-slate-600 bg-[#0a1220] px-3 py-2 text-sm text-white">
            {groupExpiries.length ? groupExpiries.map(e => <option key={e} value={e}>{e}</option>) : <option value="">या गटात expiry उपलब्ध नाही</option>}
          </select>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-700 bg-[#080f1b] px-3 py-2 text-[11px]">
        <span className="font-bold text-slate-300">Selected Expiry Data Source:</span>
        <span className={'rounded-md px-2 py-1 font-black ' + (selectedExpirySource.source === 'FYERS LIVE' ? 'bg-emerald-300/15 text-emerald-300' : selectedExpirySource.source === 'CSV IMPORT' || selectedExpirySource.source === 'HISTORICAL SNAPSHOT' ? 'bg-amber-300/15 text-amber-300' : 'bg-slate-500/20 text-slate-300')}>{selectedExpirySource.source}</span>
        <span className="text-slate-400">{selectedExpirySource.updatedAt ? 'Updated: ' + new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Update time unavailable (older saved data)'}</span>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">CE OI Change</p><p className="mt-1 text-sm font-bold text-white">{fmt(summary.ceChg)}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">PE OI Change</p><p className="mt-1 text-sm font-bold text-white">{fmt(summary.peChg)}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Eligible Expiries</p><p className="mt-1 text-sm font-bold text-white">{groupExpiries.length}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Contracts in selected expiry</p><p className="mt-1 text-sm font-bold text-white">{chain.length}</p></div>
      </div>
    </div>

    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-bold text-white">Max Pain · ATM PCR · Selected Expiry</h2><p className="mt-1 text-[11px] text-slate-400">संपूर्ण उपलब्ध chain मधील CE/PE OI वापरून expiry payoff estimate. ATM PCR = Spot जवळच्या 5 उपलब्ध strikes मधील PE OI ÷ CE OI.</p></div>
        <span className={"rounded-md px-2 py-1 text-[10px] font-black " + (maxPainAnalytics.fresh ? "bg-emerald-300/15 text-emerald-200" : "bg-amber-300/15 text-amber-200")}>{maxPainAnalytics.fresh ? "LIVE DATA FRESH" : maxPainAnalytics.historical ? "HISTORICAL SNAPSHOT" : "DATA INCOMPLETE / STALE"}</span>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Estimated Max Pain</p><p className="mt-1 text-xl font-black text-white">{maxPainAnalytics.ready ? "₹" + fmt(maxPainAnalytics.maxPain) : "—"}</p><p className="text-[10px] text-slate-500">{maxPainAnalytics.ready ? (maxPainAnalytics.gap > 0 ? "+" : "") + fmt(maxPainAnalytics.gap) + " points vs Spot" : "Fresh chain + 5 paired strikes आवश्यक"}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">ATM PCR · 5 nearest strikes</p><p className="mt-1 text-xl font-black text-white">{maxPainAnalytics.ready && maxPainAnalytics.atmCeOi > 0 ? maxPainAnalytics.atmPcr.toFixed(2) : "—"}</p><p className="text-[10px] text-slate-500">PE OI {fmt(maxPainAnalytics.atmPeOi)} ÷ CE OI {fmt(maxPainAnalytics.atmCeOi)}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Paired strikes · CE + PE OI</p><p className="mt-1 text-xl font-black text-white">{maxPainAnalytics.pairedStrikes}</p><p className="text-[10px] text-slate-500">{maxPainAnalytics.nearestStrikes.length ? "ATM range: " + maxPainAnalytics.nearestStrikes.map(fmt).join(", ") : "Strike data unavailable"}</p></div>
      </div>
      {!maxPainAnalytics.ready && <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-[11px] leading-5 text-amber-100">{!maxPainAnalytics.fresh ? "डेटा 20 मिनिटांपेक्षा जुना आहे किंवा timestamp उपलब्ध नाही. नवीन FYERS refresh नंतरच Max Pain / ATM PCR वापरा." : "Max Pain साठी किमान 5 strikes वर CE आणि PE दोन्ही बाजूंचे positive OI आवश्यक आहे."} हे positioning estimates आहेत; expiry settlement किंवा price direction ची हमी नाही.</p>}
      {maxPainAnalytics.ready && <p className="mt-3 text-[10px] leading-5 text-slate-500">Max Pain हा उपलब्ध OI वर आधारित गणिती अंदाज आहे; OI मध्ये बदल आणि missing strikes मुळे तो बदलू शकतो. ATM PCR स्वतंत्र confirmation नाही आणि कोणताही BUY आदेश देत नाही.</p>}
    </section>
    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <h2 className="text-sm font-bold text-white">Daily Signal Accuracy · Saved Snapshot History</h2>
      <p className="mt-1 text-[11px] text-slate-400">मागील daily snapshot मधील OI + Premium signal नंतर पुढील trading-day snapshot मध्ये त्याच contract चा premium कोणत्या दिशेने बदलला ते मोजले आहे. FYERS LIVE आणि CSV snapshots दोन्ही वापरले जाऊ शकतात; हा intraday backtest नाही.</p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Historical Accuracy</p><p className="mt-1 text-xl font-black text-white">{dailyAccuracy.total ? dailyAccuracy.accuracy.toFixed(1) + '%' : '—'}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Correct Outcomes</p><p className="mt-1 text-xl font-black text-emerald-300">{dailyAccuracy.correct} / {dailyAccuracy.total}</p></div>
        <div className="col-span-2 rounded-lg bg-[#080f1b] p-3 sm:col-span-1"><p className="text-[10px] text-slate-400">History Requirement</p><p className="mt-1 text-sm font-bold text-white">3 daily snapshots</p></div>
      </div>
      <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Signal','Evaluated','Correct','Accuracy','Next-day Avg Premium Δ'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{dailyAccuracy.signals.map(x => <tr key={x.signal}><td className="px-3 py-2 font-bold text-white">{x.signal}</td><td className="px-3 py-2">{x.total}</td><td className="px-3 py-2 text-emerald-300">{x.correct}</td><td className="px-3 py-2">{x.total ? x.accuracy.toFixed(1) + '%' : '—'}</td><td className={'px-3 py-2 ' + (x.avgMove > 0 ? 'text-emerald-300' : x.avgMove < 0 ? 'text-rose-300' : 'text-slate-300')}>{x.total ? (x.avgMove > 0 ? '+' : '') + x.avgMove.toFixed(2) + '%' : '—'}</td></tr>)}</tbody></table></div>
      <p className="mt-2 text-[10px] leading-5 text-slate-500">Accuracy म्हणजे पुढील saved snapshot मध्ये premium signal च्या दिशेने हलला का. हा historical descriptive score आहे; profitable trades किंवा future returns ची हमी नाही. प्रत्येक expiry साठी सलग 3 daily snapshots लागतात.</p>
    </div>

    {message && <div className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 p-3 text-xs text-emerald-200">{message}</div>}
    {error && <div className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-3 text-xs text-rose-200">{error}</div>}

    <section className="rounded-2xl border border-violet-300/20 bg-gradient-to-br from-[#21183b] via-[#101a2d] to-[#0d1527] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-violet-300">MOTI PRO · Options Radar</p><h2 className="mt-1 text-xl font-black text-white">CE / PE Opportunity Radar · Selected Expiry</h2></div><span className="rounded-full border border-violet-300/30 px-3 py-1 text-[10px] font-bold text-violet-200">LIVE / CSV DATA</span></div>
      <p className="mt-2 text-xs text-slate-400">PCR, OI change, volume, ATM जवळीक, intraday Price + OI, IV आणि उपलब्ध bid-ask spread यांवर आधारित heuristic score. FYERS live नसल्यास CSV data वापरला जाऊ शकतो.</p>
      {proRadar.some(option => !option.withinRiskLimit) && <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">काही contracts Radar मध्ये Watchlist म्हणून दाखवले आहेत; ते सध्याच्या capital / ₹1,500 risk limit मध्ये बसत नाहीत. Max lots 0 असल्यास BUY करू नका.</div>}
      {proRadar.some(option => option.bias === 'WAIT') && <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">WAIT असलेल्या expiry मधील CE/PE contracts फक्त Watchlist आहेत — BUY signals नाहीत.</div>}
      <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs"><div className="rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-2"><b className="block text-emerald-300">{proRadar.filter(x => x.strength === 'STRONG').length}</b><span className="text-slate-300">STRONG</span></div><div className="rounded-lg border border-sky-300/20 bg-sky-300/5 p-2"><b className="block text-sky-300">{proRadar.filter(x => x.strength === 'MEDIUM').length}</b><span className="text-slate-300">MEDIUM</span></div><div className="rounded-lg border border-amber-300/20 bg-amber-300/5 p-2"><b className="block text-amber-200">{proRadar.filter(x => x.strength === 'WEAK' || x.strength === 'UNCONFIRMED' || x.strength === 'NO CLEAR CHANGE').length}</b><span className="text-slate-300">WEAK / OTHER</span></div></div>
      {!proRadar.length ? <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4 text-sm text-amber-100">निवडलेल्या {selectedExpiry || "expiry"} मध्ये उपलब्ध CSV मधून valid LTP असलेले contracts सापडले नाहीत. दुसरी expiry किंवा नवीन EOD CSV निवडा.</div> : <div className="mt-4 grid gap-3 md:grid-cols-3">
        {proRadar.slice().sort((a, b) => ({ STRONG: 0, MEDIUM: 1, WEAK: 2, UNCONFIRMED: 3, 'NO CLEAR CHANGE': 4 }[a.strength] ?? 5) - ({ STRONG: 0, MEDIUM: 1, WEAK: 2, UNCONFIRMED: 3, 'NO CLEAR CHANGE': 4 }[b.strength] ?? 5) || b.score - a.score).map((option, index) => { const stop = option.ltp * (1 - stopPct / 100); const target = option.ltp * (1 + targetPct / 100); const stage = option.bias === 'WAIT' ? 'WATCHLIST · NOT A BUY SIGNAL' : !option.hasPriorSnapshot ? 'DATA INCOMPLETE · WATCH' : option.score >= 80 ? 'STRONG SETUP' : option.score >= 65 ? 'GOOD SETUP' : option.score >= 50 ? 'WATCH' : 'LOW CONFIDENCE'; return <div key={option.expiry + option.strike + option.type} className="rounded-xl border border-slate-600/60 bg-[#0b1424] p-4">
          <div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-violet-200">#{index + 1} · {option.type}</span><span className={'text-[10px] font-black ' + (option.strength === 'STRONG' ? 'text-emerald-300' : option.strength === 'MEDIUM' ? 'text-sky-300' : 'text-amber-200')}>{option.strength} · {option.strengthScore}/100</span><span className="text-[10px] font-bold text-slate-300">{!option.withinRiskLimit ? 'WATCHLIST · OVER RISK LIMIT' : stage}</span></div>
          <p className="mt-2 text-[11px] font-bold text-cyan-200">Expiry {option.expiry} · {option.bias}</p><p className="mt-1 text-xl font-black text-white">{fmt(option.strike)} {option.type}</p><p className="mt-1 text-xs text-slate-400">Radar Score <b className="text-violet-200">{option.score}/100</b> · LTP ₹{fmt(option.ltp)}</p><p className="mt-1 text-[11px] font-bold">Decision: <span className={option.decision === 'BUY' ? 'text-emerald-300' : option.decision === 'AVOID' ? 'text-rose-300' : 'text-amber-200'}>{option.decision}</span> · {option.intradayCompared ? 'Intraday comparison' : 'No intraday baseline'}</p><p className="mt-1 text-[10px] text-slate-400">Spread: {option.spreadPct === null ? 'Unavailable' : option.spreadPct.toFixed(2) + '%'} · IV: {option.iv ? option.iv.toFixed(1) + '%' : 'Unavailable'}</p><p className="mt-1 text-[11px] text-cyan-200">Premium / lot ₹{fmt(option.premiumPerLot)} · Max lots {option.maxLots}</p><p className={'mt-1 text-[10px] font-bold ' + (option.withinRiskLimit ? 'text-emerald-300' : 'text-amber-200')}>{option.withinRiskLimit ? 'CAPITAL & RISK LIMIT OK' : 'WATCH ONLY · CAPITAL / RISK LIMIT EXCEEDED'}</p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div><span className="text-slate-500">Entry reference</span><p className="font-bold text-white">₹{fmt(option.ltp)}</p></div><div><span className="text-slate-500">Stop reference</span><p className="font-bold text-rose-300">₹{fmt(stop)}</p></div><div><span className="text-slate-500">Target reference</span><p className="font-bold text-emerald-300">₹{fmt(target)}</p></div><div><span className="text-slate-500">ATM पासून अंतर</span><p className="font-bold text-white">{fmt(option.distance)}%</p></div></div>
          <p className="mt-3 border-t border-slate-700 pt-2 text-[10px] text-slate-400">Price + OI: {option.signal} · Volume {option.volumeConfirmed ? 'CONFIRMED' : 'NOT CONFIRMED'} · Spread {option.spreadValid ? 'PASS' : 'CHECK'} · IV {option.ivValid ? 'PASS' : 'CHECK'}</p></div>; })}
      </div>}
      <p className="mt-3 text-[10px] text-amber-200/80">हे heuristic decision-support आहे; BUY label म्हणजे खात्रीशीर signal नाही. Market price, spread, IV आणि spot confirmation तपासा. Paper trading शिवाय live order place होत नाही.</p>
    </section>

    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-400">NIFTY Spot</p><span className={'rounded-md px-2 py-1 text-[9px] font-black ' + (selectedExpirySource.spotSource === 'FYERS LIVE' ? 'bg-emerald-300/15 text-emerald-300' : selectedExpirySource.spotSource === 'CSV IMPORT' ? 'bg-amber-300/15 text-amber-300' : 'bg-slate-500/20 text-slate-300')}>{selectedExpirySource.spotSource}</span></div><p className="mt-1 text-xl font-black text-white">{summary.spot ? fmt(summary.spot) : '—'}</p><p className="mt-1 text-[10px] text-slate-500">{selectedExpirySource.updatedAt && selectedExpirySource.spotSource !== 'OLD DATA' ? 'Last updated: ' + new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'जुना data · Live quote उपलब्ध नाही'}</p></div>
      <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] p-4"><p className="text-xs text-slate-400">Put / Call OI Ratio</p><p className="mt-1 text-xl font-black text-white">{summary.pcr ? summary.pcr.toFixed(2) : '—'}</p></div>
      <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] p-4"><p className="text-xs text-slate-400">Directional read (OI only)</p><p className={'mt-1 text-xl font-black ' + (summary.bias === 'BULLISH' ? 'text-emerald-300' : summary.bias === 'BEARISH' ? 'text-rose-300' : 'text-amber-300')}>{summary.bias}</p></div>
    </div>

    <section className="rounded-2xl border border-violet-300/20 bg-gradient-to-br from-[#21183b] via-[#101a2d] to-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-violet-300">MOTI PRO · Market Pulse</p><h2 className="mt-1 text-lg font-black text-white">Overall Market Direction · Nearest 5 Expiries</h2></div><span className={'rounded-full border px-3 py-1 text-xs font-black '+(overallMarketDirection.bias==='BULLISH'?'border-emerald-300/30 text-emerald-200':overallMarketDirection.bias==='BEARISH'?'border-rose-300/30 text-rose-200':'border-amber-300/30 text-amber-200')}>{overallMarketDirection.bias}</span></div>
      <p className="mt-2 text-[11px] text-slate-400">जवळच्या 5 eligible expiries मधील एकत्रित OI आणि Change in OI वर आधारित heuristic direction; दूरच्या, कमी-liquidity expiries यात धरलेल्या नाहीत. हा BUY/SELL signal नाही.</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Combined PCR</p><p className="mt-1 text-lg font-black text-white">{overallMarketDirection.pcr.toFixed(2)}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Bullish Expiries</p><p className="mt-1 text-lg font-black text-emerald-200">{overallMarketDirection.bullish}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Bearish Expiries</p><p className="mt-1 text-lg font-black text-rose-200">{overallMarketDirection.bearish}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Neutral Expiries</p><p className="mt-1 text-lg font-black text-amber-200">{overallMarketDirection.neutral}</p></div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Combined CE Change OI</p><p className="mt-1 font-bold text-white">{fmt(overallMarketDirection.ceChange)} contracts</p></div><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Combined PE Change OI</p><p className="mt-1 font-bold text-white">{fmt(overallMarketDirection.peChange)} contracts</p></div></div>
      <div className="mt-3 space-y-2">{marketPulseExpiries.map(item=><div key={item.expiry} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#080f1b] px-3 py-2"><span className="text-xs font-bold text-white">{item.expiry}</span><span className="text-[10px] text-slate-400">PCR {item.pcr.toFixed(2)} · CE Δ {fmt(item.ceChange)} · PE Δ {fmt(item.peChange)}</span><span className={'text-[10px] font-black '+(item.bias==='BULLISH'?'text-emerald-200':item.bias==='BEARISH'?'text-rose-200':'text-amber-200')}>{item.bias}</span></div>)}</div>
      <p className="mt-3 text-[10px] text-amber-200/80">Directional read हा OI-आधारित अंदाज आहे. Option buying करण्यापूर्वी price action, liquidity, spread, IV आणि risk तपासा.</p>
    </section>

    <section className="rounded-2xl border border-amber-300/20 bg-[#171827] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-amber-200">MOTI PRO · Price + OI Momentum</p><h2 className="mt-1 text-lg font-black text-white">Four OI Build-up / Unwinding Signals · Selected Expiry</h2></div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full border border-amber-300/30 px-3 py-1 text-[10px] font-bold text-amber-100">🟡 DAILY SNAPSHOT</span><span className="rounded-full border border-cyan-300/30 px-3 py-1 text-[10px] font-bold text-cyan-100">{priceOiComparisonLabel}</span></div></div>
      <p className="mt-2 text-[11px] text-slate-400">🟢 Current LTP/OI: LIVE REFRESH DATA · 🟡 तुलना: मागील DAILY SNAPSHOT. हा intraday live signal नाही; दोन वेगळ्या दिवसांमधील बदल दाखवतो.</p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg bg-emerald-300/10 p-3"><p className="text-[10px] text-emerald-200">Long Buildup</p><p className="mt-1 text-xl font-black text-white">{momentumSummary.long}</p><p className="text-[9px] text-slate-400">Price ↑ · OI ↑</p></div>
        <div className="rounded-lg bg-rose-300/10 p-3"><p className="text-[10px] text-rose-200">Short Buildup</p><p className="mt-1 text-xl font-black text-white">{momentumSummary.short}</p><p className="text-[9px] text-slate-400">Price ↓ · OI ↑</p></div>
        <div className="rounded-lg bg-cyan-300/10 p-3"><p className="text-[10px] text-cyan-200">Short Covering</p><p className="mt-1 text-xl font-black text-white">{momentumSummary.covering}</p><p className="text-[9px] text-slate-400">Price ↑ · OI ↓</p></div>
        <div className="rounded-lg bg-amber-300/10 p-3"><p className="text-[10px] text-amber-200">Long Unwinding</p><p className="mt-1 text-xl font-black text-white">{momentumSummary.unwinding}</p><p className="text-[9px] text-slate-400">Price ↓ · OI ↓</p></div>
      </div>
      {(() => {
        const priorDate = comparisonSnapshot?.date || null;
        const ageDays = priorDate ? Math.max(0, Math.round((new Date(localDateKey() + 'T00:00:00').getTime() - new Date(priorDate + 'T00:00:00').getTime()) / 86400000)) : null;
        return <div className="mt-3 rounded-lg border border-amber-300/20 bg-[#080f1b] p-3 text-[11px] text-amber-100">
          {priorDate ? <>🟡 DAILY SNAPSHOT · Comparison date: <strong>{priorDate}</strong> · {ageDays} calendar day(s) old. {ageDays > 1 ? 'STALE HISTORY — हा multi-day comparison आहे; intraday signal समजू नका.' : 'Latest available prior-day snapshot.'} {comparisonSnapshot?.updatedAt ? `Saved at ${new Date(comparisonSnapshot.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.` : ''}</> : 'Prior snapshot उपलब्ध नाही. किमान दोन वेगवेगळ्या दिवसांचे snapshots आवश्यक आहेत.'}
          <span className="block mt-1 text-slate-400">Market close नंतर 15:35 IST ला एक final FYERS EOD refresh करण्याचा प्रयत्न होतो. Browser tab चालू असणे आणि FYERS API ने data देणे आवश्यक आहे.</span>
        </div>;
      })()}
      {!momentumAlerts.length ? <p className="mt-3 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-100">अजून prior-day comparison उपलब्ध नाही किंवा स्पष्ट चारपैकी कोणताही बदल आढळला नाही. किमान दोन वेगवेगळ्या दिवसांचे snapshots आवश्यक आहेत.</p> : <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Expiry','Strike','Type','Signal','Price Δ %','OI Δ','Prior Date'].map(x=><th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-slate-700">{momentumAlerts.slice(0,30).map(r=><tr key={r.expiry + r.strike + r.type}><td className="px-3 py-2 text-slate-300">{r.expiry}</td><td className="px-3 py-2 font-bold text-white">{fmt(r.strike)}</td><td className="px-3 py-2">{r.type}</td><td className={'px-3 py-2 font-bold '+(r.signalType==='bullish'?'text-emerald-200':'text-rose-200')}>{r.signal}</td><td className="px-3 py-2">{r.priceChangePct>=0?'+':''}{fmt(r.priceChangePct)}%</td><td className="px-3 py-2">{r.oiDelta>=0?'+':''}{fmt(r.oiDelta)}</td><td className="px-3 py-2 text-slate-400">{r.previousDate}</td></tr>)}</tbody></table></div>}
      <p className="mt-3 text-[10px] text-amber-200/80">Formula: Long Buildup = Price ↑ + OI ↑; Short Buildup = Price ↓ + OI ↑; Short Covering = Price ↑ + OI ↓; Long Unwinding = Price ↓ + OI ↓. हे historical snapshot comparison alerts आहेत, live alerts किंवा BUY/SELL आदेश नाहीत.</p>
    </section>

    <section className="rounded-2xl border border-emerald-300/20 bg-[#0d1820] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Open Interest Increase · कुठे OI वाढत आहे?</h2><p className="mt-1 text-[11px] text-slate-400">Expiry + Strike नुसार सर्वाधिक positive Change in OI. CE आणि PE वेगळे; contracts मध्ये. Historical mode मध्ये हा त्या दिवसाच्या saved snapshot मधील OI change आहे, आजचा live change नाही.</p></div><span className="rounded-lg bg-amber-300/10 px-3 py-2 text-[10px] font-bold text-amber-200">{selectedLiveRows.length ? 'LIVE CHAIN' : 'HISTORICAL SNAPSHOT'}</span></div>
      {!oiIncreaseLeaders.length ? <p className="mt-3 text-xs text-amber-200">Positive OI Change उपलब्ध नाही. नवीन FYERS refresh किंवा daily snapshot आवश्यक.</p> : <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr><th className="px-3 py-2">Expiry</th><th className="px-3 py-2">Strike</th><th className="px-3 py-2">Option</th><th className="px-3 py-2">OI Increase</th><th className="px-3 py-2">Current OI</th><th className="px-3 py-2">Lots (OI Δ)</th><th className="px-3 py-2">Volume</th></tr></thead><tbody className="divide-y divide-[#1e2e3f]">{oiIncreaseLeaders.map(r => <tr key={r.expiry + r.strike + r.type}><td className="px-3 py-2">{r.expiry}</td><td className="px-3 py-2 font-bold text-white">{fmt(r.strike)}</td><td className={'px-3 py-2 font-bold ' + (r.type === 'CE' ? 'text-rose-300' : 'text-emerald-300')}>{r.type}</td><td className="px-3 py-2 font-bold text-emerald-300">+{fmt(r.changeOi)}</td><td className="px-3 py-2">{fmt(r.oi)}</td><td className="px-3 py-2">{fmt(r.changeOi / lotSize)}</td><td className="px-3 py-2">{fmt(r.volume)}</td></tr>)}</tbody></table></div>}
      <p className="mt-2 text-[10px] text-slate-500">CE OI वाढ म्हणजे call-side positioning; PE OI वाढ म्हणजे put-side positioning. फक्त OI वाढ म्हणजे bullish/bearish खात्री किंवा BUY signal नाही. Price + OI, premium, volume आणि liquidity सोबत तपासा.</p>
    </section>

    <section className="rounded-2xl border border-fuchsia-300/20 bg-[#101326] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">OI Heatmap · All Eligible Expiries</h2><p className="mt-1 text-[11px] text-slate-400">प्रत्येक expiry मधील सर्वाधिक OI असलेले 12 strikes; रंगाची तीव्रता OI प्रमाणात.</p></div><div className="flex gap-3 text-[10px]"><span className="text-rose-200">■ CE Call OI</span><span className="text-emerald-200">■ PE Put OI</span></div></div>
      {!allExpiryAnalytics.length?<p className="mt-3 text-xs text-amber-200">Heatmap साठी eligible expiry data उपलब्ध नाही.</p>:<div className="mt-4 grid gap-3 xl:grid-cols-2">{allExpiryAnalytics.map(item=>{const maxOi=Math.max(1,...item.heatmap.flatMap(x=>[x.ceOi,x.peOi]));return <div key={item.expiry} className="rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-black text-white">{item.expiry}</h3><span className="text-[10px] text-slate-400">Spot ₹{fmt(item.spot)}</span></div>
        <div className="grid grid-cols-[1fr_62px_1fr] gap-2 pb-2 text-[9px] font-bold uppercase tracking-wide text-slate-500"><span className="text-right">CE OI</span><span className="text-center">Strike</span><span>PE OI</span></div>
        {!item.heatmap.length?<p className="py-3 text-center text-[10px] text-slate-500">No OI data in spot ±600 range</p>:<div className="space-y-1">{item.heatmap.map(level=><div key={level.strike} className="grid grid-cols-[1fr_62px_1fr] items-center gap-2">
          <div className="relative flex h-7 items-center justify-end overflow-hidden rounded bg-rose-400/5 px-2"><div className="absolute inset-y-0 right-0 rounded bg-rose-500/35" style={{width:(level.ceOi/maxOi*100)+'%'}}/><span className="relative text-[10px] font-semibold text-rose-100">{fmt(level.ceOi)}</span></div>
          <div className={'rounded px-1 py-1 text-center text-[10px] font-black '+(Math.abs(level.strike-item.spot)<=50?'bg-cyan-300/15 text-cyan-100':'bg-slate-800 text-slate-200')}>{fmt(level.strike)}</div>
          <div className="relative flex h-7 items-center overflow-hidden rounded bg-emerald-400/5 px-2"><div className="absolute inset-y-0 left-0 rounded bg-emerald-500/35" style={{width:(level.peOi/maxOi*100)+'%'}}/><span className="relative text-[10px] font-semibold text-emerald-100">{fmt(level.peOi)}</span></div>
        </div>)}</div>}
      </div>})}</div>}
      <p className="mt-3 text-[10px] text-amber-200/80">हे OI concentration view आहे; जास्त CE/PE OI म्हणजे guaranteed resistance/support नाही. Heatmap फक्त spot ±600 मधील उपलब्ध strikes वापरतो.</p>
    </section>


    <div className="rounded-2xl border border-amber-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">CSV Smart Alerts · EOD</h2><p className="mt-1 text-[11px] text-slate-400">Uploaded chain आणि saved snapshots मधून तयार झालेले alerts; live notifications नाहीत.</p></div><button onClick={exportDailyReport} disabled={!chain.length} className="rounded-lg bg-cyan-300 px-3 py-2 text-[11px] font-bold text-slate-950 disabled:opacity-40">Download EOD Report CSV</button></div>
      {scannerAlerts.length ? <ul className="mt-3 space-y-2">{scannerAlerts.map((a,i)=><li key={i} className="rounded-lg bg-[#080f1b] p-3 text-xs text-amber-100">• {a}</li>)}</ul> : <p className="mt-3 text-xs text-slate-400">सध्या configured thresholds नुसार alert नाही.</p>}
      <p className="mt-3 text-[10px] text-slate-500">Backtest (saved daily snapshots): {dailyAccuracy.total} samples · {dailyAccuracy.accuracy.toFixed(1)}% directional accuracy. हा ऐतिहासिक अभ्यास आहे; भविष्यातील accuracy ची हमी नाही.</p>
    </div>

    <div className="rounded-2xl border border-violet-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Options Strategy Builder · Expiry Payoff</h2><p className="mt-1 text-[11px] text-slate-400">Premiums निवडलेल्या chain data मधून; expiry payoff मध्ये charges, slippage आणि early exercise समाविष्ट नाहीत.</p></div><select value={strategyType} onChange={e=>setStrategyType(e.target.value as typeof strategyType)} className="rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-xs text-white"><option value="BULL_CALL_SPREAD">Bull Call Spread</option><option value="BEAR_PUT_SPREAD">Bear Put Spread</option><option value="IRON_CONDOR">Iron Condor</option></select></div>
      <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-300">Wing width <input type="number" min="50" step="50" value={strategyWidth} onChange={e=>setStrategyWidth(Math.max(50,Number(e.target.value)||50))} className="w-24 rounded border border-slate-600 bg-[#080f1b] px-2 py-1.5 text-white"/> points</label>
      {strategyMetrics ? <><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">{[['Net debit / credit',`₹${fmt(strategyMetrics.netDebit*lotSize)}`],['Max profit in shown range',`₹${fmt(strategyMetrics.maxProfit)}`],['Max loss in shown range',`₹${fmt(strategyMetrics.maxLoss)}`],['Lot size',String(lotSize)]].map(([k,v])=><div key={k} className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">{k}</p><p className="mt-1 text-sm font-bold text-white">{v}</p></div>)}</div><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[500px] text-left text-xs"><thead className="text-slate-400"><tr><th className="p-2">Leg</th><th className="p-2">Strike</th><th className="p-2">Side</th><th className="p-2">Market premium</th></tr></thead><tbody>{strategyLegs.map((x,i)=><tr key={i} className="border-t border-slate-700"><td className="p-2">{x.type}</td><td className="p-2">{fmt(x.strike)}</td><td className="p-2">{x.side>0?'BUY':'SELL'}</td><td className="p-2">₹{fmt(x.premium)}</td></tr>)}</tbody></table></div><p className="mt-2 text-[10px] text-slate-500">Payoff range: NIFTY Spot ±10% (21 scenarios). Max profit/loss हे फक्त या displayed range मधील आहेत; बाहेरील theoretical payoff वेगळा असू शकतो.</p></> : <p className="mt-3 text-xs text-amber-200">Strategy payoff साठी निवडलेल्या expiry मध्ये सर्व आवश्यक CE/PE strikes चे LTP उपलब्ध असणे आवश्यक आहे. FYERS live chain किंवा optional full-chain CSV वापरा.</p>}
    </div>

    <div className="rounded-2xl border border-sky-300/20 bg-[#0d1527] p-4 sm:p-5">
      <h2 className="text-sm font-bold text-white">Greeks Dashboard · Delta / Gamma / Vega</h2><p className="mt-1 text-[11px] text-slate-400">Black–Scholes estimates using available IV, Spot, Strike, expiry and assumed 6.5% rate. IV नसल्यास Greeks दाखवले जात नाहीत.</p>
      {greeksRows.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[700px] text-left text-xs"><thead className="text-slate-400"><tr>{['Strike','Type','IV','Delta','Gamma','Vega / 1 IV pt','Volume'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{greeksRows.map(r=><tr key={r.strike+'-'+r.type} className="border-t border-slate-700"><td className="p-2 font-bold text-white">{fmt(r.strike)}</td><td className="p-2">{r.type}</td><td className="p-2">{fmt(r.iv||0)}%</td><td className="p-2">{r.delta!.toFixed(3)}</td><td className="p-2">{r.gamma!.toFixed(5)}</td><td className="p-2">{r.vega!.toFixed(3)}</td><td className="p-2">{fmt(r.volume)}</td></tr>)}</tbody></table></div> : <p className="mt-3 text-xs text-amber-200">वैध IV असलेले contracts उपलब्ध नाहीत.</p>}
    </div>

    <div className="rounded-2xl border border-emerald-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Paper Trade Journal</h2><p className="mt-1 text-[11px] text-slate-400">Entry premium नोंदवला जातो; OPEN trades चे LTP आणि unrealised P&L प्रत्येक FYERS chain refresh वेळी आपोआप update होतात. Close केल्यावर त्या क्षणाचा FYERS LTP जतन होतो.</p></div><button onClick={exportPaperJournal} disabled={!paperTrades.length} className="rounded-lg border border-slate-600 px-3 py-2 text-[11px] text-white disabled:opacity-40">Export Journal CSV</button></div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">{[['Open trades',String(paperStats.open)],['Closed trades',String(paperStats.closed)],['Realised paper P&L',`₹${fmt(paperStats.pnl)}`],['Live open P&L',`₹${fmt(paperStats.unrealisedPnl)}`],['Win rate',paperStats.closed?`${(paperStats.wins/paperStats.closed*100).toFixed(1)}%`:'—']].map(([k,v])=><div key={k} className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">{k}</p><p className="mt-1 text-sm font-bold text-white">{v}</p></div>)}</div>
      {selectedTradeContract && <button onClick={()=>savePaperTrade(selectedTradeContract)} className="mt-3 rounded-lg bg-emerald-300 px-3 py-2 text-xs font-bold text-slate-950">Add selected {selectedTradeContract.strike} {selectedTradeContract.type} to Paper Journal</button>}
      {paperTrades.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[900px] text-left text-xs"><thead className="text-slate-400"><tr>{['Date','Contract','Entry','Live LTP','Qty','Status / P&L','Action'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{paperTrades.slice(0,30).map(t=>{const liveQuote=paperTradeLiveQuotes.get(t.id);const livePnl=liveQuote?(liveQuote.ltp-t.entry)*t.qty:null;return <tr key={t.id} className="border-t border-slate-700"><td className="p-2">{t.date}</td><td className="p-2">{t.expiry} · {fmt(t.strike)} {t.type}</td><td className="p-2">₹{fmt(t.entry)}</td><td className="p-2">{t.status==='OPEN'?(liveQuote?<span className="text-emerald-300">₹{fmt(liveQuote.ltp)}<span className="block text-[9px] text-slate-500">FYERS · {new Date(liveQuote.sourceUpdatedAt||'').toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'})}</span></span>:<span className="text-amber-200">Waiting for fresh FYERS quote</span>):'—'}</td><td className="p-2">{t.qty}</td><td className="p-2">{t.status==='CLOSED'?<span className={(t.exit||0)>=t.entry?'text-emerald-300':'text-rose-300'}>₹{fmt(((t.exit||0)-t.entry)*t.qty)}<span className="block text-[9px] text-slate-500">Realised</span></span>:livePnl!==null?<span className={livePnl>=0?'text-emerald-300':'text-rose-300'}>₹{fmt(livePnl)}<span className="block text-[9px] text-slate-500">Live / unrealised</span></span>:'—'}</td><td className="p-2">{t.status==='OPEN'?<button disabled={!liveQuote} onClick={()=>liveQuote&&closePaperTrade(t.id,liveQuote.ltp)} className="rounded bg-emerald-300 px-2 py-1 font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40">Close at live LTP</button>:'Closed'}</td></tr>})}</tbody></table></div> : <p className="mt-3 text-xs text-slate-400">Selected trade contract निवडून paper journal मध्ये add करा.</p>}
    </div>

    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">All Expiry Market Analysis</h2><p className="mt-1 text-[11px] text-slate-400">प्रत्येक eligible expiry चे Support / Resistance, Price + OI buildup आणि PCR trend. OI Contracts आणि Lots दोन्हीमध्ये.</p></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-[10px] text-cyan-200">Lot size: {lotSize}</span></div>
      {!allExpiryAnalytics.length?<p className="mt-3 text-xs text-amber-200">Eligible expiry data उपलब्ध नाही.</p>:<div className="mt-4 grid gap-3 xl:grid-cols-2">{allExpiryAnalytics.map(item=><div key={item.expiry} className="rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-black text-white">Expiry {item.expiry}</h3><span className="text-[10px] text-slate-400">Spot ₹{fmt(item.spot)}</span></div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg bg-rose-300/5 p-2"><p className="text-[10px] text-rose-200">Resistance · Highest CE OI</p><p className="mt-1 font-bold text-white">{item.resistance?fmt(item.resistance.strike):'—'}</p><p className="text-[10px] text-slate-400">{item.resistance?`${fmt(item.resistance.ceOi)} contracts · ${fmt(item.resistance.ceOi/lotSize)} lots`:'No data'}</p></div>
          <div className="rounded-lg bg-emerald-300/5 p-2"><p className="text-[10px] text-emerald-200">Support · Highest PE OI</p><p className="mt-1 font-bold text-white">{item.support?fmt(item.support.strike):'—'}</p><p className="text-[10px] text-slate-400">{item.support?`${fmt(item.support.peOi)} contracts · ${fmt(item.support.peOi/lotSize)} lots`:'No data'}</p></div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div className="rounded-lg bg-slate-800/70 p-2"><p className="text-[10px] text-slate-400">PCR Current / Previous</p><p className="font-bold text-white">{item.pcr.toFixed(2)} / {item.previousPcr?item.previousPcr.toFixed(2):'—'}</p><p className="text-[10px] text-slate-400">Trend: {item.pcrTrend}</p></div><div className="rounded-lg bg-slate-800/70 p-2"><p className="text-[10px] text-slate-400">OI Change CE / PE</p><p className="font-bold text-white">{fmt(item.ceChange)} / {fmt(item.peChange)}</p><p className="text-[10px] text-slate-400">{fmt(item.ceChange/lotSize)} / {fmt(item.peChange/lotSize)} lots</p></div></div>
        <p className="mt-3 text-[10px] font-bold uppercase tracking-wide text-slate-400">Price + OI Buildup {item.hasPrevious?'vs previous snapshot':'· prior snapshot आवश्यक'}</p>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4"><div className="rounded bg-emerald-300/10 p-2"><span className="text-emerald-200">Long</span><p className="font-bold text-white">{item.buildup.long} rows</p></div><div className="rounded bg-rose-300/10 p-2"><span className="text-rose-200">Short</span><p className="font-bold text-white">{item.buildup.short} rows</p></div><div className="rounded bg-cyan-300/10 p-2"><span className="text-cyan-200">Covering</span><p className="font-bold text-white">{item.buildup.covering} rows</p></div><div className="rounded bg-amber-300/10 p-2"><span className="text-amber-200">Unwinding</span><p className="font-bold text-white">{item.buildup.unwinding} rows</p></div></div>
        {!item.hasPrevious&&<p className="mt-2 text-[10px] text-amber-200">मागील snapshot नसल्यामुळे buildup उपलब्ध नाही. पुढील snapshot upload झाल्यावर तुलना होईल.</p>}
      </div>)}</div>}
      <p className="mt-3 text-[10px] text-slate-500">Support/Resistance = Spot ±600 मधील highest OI strikes; हमखास पातळी नाहीत. Buildup हा मागील snapshot विरुद्ध LTP आणि OI तुलना आहे. PCR एकट्याने ट्रेड सिग्नल नाही.</p>
    </section>

    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-sm font-bold text-white">Daily Snapshot History · Selected expiry</h2><p className="mt-1 text-[11px] text-slate-400">प्रत्येक Date + Expiry चा snapshot Cloudflare history मध्ये जतन होतो. त्याच दिवशी तीच expiry पुन्हा save केल्यास तोच daily record update होतो.</p><div className="mt-2 flex flex-wrap gap-2 text-[10px]"><span className="rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2 py-1 text-emerald-200">FYERS LIVE · {historySourceCounts.live}</span><span className="rounded-md border border-sky-400/30 bg-sky-400/10 px-2 py-1 text-sky-200">CSV IMPORT · {historySourceCounts.csv}</span>{historySourceCounts.legacy > 0 && <span className="rounded-md border border-slate-500/40 bg-slate-500/10 px-2 py-1 text-slate-300">LEGACY / UNKNOWN · {historySourceCounts.legacy}</span>}</div></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-xs text-slate-300">{historyDays} days · {activeHistory.length} expiry snapshots</span></div>
      {latestSnapshot ? <div className="mt-3 grid gap-3 sm:grid-cols-3"><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Latest snapshot date · {latestSnapshot.source || 'Legacy / Unknown'}</p><p className="mt-1 text-sm font-bold text-white">{latestSnapshot.date} · {selectedExpiry}</p></div><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Latest Spot</p><p className="mt-1 text-sm font-bold text-white">₹{fmt(latestSnapshot.spot)}</p></div><div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Previous snapshot · {previousSnapshot?.source || 'Legacy / Unknown'}</p><p className="mt-1 text-sm font-bold text-white">{previousSnapshot?.date || 'अजून उपलब्ध नाही'}</p></div></div> : <p className="mt-3 text-xs text-amber-200">FYERS LIVE refresh किंवा optional CSV import झाल्यावर Daily History सुरू होईल.</p>}
      {previousSnapshot && <><p className="mt-3 text-[11px] text-slate-300">Previous snapshot पासून NIFTY Spot बदल: <b className={latestSnapshot!.spot >= previousSnapshot.spot ? 'text-emerald-300' : 'text-rose-300'}>{latestSnapshot!.spot >= previousSnapshot.spot ? '+' : ''}{fmt(latestSnapshot!.spot - previousSnapshot.spot)} points</b>. प्रत्येक CE/PE contract स्वतंत्रपणे मागील snapshot च्या LTP आणि OI शी compare केला आहे. आजचा Change in OI आणि Volume निवडलेल्या source snapshot मधून घेतले आहेत (FYERS LIVE किंवा CSV IMPORT).</p><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[900px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Type','Strike','Price Δ %','OI Δ vs Prior','Today Chg OI','Today Volume','Price + OI Read','Confidence'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{[...priceOiSignals].sort((a, b) => b.volume - a.volume).slice(0, 30).map(r => <tr key={r.expiry + r.strike + r.type}><td className="px-3 py-2 font-bold text-white">{r.type}</td><td className="px-3 py-2">{fmt(r.strike)}</td><td className="px-3 py-2">{r.priceChangePct === undefined ? '—' : (r.priceChangePct >= 0 ? '+' : '') + fmt(r.priceChangePct) + '%'}</td><td className="px-3 py-2">{r.oiDeltaSinceSnapshot === undefined ? '—' : fmt(r.oiDeltaSinceSnapshot)}</td><td className="px-3 py-2">{fmt(r.changeOi)}</td><td className="px-3 py-2">{fmt(r.volume)}</td><td className={'px-3 py-2 font-bold ' + (r.signalType === 'bullish' ? 'text-emerald-300' : r.signalType === 'bearish' ? 'text-rose-300' : 'text-amber-200')}>{r.signal}</td><td className="px-3 py-2 text-amber-200">{r.confidence}</td></tr>)}</tbody></table></div></>}
      {pcrHistory.length > 0 && <div className="mt-3"><p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-amber-200">🟡 DAILY SNAPSHOT · Selected expiry PCR history</p><div className="flex flex-wrap gap-2">{pcrHistory.map(p => <span key={p.date} className="rounded-lg bg-[#080f1b] px-3 py-2 text-[11px] text-slate-300">{p.date}: <b className="text-white">{p.pcr.toFixed(2)}</b></span>)}</div></div>}
    </div>


    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="mb-4 rounded-xl border border-[#263958] bg-[#080f1b] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-bold text-white">OI Positioning Signal</span><span className={'rounded-md px-2 py-1 text-[10px] font-black ' + (summary.bias === 'BULLISH' ? 'bg-emerald-300/15 text-emerald-200' : summary.bias === 'BEARISH' ? 'bg-rose-300/15 text-rose-200' : 'bg-amber-300/15 text-amber-200')}>{summary.bias}</span></div><p className="mt-2 text-[11px] leading-5 text-slate-300">{summary.bias === 'BULLISH' ? 'PCR 1.10 किंवा अधिक आणि PE OI Change हा CE पेक्षा जास्त: bullish positioning चा संकेत. CE खरेदीचा आदेश नाही.' : summary.bias === 'BEARISH' ? 'PCR 0.90 किंवा कमी आणि CE OI Change हा PE पेक्षा जास्त: bearish positioning चा संकेत. PE खरेदीचा आदेश नाही.' : 'PCR आणि OI Change मध्ये स्पष्ट एकतर्फी संकेत नाही. WAIT; चार्ट आणि किंमतीची पुष्टी पाहा.'}</p><p className="mt-1 text-[10px] text-slate-500">CE OI वाढ = संभाव्य resistance pressure · PE OI वाढ = संभाव्य support positioning. OI कमी होणे म्हणजे positions unwind होत असू शकतात.</p></div>
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Strike OI Scanner · Spot ± ₹600</h2><p className="mt-1 text-[11px] text-slate-400">Spot च्या 600 points वर/खाली CE-PE premium, OI, Change OI आणि volume signals दाखवले आहेत. उपलब्ध असल्यास मागील 15-मिनिटांच्या FYERS chain शी तुलना; अन्यथा मागील daily snapshot वापरला जातो. Signal strength साठी Premium बदल किमान 0.25%, OI बदल किमान 1% आणि Volume confirmation साठी त्याच CE/PE गटातील median volume benchmark वापरतो.</p></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-xs text-slate-300">{summary.spot ? `₹${fmt(summary.spot - 600)} – ₹${fmt(summary.spot + 600)}` : 'Spot unavailable'}</span></div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3"><p className="text-[10px] text-rose-200">Highest CE OI · potential resistance</p><p className="mt-1 text-lg font-black text-white">{maxCe ? fmt(maxCe.strike) : '—'}</p><p className="text-[11px] text-slate-400">{maxCe ? `OI ${fmt(maxCe.ceOi)} · Change ${fmt(maxCe.ceChange)}` : 'Range मध्ये data नाही'}</p></div>
        <div className="rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-3"><p className="text-[10px] text-emerald-200">Highest PE OI · potential support</p><p className="mt-1 text-lg font-black text-white">{maxPe ? fmt(maxPe.strike) : '—'}</p><p className="text-[11px] text-slate-400">{maxPe ? `OI ${fmt(maxPe.peOi)} · Change ${fmt(maxPe.peChange)}` : 'Range मध्ये data नाही'}</p></div>
      </div>
      {strikeStats.length ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[1180px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Strike','CE Premium','CE OI','CE Chg OI','CE Volume','CE Signal / Strength','PE Premium','PE OI','PE Chg OI','PE Volume','PE Signal / Strength'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{classifiedStrikes.map(s => { const ce = priceOiSignals.find(r => r.strike === s.strike && r.type === 'CE'); const pe = priceOiSignals.find(r => r.strike === s.strike && r.type === 'PE'); const signalClass = (v?: string) => v === 'bullish' ? 'text-emerald-300' : v === 'bearish' ? 'text-rose-300' : 'text-amber-200'; return <tr key={s.strike}><td className="px-3 py-2 font-bold text-white">{fmt(s.strike)}</td><td className="px-3 py-2">₹{ce ? fmt(ce.ltp) : '—'}</td><td className="px-3 py-2">{fmt(s.ceOi)}</td><td className={'px-3 py-2 ' + (s.ceChange > 0 ? 'text-rose-300' : s.ceChange < 0 ? 'text-emerald-300' : 'text-slate-400')}>{fmt(s.ceChange)}</td><td className="px-3 py-2">{fmt(s.ceVol)}</td><td className={'px-3 py-2 text-[10px] font-bold ' + signalClass(ce?.signalType)}>{ce ? ce.signal : '—'}{ce?.priceChangePct !== undefined ? <span className="block font-normal text-slate-400">Premium {ce.priceChangePct >= 0 ? '+' : ''}{ce.priceChangePct.toFixed(2)}% · OI Δ {fmt(ce.oiDeltaSinceSnapshot || 0)} ({(ce.oiChangePct || 0).toFixed(2)}%)</span> : null}<span className={'block mt-1 text-[10px] ' + (ce?.strength === 'STRONG' ? 'text-emerald-300' : ce?.strength === 'MEDIUM' ? 'text-sky-300' : 'text-amber-200')}>{ce ? ce.strength + ' · ' + ce.strengthScore + '/100' : '—'}</span><span className="block font-normal text-slate-500">{ce ? ce.confidence + ' · Vol ' + fmt(ce.volume) + ' / Median ' + fmt(ce.medianVolume) : ''}</span></td><td className="px-3 py-2">₹{pe ? fmt(pe.ltp) : '—'}</td><td className="px-3 py-2">{fmt(s.peOi)}</td><td className={'px-3 py-2 ' + (s.peChange > 0 ? 'text-emerald-300' : s.peChange < 0 ? 'text-rose-300' : 'text-slate-400')}>{fmt(s.peChange)}</td><td className="px-3 py-2">{fmt(s.peVol)}</td><td className={'px-3 py-2 text-[10px] font-bold ' + signalClass(pe?.signalType)}>{pe ? pe.signal : '—'}{pe?.priceChangePct !== undefined ? <span className="block font-normal text-slate-400">Premium {pe.priceChangePct >= 0 ? '+' : ''}{pe.priceChangePct.toFixed(2)}% · OI Δ {fmt(pe.oiDeltaSinceSnapshot || 0)} ({(pe.oiChangePct || 0).toFixed(2)}%)</span> : null}<span className={'block mt-1 text-[10px] ' + (pe?.strength === 'STRONG' ? 'text-emerald-300' : pe?.strength === 'MEDIUM' ? 'text-sky-300' : 'text-amber-200')}>{pe ? pe.strength + ' · ' + pe.strengthScore + '/100' : '—'}</span><span className="block font-normal text-slate-500">{pe ? pe.confidence + ' · Vol ' + fmt(pe.volume) + ' / Median ' + fmt(pe.medianVolume) : ''}</span></td></tr>; })}</tbody></table></div> : <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4 text-xs text-amber-100">या expiry साठी Spot ±600 range मधील पुरेसे strike rows नाहीत. FYERS live data येईपर्यंत थांबा किंवा optional full Option Chain CSV import करा; single-strike CSV ने इतर strikes शोधता येत नाहीत.</div>}
    </div>

    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">EOD Analysis · Tomorrow Trade Planner</h2><p className="mt-1 text-[11px] text-slate-400">निवडलेल्या expiry च्या उपलब्ध chain data वर आधारित. FYERS LIVE data किंवा optional market-close CSV वापरता येतो.</p></div><span className="rounded-lg bg-cyan-300/10 px-3 py-2 text-[10px] font-bold text-cyan-200">EOD · 1-day Theta estimate</span></div>
      <p className="mt-2 text-[10px] leading-5 text-slate-500">Theta हा Black-Scholes estimate आहे: उपलब्ध IV, Spot, Strike, Expiry आणि 6.5% गृहीत interest rate वापरून पुढील 1 calendar day साठी. IV नसल्यास estimate दाखवला जाणार नाही. प्रत्यक्ष premium बदल market move, IV आणि weekend/holiday मुळे वेगळा असू शकतो.</p>
      {(() => {
        const ranked = rangeRows.map(r => ({ ...r, theta: estimateDailyTheta(r) })).filter(r => r.theta && r.ltp > 0).sort((a, b) => (a.theta!.pct - b.theta!.pct) || (b.volume - a.volume)).slice(0, 12);
        return ranked.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Strike','Type','EOD LTP','IV','Est. Theta / day','Est. Decay %','Decay Risk','OI / Volume'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{ranked.map(r => { const risk = r.theta!.pct >= 3 ? 'HIGH' : r.theta!.pct >= 1.5 ? 'MEDIUM' : 'LOW'; return <tr key={r.expiry + r.strike + r.type}><td className="px-3 py-2 font-bold text-white">{fmt(r.strike)}</td><td className="px-3 py-2">{r.type}</td><td className="px-3 py-2">₹{fmt(r.ltp)}</td><td className="px-3 py-2">{r.theta!.iv.toFixed(2)}%</td><td className="px-3 py-2 text-amber-200">₹{fmt(r.theta!.daily)}</td><td className="px-3 py-2">{r.theta!.pct.toFixed(2)}%</td><td className={'px-3 py-2 font-bold ' + (risk === 'HIGH' ? 'text-rose-300' : risk === 'MEDIUM' ? 'text-amber-200' : 'text-emerald-300')}>{risk}</td><td className="px-3 py-2">{fmt(r.oi)} / {fmt(r.volume)}</td></tr>; })}</tbody></table></div> : <p className="mt-3 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-200">या expiry च्या उपलब्ध data मध्ये वैध IV नाही किंवा expiry data अपुरा आहे. FYERS refresh तपासा किंवा IV असलेला NSE EOD CSV optional import करा.</p>;
      })()}
    </section>

      <h2 className="text-sm font-bold text-white">Indicative Trade Planning · Risk cap ₹1,500</h2>
      <p className="mt-1 text-[11px] text-slate-400">Entry = निवडलेल्या contract चा uploaded LTP. Stop-loss / Target हे editable premium risk levels आहेत; forecast नाहीत. Max lots = ₹1,500 ÷ (प्रति lot stop-loss risk). Brokerage, slippage व taxes यात समाविष्ट नाहीत.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-slate-300">CE / PE contract निवडा
          <select value={tradeContractKey} onChange={e => setTradeContractKey(e.target.value)} disabled={!tradeLotRows.length} className="rounded border border-slate-600 bg-[#080f1b] px-3 py-2 text-white">
            <option value="">{tradeLotRows.length ? "Contract निवडा…" : "₹1,500 risk मध्ये बसणारा contract नाही"}</option>
            {tradeLotRows.map(r => <option key={r.expiry + r.strike + r.type} value={`${r.expiry}|${r.strike}|${r.type}`}>{r.expiry} · {fmt(r.strike)} {r.type} · LTP ₹{fmt(r.ltp)} · Risk ₹{fmt(r.perLotRisk)} · {r.maxLots} lot(s)</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-4 text-xs text-slate-300">
          <label>Capital ₹ <input type="number" min="1" max="100000000" value={capital} onChange={e => setCapital(Math.max(1, Number(e.target.value) || 1))} className="ml-2 w-24 rounded border border-slate-600 bg-[#080f1b] px-2 py-1.5 text-white" /></label>
          <label>Lot size <input type="number" min="1" max="10000" value={lotSize} onChange={e => setLotSize(Math.max(1, Number(e.target.value) || 1))} className="ml-2 w-20 rounded border border-slate-600 bg-[#080f1b] px-2 py-1.5 text-white" /></label>
          <label>Stop-loss % <input type="number" min="1" max="80" value={stopPct} onChange={e => setStopPct(Number(e.target.value))} className="ml-2 w-20 rounded border border-slate-600 bg-[#080f1b] px-2 py-1.5 text-white" /></label>
          <label>Target % <input type="number" min="1" max="200" value={targetPct} onChange={e => setTargetPct(Number(e.target.value))} className="ml-2 w-20 rounded border border-slate-600 bg-[#080f1b] px-2 py-1.5 text-white" /></label>
        </div>
      </div>
      {tradeLotRows.length > 0 && stopPct > 0 && stopPct <= 80 && lotSize > 0 && <div className="mt-4 overflow-x-auto">
        <p className="mb-2 text-xs font-bold text-white">Capital ₹{fmt(capital)} + ₹1,500 Risk Cap · Strike-wise Lot Availability</p>
        <table className="w-full min-w-[650px] text-left text-[11px]">
          <thead className="text-slate-400"><tr><th className="p-2">Strike</th><th className="p-2">Type</th><th className="p-2">LTP</th><th className="p-2">Premium / lot</th><th className="p-2">Risk / lot</th><th className="p-2">Max lots</th></tr></thead>
          <tbody>{tradeLotRows.map(r => <tr key={r.expiry + r.strike + r.type} className="border-t border-slate-700/60 text-slate-200">
            <td className="p-2 font-bold">{fmt(r.strike)}</td><td className="p-2">{r.type}</td><td className="p-2">₹{fmt(r.ltp)}</td><td className="p-2">₹{fmt(r.premiumPerLot)}</td><td className="p-2">₹{fmt(r.perLotRisk)}</td><td className="p-2 font-bold">{r.maxLots}</td>
          </tr>)}</tbody>
        </table>
        <p className="mt-1 text-[10px] text-slate-500">इथे प्रति lot premium ₹10,000 पर्यंत, capital मध्ये परवडणारे आणि प्रति lot SL risk ₹1,500 च्या आत असलेले strikes दाखवले आहेत.</p>
      </div>}
      {selectedTradeContract && stopPct > 0 && stopPct <= 80 && targetPct > 0 && targetPct <= 200 && lotSize > 0 ? (() => {
        const entry = selectedTradeContract.ltp;
        const stop = entry * (1 - stopPct / 100);
        const target = entry * (1 + targetPct / 100);
        const riskPerLot = (entry - stop) * lotSize;
        const premiumPerLot = entry * lotSize;
        const maxLots = Math.min(riskPerLot > 0 ? Math.floor(1500 / riskPerLot) : 0, premiumPerLot > 0 ? Math.floor(capital / premiumPerLot) : 0);
        return <div className="mt-4">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs"><span className="rounded bg-[#080f1b] px-3 py-2 text-white">{selectedTradeContract.expiry} · {fmt(selectedTradeContract.strike)} {selectedTradeContract.type}</span><span className="rounded bg-amber-300/10 px-3 py-2 font-bold text-amber-200">OI read: {summary.bias} · BUY signal नाही</span></div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Entry · Chain LTP</p><p className="mt-1 font-bold text-white">₹{fmt(entry)}</p></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Stop-loss · {stopPct}%</p><p className="mt-1 font-bold text-rose-300">₹{fmt(stop)}</p></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Target · {targetPct}%</p><p className="mt-1 font-bold text-emerald-300">₹{fmt(target)}</p></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Premium / lot</p><p className="mt-1 font-bold text-white">₹{fmt(premiumPerLot)}</p></div>
            <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Risk / lot</p><p className="mt-1 font-bold text-white">₹{fmt(riskPerLot)}</p></div>
          </div>
          <div className="mt-3 rounded-lg border border-cyan-300/20 bg-cyan-300/5 p-3"><p className="text-xs text-slate-300">Capital ₹{fmt(capital)} · ₹1,500 Risk cap · Lot size {lotSize}</p><p className="mt-1 text-lg font-black text-white">{maxLots} max lot(s)</p><p className="text-[10px] text-slate-400">{maxLots > 0 ? `Premium required: ₹${fmt(maxLots * premiumPerLot)} · Estimated SL risk: ₹${fmt(maxLots * riskPerLot)} (excluding charges and slippage)` : `एका lot साठी premium ₹${fmt(premiumPerLot)} लागेल किंवा SL risk ₹${fmt(riskPerLot)} आहे; capital / risk cap मध्ये lot बसत नाही.`}</p></div>
        </div>;
      })() : selectedTradeContract ? <p className="mt-3 text-xs text-rose-300">SL 1–80%, Target 1–200% आणि Lot size 1 पेक्षा जास्त ठेवा.</p> : <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4 text-xs text-amber-100">{tradeContracts.length ? 'तुझ्या capital आणि ₹1,500 risk cap मध्ये बसणारा CE किंवा PE contract वर निवडा.' : rows.length ? 'या expiry मध्ये Spot ± ₹600 range मध्ये LTP असलेले contracts उपलब्ध नाहीत. FYERS auto-refresh तपासा, दुसरी expiry निवडा किंवा optional full-chain CSV import करा.' : 'FYERS connect केल्यावर option chain आपोआप load होईल. CSV import फक्त manual fallback आहे.'}</div>}
      <div className="mt-4 flex items-start gap-2 rounded-lg bg-[#080f1b] p-3 text-[11px] leading-5 text-slate-400"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" /> हे फक्त indicative गणित आहे; WAIT म्हणजे directional confirmation नाही. Live premium feed, bid-ask spread, IV/Greeks आणि liquidity तपासल्याशिवाय प्रत्यक्ष ट्रेड करू नका. Option buying मध्ये premium पूर्ण गमावण्याचा धोका असतो.</div>
    </div>
    <div className="flex items-center justify-between text-[10px] text-slate-500"><span><CalendarClock className="mr-1 inline h-3 w-3" /> Current data cloud + browser · History last 30 daily snapshots saved in Cloudflare D1</span><button onClick={clearData} className="underline hover:text-white">Clear option data</button></div>
  </div>;
};