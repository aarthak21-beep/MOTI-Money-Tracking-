import React, { useEffect, useMemo, useRef, useState } from 'react';
import { loadScannerData, deleteNiftyOptionsHistory, loadNiftyOptionsHistory, saveNiftyOptionsSnapshot } from '../services/cloudScannerStorage';
import { Activity, Upload, Download, AlertTriangle, CalendarClock } from 'lucide-react';

type OptionRow = {
  expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number;
  oi: number; changeOi: number; volume: number; iv?: number; bid?: number; ask?: number; spot: number;
  source?: 'FYERS LIVE' | 'CSV IMPORT' | 'HISTORICAL SNAPSHOT'; sourceUpdatedAt?: string; spotSource?: 'FYERS LIVE' | 'CHAIN UNDERLYING' | 'ESTIMATED' | 'CSV IMPORT' | 'OLD DATA';
};
const STORAGE_KEY = 'moti_nifty_options_chain_v1';
const HISTORY_KEY = 'moti_nifty_options_history_v1';
const indiaDateKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const LIVE_DATA_MAX_AGE_MS = 3 * 60 * 1000; // Live scanner refreshes every minute; reject data older than three minutes.
type DailySnapshot = { date: string; expiry?: string; spot: number; updatedAt?: string | null; source?: 'FYERS LIVE' | 'FYERS EOD' | 'CSV IMPORT'; rows: Array<{ expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number; bid?: number; ask?: number }> };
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
  const bidIndexes = indexes('bidprice');
  const askIndexes = indexes('askprice');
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
      volume: number(c[volumeIndexes[0]]), iv: number(c[ivIndexes[0]]) || undefined, bid: bidIndexes.length ? number(c[bidIndexes[0]]) || undefined : undefined, ask: askIndexes.length ? number(c[askIndexes[0]]) || undefined : undefined, spot: 0
    });
    if (peLtp > 0) rows.push({
      expiry, strike, type: 'PE', ltp: peLtp,
      oi: number(c[oiIndexes[oiIndexes.length - 1]]),
      changeOi: number(c[changeOiIndexes[changeOiIndexes.length - 1]]),
      volume: number(c[volumeIndexes[volumeIndexes.length - 1]]),
      iv: number(c[ivIndexes[ivIndexes.length - 1]]) || undefined, bid: bidIndexes.length ? number(c[bidIndexes[bidIndexes.length - 1]]) || undefined : undefined, ask: askIndexes.length ? number(c[askIndexes[askIndexes.length - 1]]) || undefined : undefined, spot: 0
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
  const bid = find('bidprice', 'bid');
  const ask = find('askprice', 'ask');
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
      bid: bid >= 0 ? number(c[bid]) || undefined : undefined, ask: ask >= 0 ? number(c[ask]) || undefined : undefined,
      spot: number(c[spot]) || fallbackSpot
    };
    return exp && optType && row.strike > 0 && row.ltp > 0 && row.spot > 0 ? [row] : [];
  });
  if (!parsed.length) throw new Error('CSV मधून वैध CE/PE rows मिळाले नाहीत. Expiry, Strike, OptionType, LTP, OI, ChangeOI, Volume आणि Spot तपासा.');
  return parsed;
};
const csvTemplate = 'Expiry,Strike,OptionType,LTP,OI,ChangeOI,Volume,IV,BidPrice,AskPrice,UnderlyingValue\n2026-12-03,26000,CE,150,120000,15000,45000,14.2,149.5,150.5,25950\n2026-12-03,26000,PE,175,145000,22000,51000,14.8,174.5,175.5,25950';
const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const localDateKey = () => indiaDateKey();
const today = () => { const [year, month, day] = localDateKey().split('-').map(Number); return new Date(Date.UTC(year, month - 1, day)); };
const expiryDaysAway = (expiry: string) => {
  const [year, month, day] = expiry.split('-').map(Number);
  if (!year || !month || !day) return Number.NaN;
  const expiryDate = new Date(Date.UTC(year, month - 1, day));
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
const sourceTimestampIso = (value: unknown, fallback: string) => {
  if (value == null || value === '') return fallback;
  const numeric = Number(value);
  const parsed = Number.isFinite(numeric) && numeric > 0
    ? new Date(numeric > 1e12 ? numeric : numeric * 1000)
    : new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : fallback;
};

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
      // Keep every uploaded positional expiry in D1; do not silently trim to five expiries.
      const retainedRows = data.filter(row => row.source === 'CSV IMPORT' && isEligiblePositionalExpiry(row.expiry));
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
      // Only update the India trading date. Market data is never polled; CSV uploads are the sole source.
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [todayKey]);
  const [error, setError] = useState('');
  const [lotSize, setLotSize] = useState(65);
  const [expiryChoice, setExpiryChoice] = useState('');
  const [expiryGroup, setExpiryGroup] = useState<'next' | 'two-weeks' | 'three-weeks' | 'four-weeks' | 'five-plus'>('next');
  const [expiryMenuOpen, setExpiryMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [strategyType, setStrategyType] = useState<'BULL_CALL_SPREAD' | 'BEAR_PUT_SPREAD' | 'IRON_CONDOR'>('BULL_CALL_SPREAD');
  const [strategyWidth, setStrategyWidth] = useState(100);

  const [connectionStatus, setConnectionStatus] = useState('FYERS connection status तपासत आहे…');
  const [liveStatus, setLiveStatus] = useState('LIVE REFRESH अजून झालेला नाही · FYERS refresh ची वाट पाहत आहे…');
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const manualLiveRefreshRef = useRef<(() => void) | null>(null);
  const [fyersExpiryDates, setFyersExpiryDates] = useState<string[]>([]);
  const [liveDiagnostics, setLiveDiagnostics] = useState<Record<string, string>>({ chain: 'Waiting for refresh', quote: 'Waiting for refresh', vwap: 'Waiting for refresh', buildup: 'Waiting for refresh' });
  const [marketQuotes] = useState<any>(null);
  const [marketQuoteError, setMarketQuoteError] = useState('');
  const [marketQuoteBusy, setMarketQuoteBusy] = useState(false);
  const [indiaVix, setIndiaVix] = useState<{ value: number; updatedAt: string } | null>(null);
  const [futuresVwap, setFuturesVwap] = useState<{ value: number; symbol: string; updatedAt: string; lastCandleAt: number } | null>(null);
  const [futuresBuildup, setFuturesBuildup] = useState<{ symbol: string; ltp: number; priceChange: number; priceChangePct: number; oi: number; previousOi: number; oiChange: number; oiChangePct: number; classification: string; label: string; lastTradeAt: number } | null>(null);

  // FYERS live market-data integration is intentionally disabled.
  useEffect(() => {
    setConnectionStatus('CSV EOD MODE');
    setLiveStatus('CSV ONLY · Manual EOD uploads · No live market requests.');
    setLiveDiagnostics({
      chain: 'CSV ONLY · NSE Option Chain upload',
      quote: 'CSV ONLY · Underlying value from uploaded chain',
      vwap: 'NOT USED · no live VWAP',
      buildup: 'DAY-WISE CSV · compare consecutive trading days'
    });
    manualLiveRefreshRef.current = null;
  }, []);

  const [liveFreshnessNow, setLiveFreshnessNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setLiveFreshnessNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  // Live FYERS fetching is disabled. Any legacy FYERS rows are not refreshed here;
  // only manually uploaded CSV rows are eligible for current scanner analytics.
  const freshLiveRows = useMemo(() => rows.filter(r => {
    if (r.source !== 'FYERS LIVE' || !r.sourceUpdatedAt) return false;
    const age = liveFreshnessNow - new Date(r.sourceUpdatedAt).getTime();
    return Number.isFinite(age) && age >= 0 && age <= LIVE_DATA_MAX_AGE_MS;
  }), [rows, liveFreshnessNow]);
  // Keep archived EOD rows separate; they may inform expiry choices but never populate the live chain.
  const archivedRows = useMemo(() => {
    const latestByExpiry = new Map<string, DailySnapshot>();
    for (const snapshot of [...history].filter(item => item.source === 'CSV IMPORT' && item.date <= todayKey).sort((a, b) => a.date.localeCompare(b.date))) {
      const snapshotExpiries = Array.from(new Set((snapshot.rows || []).map(row => row.expiry || snapshot.expiry || '').filter(Boolean)));
      for (const expiry of snapshotExpiries) {
        if (!isEligiblePositionalExpiry(expiry)) continue;
        const previous = latestByExpiry.get(expiry);
        if (!previous || snapshot.date >= previous.date) latestByExpiry.set(expiry, snapshot);
      }
    }
    return Array.from(latestByExpiry.entries()).flatMap(([expiry, snapshot]) => {
      const updatedAt = snapshot.updatedAt || new Date(snapshot.date + 'T15:40:00+05:30').toISOString();
      return (snapshot.rows || []).filter(row => (row.expiry || snapshot.expiry) === expiry).map(row => ({
        ...row, expiry, spot: Number(snapshot.spot || 0), source: 'HISTORICAL SNAPSHOT' as const,
        sourceUpdatedAt: updatedAt, spotSource: 'OLD DATA' as const
      }));
    });
  }, [history, todayKey]);
  // Expiry choices remain available after market close from the latest saved EOD chain.
  const expiries = useMemo(() => {
    // Build the selector from every independent source. History rows are included
    // directly so a partially populated latest archive cannot hide older expiry dates.
    const historyExpiryDates = history.filter(snapshot => snapshot.source === 'CSV IMPORT').flatMap(snapshot =>
      (snapshot.rows || []).map(row => row.expiry || snapshot.expiry || '')
    );
    const all = Array.from(new Set([
      ...fyersExpiryDates,
      ...freshLiveRows.map(r => r.expiry),
      ...archivedRows.map(r => r.expiry),
      ...historyExpiryDates
    ].filter(isEligiblePositionalExpiry))).sort();
    // Keep every uploaded eligible expiry visible; do not hide later expiries in the same week bucket.
    return all;
  }, [fyersExpiryDates, freshLiveRows, archivedRows, history, todayKey]);
  // Add projected Tuesday NIFTY weekly dates to the selector even before their contracts
  // appear in an uploaded CSV. These dates are selectable placeholders, never fabricated data.
  const selectorExpiries = useMemo(() => {
    const projected: string[] = [];
    const cursor = today();
    for (let offset = 1; offset <= 70; offset += 1) {
      const date = new Date(cursor);
      date.setUTCDate(date.getUTCDate() + offset);
      if (date.getUTCDay() === 2) {
        const key = date.toISOString().slice(0, 10);
        if (isEligiblePositionalExpiry(key)) projected.push(key);
      }
    }
    return Array.from(new Set([...expiries, ...projected])).sort();
  }, [expiries, todayKey]);
  const groupExpiries = useMemo(() => {
    // Classify actual and projected expiry dates by their calendar distance.
    return selectorExpiries.filter(expiry => getExpiryBucket(expiry) === expiryGroup);
  }, [selectorExpiries, expiryGroup, todayKey]);
  const selectedExpiry = groupExpiries.includes(expiryChoice) ? expiryChoice : groupExpiries[0] || '';
  const csvRows = useMemo(() => rows.filter(r => r.source === 'CSV IMPORT'), [rows]);
  const selectedLiveRows = useMemo(() => freshLiveRows.filter(r => r.expiry === selectedExpiry), [freshLiveRows, selectedExpiry]);
  const selectedCsvRows = useMemo(() => csvRows.filter(r => r.expiry === selectedExpiry), [csvRows, selectedExpiry]);
  const selectedArchivedRows = useMemo(() => archivedRows.filter(r => r.expiry === selectedExpiry), [archivedRows, selectedExpiry]);
  // All current scanner calculations use manually uploaded CSV rows only.
  const chain = selectedCsvRows;
  const analyticsRows = useMemo(() => csvRows.filter(row => expiries.includes(row.expiry)), [csvRows, expiries]);
  const oiIncreaseLeaders = useMemo(() => {
    // Keep this leaderboard in lockstep with the expiry selected in Expiry Control Center.
    // Never combine OI/volume across different expiries or historical upload dates.
    const grouped = new Map<string, { expiry: string; strike: number; type: 'CE' | 'PE'; oi: number; changeOi: number; volume: number; spot: number; source?: string; updatedAt?: string }>();
    chain.forEach(row => {
      const key = row.expiry + '|' + row.strike + '|' + row.type;
      const item = grouped.get(key) || { expiry: row.expiry, strike: row.strike, type: row.type, oi: 0, changeOi: 0, volume: 0, spot: row.spot, source: row.source, updatedAt: row.sourceUpdatedAt };
      item.oi += row.oi; item.changeOi += row.changeOi || 0; item.volume += row.volume || 0;
      grouped.set(key, item);
    });
    return Array.from(grouped.values()).filter(x => x.changeOi > 0).sort((a, b) => b.changeOi - a.changeOi).slice(0, 20);
  }, [chain]);
  const selectedExpirySource = useMemo(() => {
    const timestamps = chain.map(r => r.sourceUpdatedAt || '').filter(Boolean).sort();
    const source = chain[0]?.source;
    const updatedAt = timestamps[timestamps.length - 1] || '';
    const ageMs = updatedAt ? liveFreshnessNow - new Date(updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const storedSpotSource = chain[0]?.spotSource;
    const spotSource = source === 'HISTORICAL SNAPSHOT' ? 'OLD DATA' : source === 'CSV IMPORT' ? 'CSV IMPORT' : ageMs > LIVE_DATA_MAX_AGE_MS ? 'OLD DATA' : storedSpotSource || (source === 'FYERS LIVE' ? 'FYERS LIVE' : 'OLD DATA');
    return { source: source || 'LEGACY / UNKNOWN', updatedAt, spotSource };
  }, [chain, liveFreshnessNow]);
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
    const chainDate = updatedAt ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(updatedAt)) : '';
    const fresh = chain[0]?.source === 'CSV IMPORT' && chainDate === todayKey && Boolean(summary.spot);
    const historical = chain[0]?.source === 'HISTORICAL SNAPSHOT' || (chain[0]?.source === 'CSV IMPORT' && Boolean(chainDate) && chainDate < todayKey);
    const ready = (fresh || historical) && paired.length >= 5 && candidates.length >= 5;
    return { maxPain: ready ? candidates[0]?.strike || 0 : 0, gap: ready ? (candidates[0]?.strike || 0) - summary.spot : 0, pairedStrikes: paired.length, atmPcr: atmCeOi > 0 ? atmPeOi / atmCeOi : 0, atmCeOi, atmPeOi, nearestStrikes: nearest.sort((a, b) => a - b), fresh, historical, ready, updatedAt };
  }, [chain, summary.spot, todayKey]);
  const expirySnapshots = useMemo(() => history.filter(h => h.source === 'CSV IMPORT' && (h.expiry === selectedExpiry || (!h.expiry && h.rows.some(r => r.expiry === selectedExpiry)))), [history, selectedExpiry]);
  const latestSnapshot = expirySnapshots.slice().sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const previousSnapshot = latestSnapshot
    ? expirySnapshots.filter(h => h.date < latestSnapshot.date).sort((a, b) => b.date.localeCompare(a.date))[0] || null
    : null;
  const comparisonSnapshot = previousSnapshot;
  const previousCsvRows = useMemo(() => {
    const byExpiry = new Map<string, DailySnapshot[]>();
    for (const snapshot of history.filter(h => h.source === 'CSV IMPORT')) {
      const expiry = snapshot.expiry || snapshot.rows?.[0]?.expiry || '';
      if (!expiry) continue;
      const bucket = byExpiry.get(expiry) || [];
      bucket.push(snapshot);
      byExpiry.set(expiry, bucket);
    }
    return Array.from(byExpiry.values()).flatMap(snapshots => {
      const ordered = snapshots.sort((a, b) => a.date.localeCompare(b.date));
      const previous = ordered.length > 1 ? ordered[ordered.length - 2] : null;
      return previous?.rows || [];
    });
  }, [history]);
  const activeExpirySet = useMemo(() => new Set(expiries), [expiries]);
  const activeHistory = useMemo(() => history.filter(snapshot => snapshot.source === 'CSV IMPORT' && snapshot.rows.some(row => activeExpirySet.has(row.expiry))), [history, activeExpirySet]);
  const historyDays = useMemo(() => new Set(activeHistory.map(h => h.date)).size, [activeHistory]);
  const historySourceCounts = useMemo(() => ({ live: activeHistory.filter(h => h.source === 'FYERS LIVE' || h.source === 'FYERS EOD').length, csv: activeHistory.filter(h => h.source === 'CSV IMPORT').length, legacy: activeHistory.filter(h => !h.source).length }), [activeHistory]);
  const dailyComparisonRows = useMemo(
    () => (comparisonSnapshot?.source === 'CSV IMPORT' ? comparisonSnapshot.rows : []).filter(r => r.expiry === selectedExpiry),
    [comparisonSnapshot, selectedExpiry]
  );
  const priceOiComparisonLabel = comparisonSnapshot && dailyComparisonRows.length
    ? `CSV EOD ${latestSnapshot?.date || '—'} vs ${comparisonSnapshot.date}`
    : 'CSV DAY-WISE · मागील दिवसाचा CSV उपलब्ध नाही';
  const priorByContract = useMemo(() => new Map(dailyComparisonRows.map(r => [`${r.strike}-${r.type}`, r])), [dailyComparisonRows]);
  const priceOiSignals = useMemo(() => chain.map(r => {
    const old = r.source === 'CSV IMPORT' ? priorByContract.get(`${r.strike}-${r.type}`) : undefined;
    if (!old || !(old.ltp > 0) || !(old.oi >= 0)) {
      return { ...r, signal: 'INSUFFICIENT HISTORY', signalType: 'neutral', oldLtp: undefined as number | undefined, oldOi: undefined as number | undefined, priceChangePct: undefined as number | undefined, oiDeltaSinceSnapshot: undefined as number | undefined, oiChangePct: undefined as number | undefined, strength: 'UNCONFIRMED', strengthScore: 0, volumeConfirmed: false, volumeDelta: 0, medianVolume: 0, confidence: 'PRIOR DAY CSV REQUIRED' };
    }
    const priceUp = r.ltp > old.ltp; const priceDown = r.ltp < old.ltp;
    const oiUp = r.oi > old.oi; const oiDown = r.oi < old.oi;
    const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
    const signalType = priceUp && oiUp || priceUp && oiDown ? 'bullish' : priceDown && oiUp || priceDown && oiDown ? 'bearish' : 'neutral';
    const priceChangePct = old.ltp > 0 ? (r.ltp - old.ltp) / old.ltp * 100 : 0;
    const oiDeltaSinceSnapshot = r.oi - old.oi;
    const oiChangePct = old.oi > 0 ? oiDeltaSinceSnapshot / old.oi * 100 : 0;
    const peerVolumes = chain.filter(x => x.type === r.type).map(x => x.volume).filter(v => v > 0).sort((a, b) => a - b);
    const medianVolume = peerVolumes.length ? peerVolumes[Math.floor(peerVolumes.length / 2)] : 0;
    const volumeConfirmed = r.volume > 0 && medianVolume > 0 && r.volume >= medianVolume;
    const priceScore = Math.min(35, Math.abs(priceChangePct) / 1 * 35);
    const oiScore = Math.min(35, Math.abs(oiChangePct) / 5 * 35);
    const volumeScore = medianVolume > 0 ? Math.min(30, r.volume / medianVolume * 30) : 0;
    const strengthScore = Math.round(priceScore + oiScore + volumeScore);
    const thresholdsMet = Math.abs(priceChangePct) >= 0.25 && Math.abs(oiChangePct) >= 1;
    const strength = signal === 'NO CLEAR CHANGE' ? 'NO CLEAR CHANGE' : !thresholdsMet ? 'WEAK' : strengthScore >= 75 && volumeConfirmed ? 'STRONG' : strengthScore >= 50 ? 'MEDIUM' : 'WEAK';
    const confidence = volumeConfirmed ? 'DAY VOLUME AT/ABOVE MEDIAN' : 'DAY VOLUME BELOW MEDIAN';
    return { ...r, signal, signalType, oldLtp: old.ltp, oldOi: old.oi, priceChangePct, oiDeltaSinceSnapshot, oiChangePct, strength, strengthScore, volumeConfirmed, volumeDelta: r.volume, medianVolume, confidence };
  }), [chain, priorByContract]);
  const pcrHistory = useMemo(() => [...history].filter(h => h.source === 'CSV IMPORT').sort((a, b) => a.date.localeCompare(b.date)).map(h => { const expiryRows = h.rows.filter(r => r.expiry === selectedExpiry); const ce = expiryRows.filter(r => r.type === 'CE').reduce((s, r) => s + r.oi, 0); const pe = expiryRows.filter(r => r.type === 'PE').reduce((s, r) => s + r.oi, 0); return { date: h.date, pcr: ce ? pe / ce : 0, spot: h.spot || 0, ceOi: ce, peOi: pe }; }).filter(x => x.pcr > 0).slice(-7), [history, selectedExpiry]);
  const pcrTrendSummary = useMemo(() => { const first = pcrHistory[0], last = pcrHistory[pcrHistory.length - 1]; if (!first || !last) return null; const delta = last.pcr - first.pcr; return { first, last, delta, direction: delta > 0.03 ? 'RISING' : delta < -0.03 ? 'FALLING' : 'STABLE', observations: pcrHistory.length }; }, [pcrHistory]);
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
  const proRadar = useMemo(() => {
    // This panel is explicitly Selected Expiry: never mix contracts from other expiries.
    return expiries.filter(expiry => expiry === selectedExpiry).flatMap(expiry => {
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
      const intradayByContract = new Map(previousCsvRows.filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      const types: ('CE' | 'PE')[] = bias === 'BULLISH' ? ['CE'] : bias === 'BEARISH' ? ['PE'] : ['CE', 'PE'];
      return types.flatMap(type => {
        const eligibleOptions = expiryRangeRows.filter(r => r.type === type && r.ltp > 0 && r.ltp * lotSize <= 10000);
        const incrementalVolumes = eligibleOptions.map(r => r.volume).filter(v => v > 0);
        const maxVolume = Math.max(1, ...incrementalVolumes);
        const supportiveOi = type === 'CE' ? peChg > 0 && ceChg <= 0 : ceChg > 0 && peChg <= 0;
        return eligibleOptions.map(option => {
          const distance = Math.abs(option.strike - spot) / spot * 100;
          const nearAtmScore = Math.max(0, 10 - distance * 8);
          const pcrScore = type === 'CE' ? (pcr >= 1.2 ? 15 : pcr >= 1.05 ? 10 : 0) : (pcr <= 0.8 ? 15 : pcr <= 0.95 ? 10 : 0);
          const oiScore = supportiveOi ? 20 : 0;
          const old = intradayByContract.get(`${option.strike}-${option.type}`);
          const volumeDelta = option.volume;
          const volumeScore = Math.min(15, volumeDelta / maxVolume * 15);
          const priceUp = Boolean(old && option.ltp > old.ltp);
          const oiUp = Boolean(old && option.oi > old.oi);
          const priceDown = Boolean(old && option.ltp < old.ltp);
          const oiDown = Boolean(old && option.oi < old.oi);
          const signal = !old ? 'INSUFFICIENT HISTORY' : priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
          const priceChangePct = old && old.ltp > 0 ? (option.ltp - old.ltp) / old.ltp * 100 : 0;
          const oiChangePct = old && old.oi > 0 ? (option.oi - old.oi) / old.oi * 100 : 0;
          const mid = option.bid && option.ask ? (option.bid + option.ask) / 2 : 0;
          const spreadPct = mid > 0 && option.ask! >= option.bid! ? ((option.ask! - option.bid!) / mid) * 100 : null;
          const ivValid = Number(option.iv) >= 5 && Number(option.iv) <= 50;
          const spreadValid = spreadPct !== null && spreadPct <= 2;
          const typeVolumes = expiryChain.filter(r => r.type === option.type).map(r => r.volume).filter(v => v > 0).sort((a, b) => a - b);
          const medianVolume = typeVolumes.length ? typeVolumes[Math.floor(typeVolumes.length / 2)] : 0;
          const volumeConfirmed = volumeDelta > 0 && medianVolume > 0 && volumeDelta >= medianVolume;
          const momentumScore = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING' ? 20 : 0;
          const biasScore = bias === 'WAIT' ? 0 : 20;
          const rawScore = Math.round(nearAtmScore + pcrScore + oiScore + volumeScore + momentumScore + biasScore);
          const hasPriorSnapshot = Boolean(old);
          const score = hasPriorSnapshot ? Math.min(100, rawScore) : Math.min(60, rawScore);
          const strengthScore = Math.round(Math.min(35, Math.abs(priceChangePct) / 1 * 35) + Math.min(35, Math.abs(oiChangePct) / 5 * 35) + (medianVolume > 0 ? Math.min(30, volumeDelta / medianVolume * 30) : 0));
          const thresholdsMet = Math.abs(priceChangePct) >= 0.25 && Math.abs(oiChangePct) >= 1;
          const strength = !hasPriorSnapshot ? 'UNCONFIRMED' : signal === 'NO CLEAR CHANGE' ? 'NO CLEAR CHANGE' : !thresholdsMet ? 'WEAK' : strengthScore >= 75 && volumeConfirmed ? 'STRONG' : strengthScore >= 50 ? 'MEDIUM' : 'WEAK';
          const alignedMomentum = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING';
          const csvDataAvailable = option.source === 'CSV IMPORT' && hasPriorSnapshot;
          const decision = !csvDataAvailable || !hasPriorSnapshot || bias === 'WAIT' || !volumeConfirmed || !spreadValid || !ivValid || !alignedMomentum || score < 75 ? ((spreadPct !== null && spreadPct > 3) || (option.iv && option.iv > 60) ? 'AVOID' : 'WAIT') : 'BUY';
          return { ...option, bias, score, distance, signal, hasPriorSnapshot, priceChangePct, oiChangePct, medianVolume, volumeDelta, volumeConfirmed, strength, strengthScore, spreadPct, spreadValid, ivValid, decision, intradayCompared: Boolean(old) };
        }).sort((a, b) => b.score - a.score).slice(0, 3).map(option => ({ ...option, expiry }));
      });
    });
  }, [expiries, selectedExpiry, analyticsRows, lotSize, previousCsvRows]);
  const allExpiryAnalytics = useMemo(() => expiries.map(expiry => {
    const expiryRows = analyticsRows.filter(r => r.expiry === expiry);
    const spot = expiryRows[0]?.spot || 0;
    const ceRows = expiryRows.filter(r => r.type === 'CE'), peRows = expiryRows.filter(r => r.type === 'PE');
    const ceOi = ceRows.reduce((v,r)=>v+r.oi,0), peOi = peRows.reduce((v,r)=>v+r.oi,0);
    const ceChange = ceRows.reduce((v,r)=>v+r.changeOi,0), peChange = peRows.reduce((v,r)=>v+r.changeOi,0);
    const pcr = ceOi ? peOi/ceOi : 0;
    const grouped = new Map<number,{strike:number;ceOi:number;peOi:number;ceChange:number;peChange:number}>();
    expiryRows.filter(r=>r.strike>=spot-600&&r.strike<=spot+600).forEach(r=>{const x=grouped.get(r.strike)||{strike:r.strike,ceOi:0,peOi:0,ceChange:0,peChange:0};if(r.type==='CE'){x.ceOi+=r.oi;x.ceChange+=r.changeOi;}else{x.peOi+=r.oi;x.peChange+=r.changeOi;}grouped.set(r.strike,x);});
    const strikes=Array.from(grouped.values()), resistance=strikes.slice().sort((a,b)=>b.ceOi-a.ceOi)[0], support=strikes.slice().sort((a,b)=>b.peOi-a.peOi)[0];
    const previousRows=previousCsvRows.filter(r=>r.expiry===expiry);
    const oldMap=new Map(previousRows.map(r=>[`${r.strike}-${r.type}`,r]));
    const buildup={long:0,short:0,covering:0,unwinding:0};
    if(previousRows.length)expiryRows.forEach(r=>{const old=oldMap.get(`${r.strike}-${r.type}`);if(!old)return;const up=r.ltp>old.ltp,down=r.ltp<old.ltp,oiUp=r.oi>old.oi,oiDown=r.oi<old.oi;if(up&&oiUp)buildup.long++;else if(down&&oiUp)buildup.short++;else if(up&&oiDown)buildup.covering++;else if(down&&oiDown)buildup.unwinding++;});
    const oldCe=previousRows.filter(r=>r.type==='CE').reduce((v,r)=>v+r.oi,0),oldPe=previousRows.filter(r=>r.type==='PE').reduce((v,r)=>v+r.oi,0);
    const previousPcr=oldCe?oldPe/oldCe:0,pcrTrend=previousPcr?(pcr>previousPcr?'UP':pcr<previousPcr?'DOWN':'FLAT'):'NO PRIOR DAY CSV';
    const bias=pcr>=1.1&&peChange>ceChange?'BULLISH':pcr<=0.9&&ceChange>peChange?'BEARISH':'NEUTRAL';
    const heatmap=strikes.filter(x=>x.ceOi>0||x.peOi>0).sort((a,b)=>(b.ceOi+b.peOi)-(a.ceOi+a.peOi)).slice(0,12).sort((a,b)=>a.strike-b.strike);
    const changeHeatmap=strikes.filter(x=>x.ceChange!==0||x.peChange!==0).sort((a,b)=>(Math.abs(b.ceChange)+Math.abs(b.peChange))-(Math.abs(a.ceChange)+Math.abs(a.peChange))).slice(0,12).sort((a,b)=>a.strike-b.strike);
    return {expiry,spot,ceOi,peOi,ceChange,peChange,pcr,previousPcr,pcrTrend,resistance,support,buildup,hasPrevious:Boolean(previousRows.length),rowCount:expiryRows.length,bias,heatmap,changeHeatmap};
  }).filter(x=>x.rowCount>0),[expiries,analyticsRows,previousCsvRows]);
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
    return (selectedExpiry ? [selectedExpiry] : []).flatMap(expiry => {
      const oldMap = new Map(previousCsvRows.filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      return analyticsRows.filter(r => r.expiry === expiry).flatMap(r => {
        const old = oldMap.get(`${r.strike}-${r.type}`);
        if (!old) return [];
        const priceUp = r.ltp > old.ltp, priceDown = r.ltp < old.ltp;
        const oiUp = r.oi > old.oi, oiDown = r.oi < old.oi;
        const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : '';
        if (!signal) return [];
        return [{ ...r, previousDate: comparisonSnapshot?.date || '', previousLtp: old.ltp, previousOi: old.oi, priceChangePct: old.ltp > 0 ? (r.ltp - old.ltp) / old.ltp * 100 : 0, oiDelta: r.oi - old.oi, signal, signalType: signal === 'LONG BUILDUP' || signal === 'SHORT COVERING' ? 'bullish' : 'bearish' }];
      });
    }).sort((a, b) => Math.abs(b.oiDelta) - Math.abs(a.oiDelta));
  }, [selectedExpiry, analyticsRows, previousCsvRows, comparisonSnapshot]);
  const momentumSummary = useMemo(() => ({
    long: momentumAlerts.filter(x => x.signal === 'LONG BUILDUP').length,
    short: momentumAlerts.filter(x => x.signal === 'SHORT BUILDUP').length,
    covering: momentumAlerts.filter(x => x.signal === 'SHORT COVERING').length,
    unwinding: momentumAlerts.filter(x => x.signal === 'LONG UNWINDING').length,
  }), [momentumAlerts]);


  const handleUpload = async (file?: File) => {
    if (!file) return;
    setLoading(true); setError(''); setMessage(''); setUploadStatus(`\"${file.name}\" वाचत आहे...`);
    try {
      const suppliedSpot = Number(manualSpot.replace(/[,₹\s]/g, ''));
      if (manualSpot.trim() && (!Number.isFinite(suppliedSpot) || suppliedSpot <= 0)) throw new Error('NIFTY Spot योग्य आकड्यात भरा.');
      const parsedRows = parseCsv(await file.text(), file.name, suppliedSpot);
      if (!parsedRows.length) throw new Error('वाचता येणाऱ्या NIFTY option rows सापडल्या नाहीत.');
      const csvTimestamp = new Date().toISOString();
      const parsed = parsedRows.map(r => ({ ...r, ...(suppliedSpot > 0 ? { spot: suppliedSpot } : {}), source: 'CSV IMPORT' as const, sourceUpdatedAt: csvTimestamp }));

      // Keep other expiries already uploaded today; replace only expiries present in this CSV.
      const cloudRows = await loadScannerData<OptionRow[]>('nifty-options');
      const existingRows = (cloudRows || rows).filter(row => row.source === 'CSV IMPORT' && isEligiblePositionalExpiry(row.expiry));
      const eligibleParsed = parsed.filter(row => isEligiblePositionalExpiry(row.expiry));
      // Preserve every eligible expiry from this upload and any other expiry already stored in D1.
      const retainedExpiryDates = new Set([...existingRows, ...eligibleParsed].map(row => row.expiry));
      const retainedExistingRows = existingRows.filter(row => retainedExpiryDates.has(row.expiry));
      const retainedParsedRows = eligibleParsed;
      const uploadedExpiries = new Set(retainedParsedRows.map(r => r.expiry));
      const mergedByContract = new Map<string, OptionRow>();
      for (const row of retainedExistingRows) {
        if (!uploadedExpiries.has(row.expiry)) mergedByContract.set(`${row.expiry}|${row.strike}|${row.type}`, row);
      }
      for (const row of retainedParsedRows) mergedByContract.set(`${row.expiry}|${row.strike}|${row.type}`, row);
      const mergedRows = Array.from(mergedByContract.values()).sort((a, b) =>
        a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.type.localeCompare(b.type)
      );
      setRows(mergedRows);
      const now = new Date();
      const snapshotDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
      const snapshot: DailySnapshot = { date: snapshotDate, spot: parsed[0]?.spot || 0, source: 'CSV IMPORT', rows: parsed.map(r => ({ expiry: r.expiry, strike: r.strike, type: r.type, ltp: r.ltp, oi: r.oi, changeOi: r.changeOi, volume: r.volume, iv: r.iv, bid: r.bid, ask: r.ask })) };
      // Worker stores each expiry independently under (upload date + expiry).
      await saveNiftyOptionsSnapshot(snapshot);
      window.dispatchEvent(new Event('moti-nifty-options-updated'));
      const cloudHistory = await loadNiftyOptionsHistory<DailySnapshot>();
      const nextHistory = [...cloudHistory].sort((a, b) => a.date.localeCompare(b.date) || String(a.expiry || '').localeCompare(String(b.expiry || '')));
      setHistory(nextHistory);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedRows));
      setExpiryChoice('');
      const successText = `${parsed.length} option rows (${new Set(parsed.map(r => r.expiry)).size} expiries) D1 मध्ये save केले; Main Scanner update झाला. ${suppliedSpot > 0 ? `तुम्ही दिलेला NIFTY Spot ₹${fmt(suppliedSpot)} वापरला.` : 'NIFTY Spot CE-PE premium parity वरून अंदाजे काढला आहे.'} Daily CSV snapshot save झाला.`;
      setMessage(successText); setUploadStatus(successText);
    } catch (e) { const reason = e instanceof Error ? e.message : 'CSV वाचता आला नाही.'; setError(reason); setUploadStatus(`Import अयशस्वी: ${reason}`); }
    finally { setLoading(false); }
  };
  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([csvTemplate], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'moti-nifty-option-chain-template.csv'; a.click(); URL.revokeObjectURL(url);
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
  const volatilityAnalytics = useMemo(() => {
    if (!chain.length || !(summary.spot > 0)) return null;
    const strikes = Array.from(new Set(chain.map(r => r.strike))).filter(x => x > 0);
    if (!strikes.length) return null;
    const atmStrike = strikes.sort((a, b) => Math.abs(a - summary.spot) - Math.abs(b - summary.spot))[0];
    const ce = chain.find(r => r.strike === atmStrike && r.type === 'CE');
    const pe = chain.find(r => r.strike === atmStrike && r.type === 'PE');
    const validIv = (r?: OptionRow) => r && Number.isFinite(Number(r.iv)) && Number(r.iv) > 0 ? (Number(r.iv) > 1 ? Number(r.iv) : Number(r.iv) * 100) : null;
    const ceIv = validIv(ce), peIv = validIv(pe);
    const straddle = ce && pe && ce.ltp > 0 && pe.ltp > 0 ? ce.ltp + pe.ltp : null;
    const impliedMovePct = straddle !== null ? straddle / summary.spot * 100 : null;
    const expiryDays = expiryDaysAway(selectedExpiry);
    return { atmStrike, ceLtp: ce?.ltp || null, peLtp: pe?.ltp || null, straddle, impliedMovePct, ceIv, peIv, skew: ceIv !== null && peIv !== null ? peIv - ceIv : null, expiryDays };
  }, [chain, summary.spot, selectedExpiry]);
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
  const vwapFresh = Boolean(futuresVwap && Date.now() - (futuresVwap.lastCandleAt + 60) * 1000 >= 0 && Date.now() - (futuresVwap.lastCandleAt + 60) * 1000 <= 180_000);
  const vwapSpotFresh = selectedExpirySource.spotSource === 'FYERS LIVE' && Boolean(selectedExpirySource.updatedAt) && Date.now() - new Date(selectedExpirySource.updatedAt).getTime() >= 0 && Date.now() - new Date(selectedExpirySource.updatedAt).getTime() <= LIVE_DATA_MAX_AGE_MS;
  const marketContext = useMemo(() => {
    const now = liveFreshnessNow;
    const chainTimes = chain.map(row => row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt).getTime() : 0);
    const chainFresh = selectedExpirySource.source === 'FYERS LIVE' && chain.length > 0 && chainTimes.every(ts => ts > 0 && now - ts >= 0 && now - ts <= LIVE_DATA_MAX_AGE_MS);
    const spotFresh = chainFresh && selectedExpirySource.spotSource === 'FYERS LIVE' && summary.spot > 0;
    const vixAge = indiaVix ? now - new Date(indiaVix.updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const vixFresh = vixAge >= 0 && vixAge <= LIVE_DATA_MAX_AGE_MS;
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
  }, [chain, selectedExpirySource, summary, maxPainAnalytics, indiaVix, futuresBuildup, vwapFresh, vwapSpotFresh, futuresVwap, liveFreshnessNow]);
  const clearData = () => {
    if (window.confirm('Saved NIFTY option-chain data delete करायचा?')) {
      void (async () => { try { await deleteNiftyOptionsHistory(); setRows([]); setHistory([]); localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(HISTORY_KEY); setMessage('Option-chain data clear केला.'); } catch (e) { setError(e instanceof Error ? e.message : 'Cloud delete failed.'); } })();
    }
  };

  return <div id="moti-nifty-options-scanner" className="space-y-5">
    <div className="rounded-2xl border border-cyan-300/20 bg-gradient-to-br from-[#10243b] via-[#0d1928] to-[#0d1527] p-5 sm:p-7">
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-300"><Activity className="h-4 w-4" /> MOTI · Separate Options Module</div>
      <h1 className="mt-3 text-2xl font-black text-white sm:text-3xl">NIFTY Options Positional Scanner</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-300">Positional Scanner · या आठवड्याची expiry वगळली आहे. पुढील 1, 2, 3 किंवा 4 आठवड्यांतील expiry स्वतंत्रपणे निवडा; त्यापुढील expiry 5+ Weeks मध्ये दिसेल. OI हे positioning data आहे; ते एकटे buy signal नाही.</p>
      <div className="mt-5 overflow-visible rounded-2xl border border-cyan-300/30 bg-gradient-to-br from-[#102c43] via-[#0c1b2e] to-[#10182b] p-4 shadow-[0_16px_50px_rgba(0,0,0,0.25)] sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.2em] text-cyan-300"><CalendarClock className="h-4 w-4" /> Expiry Control Center</div>
            <h2 className="mt-1 text-lg font-black text-white sm:text-xl">Expiry Selection</h2>
            <p className="mt-1 text-[11px] text-slate-300">या आठवड्याची expiry वगळली आहे · expiry बदलल्यावर सर्व analytics त्या expiry नुसार update होतील.</p>
          </div>
          <div className="rounded-xl border border-cyan-300/20 bg-cyan-300/10 px-3 py-2 text-right">
            <p className="text-[9px] font-bold uppercase tracking-wider text-cyan-200">Selected expiry</p>
            <p className="mt-0.5 text-base font-black text-white">{selectedExpiry || 'Not available'}</p>
            <p className="text-[10px] text-slate-400">{chain.length} contracts</p>
          </div>
        </div>
        <div className="relative z-30 mt-4 max-w-sm">
          <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-400">Expiry week</span>
          <button type="button" aria-label="Choose expiry week" aria-expanded={expiryMenuOpen} onClick={() => setExpiryMenuOpen(open => !open)} className="flex w-full items-center justify-between rounded-xl border border-cyan-300/50 bg-[#071321] px-3 py-3 text-left text-sm font-bold text-white shadow-lg outline-none hover:border-cyan-200 focus:border-cyan-200 focus:ring-2 focus:ring-cyan-300/30">
            <span>{([{ id: 'next', label: 'Next Week' }, { id: 'two-weeks', label: '2 Weeks Ahead' }, { id: 'three-weeks', label: '3 Weeks Ahead' }, { id: 'four-weeks', label: '4 Weeks Ahead' }, { id: 'five-plus', label: '5+ Weeks Ahead' }] as const).find(g => g.id === expiryGroup)?.label}</span>
            <span aria-hidden="true" className="ml-3 text-cyan-200">▾</span>
          </button>
          {expiryMenuOpen && <div role="listbox" aria-label="Expiry week options" className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-xl border border-cyan-300/40 bg-[#071321] shadow-2xl">
            {([{ id: 'next', label: 'Next Week' }, { id: 'two-weeks', label: '2 Weeks Ahead' }, { id: 'three-weeks', label: '3 Weeks Ahead' }, { id: 'four-weeks', label: '4 Weeks Ahead' }, { id: 'five-plus', label: '5+ Weeks Ahead' }] as const).map(g => { const count = selectorExpiries.filter(date => getExpiryBucket(date) === g.id).length; return <button type="button" role="option" aria-selected={expiryGroup === g.id} key={g.id} onClick={() => { const nextDates = selectorExpiries.filter(date => getExpiryBucket(date) === g.id); setExpiryGroup(g.id); setExpiryChoice(nextDates[0] || ''); setExpiryMenuOpen(false); }} className={'flex w-full items-center justify-between px-3 py-3 text-left text-sm font-semibold hover:bg-cyan-300/15 focus:bg-cyan-300/15 focus:outline-none ' + (expiryGroup === g.id ? 'bg-cyan-300/10 text-cyan-200' : 'text-white')}><span>{g.label}</span><span className="text-xs text-slate-400">{count} expiry{count === 1 ? '' : 'ies'}</span></button>; })}
          </div>}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(220px,0.8fr)_1.2fr]">
          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-400">Choose exact expiry</span>
            <select value={selectedExpiry} onChange={e => setExpiryChoice(e.target.value)} className="w-full rounded-xl border border-cyan-300/30 bg-[#071321] px-3 py-3 text-sm font-bold text-white outline-none focus:border-cyan-200 focus:ring-2 focus:ring-cyan-300/20">
              {groupExpiries.length ? groupExpiries.map(e => <option key={e} value={e}>{e}{expiries.includes(e) ? '' : ' · PROJECTED / CSV PENDING'}</option>) : <option value="">या गटात expiry उपलब्ध नाही</option>}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">CE OI Change</p><p className="mt-1 text-sm font-black text-emerald-300">{fmt(summary.ceChg)}</p></div>
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">PE OI Change</p><p className="mt-1 text-sm font-black text-rose-300">{fmt(summary.peChg)}</p></div>
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">All Expiries</p><p className="mt-1 text-sm font-black text-white">{expiries.length}</p></div>
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">Contracts</p><p className="mt-1 text-sm font-black text-white">{chain.length}</p></div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#071321]/70 px-3 py-2 text-[10px]">
          <span className="font-bold text-slate-300">DATA SOURCE</span>
          <span className={'rounded-md px-2 py-1 font-black ' + (selectedExpirySource.source === 'FYERS LIVE' ? 'bg-emerald-300/15 text-emerald-300' : selectedExpirySource.source === 'CSV IMPORT' || selectedExpirySource.source === 'HISTORICAL SNAPSHOT' ? 'bg-amber-300/15 text-amber-300' : 'bg-slate-500/20 text-slate-300')}>{selectedExpirySource.source}</span>
          <span className="text-slate-400">{selectedExpirySource.updatedAt ? 'Updated: ' + new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Update time unavailable'}</span>
          <span className="ml-auto text-cyan-200">Selected expiry only</span>
        </div>
        {!groupExpiries.length && <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">या expiry गटासाठी eligible expiry उपलब्ध नाही. त्या expiry ची CSV D1 मध्ये save झाल्यावर ती इथे दिसेल.</p>}
        {groupExpiries.length > 0 && !chain.length && <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">Expiry {selectedExpiry} निवडली आहे, पण तिचा CSV option-chain data उपलब्ध नाही. दुसऱ्या expiry चा data दाखवलेला नाही.</p>}
      </div>
      <div className="mt-3 rounded-xl border border-white/10 bg-[#080f1b] p-3">
        <p className="text-xs font-bold text-cyan-300">NIFTY 50 · LAST UPLOADED EOD SPOT</p>
        <p className="mt-1 text-xl font-black text-white">{summary.spot > 0 ? '₹' + fmt(summary.spot) : 'CSV / EOD DATA UNAVAILABLE'}</p>
        <p className="mt-1 text-[10px] text-slate-400">NSE Option Chain CSV मधील underlying value · EOD, LIVE नाही.</p>
      </div>
      <div className="mt-3 rounded-xl border border-cyan-300/20 bg-[#080f1b] px-3 py-2 text-[11px] text-cyan-100">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-bold">CSV ONLY MODE · NO LIVE REQUESTS</span><span className="text-[10px] text-slate-300">Scanner कोणतेही live quotes किंवा live option-chain refresh करत नाही.</span></div>
        <p className="mt-1 text-[10px] text-slate-500">खालील analytics फक्त uploaded NSE CSV / saved EOD data उपलब्ध असेल तेव्हाच चालतील. Data नसल्यास WAIT / UNAVAILABLE दाखवले जाईल; जुना data live म्हणून दाखवला जाणार नाही.</p>
        <p className={`mt-1 text-[10px] font-bold ${selectedLiveRows.length ? 'text-emerald-300' : selectedCsvRows.length ? 'text-cyan-200' : chain.length ? 'text-cyan-200' : 'text-amber-200'}`}>{selectedLiveRows.length ? `CSV ONLY` : selectedCsvRows.length ? `CSV ANALYSIS ACTIVE · ${selectedCsvRows.length} NSE CSV rows · uploaded EOD data, not live` : chain.length ? `LAST SAVED EOD DATA · ${chain.length} rows · ${selectedExpirySource.updatedAt ? new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'timestamp unavailable'} · historical context only` : 'NO CSV CHAIN · NSE Option Chain CSV upload करा.'}</p>
        <div className="mt-2 grid gap-1 border-t border-slate-700 pt-2 sm:grid-cols-2">
          <p className="text-[10px] leading-4 text-slate-300">Option Chain: manually uploaded NSE CSV</p>
          <p className="text-[10px] leading-4 text-slate-300">Spot: uploaded chain underlying value</p>
          <p className="text-[10px] leading-4 text-slate-300">Price + OI: previous available CSV trading day</p>
          <p className="text-[10px] leading-4 text-slate-300">Futures OI / VWAP: not part of this CSV workflow</p>
        </div>
      </div>
      <div className="nifty-csv-upload-panel mt-4 rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md bg-cyan-300/15 px-2 py-1 font-black text-cyan-200">PRIMARY · EOD / CSV DATA</span>
          <span className="text-slate-300">Live market data वापरले जात नाही. Scanner manually uploaded NSE Option Chain CSV वर चालतो.</span>
        </div>
        <div className="mt-3 rounded-lg border border-slate-700/80 p-3">
          <p className="text-xs font-bold text-slate-300">Manual NSE Option Chain CSV Import</p>
          <p className="mt-2 text-[10px] leading-5 text-slate-400">Live refresh उपलब्ध नाही. Market close नंतरचा पूर्ण NSE Option Chain CSV upload करा. निवडलेल्या expiry चे आधीचे CSV rows नवीन upload मधील समान contracts ने update होतील; इतर expiry rows जतन राहतील.</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">NIFTY Spot (optional)
              <input type="number" min="1" step="0.05" value={manualSpot} onChange={e => setManualSpot(e.target.value)} placeholder="उदा. 25144.30" className="w-44 rounded-xl border border-slate-600 bg-[#080f1b] px-3 py-3 text-sm text-white placeholder:text-slate-500" />
            </label>
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Import NSE Option Chain CSV"
              disabled={loading}
              onChange={e => {
                const input = e.currentTarget;
                const file = input.files?.item(0) || null;
                if (!file) return;
                setError('');
                setMessage('');
                void handleUpload(file);
                // Allow selecting the same CSV again after a failed import.
                input.value = '';
              }}
              className="block max-w-full cursor-pointer rounded-xl border border-cyan-300/40 bg-[#080f1b] text-xs text-slate-200 file:mr-3 file:cursor-pointer file:border-0 file:bg-cyan-300 file:px-4 file:py-3 file:text-xs file:font-black file:text-slate-950 hover:file:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <span className="rounded-xl bg-cyan-300/10 px-4 py-3 text-xs font-bold text-cyan-100">{loading ? 'CSV Import सुरू आहे...' : 'फाइल निवडताच Import सुरू होईल'}</span>ffect, useMemo, useRef, useState } from 'react';
import { loadScannerData, deleteNiftyOptionsHistory, loadNiftyOptionsHistory, saveNiftyOptionsSnapshot } from '../services/cloudScannerStorage';
import { Activity, Upload, Download, AlertTriangle, CalendarClock } from 'lucide-react';

type OptionRow = {
  expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number;
  oi: number; changeOi: number; volume: number; iv?: number; bid?: number; ask?: number; spot: number;
  source?: 'FYERS LIVE' | 'CSV IMPORT' | 'HISTORICAL SNAPSHOT'; sourceUpdatedAt?: string; spotSource?: 'FYERS LIVE' | 'CHAIN UNDERLYING' | 'ESTIMATED' | 'CSV IMPORT' | 'OLD DATA';
};
const STORAGE_KEY = 'moti_nifty_options_chain_v1';
const HISTORY_KEY = 'moti_nifty_options_history_v1';
const indiaDateKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const LIVE_DATA_MAX_AGE_MS = 3 * 60 * 1000; // Live scanner refreshes every minute; reject data older than three minutes.
type DailySnapshot = { date: string; expiry?: string; spot: number; updatedAt?: string | null; source?: 'FYERS LIVE' | 'FYERS EOD' | 'CSV IMPORT'; rows: Array<{ expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number; bid?: number; ask?: number }> };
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
  const bidIndexes = indexes('bidprice');
  const askIndexes = indexes('askprice');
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
      volume: number(c[volumeIndexes[0]]), iv: number(c[ivIndexes[0]]) || undefined, bid: bidIndexes.length ? number(c[bidIndexes[0]]) || undefined : undefined, ask: askIndexes.length ? number(c[askIndexes[0]]) || undefined : undefined, spot: 0
    });
    if (peLtp > 0) rows.push({
      expiry, strike, type: 'PE', ltp: peLtp,
      oi: number(c[oiIndexes[oiIndexes.length - 1]]),
      changeOi: number(c[changeOiIndexes[changeOiIndexes.length - 1]]),
      volume: number(c[volumeIndexes[volumeIndexes.length - 1]]),
      iv: number(c[ivIndexes[ivIndexes.length - 1]]) || undefined, bid: bidIndexes.length ? number(c[bidIndexes[bidIndexes.length - 1]]) || undefined : undefined, ask: askIndexes.length ? number(c[askIndexes[askIndexes.length - 1]]) || undefined : undefined, spot: 0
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
  const bid = find('bidprice', 'bid');
  const ask = find('askprice', 'ask');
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
      bid: bid >= 0 ? number(c[bid]) || undefined : undefined, ask: ask >= 0 ? number(c[ask]) || undefined : undefined,
      spot: number(c[spot]) || fallbackSpot
    };
    return exp && optType && row.strike > 0 && row.ltp > 0 && row.spot > 0 ? [row] : [];
  });
  if (!parsed.length) throw new Error('CSV मधून वैध CE/PE rows मिळाले नाहीत. Expiry, Strike, OptionType, LTP, OI, ChangeOI, Volume आणि Spot तपासा.');
  return parsed;
};
const csvTemplate = 'Expiry,Strike,OptionType,LTP,OI,ChangeOI,Volume,IV,BidPrice,AskPrice,UnderlyingValue\n2026-12-03,26000,CE,150,120000,15000,45000,14.2,149.5,150.5,25950\n2026-12-03,26000,PE,175,145000,22000,51000,14.8,174.5,175.5,25950';
const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const localDateKey = () => indiaDateKey();
const today = () => { const [year, month, day] = localDateKey().split('-').map(Number); return new Date(Date.UTC(year, month - 1, day)); };
const expiryDaysAway = (expiry: string) => {
  const [year, month, day] = expiry.split('-').map(Number);
  if (!year || !month || !day) return Number.NaN;
  const expiryDate = new Date(Date.UTC(year, month - 1, day));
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
const sourceTimestampIso = (value: unknown, fallback: string) => {
  if (value == null || value === '') return fallback;
  const numeric = Number(value);
  const parsed = Number.isFinite(numeric) && numeric > 0
    ? new Date(numeric > 1e12 ? numeric : numeric * 1000)
    : new Date(String(value));
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : fallback;
};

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
      // Keep every uploaded positional expiry in D1; do not silently trim to five expiries.
      const retainedRows = data.filter(row => row.source === 'CSV IMPORT' && isEligiblePositionalExpiry(row.expiry));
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
      // Only update the India trading date. Market data is never polled; CSV uploads are the sole source.
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [todayKey]);
  const [error, setError] = useState('');
  const [lotSize, setLotSize] = useState(65);
  const [expiryChoice, setExpiryChoice] = useState('');
  const [expiryGroup, setExpiryGroup] = useState<'next' | 'two-weeks' | 'three-weeks' | 'four-weeks' | 'five-plus'>('next');
  const [expiryMenuOpen, setExpiryMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [strategyType, setStrategyType] = useState<'BULL_CALL_SPREAD' | 'BEAR_PUT_SPREAD' | 'IRON_CONDOR'>('BULL_CALL_SPREAD');
  const [strategyWidth, setStrategyWidth] = useState(100);

  const [connectionStatus, setConnectionStatus] = useState('FYERS connection status तपासत आहे…');
  const [liveStatus, setLiveStatus] = useState('LIVE REFRESH अजून झालेला नाही · FYERS refresh ची वाट पाहत आहे…');
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const manualLiveRefreshRef = useRef<(() => void) | null>(null);
  const [fyersExpiryDates, setFyersExpiryDates] = useState<string[]>([]);
  const [liveDiagnostics, setLiveDiagnostics] = useState<Record<string, string>>({ chain: 'Waiting for refresh', quote: 'Waiting for refresh', vwap: 'Waiting for refresh', buildup: 'Waiting for refresh' });
  const [marketQuotes] = useState<any>(null);
  const [marketQuoteError, setMarketQuoteError] = useState('');
  const [marketQuoteBusy, setMarketQuoteBusy] = useState(false);
  const [indiaVix, setIndiaVix] = useState<{ value: number; updatedAt: string } | null>(null);
  const [futuresVwap, setFuturesVwap] = useState<{ value: number; symbol: string; updatedAt: string; lastCandleAt: number } | null>(null);
  const [futuresBuildup, setFuturesBuildup] = useState<{ symbol: string; ltp: number; priceChange: number; priceChangePct: number; oi: number; previousOi: number; oiChange: number; oiChangePct: number; classification: string; label: string; lastTradeAt: number } | null>(null);

  // FYERS live market-data integration is intentionally disabled.
  useEffect(() => {
    setConnectionStatus('CSV EOD MODE');
    setLiveStatus('CSV ONLY · Manual EOD uploads · No live market requests.');
    setLiveDiagnostics({
      chain: 'CSV ONLY · NSE Option Chain upload',
      quote: 'CSV ONLY · Underlying value from uploaded chain',
      vwap: 'NOT USED · no live VWAP',
      buildup: 'DAY-WISE CSV · compare consecutive trading days'
    });
    manualLiveRefreshRef.current = null;
  }, []);

  const [liveFreshnessNow, setLiveFreshnessNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setLiveFreshnessNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  // Live FYERS fetching is disabled. Any legacy FYERS rows are not refreshed here;
  // only manually uploaded CSV rows are eligible for current scanner analytics.
  const freshLiveRows = useMemo(() => rows.filter(r => {
    if (r.source !== 'FYERS LIVE' || !r.sourceUpdatedAt) return false;
    const age = liveFreshnessNow - new Date(r.sourceUpdatedAt).getTime();
    return Number.isFinite(age) && age >= 0 && age <= LIVE_DATA_MAX_AGE_MS;
  }), [rows, liveFreshnessNow]);
  // Keep archived EOD rows separate; they may inform expiry choices but never populate the live chain.
  const archivedRows = useMemo(() => {
    const latestByExpiry = new Map<string, DailySnapshot>();
    for (const snapshot of [...history].filter(item => item.source === 'CSV IMPORT' && item.date <= todayKey).sort((a, b) => a.date.localeCompare(b.date))) {
      const snapshotExpiries = Array.from(new Set((snapshot.rows || []).map(row => row.expiry || snapshot.expiry || '').filter(Boolean)));
      for (const expiry of snapshotExpiries) {
        if (!isEligiblePositionalExpiry(expiry)) continue;
        const previous = latestByExpiry.get(expiry);
        if (!previous || snapshot.date >= previous.date) latestByExpiry.set(expiry, snapshot);
      }
    }
    return Array.from(latestByExpiry.entries()).flatMap(([expiry, snapshot]) => {
      const updatedAt = snapshot.updatedAt || new Date(snapshot.date + 'T15:40:00+05:30').toISOString();
      return (snapshot.rows || []).filter(row => (row.expiry || snapshot.expiry) === expiry).map(row => ({
        ...row, expiry, spot: Number(snapshot.spot || 0), source: 'HISTORICAL SNAPSHOT' as const,
        sourceUpdatedAt: updatedAt, spotSource: 'OLD DATA' as const
      }));
    });
  }, [history, todayKey]);
  // Expiry choices remain available after market close from the latest saved EOD chain.
  const expiries = useMemo(() => {
    // Build the selector from every independent source. History rows are included
    // directly so a partially populated latest archive cannot hide older expiry dates.
    const historyExpiryDates = history.filter(snapshot => snapshot.source === 'CSV IMPORT').flatMap(snapshot =>
      (snapshot.rows || []).map(row => row.expiry || snapshot.expiry || '')
    );
    const all = Array.from(new Set([
      ...fyersExpiryDates,
      ...freshLiveRows.map(r => r.expiry),
      ...archivedRows.map(r => r.expiry),
      ...historyExpiryDates
    ].filter(isEligiblePositionalExpiry))).sort();
    // Keep every uploaded eligible expiry visible; do not hide later expiries in the same week bucket.
    return all;
  }, [fyersExpiryDates, freshLiveRows, archivedRows, history, todayKey]);
  // Add projected Tuesday NIFTY weekly dates to the selector even before their contracts
  // appear in an uploaded CSV. These dates are selectable placeholders, never fabricated data.
  const selectorExpiries = useMemo(() => {
    const projected: string[] = [];
    const cursor = today();
    for (let offset = 1; offset <= 70; offset += 1) {
      const date = new Date(cursor);
      date.setUTCDate(date.getUTCDate() + offset);
      if (date.getUTCDay() === 2) {
        const key = date.toISOString().slice(0, 10);
        if (isEligiblePositionalExpiry(key)) projected.push(key);
      }
    }
    return Array.from(new Set([...expiries, ...projected])).sort();
  }, [expiries, todayKey]);
  const groupExpiries = useMemo(() => {
    // Classify actual and projected expiry dates by their calendar distance.
    return selectorExpiries.filter(expiry => getExpiryBucket(expiry) === expiryGroup);
  }, [selectorExpiries, expiryGroup, todayKey]);
  const selectedExpiry = groupExpiries.includes(expiryChoice) ? expiryChoice : groupExpiries[0] || '';
  const csvRows = useMemo(() => rows.filter(r => r.source === 'CSV IMPORT'), [rows]);
  const selectedLiveRows = useMemo(() => freshLiveRows.filter(r => r.expiry === selectedExpiry), [freshLiveRows, selectedExpiry]);
  const selectedCsvRows = useMemo(() => csvRows.filter(r => r.expiry === selectedExpiry), [csvRows, selectedExpiry]);
  const selectedArchivedRows = useMemo(() => archivedRows.filter(r => r.expiry === selectedExpiry), [archivedRows, selectedExpiry]);
  // All current scanner calculations use manually uploaded CSV rows only.
  const chain = selectedCsvRows;
  const analyticsRows = useMemo(() => csvRows.filter(row => expiries.includes(row.expiry)), [csvRows, expiries]);
  const oiIncreaseLeaders = useMemo(() => {
    // Keep this leaderboard in lockstep with the expiry selected in Expiry Control Center.
    // Never combine OI/volume across different expiries or historical upload dates.
    const grouped = new Map<string, { expiry: string; strike: number; type: 'CE' | 'PE'; oi: number; changeOi: number; volume: number; spot: number; source?: string; updatedAt?: string }>();
    chain.forEach(row => {
      const key = row.expiry + '|' + row.strike + '|' + row.type;
      const item = grouped.get(key) || { expiry: row.expiry, strike: row.strike, type: row.type, oi: 0, changeOi: 0, volume: 0, spot: row.spot, source: row.source, updatedAt: row.sourceUpdatedAt };
      item.oi += row.oi; item.changeOi += row.changeOi || 0; item.volume += row.volume || 0;
      grouped.set(key, item);
    });
    return Array.from(grouped.values()).filter(x => x.changeOi > 0).sort((a, b) => b.changeOi - a.changeOi).slice(0, 20);
  }, [chain]);
  const selectedExpirySource = useMemo(() => {
    const timestamps = chain.map(r => r.sourceUpdatedAt || '').filter(Boolean).sort();
    const source = chain[0]?.source;
    const updatedAt = timestamps[timestamps.length - 1] || '';
    const ageMs = updatedAt ? liveFreshnessNow - new Date(updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const storedSpotSource = chain[0]?.spotSource;
    const spotSource = source === 'HISTORICAL SNAPSHOT' ? 'OLD DATA' : source === 'CSV IMPORT' ? 'CSV IMPORT' : ageMs > LIVE_DATA_MAX_AGE_MS ? 'OLD DATA' : storedSpotSource || (source === 'FYERS LIVE' ? 'FYERS LIVE' : 'OLD DATA');
    return { source: source || 'LEGACY / UNKNOWN', updatedAt, spotSource };
  }, [chain, liveFreshnessNow]);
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
    const chainDate = updatedAt ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(updatedAt)) : '';
    const fresh = chain[0]?.source === 'CSV IMPORT' && chainDate === todayKey && Boolean(summary.spot);
    const historical = chain[0]?.source === 'HISTORICAL SNAPSHOT' || (chain[0]?.source === 'CSV IMPORT' && Boolean(chainDate) && chainDate < todayKey);
    const ready = (fresh || historical) && paired.length >= 5 && candidates.length >= 5;
    return { maxPain: ready ? candidates[0]?.strike || 0 : 0, gap: ready ? (candidates[0]?.strike || 0) - summary.spot : 0, pairedStrikes: paired.length, atmPcr: atmCeOi > 0 ? atmPeOi / atmCeOi : 0, atmCeOi, atmPeOi, nearestStrikes: nearest.sort((a, b) => a - b), fresh, historical, ready, updatedAt };
  }, [chain, summary.spot, todayKey]);
  const expirySnapshots = useMemo(() => history.filter(h => h.source === 'CSV IMPORT' && (h.expiry === selectedExpiry || (!h.expiry && h.rows.some(r => r.expiry === selectedExpiry)))), [history, selectedExpiry]);
  const latestSnapshot = expirySnapshots.slice().sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const previousSnapshot = latestSnapshot
    ? expirySnapshots.filter(h => h.date < latestSnapshot.date).sort((a, b) => b.date.localeCompare(a.date))[0] || null
    : null;
  const comparisonSnapshot = previousSnapshot;
  const previousCsvRows = useMemo(() => {
    const byExpiry = new Map<string, DailySnapshot[]>();
    for (const snapshot of history.filter(h => h.source === 'CSV IMPORT')) {
      const expiry = snapshot.expiry || snapshot.rows?.[0]?.expiry || '';
      if (!expiry) continue;
      const bucket = byExpiry.get(expiry) || [];
      bucket.push(snapshot);
      byExpiry.set(expiry, bucket);
    }
    return Array.from(byExpiry.values()).flatMap(snapshots => {
      const ordered = snapshots.sort((a, b) => a.date.localeCompare(b.date));
      const previous = ordered.length > 1 ? ordered[ordered.length - 2] : null;
      return previous?.rows || [];
    });
  }, [history]);
  const activeExpirySet = useMemo(() => new Set(expiries), [expiries]);
  const activeHistory = useMemo(() => history.filter(snapshot => snapshot.source === 'CSV IMPORT' && snapshot.rows.some(row => activeExpirySet.has(row.expiry))), [history, activeExpirySet]);
  const historyDays = useMemo(() => new Set(activeHistory.map(h => h.date)).size, [activeHistory]);
  const historySourceCounts = useMemo(() => ({ live: activeHistory.filter(h => h.source === 'FYERS LIVE' || h.source === 'FYERS EOD').length, csv: activeHistory.filter(h => h.source === 'CSV IMPORT').length, legacy: activeHistory.filter(h => !h.source).length }), [activeHistory]);
  const dailyComparisonRows = useMemo(
    () => (comparisonSnapshot?.source === 'CSV IMPORT' ? comparisonSnapshot.rows : []).filter(r => r.expiry === selectedExpiry),
    [comparisonSnapshot, selectedExpiry]
  );
  const priceOiComparisonLabel = comparisonSnapshot && dailyComparisonRows.length
    ? `CSV EOD ${latestSnapshot?.date || '—'} vs ${comparisonSnapshot.date}`
    : 'CSV DAY-WISE · मागील दिवसाचा CSV उपलब्ध नाही';
  const priorByContract = useMemo(() => new Map(dailyComparisonRows.map(r => [`${r.strike}-${r.type}`, r])), [dailyComparisonRows]);
  const priceOiSignals = useMemo(() => chain.map(r => {
    const old = r.source === 'CSV IMPORT' ? priorByContract.get(`${r.strike}-${r.type}`) : undefined;
    if (!old || !(old.ltp > 0) || !(old.oi >= 0)) {
      return { ...r, signal: 'INSUFFICIENT HISTORY', signalType: 'neutral', oldLtp: undefined as number | undefined, oldOi: undefined as number | undefined, priceChangePct: undefined as number | undefined, oiDeltaSinceSnapshot: undefined as number | undefined, oiChangePct: undefined as number | undefined, strength: 'UNCONFIRMED', strengthScore: 0, volumeConfirmed: false, volumeDelta: 0, medianVolume: 0, confidence: 'PRIOR DAY CSV REQUIRED' };
    }
    const priceUp = r.ltp > old.ltp; const priceDown = r.ltp < old.ltp;
    const oiUp = r.oi > old.oi; const oiDown = r.oi < old.oi;
    const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
    const signalType = priceUp && oiUp || priceUp && oiDown ? 'bullish' : priceDown && oiUp || priceDown && oiDown ? 'bearish' : 'neutral';
    const priceChangePct = old.ltp > 0 ? (r.ltp - old.ltp) / old.ltp * 100 : 0;
    const oiDeltaSinceSnapshot = r.oi - old.oi;
    const oiChangePct = old.oi > 0 ? oiDeltaSinceSnapshot / old.oi * 100 : 0;
    const peerVolumes = chain.filter(x => x.type === r.type).map(x => x.volume).filter(v => v > 0).sort((a, b) => a - b);
    const medianVolume = peerVolumes.length ? peerVolumes[Math.floor(peerVolumes.length / 2)] : 0;
    const volumeConfirmed = r.volume > 0 && medianVolume > 0 && r.volume >= medianVolume;
    const priceScore = Math.min(35, Math.abs(priceChangePct) / 1 * 35);
    const oiScore = Math.min(35, Math.abs(oiChangePct) / 5 * 35);
    const volumeScore = medianVolume > 0 ? Math.min(30, r.volume / medianVolume * 30) : 0;
    const strengthScore = Math.round(priceScore + oiScore + volumeScore);
    const thresholdsMet = Math.abs(priceChangePct) >= 0.25 && Math.abs(oiChangePct) >= 1;
    const strength = signal === 'NO CLEAR CHANGE' ? 'NO CLEAR CHANGE' : !thresholdsMet ? 'WEAK' : strengthScore >= 75 && volumeConfirmed ? 'STRONG' : strengthScore >= 50 ? 'MEDIUM' : 'WEAK';
    const confidence = volumeConfirmed ? 'DAY VOLUME AT/ABOVE MEDIAN' : 'DAY VOLUME BELOW MEDIAN';
    return { ...r, signal, signalType, oldLtp: old.ltp, oldOi: old.oi, priceChangePct, oiDeltaSinceSnapshot, oiChangePct, strength, strengthScore, volumeConfirmed, volumeDelta: r.volume, medianVolume, confidence };
  }), [chain, priorByContract]);
  const pcrHistory = useMemo(() => [...history].filter(h => h.source === 'CSV IMPORT').sort((a, b) => a.date.localeCompare(b.date)).map(h => { const expiryRows = h.rows.filter(r => r.expiry === selectedExpiry); const ce = expiryRows.filter(r => r.type === 'CE').reduce((s, r) => s + r.oi, 0); const pe = expiryRows.filter(r => r.type === 'PE').reduce((s, r) => s + r.oi, 0); return { date: h.date, pcr: ce ? pe / ce : 0, spot: h.spot || 0, ceOi: ce, peOi: pe }; }).filter(x => x.pcr > 0).slice(-7), [history, selectedExpiry]);
  const pcrTrendSummary = useMemo(() => { const first = pcrHistory[0], last = pcrHistory[pcrHistory.length - 1]; if (!first || !last) return null; const delta = last.pcr - first.pcr; return { first, last, delta, direction: delta > 0.03 ? 'RISING' : delta < -0.03 ? 'FALLING' : 'STABLE', observations: pcrHistory.length }; }, [pcrHistory]);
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
  const proRadar = useMemo(() => {
    // This panel is explicitly Selected Expiry: never mix contracts from other expiries.
    return expiries.filter(expiry => expiry === selectedExpiry).flatMap(expiry => {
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
      const intradayByContract = new Map(previousCsvRows.filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      const types: ('CE' | 'PE')[] = bias === 'BULLISH' ? ['CE'] : bias === 'BEARISH' ? ['PE'] : ['CE', 'PE'];
      return types.flatMap(type => {
        const eligibleOptions = expiryRangeRows.filter(r => r.type === type && r.ltp > 0 && r.ltp * lotSize <= 10000);
        const incrementalVolumes = eligibleOptions.map(r => r.volume).filter(v => v > 0);
        const maxVolume = Math.max(1, ...incrementalVolumes);
        const supportiveOi = type === 'CE' ? peChg > 0 && ceChg <= 0 : ceChg > 0 && peChg <= 0;
        return eligibleOptions.map(option => {
          const distance = Math.abs(option.strike - spot) / spot * 100;
          const nearAtmScore = Math.max(0, 10 - distance * 8);
          const pcrScore = type === 'CE' ? (pcr >= 1.2 ? 15 : pcr >= 1.05 ? 10 : 0) : (pcr <= 0.8 ? 15 : pcr <= 0.95 ? 10 : 0);
          const oiScore = supportiveOi ? 20 : 0;
          const old = intradayByContract.get(`${option.strike}-${option.type}`);
          const volumeDelta = option.volume;
          const volumeScore = Math.min(15, volumeDelta / maxVolume * 15);
          const priceUp = Boolean(old && option.ltp > old.ltp);
          const oiUp = Boolean(old && option.oi > old.oi);
          const priceDown = Boolean(old && option.ltp < old.ltp);
          const oiDown = Boolean(old && option.oi < old.oi);
          const signal = !old ? 'INSUFFICIENT HISTORY' : priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : 'NO CLEAR CHANGE';
          const priceChangePct = old && old.ltp > 0 ? (option.ltp - old.ltp) / old.ltp * 100 : 0;
          const oiChangePct = old && old.oi > 0 ? (option.oi - old.oi) / old.oi * 100 : 0;
          const mid = option.bid && option.ask ? (option.bid + option.ask) / 2 : 0;
          const spreadPct = mid > 0 && option.ask! >= option.bid! ? ((option.ask! - option.bid!) / mid) * 100 : null;
          const ivValid = Number(option.iv) >= 5 && Number(option.iv) <= 50;
          const spreadValid = spreadPct !== null && spreadPct <= 2;
          const typeVolumes = expiryChain.filter(r => r.type === option.type).map(r => r.volume).filter(v => v > 0).sort((a, b) => a - b);
          const medianVolume = typeVolumes.length ? typeVolumes[Math.floor(typeVolumes.length / 2)] : 0;
          const volumeConfirmed = volumeDelta > 0 && medianVolume > 0 && volumeDelta >= medianVolume;
          const momentumScore = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING' ? 20 : 0;
          const biasScore = bias === 'WAIT' ? 0 : 20;
          const rawScore = Math.round(nearAtmScore + pcrScore + oiScore + volumeScore + momentumScore + biasScore);
          const hasPriorSnapshot = Boolean(old);
          const score = hasPriorSnapshot ? Math.min(100, rawScore) : Math.min(60, rawScore);
          const strengthScore = Math.round(Math.min(35, Math.abs(priceChangePct) / 1 * 35) + Math.min(35, Math.abs(oiChangePct) / 5 * 35) + (medianVolume > 0 ? Math.min(30, volumeDelta / medianVolume * 30) : 0));
          const thresholdsMet = Math.abs(priceChangePct) >= 0.25 && Math.abs(oiChangePct) >= 1;
          const strength = !hasPriorSnapshot ? 'UNCONFIRMED' : signal === 'NO CLEAR CHANGE' ? 'NO CLEAR CHANGE' : !thresholdsMet ? 'WEAK' : strengthScore >= 75 && volumeConfirmed ? 'STRONG' : strengthScore >= 50 ? 'MEDIUM' : 'WEAK';
          const alignedMomentum = signal === 'LONG BUILDUP' || signal === 'SHORT COVERING';
          const csvDataAvailable = option.source === 'CSV IMPORT' && hasPriorSnapshot;
          const decision = !csvDataAvailable || !hasPriorSnapshot || bias === 'WAIT' || !volumeConfirmed || !spreadValid || !ivValid || !alignedMomentum || score < 75 ? ((spreadPct !== null && spreadPct > 3) || (option.iv && option.iv > 60) ? 'AVOID' : 'WAIT') : 'BUY';
          return { ...option, bias, score, distance, signal, hasPriorSnapshot, priceChangePct, oiChangePct, medianVolume, volumeDelta, volumeConfirmed, strength, strengthScore, spreadPct, spreadValid, ivValid, decision, intradayCompared: Boolean(old) };
        }).sort((a, b) => b.score - a.score).slice(0, 3).map(option => ({ ...option, expiry }));
      });
    });
  }, [expiries, selectedExpiry, analyticsRows, lotSize, previousCsvRows]);
  const allExpiryAnalytics = useMemo(() => expiries.map(expiry => {
    const expiryRows = analyticsRows.filter(r => r.expiry === expiry);
    const spot = expiryRows[0]?.spot || 0;
    const ceRows = expiryRows.filter(r => r.type === 'CE'), peRows = expiryRows.filter(r => r.type === 'PE');
    const ceOi = ceRows.reduce((v,r)=>v+r.oi,0), peOi = peRows.reduce((v,r)=>v+r.oi,0);
    const ceChange = ceRows.reduce((v,r)=>v+r.changeOi,0), peChange = peRows.reduce((v,r)=>v+r.changeOi,0);
    const pcr = ceOi ? peOi/ceOi : 0;
    const grouped = new Map<number,{strike:number;ceOi:number;peOi:number;ceChange:number;peChange:number}>();
    expiryRows.filter(r=>r.strike>=spot-600&&r.strike<=spot+600).forEach(r=>{const x=grouped.get(r.strike)||{strike:r.strike,ceOi:0,peOi:0,ceChange:0,peChange:0};if(r.type==='CE'){x.ceOi+=r.oi;x.ceChange+=r.changeOi;}else{x.peOi+=r.oi;x.peChange+=r.changeOi;}grouped.set(r.strike,x);});
    const strikes=Array.from(grouped.values()), resistance=strikes.slice().sort((a,b)=>b.ceOi-a.ceOi)[0], support=strikes.slice().sort((a,b)=>b.peOi-a.peOi)[0];
    const previousRows=previousCsvRows.filter(r=>r.expiry===expiry);
    const oldMap=new Map(previousRows.map(r=>[`${r.strike}-${r.type}`,r]));
    const buildup={long:0,short:0,covering:0,unwinding:0};
    if(previousRows.length)expiryRows.forEach(r=>{const old=oldMap.get(`${r.strike}-${r.type}`);if(!old)return;const up=r.ltp>old.ltp,down=r.ltp<old.ltp,oiUp=r.oi>old.oi,oiDown=r.oi<old.oi;if(up&&oiUp)buildup.long++;else if(down&&oiUp)buildup.short++;else if(up&&oiDown)buildup.covering++;else if(down&&oiDown)buildup.unwinding++;});
    const oldCe=previousRows.filter(r=>r.type==='CE').reduce((v,r)=>v+r.oi,0),oldPe=previousRows.filter(r=>r.type==='PE').reduce((v,r)=>v+r.oi,0);
    const previousPcr=oldCe?oldPe/oldCe:0,pcrTrend=previousPcr?(pcr>previousPcr?'UP':pcr<previousPcr?'DOWN':'FLAT'):'NO PRIOR DAY CSV';
    const bias=pcr>=1.1&&peChange>ceChange?'BULLISH':pcr<=0.9&&ceChange>peChange?'BEARISH':'NEUTRAL';
    const heatmap=strikes.filter(x=>x.ceOi>0||x.peOi>0).sort((a,b)=>(b.ceOi+b.peOi)-(a.ceOi+a.peOi)).slice(0,12).sort((a,b)=>a.strike-b.strike);
    const changeHeatmap=strikes.filter(x=>x.ceChange!==0||x.peChange!==0).sort((a,b)=>(Math.abs(b.ceChange)+Math.abs(b.peChange))-(Math.abs(a.ceChange)+Math.abs(a.peChange))).slice(0,12).sort((a,b)=>a.strike-b.strike);
    return {expiry,spot,ceOi,peOi,ceChange,peChange,pcr,previousPcr,pcrTrend,resistance,support,buildup,hasPrevious:Boolean(previousRows.length),rowCount:expiryRows.length,bias,heatmap,changeHeatmap};
  }).filter(x=>x.rowCount>0),[expiries,analyticsRows,previousCsvRows]);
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
    return (selectedExpiry ? [selectedExpiry] : []).flatMap(expiry => {
      const oldMap = new Map(previousCsvRows.filter(r => r.expiry === expiry).map(r => [`${r.strike}-${r.type}`, r]));
      return analyticsRows.filter(r => r.expiry === expiry).flatMap(r => {
        const old = oldMap.get(`${r.strike}-${r.type}`);
        if (!old) return [];
        const priceUp = r.ltp > old.ltp, priceDown = r.ltp < old.ltp;
        const oiUp = r.oi > old.oi, oiDown = r.oi < old.oi;
        const signal = priceUp && oiUp ? 'LONG BUILDUP' : priceDown && oiUp ? 'SHORT BUILDUP' : priceUp && oiDown ? 'SHORT COVERING' : priceDown && oiDown ? 'LONG UNWINDING' : '';
        if (!signal) return [];
        return [{ ...r, previousDate: comparisonSnapshot?.date || '', previousLtp: old.ltp, previousOi: old.oi, priceChangePct: old.ltp > 0 ? (r.ltp - old.ltp) / old.ltp * 100 : 0, oiDelta: r.oi - old.oi, signal, signalType: signal === 'LONG BUILDUP' || signal === 'SHORT COVERING' ? 'bullish' : 'bearish' }];
      });
    }).sort((a, b) => Math.abs(b.oiDelta) - Math.abs(a.oiDelta));
  }, [selectedExpiry, analyticsRows, previousCsvRows, comparisonSnapshot]);
  const momentumSummary = useMemo(() => ({
    long: momentumAlerts.filter(x => x.signal === 'LONG BUILDUP').length,
    short: momentumAlerts.filter(x => x.signal === 'SHORT BUILDUP').length,
    covering: momentumAlerts.filter(x => x.signal === 'SHORT COVERING').length,
    unwinding: momentumAlerts.filter(x => x.signal === 'LONG UNWINDING').length,
  }), [momentumAlerts]);


  const handleUpload = async (file?: File) => {
    if (!file) return;
    setLoading(true); setError(''); setMessage(''); setUploadStatus(`\"${file.name}\" वाचत आहे...`);
    try {
      const suppliedSpot = Number(manualSpot.replace(/[,₹\s]/g, ''));
      if (manualSpot.trim() && (!Number.isFinite(suppliedSpot) || suppliedSpot <= 0)) throw new Error('NIFTY Spot योग्य आकड्यात भरा.');
      const parsedRows = parseCsv(await file.text(), file.name, suppliedSpot);
      if (!parsedRows.length) throw new Error('वाचता येणाऱ्या NIFTY option rows सापडल्या नाहीत.');
      const csvTimestamp = new Date().toISOString();
      const parsed = parsedRows.map(r => ({ ...r, ...(suppliedSpot > 0 ? { spot: suppliedSpot } : {}), source: 'CSV IMPORT' as const, sourceUpdatedAt: csvTimestamp }));

      // Keep other expiries already uploaded today; replace only expiries present in this CSV.
      const cloudRows = await loadScannerData<OptionRow[]>('nifty-options');
      const existingRows = (cloudRows || rows).filter(row => row.source === 'CSV IMPORT' && isEligiblePositionalExpiry(row.expiry));
      const eligibleParsed = parsed.filter(row => isEligiblePositionalExpiry(row.expiry));
      // Preserve every eligible expiry from this upload and any other expiry already stored in D1.
      const retainedExpiryDates = new Set([...existingRows, ...eligibleParsed].map(row => row.expiry));
      const retainedExistingRows = existingRows.filter(row => retainedExpiryDates.has(row.expiry));
      const retainedParsedRows = eligibleParsed;
      const uploadedExpiries = new Set(retainedParsedRows.map(r => r.expiry));
      const mergedByContract = new Map<string, OptionRow>();
      for (const row of retainedExistingRows) {
        if (!uploadedExpiries.has(row.expiry)) mergedByContract.set(`${row.expiry}|${row.strike}|${row.type}`, row);
      }
      for (const row of retainedParsedRows) mergedByContract.set(`${row.expiry}|${row.strike}|${row.type}`, row);
      const mergedRows = Array.from(mergedByContract.values()).sort((a, b) =>
        a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.type.localeCompare(b.type)
      );
      setRows(mergedRows);
      const now = new Date();
      const snapshotDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
      const snapshot: DailySnapshot = { date: snapshotDate, spot: parsed[0]?.spot || 0, source: 'CSV IMPORT', rows: parsed.map(r => ({ expiry: r.expiry, strike: r.strike, type: r.type, ltp: r.ltp, oi: r.oi, changeOi: r.changeOi, volume: r.volume, iv: r.iv, bid: r.bid, ask: r.ask })) };
      // Worker stores each expiry independently under (upload date + expiry).
      await saveNiftyOptionsSnapshot(snapshot);
      window.dispatchEvent(new Event('moti-nifty-options-updated'));
      const cloudHistory = await loadNiftyOptionsHistory<DailySnapshot>();
      const nextHistory = [...cloudHistory].sort((a, b) => a.date.localeCompare(b.date) || String(a.expiry || '').localeCompare(String(b.expiry || '')));
      setHistory(nextHistory);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(nextHistory));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedRows));
      setExpiryChoice('');
      const successText = `${parsed.length} option rows (${new Set(parsed.map(r => r.expiry)).size} expiries) D1 मध्ये save केले; Main Scanner update झाला. ${suppliedSpot > 0 ? `तुम्ही दिलेला NIFTY Spot ₹${fmt(suppliedSpot)} वापरला.` : 'NIFTY Spot CE-PE premium parity वरून अंदाजे काढला आहे.'} Daily CSV snapshot save झाला.`;
      setMessage(successText); setUploadStatus(successText);
    } catch (e) { const reason = e instanceof Error ? e.message : 'CSV वाचता आला नाही.'; setError(reason); setUploadStatus(`Import अयशस्वी: ${reason}`); }
    finally { setLoading(false); }
  };
  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([csvTemplate], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'moti-nifty-option-chain-template.csv'; a.click(); URL.revokeObjectURL(url);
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
  const volatilityAnalytics = useMemo(() => {
    if (!chain.length || !(summary.spot > 0)) return null;
    const strikes = Array.from(new Set(chain.map(r => r.strike))).filter(x => x > 0);
    if (!strikes.length) return null;
    const atmStrike = strikes.sort((a, b) => Math.abs(a - summary.spot) - Math.abs(b - summary.spot))[0];
    const ce = chain.find(r => r.strike === atmStrike && r.type === 'CE');
    const pe = chain.find(r => r.strike === atmStrike && r.type === 'PE');
    const validIv = (r?: OptionRow) => r && Number.isFinite(Number(r.iv)) && Number(r.iv) > 0 ? (Number(r.iv) > 1 ? Number(r.iv) : Number(r.iv) * 100) : null;
    const ceIv = validIv(ce), peIv = validIv(pe);
    const straddle = ce && pe && ce.ltp > 0 && pe.ltp > 0 ? ce.ltp + pe.ltp : null;
    const impliedMovePct = straddle !== null ? straddle / summary.spot * 100 : null;
    const expiryDays = expiryDaysAway(selectedExpiry);
    return { atmStrike, ceLtp: ce?.ltp || null, peLtp: pe?.ltp || null, straddle, impliedMovePct, ceIv, peIv, skew: ceIv !== null && peIv !== null ? peIv - ceIv : null, expiryDays };
  }, [chain, summary.spot, selectedExpiry]);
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
  const vwapFresh = Boolean(futuresVwap && Date.now() - (futuresVwap.lastCandleAt + 60) * 1000 >= 0 && Date.now() - (futuresVwap.lastCandleAt + 60) * 1000 <= 180_000);
  const vwapSpotFresh = selectedExpirySource.spotSource === 'FYERS LIVE' && Boolean(selectedExpirySource.updatedAt) && Date.now() - new Date(selectedExpirySource.updatedAt).getTime() >= 0 && Date.now() - new Date(selectedExpirySource.updatedAt).getTime() <= LIVE_DATA_MAX_AGE_MS;
  const marketContext = useMemo(() => {
    const now = liveFreshnessNow;
    const chainTimes = chain.map(row => row.sourceUpdatedAt ? new Date(row.sourceUpdatedAt).getTime() : 0);
    const chainFresh = selectedExpirySource.source === 'FYERS LIVE' && chain.length > 0 && chainTimes.every(ts => ts > 0 && now - ts >= 0 && now - ts <= LIVE_DATA_MAX_AGE_MS);
    const spotFresh = chainFresh && selectedExpirySource.spotSource === 'FYERS LIVE' && summary.spot > 0;
    const vixAge = indiaVix ? now - new Date(indiaVix.updatedAt).getTime() : Number.POSITIVE_INFINITY;
    const vixFresh = vixAge >= 0 && vixAge <= LIVE_DATA_MAX_AGE_MS;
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
  }, [chain, selectedExpirySource, summary, maxPainAnalytics, indiaVix, futuresBuildup, vwapFresh, vwapSpotFresh, futuresVwap, liveFreshnessNow]);
  const clearData = () => {
    if (window.confirm('Saved NIFTY option-chain data delete करायचा?')) {
      void (async () => { try { await deleteNiftyOptionsHistory(); setRows([]); setHistory([]); localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(HISTORY_KEY); setMessage('Option-chain data clear केला.'); } catch (e) { setError(e instanceof Error ? e.message : 'Cloud delete failed.'); } })();
    }
  };

  return <div id="moti-nifty-options-scanner" className="space-y-5">
    <div className="rounded-2xl border border-cyan-300/20 bg-gradient-to-br from-[#10243b] via-[#0d1928] to-[#0d1527] p-5 sm:p-7">
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-cyan-300"><Activity className="h-4 w-4" /> MOTI · Separate Options Module</div>
      <h1 className="mt-3 text-2xl font-black text-white sm:text-3xl">NIFTY Options Positional Scanner</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-300">Positional Scanner · या आठवड्याची expiry वगळली आहे. पुढील 1, 2, 3 किंवा 4 आठवड्यांतील expiry स्वतंत्रपणे निवडा; त्यापुढील expiry 5+ Weeks मध्ये दिसेल. OI हे positioning data आहे; ते एकटे buy signal नाही.</p>
      <div className="mt-5 overflow-visible rounded-2xl border border-cyan-300/30 bg-gradient-to-br from-[#102c43] via-[#0c1b2e] to-[#10182b] p-4 shadow-[0_16px_50px_rgba(0,0,0,0.25)] sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.2em] text-cyan-300"><CalendarClock className="h-4 w-4" /> Expiry Control Center</div>
            <h2 className="mt-1 text-lg font-black text-white sm:text-xl">Expiry Selection</h2>
            <p className="mt-1 text-[11px] text-slate-300">या आठवड्याची expiry वगळली आहे · expiry बदलल्यावर सर्व analytics त्या expiry नुसार update होतील.</p>
          </div>
          <div className="rounded-xl border border-cyan-300/20 bg-cyan-300/10 px-3 py-2 text-right">
            <p className="text-[9px] font-bold uppercase tracking-wider text-cyan-200">Selected expiry</p>
            <p className="mt-0.5 text-base font-black text-white">{selectedExpiry || 'Not available'}</p>
            <p className="text-[10px] text-slate-400">{chain.length} contracts</p>
          </div>
        </div>
        <div className="relative z-30 mt-4 max-w-sm">
          <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-400">Expiry week</span>
          <button type="button" aria-label="Choose expiry week" aria-expanded={expiryMenuOpen} onClick={() => setExpiryMenuOpen(open => !open)} className="flex w-full items-center justify-between rounded-xl border border-cyan-300/50 bg-[#071321] px-3 py-3 text-left text-sm font-bold text-white shadow-lg outline-none hover:border-cyan-200 focus:border-cyan-200 focus:ring-2 focus:ring-cyan-300/30">
            <span>{([{ id: 'next', label: 'Next Week' }, { id: 'two-weeks', label: '2 Weeks Ahead' }, { id: 'three-weeks', label: '3 Weeks Ahead' }, { id: 'four-weeks', label: '4 Weeks Ahead' }, { id: 'five-plus', label: '5+ Weeks Ahead' }] as const).find(g => g.id === expiryGroup)?.label}</span>
            <span aria-hidden="true" className="ml-3 text-cyan-200">▾</span>
          </button>
          {expiryMenuOpen && <div role="listbox" aria-label="Expiry week options" className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-xl border border-cyan-300/40 bg-[#071321] shadow-2xl">
            {([{ id: 'next', label: 'Next Week' }, { id: 'two-weeks', label: '2 Weeks Ahead' }, { id: 'three-weeks', label: '3 Weeks Ahead' }, { id: 'four-weeks', label: '4 Weeks Ahead' }, { id: 'five-plus', label: '5+ Weeks Ahead' }] as const).map(g => { const count = selectorExpiries.filter(date => getExpiryBucket(date) === g.id).length; return <button type="button" role="option" aria-selected={expiryGroup === g.id} key={g.id} onClick={() => { const nextDates = selectorExpiries.filter(date => getExpiryBucket(date) === g.id); setExpiryGroup(g.id); setExpiryChoice(nextDates[0] || ''); setExpiryMenuOpen(false); }} className={'flex w-full items-center justify-between px-3 py-3 text-left text-sm font-semibold hover:bg-cyan-300/15 focus:bg-cyan-300/15 focus:outline-none ' + (expiryGroup === g.id ? 'bg-cyan-300/10 text-cyan-200' : 'text-white')}><span>{g.label}</span><span className="text-xs text-slate-400">{count} expiry{count === 1 ? '' : 'ies'}</span></button>; })}
          </div>}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(220px,0.8fr)_1.2fr]">
          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-400">Choose exact expiry</span>
            <select value={selectedExpiry} onChange={e => setExpiryChoice(e.target.value)} className="w-full rounded-xl border border-cyan-300/30 bg-[#071321] px-3 py-3 text-sm font-bold text-white outline-none focus:border-cyan-200 focus:ring-2 focus:ring-cyan-300/20">
              {groupExpiries.length ? groupExpiries.map(e => <option key={e} value={e}>{e}{expiries.includes(e) ? '' : ' · PROJECTED / CSV PENDING'}</option>) : <option value="">या गटात expiry उपलब्ध नाही</option>}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">CE OI Change</p><p className="mt-1 text-sm font-black text-emerald-300">{fmt(summary.ceChg)}</p></div>
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">PE OI Change</p><p className="mt-1 text-sm font-black text-rose-300">{fmt(summary.peChg)}</p></div>
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">All Expiries</p><p className="mt-1 text-sm font-black text-white">{expiries.length}</p></div>
            <div className="rounded-xl border border-white/5 bg-[#071321]/80 p-2.5"><p className="text-[9px] font-bold uppercase text-slate-500">Contracts</p><p className="mt-1 text-sm font-black text-white">{chain.length}</p></div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#071321]/70 px-3 py-2 text-[10px]">
          <span className="font-bold text-slate-300">DATA SOURCE</span>
          <span className={'rounded-md px-2 py-1 font-black ' + (selectedExpirySource.source === 'FYERS LIVE' ? 'bg-emerald-300/15 text-emerald-300' : selectedExpirySource.source === 'CSV IMPORT' || selectedExpirySource.source === 'HISTORICAL SNAPSHOT' ? 'bg-amber-300/15 text-amber-300' : 'bg-slate-500/20 text-slate-300')}>{selectedExpirySource.source}</span>
          <span className="text-slate-400">{selectedExpirySource.updatedAt ? 'Updated: ' + new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Update time unavailable'}</span>
          <span className="ml-auto text-cyan-200">Selected expiry only</span>
        </div>
        {!groupExpiries.length && <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">या expiry गटासाठी eligible expiry उपलब्ध नाही. त्या expiry ची CSV D1 मध्ये save झाल्यावर ती इथे दिसेल.</p>}
        {groupExpiries.length > 0 && !chain.length && <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">Expiry {selectedExpiry} निवडली आहे, पण तिचा CSV option-chain data उपलब्ध नाही. दुसऱ्या expiry चा data दाखवलेला नाही.</p>}
      </div>
      <div className="mt-3 rounded-xl border border-white/10 bg-[#080f1b] p-3">
        <p className="text-xs font-bold text-cyan-300">NIFTY 50 · LAST UPLOADED EOD SPOT</p>
        <p className="mt-1 text-xl font-black text-white">{summary.spot > 0 ? '₹' + fmt(summary.spot) : 'CSV / EOD DATA UNAVAILABLE'}</p>
        <p className="mt-1 text-[10px] text-slate-400">NSE Option Chain CSV मधील underlying value · EOD, LIVE नाही.</p>
      </div>
      <div className="mt-3 rounded-xl border border-cyan-300/20 bg-[#080f1b] px-3 py-2 text-[11px] text-cyan-100">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-bold">CSV ONLY MODE · NO LIVE REQUESTS</span><span className="text-[10px] text-slate-300">Scanner कोणतेही live quotes किंवा live option-chain refresh करत नाही.</span></div>
        <p className="mt-1 text-[10px] text-slate-500">खालील analytics फक्त uploaded NSE CSV / saved EOD data उपलब्ध असेल तेव्हाच चालतील. Data नसल्यास WAIT / UNAVAILABLE दाखवले जाईल; जुना data live म्हणून दाखवला जाणार नाही.</p>
        <p className={`mt-1 text-[10px] font-bold ${selectedLiveRows.length ? 'text-emerald-300' : selectedCsvRows.length ? 'text-cyan-200' : chain.length ? 'text-cyan-200' : 'text-amber-200'}`}>{selectedLiveRows.length ? `CSV ONLY` : selectedCsvRows.length ? `CSV ANALYSIS ACTIVE · ${selectedCsvRows.length} NSE CSV rows · uploaded EOD data, not live` : chain.length ? `LAST SAVED EOD DATA · ${chain.length} rows · ${selectedExpirySource.updatedAt ? new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'timestamp unavailable'} · historical context only` : 'NO CSV CHAIN · NSE Option Chain CSV upload करा.'}</p>
        <div className="mt-2 grid gap-1 border-t border-slate-700 pt-2 sm:grid-cols-2">
          <p className="text-[10px] leading-4 text-slate-300">Option Chain: manually uploaded NSE CSV</p>
          <p className="text-[10px] leading-4 text-slate-300">Spot: uploaded chain underlying value</p>
          <p className="text-[10px] leading-4 text-slate-300">Price + OI: previous available CSV trading day</p>
          <p className="text-[10px] leading-4 text-slate-300">Futures OI / VWAP: not part of this CSV workflow</p>
        </div>
      </div>
      <div className="nifty-csv-upload-panel mt-4 rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md bg-cyan-300/15 px-2 py-1 font-black text-cyan-200">PRIMARY · EOD / CSV DATA</span>
          <span className="text-slate-300">Live market data वापरले जात नाही. Scanner manually uploaded NSE Option Chain CSV वर चालतो.</span>
        </div>
        <div className="mt-3 rounded-lg border border-slate-700/80 p-3">
          <p className="text-xs font-bold text-slate-300">Manual NSE Option Chain CSV Import</p>
          <p className="mt-2 text-[10px] leading-5 text-slate-400">Live refresh उपलब्ध नाही. Market close नंतरचा पूर्ण NSE Option Chain CSV upload करा. निवडलेल्या expiry चे आधीचे CSV rows नवीन upload मधील समान contracts ने update होतील; इतर expiry rows जतन राहतील.</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">NIFTY Spot (optional)
              <input type="number" min="1" step="0.05" value={manualSpot} onChange={e => setManualSpot(e.target.value)} placeholder="उदा. 25144.30" className="w-44 rounded-xl border border-slate-600 bg-[#080f1b] px-3 py-3 text-sm text-white placeholder:text-slate-500" />
            </label>
            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Import NSE Option Chain CSV"
              disabled={loading}
              onChange={e => {
                const input = e.currentTarget;
                const file = input.files?.item(0) || null;
                if (!file) return;
                setError('');
                setMessage('');
                void handleUpload(file);
                // Allow selecting the same CSV again after a failed import.
                input.value = '';
              }}
              className="block max-w-full cursor-pointer rounded-xl border border-cyan-300/40 bg-[#080f1b] text-xs text-slate-200 file:mr-3 file:cursor-pointer file:border-0 file:bg-cyan-300 file:px-4 file:py-3 file:text-xs file:font-black file:text-slate-950 hover:file:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <button
              type="button"
              disabled={!selectedCsvFile || loading}
              onClick={() => { if (selectedCsvFile) void handleUpload(selectedCsvFile); }}
              className="rounded-xl bg-cyan-300 px-4 py-3 text-xs font-black text-slate-950 disabled:cursor-not-allowed disabled:opacity-40"
            >{loading ? 'Import सुरू आहे...' : 'Import CSV'}</button>
            <button onClick={downloadTemplate} className="inline-flex items-center gap-2 rounded-xl border border-slate-600 px-4 py-3 text-xs font-bold text-slate-200 hover:bg-white/5"><Download className="h-4 w-4" /> CSV Template</button>
          </div>
          {uploadStatus && <p role="status" aria-live="polite" className="mt-3 break-words rounded-lg border border-cyan-300/20 bg-cyan-300/5 p-3 text-xs text-cyan-100">{uploadStatus}</p>}
          {error && <p role="alert" className="mt-2 break-words rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-xs text-rose-200">{error}</p>}
          <p className="mt-2 text-[10px] text-slate-500">NSE Option Chain CSV मधून NIFTY 50 Underlying Value मिळेल. हा EOD data आहे, LIVE नाही.</p>
        </div>
      </div>
    </div>


    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-bold text-white">Max Pain · ATM PCR · Selected Expiry</h2><p className="mt-1 text-[11px] text-slate-400">संपूर्ण उपलब्ध chain मधील CE/PE OI वापरून expiry payoff estimate. ATM PCR = Spot जवळच्या 5 उपलब्ध strikes मधील PE OI ÷ CE OI.</p></div>
        <span className={"rounded-md px-2 py-1 text-[10px] font-black " + (maxPainAnalytics.fresh ? "bg-emerald-300/15 text-emerald-200" : "bg-amber-300/15 text-amber-200")}>{maxPainAnalytics.fresh ? "CSV EOD · TODAY" : maxPainAnalytics.historical ? "CSV EOD · HISTORICAL" : "CSV DATA INCOMPLETE"}</span>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Estimated Max Pain</p><p className="mt-1 text-xl font-black text-white">{maxPainAnalytics.ready ? "₹" + fmt(maxPainAnalytics.maxPain) : "—"}</p><p className="text-[10px] text-slate-500">{maxPainAnalytics.ready ? (maxPainAnalytics.gap > 0 ? "+" : "") + fmt(maxPainAnalytics.gap) + " points vs Spot" : "Valid CSV + किमान 5 paired strikes आवश्यक"}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">ATM PCR · 5 nearest strikes</p><p className="mt-1 text-xl font-black text-white">{maxPainAnalytics.ready && maxPainAnalytics.atmCeOi > 0 ? maxPainAnalytics.atmPcr.toFixed(2) : "—"}</p><p className="text-[10px] text-slate-500">PE OI {fmt(maxPainAnalytics.atmPeOi)} ÷ CE OI {fmt(maxPainAnalytics.atmCeOi)}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Paired strikes · CE + PE OI</p><p className="mt-1 text-xl font-black text-white">{maxPainAnalytics.pairedStrikes}</p><p className="text-[10px] text-slate-500">{maxPainAnalytics.nearestStrikes.length ? "ATM range: " + maxPainAnalytics.nearestStrikes.map(fmt).join(", ") : "Strike data unavailable"}</p></div>
      </div>
      {!maxPainAnalytics.ready && <p className="mt-3 rounded-lg border border-amber-300/20 bg-amber-300/5 p-3 text-[11px] leading-5 text-amber-100">{!summary.spot ? "CSV मध्ये वैध NIFTY Spot उपलब्ध नाही. पूर्ण Option Chain CSV upload करा." : "Max Pain साठी किमान 5 strikes वर CE आणि PE दोन्ही बाजूंचे positive OI आवश्यक आहे."} हे positioning estimates आहेत; expiry settlement किंवा price direction ची हमी नाही.</p>}
      {maxPainAnalytics.ready && <p className="mt-3 text-[10px] leading-5 text-slate-500">Max Pain हा उपलब्ध OI वर आधारित गणिती अंदाज आहे; OI मध्ये बदल आणि missing strikes मुळे तो बदलू शकतो. ATM PCR स्वतंत्र confirmation नाही आणि कोणताही BUY आदेश देत नाही.</p>}
    </section>


    {message && <div className="rounded-xl border border-emerald-300/20 bg-emerald-300/5 p-3 text-xs text-emerald-200">{message}</div>}
    {error && <div className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-3 text-xs text-rose-200">{error}</div>}

    <section className="rounded-2xl border border-violet-300/20 bg-gradient-to-br from-[#21183b] via-[#101a2d] to-[#0d1527] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-violet-300">MOTI PRO · Options Radar</p><h2 className="mt-1 text-xl font-black text-white">CE / PE Opportunity Radar · Selected Expiry</h2></div><span className="rounded-full border border-violet-300/30 px-3 py-1 text-[10px] font-bold text-violet-200">CSV EOD DATA</span></div>
      <p className="mt-2 text-xs text-slate-400">PCR, OI change, volume, ATM जवळीक, मागील उपलब्ध trading-day CSV Price + OI, IV आणि उपलब्ध bid-ask spread यांवर आधारित heuristic score.</p>
      {proRadar.some(option => option.bias === 'WAIT') && <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-3 text-xs text-amber-100">WAIT असलेल्या expiry मधील CE/PE contracts फक्त Watchlist आहेत — BUY signals नाहीत.</div>}
      <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs"><div className="rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-2"><b className="block text-emerald-300">{proRadar.filter(x => x.strength === 'STRONG').length}</b><span className="text-slate-300">STRONG</span></div><div className="rounded-lg border border-sky-300/20 bg-sky-300/5 p-2"><b className="block text-sky-300">{proRadar.filter(x => x.strength === 'MEDIUM').length}</b><span className="text-slate-300">MEDIUM</span></div><div className="rounded-lg border border-amber-300/20 bg-amber-300/5 p-2"><b className="block text-amber-200">{proRadar.filter(x => x.strength === 'WEAK' || x.strength === 'UNCONFIRMED' || x.strength === 'NO CLEAR CHANGE').length}</b><span className="text-slate-300">WEAK / OTHER</span></div></div>
      {!proRadar.length ? <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4 text-sm text-amber-100">निवडलेल्या {selectedExpiry || "expiry"} मध्ये उपलब्ध CSV मधून valid LTP असलेले contracts सापडले नाहीत. दुसरी expiry किंवा नवीन EOD CSV निवडा.</div> : <div className="mt-4 grid gap-3 md:grid-cols-3">
        {proRadar.slice().sort((a, b) => ({ STRONG: 0, MEDIUM: 1, WEAK: 2, UNCONFIRMED: 3, 'NO CLEAR CHANGE': 4 }[a.strength] ?? 5) - ({ STRONG: 0, MEDIUM: 1, WEAK: 2, UNCONFIRMED: 3, 'NO CLEAR CHANGE': 4 }[b.strength] ?? 5) || b.score - a.score).map((option, index) => { const stage = option.bias === 'WAIT' ? 'WATCHLIST · NOT A BUY SIGNAL' : !option.hasPriorSnapshot ? 'DATA INCOMPLETE · WATCH' : option.score >= 80 ? 'STRONG SETUP' : option.score >= 65 ? 'GOOD SETUP' : option.score >= 50 ? 'WATCH' : 'LOW CONFIDENCE'; return <div key={option.expiry + option.strike + option.type} className="rounded-xl border border-slate-600/60 bg-[#0b1424] p-4">
          <div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-violet-200">#{index + 1} · {option.type}</span><span className={'text-[10px] font-black ' + (option.strength === 'STRONG' ? 'text-emerald-300' : option.strength === 'MEDIUM' ? 'text-sky-300' : 'text-amber-200')}>{option.strength} · {option.strengthScore}/100</span><span className="text-[10px] font-bold text-slate-300">{stage}</span></div>
          <p className="mt-2 text-[11px] font-bold text-cyan-200">Expiry {option.expiry} · {option.bias}</p><p className="mt-1 text-xl font-black text-white">{fmt(option.strike)} {option.type}</p><p className="mt-1 text-xs text-slate-400">Radar Score <b className="text-violet-200">{option.score}/100</b> · LTP ₹{fmt(option.ltp)}</p><p className="mt-1 text-[11px] font-bold">Decision: <span className={option.decision === 'BUY' ? 'text-emerald-300' : option.decision === 'AVOID' ? 'text-rose-300' : 'text-amber-200'}>{option.decision}</span> · {option.intradayCompared ? 'Intraday comparison' : 'No intraday baseline'}</p><p className="mt-1 text-[10px] text-slate-400">Spread: {option.spreadPct === null ? 'Unavailable' : option.spreadPct.toFixed(2) + '%'} · IV: {option.iv ? option.iv.toFixed(1) + '%' : 'Unavailable'}</p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div><span className="text-slate-500">Entry reference</span><p className="font-bold text-white">₹{fmt(option.ltp)}</p></div><div><span className="text-slate-500">ATM पासून अंतर</span><p className="font-bold text-white">{fmt(option.distance)}%</p></div></div>
          <p className="mt-3 border-t border-slate-700 pt-2 text-[10px] text-slate-400">Price + OI: {option.signal} · Volume {option.volumeConfirmed ? 'CONFIRMED' : 'NOT CONFIRMED'} · Spread {option.spreadValid ? 'PASS' : 'CHECK'} · IV {option.ivValid ? 'PASS' : 'CHECK'}</p></div>; })}
      </div>}
      <p className="mt-3 text-[10px] text-amber-200/80">हे heuristic decision-support आहे; BUY label म्हणजे खात्रीशीर signal नाही. Market price, spread, IV आणि spot confirmation तपासा. Paper trading शिवाय live order place होत नाही.</p>
    </section>

    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-400">NIFTY Spot</p><span className={'rounded-md px-2 py-1 text-[9px] font-black ' + (selectedExpirySource.spotSource === 'FYERS LIVE' ? 'bg-emerald-300/15 text-emerald-300' : selectedExpirySource.spotSource === 'CSV IMPORT' ? 'bg-amber-300/15 text-amber-300' : 'bg-slate-500/20 text-slate-300')}>{selectedExpirySource.spotSource}</span></div><p className="mt-1 text-xl font-black text-white">{summary.spot ? fmt(summary.spot) : '—'}</p><p className="mt-1 text-[10px] text-slate-500">{selectedExpirySource.updatedAt && selectedExpirySource.spotSource !== 'OLD DATA' ? 'Last updated: ' + new Date(selectedExpirySource.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'जुना data · Live quote उपलब्ध नाही'}</p></div>
      <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] p-4"><p className="text-xs text-slate-400">Put / Call OI Ratio</p><p className="mt-1 text-xl font-black text-white">{summary.pcr ? summary.pcr.toFixed(2) : '—'}</p></div>
      <div className="rounded-xl border border-[#1e2e4f] bg-[#0d1527] p-4"><p className="text-xs text-slate-400">Directional read (OI only)</p><p className={'mt-1 text-xl font-black ' + (summary.bias === 'BULLISH' ? 'text-emerald-300' : summary.bias === 'BEARISH' ? 'text-rose-300' : 'text-amber-300')}>{summary.bias}</p></div>
    </div>

    <section className="rounded-2xl border border-sky-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-wider text-sky-300">Positional history · Selected expiry</p><h2 className="mt-1 text-base font-black text-white">Multi-day PCR & OI Trend</h2></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-[10px] font-bold text-sky-200">{pcrTrendSummary ? pcrTrendSummary.direction : 'WAITING FOR HISTORY'}</span></div>
      <p className="mt-1 text-[10px] text-slate-400">Cloud मध्ये save झालेल्या daily snapshots मधील selected expiry चा PCR आणि CE/PE OI. Intraday refresh यात मिसळले जात नाहीत.</p>
      {!pcrTrendSummary ? <p className="mt-3 text-xs text-amber-200">या expiry साठी historical snapshots उपलब्ध नाहीत. वेगवेगळ्या trading days चे snapshots save झाल्यावर trend दिसेल.</p> : <>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Latest PCR</p><p className="mt-1 text-lg font-black text-white">{pcrTrendSummary.last.pcr.toFixed(2)}</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">PCR change · range</p><p className={'mt-1 text-lg font-black '+(pcrTrendSummary.delta>0?'text-emerald-200':pcrTrendSummary.delta<0?'text-rose-200':'text-white')}>{pcrTrendSummary.delta>0?'+':''}{pcrTrendSummary.delta.toFixed(2)}</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Latest CE OI</p><p className="mt-1 text-sm font-bold text-rose-200">{fmt(pcrTrendSummary.last.ceOi)}</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Latest PE OI</p><p className="mt-1 text-sm font-bold text-emerald-200">{fmt(pcrTrendSummary.last.peOi)}</p></div>
        </div>
        <div className="mt-3 space-y-2">{pcrHistory.map((item,index)=>{const previous=pcrHistory[index-1];const change=previous?item.pcr-previous.pcr:0;return <div key={item.date} className="grid grid-cols-[82px_1fr_1fr_1fr] items-center gap-2 rounded-lg bg-[#080f1b] px-3 py-2"><span className="text-[10px] font-semibold text-slate-400">{item.date}</span><span className="text-xs font-bold text-white">PCR {item.pcr.toFixed(2)}</span><span className="text-[10px] text-rose-200">CE {fmt(item.ceOi)}</span><span className={'text-[10px] text-right '+(change>0?'text-emerald-200':change<0?'text-rose-200':'text-slate-400')}>{previous?(change>0?'+':'')+change.toFixed(2):'Baseline'}</span></div>})}</div>
      </>}
      <p className="mt-2 text-[10px] text-slate-500">PCR वाढणे म्हणजे PE OI तुलनेने वाढले; ते स्वतःहून bullish confirmation नाही. Spot trend आणि price action सोबतच अर्थ लावा.</p>
    </section>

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

    <section className="rounded-2xl border border-emerald-300/20 bg-[#0d1820] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Open Interest Increase · कुठे OI वाढत आहे?</h2><p className="mt-1 text-[11px] text-slate-400">Selected expiry: {selectedExpiry || 'Not selected'} · uploaded NSE CSV मधील positive daily Change in OI. CE आणि PE वेगळे; contracts मध्ये.</p></div><span className="rounded-lg bg-amber-300/10 px-3 py-2 text-[10px] font-bold text-amber-200">CSV DATA ONLY</span></div>
      {!oiIncreaseLeaders.length ? <p className="mt-3 text-xs text-amber-200">Positive OI Change उपलब्ध नाही. Latest NSE Option Chain CSV upload करा.</p> : <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr><th className="px-3 py-2">Expiry</th><th className="px-3 py-2">Strike</th><th className="px-3 py-2">Option</th><th className="px-3 py-2">OI Increase</th><th className="px-3 py-2">Current OI</th><th className="px-3 py-2">Lots (OI Δ)</th><th className="px-3 py-2">Volume</th></tr></thead><tbody className="divide-y divide-[#1e2e3f]">{oiIncreaseLeaders.map(r => <tr key={r.expiry + r.strike + r.type}><td className="px-3 py-2">{r.expiry}</td><td className="px-3 py-2 font-bold text-white">{fmt(r.strike)}</td><td className={'px-3 py-2 font-bold ' + (r.type === 'CE' ? 'text-rose-300' : 'text-emerald-300')}>{r.type}</td><td className="px-3 py-2 font-bold text-emerald-300">+{fmt(r.changeOi)}</td><td className="px-3 py-2">{fmt(r.oi)}</td><td className="px-3 py-2">{fmt(r.changeOi / lotSize)}</td><td className="px-3 py-2">{fmt(r.volume)}</td></tr>)}</tbody></table></div>}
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
      <div className="mt-5 border-t border-slate-700 pt-4"><h3 className="text-xs font-bold text-white">Change in OI Heatmap · Positional Build-up</h3><p className="mt-1 text-[10px] text-slate-400">आजच्या उपलब्ध Change in OI वर आधारित; positive म्हणजे OI वाढ, negative म्हणजे unwinding. सर्वाधिक बदल असलेले 12 strikes.</p>
        {!allExpiryAnalytics.some(item=>item.changeHeatmap.length)?<p className="mt-3 text-xs text-amber-200">Change in OI उपलब्ध नाही.</p>:<div className="mt-3 grid gap-3 xl:grid-cols-2">{allExpiryAnalytics.filter(item=>item.changeHeatmap.length).map(item=>{const maxChange=Math.max(1,...item.changeHeatmap.flatMap(x=>[Math.abs(x.ceChange),Math.abs(x.peChange)]));return <div key={'change-'+item.expiry} className="rounded-xl border border-slate-700 bg-[#080f1b] p-3"><div className="mb-2 flex items-center justify-between"><h4 className="text-xs font-black text-white">{item.expiry}</h4><span className="text-[10px] text-slate-500">CE ΔOI / PE ΔOI</span></div><div className="space-y-1">{item.changeHeatmap.map(level=><div key={level.strike} className="grid grid-cols-[1fr_58px_1fr] items-center gap-2"><div className="text-right"><span className={'text-[10px] font-semibold '+(level.ceChange>0?'text-rose-200':level.ceChange<0?'text-emerald-200':'text-slate-400')}>{level.ceChange>0?'+':''}{fmt(level.ceChange)}</span><div className="mt-1 ml-auto h-1.5 rounded bg-slate-800" style={{width:'100%'}}><div className={'ml-auto h-1.5 rounded '+(level.ceChange>=0?'bg-rose-400/70':'bg-emerald-400/70')} style={{width:(Math.abs(level.ceChange)/maxChange*100)+'%'}}/></div></div><div className="rounded bg-slate-800 px-1 py-1 text-center text-[10px] font-black text-slate-200">{fmt(level.strike)}</div><div><span className={'text-[10px] font-semibold '+(level.peChange>0?'text-emerald-200':level.peChange<0?'text-rose-200':'text-slate-400')}>{level.peChange>0?'+':''}{fmt(level.peChange)}</span><div className="mt-1 h-1.5 rounded bg-slate-800"><div className={'h-1.5 rounded '+(level.peChange>=0?'bg-emerald-400/70':'bg-rose-400/70')} style={{width:(Math.abs(level.peChange)/maxChange*100)+'%'}}/></div></div></div>)}</div></div>})}</div>}
      </div>
      <p className="mt-3 text-[10px] text-amber-200/80">हे OI concentration view आहे; जास्त CE/PE OI म्हणजे guaranteed resistance/support नाही. Heatmap फक्त spot ±600 मधील उपलब्ध strikes वापरतो.</p>
    </section>


    <section className="rounded-2xl border border-amber-300/20 bg-[#111827] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">ATM Straddle · IV Skew Dashboard</h2><p className="mt-1 text-[11px] text-slate-400">निवडलेल्या expiry मधील Spot जवळच्या strike चे CE + PE premium आणि उपलब्ध IV तुलना.</p></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-[10px] text-amber-200">{volatilityAnalytics?.expiryDays !== undefined && Number.isFinite(volatilityAnalytics.expiryDays) ? volatilityAnalytics.expiryDays + ' days to expiry' : 'Expiry unavailable'}</span></div>
      {volatilityAnalytics ? <><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">ATM Strike</p><p className="mt-1 text-lg font-black text-white">{fmt(volatilityAnalytics.atmStrike)}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">ATM Straddle</p><p className="mt-1 text-lg font-black text-white">{volatilityAnalytics.straddle !== null ? '₹'+fmt(volatilityAnalytics.straddle) : '—'}</p><p className="text-[10px] text-slate-500">CE {volatilityAnalytics.ceLtp !== null ? fmt(volatilityAnalytics.ceLtp) : '—'} + PE {volatilityAnalytics.peLtp !== null ? fmt(volatilityAnalytics.peLtp) : '—'}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Implied Move · Approx.</p><p className="mt-1 text-lg font-black text-cyan-200">{volatilityAnalytics.impliedMovePct !== null ? '±'+volatilityAnalytics.impliedMovePct.toFixed(2)+'%' : '—'}</p><p className="text-[10px] text-slate-500">{volatilityAnalytics.straddle !== null ? '±₹'+fmt(volatilityAnalytics.straddle)+' to expiry' : 'Both ATM premiums required'}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">PE IV − CE IV</p><p className={'mt-1 text-lg font-black '+(volatilityAnalytics.skew === null ? 'text-slate-400' : volatilityAnalytics.skew > 0 ? 'text-rose-200' : volatilityAnalytics.skew < 0 ? 'text-emerald-200' : 'text-white')}>{volatilityAnalytics.skew !== null ? (volatilityAnalytics.skew > 0 ? '+' : '')+volatilityAnalytics.skew.toFixed(2)+' pts' : '—'}</p><p className="text-[10px] text-slate-500">CE IV {volatilityAnalytics.ceIv !== null ? volatilityAnalytics.ceIv.toFixed(2)+'%' : '—'} · PE IV {volatilityAnalytics.peIv !== null ? volatilityAnalytics.peIv.toFixed(2)+'%' : '—'}</p></div>
      </div><p className="mt-3 text-[10px] text-amber-100/80">Straddle premium हा expiry पर्यंतचा साधारण breakeven move proxy आहे; हमखास forecast नाही. IV skew = PE IV − CE IV; positive skew मध्ये downside puts तुलनेने महाग असू शकतात. योग्य IV नसल्यास skew दाखवला जाणार नाही.</p></> : <p className="mt-3 text-xs text-amber-200">ATM volatility data उपलब्ध नाही. FYERS live chain किंवा IV असलेला full-chain CSV आवश्यक आहे.</p>}
    </section>

    <div className="rounded-2xl border border-violet-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Options Strategy Builder · Expiry Payoff</h2><p className="mt-1 text-[11px] text-slate-400">Premiums निवडलेल्या chain data मधून; expiry payoff मध्ये charges, slippage आणि early exercise समाविष्ट नाहीत.</p></div><select value={strategyType} onChange={e=>setStrategyType(e.target.value as typeof strategyType)} className="rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-xs text-white"><option value="BULL_CALL_SPREAD">Bull Call Spread</option><option value="BEAR_PUT_SPREAD">Bear Put Spread</option><option value="IRON_CONDOR">Iron Condor</option></select></div>
      <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-300">Wing width <input type="number" min="50" step="50" value={strategyWidth} onChange={e=>setStrategyWidth(Math.max(50,Number(e.target.value)||50))} className="w-24 rounded border border-slate-600 bg-[#080f1b] px-2 py-1.5 text-white"/> points</label>
      {strategyMetrics ? <><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">{[['Net debit / credit',`₹${fmt(strategyMetrics.netDebit*lotSize)}`],['Max profit in shown range',`₹${fmt(strategyMetrics.maxProfit)}`],['Max loss in shown range',`₹${fmt(strategyMetrics.maxLoss)}`],['Lot size',String(lotSize)]].map(([k,v])=><div key={k} className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">{k}</p><p className="mt-1 text-sm font-bold text-white">{v}</p></div>)}</div><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[500px] text-left text-xs"><thead className="text-slate-400"><tr><th className="p-2">Leg</th><th className="p-2">Strike</th><th className="p-2">Side</th><th className="p-2">Market premium</th></tr></thead><tbody>{strategyLegs.map((x,i)=><tr key={i} className="border-t border-slate-700"><td className="p-2">{x.type}</td><td className="p-2">{fmt(x.strike)}</td><td className="p-2">{x.side>0?'BUY':'SELL'}</td><td className="p-2">₹{fmt(x.premium)}</td></tr>)}</tbody></table></div><p className="mt-2 text-[10px] text-slate-500">Payoff range: NIFTY Spot ±10% (21 scenarios). Max profit/loss हे फक्त या displayed range मधील आहेत; बाहेरील theoretical payoff वेगळा असू शकतो.</p></> : <p className="mt-3 text-xs text-amber-200">Strategy payoff साठी निवडलेल्या expiry मध्ये सर्व आवश्यक CE/PE strikes चे LTP उपलब्ध असणे आवश्यक आहे. FYERS live chain किंवा optional full-chain CSV वापरा.</p>}
    </div>

    <div className="rounded-2xl border border-sky-300/20 bg-[#0d1527] p-4 sm:p-5">
      <h2 className="text-sm font-bold text-white">Greeks Dashboard · Delta / Gamma / Vega</h2><p className="mt-1 text-[11px] text-slate-400">Black–Scholes estimates using available IV, Spot, Strike, expiry and assumed 6.5% rate. IV नसल्यास Greeks दाखवले जात नाहीत.</p>
      {greeksRows.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[700px] text-left text-xs"><thead className="text-slate-400"><tr>{['Strike','Type','IV','Delta','Gamma','Vega / 1 IV pt','Volume'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{greeksRows.map(r=><tr key={r.strike+'-'+r.type} className="border-t border-slate-700"><td className="p-2 font-bold text-white">{fmt(r.strike)}</td><td className="p-2">{r.type}</td><td className="p-2">{fmt(r.iv||0)}%</td><td className="p-2">{r.delta!.toFixed(3)}</td><td className="p-2">{r.gamma!.toFixed(5)}</td><td className="p-2">{r.vega!.toFixed(3)}</td><td className="p-2">{fmt(r.volume)}</td></tr>)}</tbody></table></div> : <p className="mt-3 text-xs text-amber-200">वैध IV असलेले contracts उपलब्ध नाहीत.</p>}
    </div>

    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">All Expiry Market Analysis</h2><p className="mt-1 text-[11px] text-slate-400">प्रत्येक eligible expiry चे Support / Resistance, Price + OI buildup आणि PCR trend. OI Contracts आणि Lots दोन्हीमध्ये.</p></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-[10px] text-cyan-200">Lot size: {lotSize}</span></div>
      {!allExpiryAnalytics.length?<p className="mt-3 text-xs text-amber-200">Eligible expiry data उपलब्ध नाही.</p>:<div className="mt-4 grid gap-3 xl:grid-cols-2">{allExpiryAnalytics.map(item=><div key={item.expiry} className="rounded-xl border border-slate-700 bg-[#080f1b] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-black text-white">Expiry {item.expiry}</h3><span className="text-[10px] text-slate-400">Spot ₹{fmt(item.spot)}</span></div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg bg-rose-300/5 p-2"><p className="text-[10px] text-rose-200">Resistance · Highest CE OI</p><p className="mt-1 font-bold text-white">{item.resistance?fmt(item.resistance.strike):'—'}</p><p className="text-[10px] text-slate-400">{item.resistance?`${fmt(item.resistance.ceOi)} contracts · ${fmt(item.resistance.ceOi/lotSize)} lots · ΔOI ${item.resistance.ceChange>0?' +':''}${fmt(item.resistance.ceChange)}`:'No data'}</p></div>
          <div className="rounded-lg bg-emerald-300/5 p-2"><p className="text-[10px] text-emerald-200">Support · Highest PE OI</p><p className="mt-1 font-bold text-white">{item.support?fmt(item.support.strike):'—'}</p><p className="text-[10px] text-slate-400">{item.support?`${fmt(item.support.peOi)} contracts · ${fmt(item.support.peOi/lotSize)} lots · ΔOI ${item.support.peChange>0?' +':''}${fmt(item.support.peChange)}`:'No data'}</p></div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><div className="rounded-lg bg-slate-800/70 p-2"><p className="text-[10px] text-slate-400">PCR Current / Previous CSV Day</p><p className="font-bold text-white">{item.pcr.toFixed(2)} / {item.previousPcr?item.previousPcr.toFixed(2):'—'}</p><p className="text-[10px] text-slate-400">Trend: {item.pcrTrend}</p></div><div className="rounded-lg bg-slate-800/70 p-2"><p className="text-[10px] text-slate-400">OI Change CE / PE</p><p className="font-bold text-white">{fmt(item.ceChange)} / {fmt(item.peChange)}</p><p className="text-[10px] text-slate-400">{fmt(item.ceChange/lotSize)} / {fmt(item.peChange/lotSize)} lots</p></div></div>
        <p className="mt-3 text-[10px] font-bold uppercase tracking-wide text-slate-400">Price + OI Buildup {item.hasPrevious?'vs previous CSV trading day':'· prior CSV day आवश्यक'}</p>
        <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4"><div className="rounded bg-emerald-300/10 p-2"><span className="text-emerald-200">Long</span><p className="font-bold text-white">{item.buildup.long} rows</p></div><div className="rounded bg-rose-300/10 p-2"><span className="text-rose-200">Short</span><p className="font-bold text-white">{item.buildup.short} rows</p></div><div className="rounded bg-cyan-300/10 p-2"><span className="text-cyan-200">Covering</span><p className="font-bold text-white">{item.buildup.covering} rows</p></div><div className="rounded bg-amber-300/10 p-2"><span className="text-amber-200">Unwinding</span><p className="font-bold text-white">{item.buildup.unwinding} rows</p></div></div>
        {!item.hasPrevious&&<p className="mt-2 text-[10px] text-amber-200">मागील trading-day CSV उपलब्ध नसल्यामुळे buildup उपलब्ध नाही. पुढील दिवसाचा CSV upload केल्यानंतर तुलना होईल.</p>}
      </div>)}</div>}
      <p className="mt-3 text-[10px] text-slate-500">Support/Resistance = Spot ±600 मधील highest OI strikes; हमखास पातळी नाहीत. Buildup हा मागील snapshot विरुद्ध LTP आणि OI तुलना आहे. PCR एकट्याने ट्रेड सिग्नल नाही.</p>
    </section>

    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <div className="mb-4 rounded-xl border border-[#263958] bg-[#080f1b] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-bold text-white">OI Positioning Signal</span><span className={'rounded-md px-2 py-1 text-[10px] font-black ' + (summary.bias === 'BULLISH' ? 'bg-emerald-300/15 text-emerald-200' : summary.bias === 'BEARISH' ? 'bg-rose-300/15 text-rose-200' : 'bg-amber-300/15 text-amber-200')}>{summary.bias}</span></div><p className="mt-2 text-[11px] leading-5 text-slate-300">{summary.bias === 'BULLISH' ? 'PCR 1.10 किंवा अधिक आणि PE OI Change हा CE पेक्षा जास्त: bullish positioning चा संकेत. CE खरेदीचा आदेश नाही.' : summary.bias === 'BEARISH' ? 'PCR 0.90 किंवा कमी आणि CE OI Change हा PE पेक्षा जास्त: bearish positioning चा संकेत. PE खरेदीचा आदेश नाही.' : 'PCR आणि OI Change मध्ये स्पष्ट एकतर्फी संकेत नाही. WAIT; चार्ट आणि किंमतीची पुष्टी पाहा.'}</p><p className="mt-1 text-[10px] text-slate-500">CE OI वाढ = संभाव्य resistance pressure · PE OI वाढ = संभाव्य support positioning. OI कमी होणे म्हणजे positions unwind होत असू शकतात.</p></div>
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Strike OI Scanner · Spot ± ₹600</h2><p className="mt-1 text-[11px] text-slate-400">Spot च्या 600 points वर/खाली CE-PE premium, OI, Change OI आणि volume signals दाखवले आहेत. Premium आणि OI ची तुलना मागील उपलब्ध CSV trading-day snapshot शी होते. Volume हा uploaded दिवसाचा total volume आहे; intraday incremental volume नाही. Signal strength हा heuristic आहे, live refresh नाही.</p></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-xs text-slate-300">{summary.spot ? `₹${fmt(summary.spot - 600)} – ₹${fmt(summary.spot + 600)}` : 'Spot unavailable'}</span></div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-rose-300/20 bg-rose-300/5 p-3"><p className="text-[10px] text-rose-200">Highest CE OI · potential resistance</p><p className="mt-1 text-lg font-black text-white">{maxCe ? fmt(maxCe.strike) : '—'}</p><p className="text-[11px] text-slate-400">{maxCe ? `OI ${fmt(maxCe.ceOi)} · Change ${fmt(maxCe.ceChange)}` : 'Range मध्ये data नाही'}</p></div>
        <div className="rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-3"><p className="text-[10px] text-emerald-200">Highest PE OI · potential support</p><p className="mt-1 text-lg font-black text-white">{maxPe ? fmt(maxPe.strike) : '—'}</p><p className="text-[11px] text-slate-400">{maxPe ? `OI ${fmt(maxPe.peOi)} · Change ${fmt(maxPe.peChange)}` : 'Range मध्ये data नाही'}</p></div>
      </div>
      {strikeStats.length ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[1180px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Strike','CE Premium','CE OI','CE Chg OI','CE Volume','CE Signal / Strength','PE Premium','PE OI','PE Chg OI','PE Volume','PE Signal / Strength'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{classifiedStrikes.map(s => { const ce = priceOiSignals.find(r => r.strike === s.strike && r.type === 'CE'); const pe = priceOiSignals.find(r => r.strike === s.strike && r.type === 'PE'); const signalClass = (v?: string) => v === 'bullish' ? 'text-emerald-300' : v === 'bearish' ? 'text-rose-300' : 'text-amber-200'; return <tr key={s.strike}><td className="px-3 py-2 font-bold text-white">{fmt(s.strike)}</td><td className="px-3 py-2">₹{ce ? fmt(ce.ltp) : '—'}</td><td className="px-3 py-2">{fmt(s.ceOi)}</td><td className={'px-3 py-2 ' + (s.ceChange > 0 ? 'text-rose-300' : s.ceChange < 0 ? 'text-emerald-300' : 'text-slate-400')}>{fmt(s.ceChange)}</td><td className="px-3 py-2">{fmt(s.ceVol)}</td><td className={'px-3 py-2 text-[10px] font-bold ' + signalClass(ce?.signalType)}>{ce ? ce.signal : '—'}{ce?.priceChangePct !== undefined ? <span className="block font-normal text-slate-400">Premium {ce.priceChangePct >= 0 ? '+' : ''}{ce.priceChangePct.toFixed(2)}% · OI Δ {fmt(ce.oiDeltaSinceSnapshot || 0)} ({(ce.oiChangePct || 0).toFixed(2)}%)</span> : null}<span className={'block mt-1 text-[10px] ' + (ce?.strength === 'STRONG' ? 'text-emerald-300' : ce?.strength === 'MEDIUM' ? 'text-sky-300' : 'text-amber-200')}>{ce ? ce.strength + ' · ' + ce.strengthScore + '/100' : '—'}</span><span className="block font-normal text-slate-500">{ce ? ce.confidence + ' · ΔVol ' + fmt(ce.volumeDelta || 0) + ' / Median ' + fmt(ce.medianVolume) : ''}</span></td><td className="px-3 py-2">₹{pe ? fmt(pe.ltp) : '—'}</td><td className="px-3 py-2">{fmt(s.peOi)}</td><td className={'px-3 py-2 ' + (s.peChange > 0 ? 'text-emerald-300' : s.peChange < 0 ? 'text-rose-300' : 'text-slate-400')}>{fmt(s.peChange)}</td><td className="px-3 py-2">{fmt(s.peVol)}</td><td className={'px-3 py-2 text-[10px] font-bold ' + signalClass(pe?.signalType)}>{pe ? pe.signal : '—'}{pe?.priceChangePct !== undefined ? <span className="block font-normal text-slate-400">Premium {pe.priceChangePct >= 0 ? '+' : ''}{pe.priceChangePct.toFixed(2)}% · OI Δ {fmt(pe.oiDeltaSinceSnapshot || 0)} ({(pe.oiChangePct || 0).toFixed(2)}%)</span> : null}<span className={'block mt-1 text-[10px] ' + (pe?.strength === 'STRONG' ? 'text-emerald-300' : pe?.strength === 'MEDIUM' ? 'text-sky-300' : 'text-amber-200')}>{pe ? pe.strength + ' · ' + pe.strengthScore + '/100' : '—'}</span><span className="block font-normal text-slate-500">{pe ? pe.confidence + ' · ΔVol ' + fmt(pe.volumeDelta || 0) + ' / Median ' + fmt(pe.medianVolume) : ''}</span></td></tr>; })}</tbody></table></div> : <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4 text-xs text-amber-100">या expiry साठी Spot ±600 range मधील पुरेसे strike rows नाहीत. Full Option Chain CSV upload करा; single-strike CSV ने इतर strikes शोधता येत नाहीत.</div>}
    </div>


    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">EOD Analysis · Tomorrow Trade Planner</h2><p className="mt-1 text-[11px] text-slate-400">निवडलेल्या expiry च्या manually uploaded NSE Option Chain EOD CSV वर आधारित.</p></div><span className="rounded-lg bg-cyan-300/10 px-3 py-2 text-[10px] font-bold text-cyan-200">EOD · 1-day Theta estimate</span></div>
      <p className="mt-2 text-[10px] leading-5 text-slate-500">Theta हा Black-Scholes estimate आहे: उपलब्ध IV, Spot, Strike, Expiry आणि 6.5% गृहीत interest rate वापरून पुढील 1 calendar day साठी. IV नसल्यास estimate दाखवला जाणार नाही. प्रत्यक्ष premium बदल market move, IV आणि weekend/holiday मुळे वेगळा असू शकतो.</p>
      {(() => {
        const ranked = rangeRows.map(r => ({ ...r, theta: estimateDailyTheta(r) })).filter(r => r.theta && r.ltp > 0).sort((a, b) => (a.theta!.pct - b.theta!.pct) || (b.volume - a.volume)).slice(0, 12);
        return ranked.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Strike','Type','EOD LTP','IV','Est. Theta / day','Est. Decay %','Decay Risk','OI / Volume'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{ranked.map(r => { const risk = r.theta!.pct >= 3 ? 'HIGH' : r.theta!.pct >= 1.5 ? 'MEDIUM' : 'LOW'; return <tr key={r.expiry + r.strike + r.type}><td className="px-3 py-2 font-bold text-white">{fmt(r.strike)}</td><td className="px-3 py-2">{r.type}</td><td className="px-3 py-2">₹{fmt(r.ltp)}</td><td className="px-3 py-2">{r.theta!.iv.toFixed(2)}%</td><td className="px-3 py-2 text-amber-200">₹{fmt(r.theta!.daily)}</td><td className="px-3 py-2">{r.theta!.pct.toFixed(2)}%</td><td className={'px-3 py-2 font-bold ' + (risk === 'HIGH' ? 'text-rose-300' : risk === 'MEDIUM' ? 'text-amber-200' : 'text-emerald-300')}>{risk}</td><td className="px-3 py-2">{fmt(r.oi)} / {fmt(r.volume)}</td></tr>; })}</tbody></table></div> : <p className="mt-3 rounded-lg bg-[#080f1b] p-3 text-xs text-amber-200">या expiry च्या उपलब्ध data मध्ये वैध IV नाही किंवा expiry data अपुरा आहे. IV असलेला NSE EOD CSV upload करा.</p>;
      })()}
    </section>

    <div className="flex items-center justify-between text-[10px] text-slate-500"><span><CalendarClock className="mr-1 inline h-3 w-3" /> CSV EOD chain · Daily snapshots archived in D1 for NIFTY SNAPSHOT</span><button onClick={clearData} className="underline hover:text-white">Clear option data</button></div>
  </div>;
};