import React, { useEffect, useMemo, useState } from 'react';
import { loadNiftyOptionsHistory, saveNiftyOptionsSnapshot } from '../services/cloudScannerStorage';
import { CalendarClock, RefreshCw, Download, Upload } from 'lucide-react';

type SnapshotRow = { expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number; oi: number; changeOi?: number; volume?: number; iv?: number };
type DailySnapshot = { date: string; expiry?: string; spot: number; updatedAt?: string | null; source?: string; rows: SnapshotRow[] };
const fmt = (v: number) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const indiaTodayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const pcrOf = (rows: SnapshotRow[]) => {
  const ce = rows.filter(r => r.type === 'CE').reduce((s, r) => s + r.oi, 0);
  const pe = rows.filter(r => r.type === 'PE').reduce((s, r) => s + r.oi, 0);
  return ce > 0 ? pe / ce : 0;
};

export const NiftyOptionsSnapshotView: React.FC = () => {
  const [history, setHistory] = useState<DailySnapshot[]>([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedExpiry, setSelectedExpiry] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastLoaded, setLastLoaded] = useState<string | null>(null);
  const [uploadDate, setUploadDate] = useState(indiaTodayKey());
  const [uploadExpiry, setUploadExpiry] = useState('');
  const [uploadSpot, setUploadSpot] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState('');
  const refresh = async () => {
    setLoading(true); setError('');
    try {
      const data = await loadNiftyOptionsHistory<DailySnapshot>();
      const sorted = data.filter(s => s && s.source === 'CSV IMPORT' && /^\d{4}-\d{2}-\d{2}$/.test(s.date) && Array.isArray(s.rows))
        .sort((a, b) => a.date.localeCompare(b.date)).slice(-30);
      setHistory(sorted);
      setSelectedDate(current => sorted.some(s => s.date === current) ? current : (sorted[sorted.length - 1]?.date || ''));
      const expiries = Array.from(new Set(sorted.flatMap(s => s.rows.map(r => r.expiry)))).sort();
      setSelectedExpiry(current => expiries.includes(current) ? current : (expiries[0] || ''));
      setLastLoaded(new Date().toISOString());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Snapshot history load failed.');
    } finally { setLoading(false); }
  };


  const handleSnapshotUpload = async (file?: File) => {
    if (!file) return;
    setUploading(true); setUploadMessage(''); setError('');
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(uploadDate)) throw new Error('योग्य snapshot date निवडा.');
      const csvText = (await file.text()).replace(/^\uFEFF/, '');
      const lines = csvText.split(/\r?\n/).filter(line => line.trim());
      if (lines.length < 3) throw new Error('CSV मध्ये option rows नाहीत.');
      const splitCsv = (line: string) => {
        const cells: string[] = [];
        let value = '', quoted = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"' && line[i + 1] === '"' && quoted) { value += '"'; i++; }
          else if (ch === '"') quoted = !quoted;
          else if (ch === ',' && !quoted) { cells.push(value.trim()); value = ''; }
          else value += ch;
        }
        cells.push(value.trim());
        return cells;
      };
      const clean = (v: string) => String(v || '').replace(/,/g, '').replace(/^"|"$/g, '').trim();
      const number = (v: string) => {
        const raw = clean(v);
        if (!raw || raw === '-' || raw === '—') return 0;
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : 0;
      };
      const normalize = (v: string) => v.toLowerCase().replace(/[ _-]/g, '');
      const firstHeaders = splitCsv(lines[0]).map(normalize);
      const secondHeaders = splitCsv(lines[1]).map(normalize);
      const isNseOptionChain = secondHeaders.includes('strike') && secondHeaders.length >= 22
        && secondHeaders[1] === 'oi' && secondHeaders[5] === 'ltp'
        && secondHeaders[17] === 'ltp' && secondHeaders[21] === 'oi';
      const parsed: SnapshotRow[] = [];
      let spot = 0;
      if (isNseOptionChain) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(uploadExpiry)) throw new Error('NSE CSV साठी Expiry Date निवडा.');
        spot = Number(uploadSpot);
        if (!Number.isFinite(spot) || spot <= 0) throw new Error('NIFTY Spot योग्य भरा.');
        for (const line of lines.slice(2)) {
          const cells = splitCsv(line);
          const strike = number(cells[11] || '');
          if (strike <= 0) continue;
          const ceLtp = number(cells[5] || '');
          const ceOi = number(cells[1] || '');
          const peLtp = number(cells[17] || '');
          const peOi = number(cells[21] || '');
          if (ceLtp > 0) parsed.push({ expiry: uploadExpiry, strike, type: 'CE', ltp: ceLtp, oi: ceOi, changeOi: number(cells[2] || ''), volume: number(cells[3] || ''), iv: number(cells[4] || '') });
          if (peLtp > 0) parsed.push({ expiry: uploadExpiry, strike, type: 'PE', ltp: peLtp, oi: peOi, changeOi: number(cells[20] || ''), volume: number(cells[19] || ''), iv: number(cells[18] || '') });
        }
      } else {
        const headers = firstHeaders;
        const index = (...names: string[]) => headers.findIndex(h => names.includes(h));
        const ix = { expiry: index('expiry', 'expirydate'), strike: index('strike', 'strikeprice'), type: index('optiontype', 'type', 'cepe'), ltp: index('ltp', 'lastprice'), oi: index('oi', 'openinterest'), changeOi: index('changeoi', 'changeinopeninterest'), volume: index('volume', 'totaltradedvolume'), iv: index('iv', 'impliedvolatility'), spot: index('underlyingvalue', 'underlying', 'spot', 'indexvalue') };
        if ([ix.expiry, ix.strike, ix.type, ix.ltp, ix.oi, ix.spot].some(i => i < 0)) throw new Error('हा CSV format ओळखता आला नाही. MOTI Template किंवा NSE Option Chain CSV वापरा.');
        for (const line of lines.slice(1)) {
          const cells = splitCsv(line);
          const rawType = String(cells[ix.type] || '').toUpperCase();
          const type = rawType.includes('CE') || rawType === 'CALL' ? 'CE' : rawType.includes('PE') || rawType === 'PUT' ? 'PE' : null;
          const expiryRaw = String(cells[ix.expiry] || '');
          const expiry = /^\d{4}-\d{2}-\d{2}$/.test(expiryRaw) ? expiryRaw : '';
          const rowSpot = number(cells[ix.spot] || '');
          if (!expiry || !type || number(cells[ix.strike] || '') <= 0 || number(cells[ix.ltp] || '') <= 0 || rowSpot <= 0) continue;
          spot = spot || rowSpot;
          parsed.push({ expiry, strike: number(cells[ix.strike] || ''), type, ltp: number(cells[ix.ltp] || ''), oi: number(cells[ix.oi] || ''), changeOi: number(cells[ix.changeOi] || ''), volume: number(cells[ix.volume] || ''), ...(ix.iv >= 0 ? { iv: number(cells[ix.iv] || '') } : {}) });
        }
      }
      if (!parsed.length) throw new Error('CSV मधून वैध CE/PE rows मिळाले नाहीत. CSV मधील LTP आणि Strike तपासा.');
      const existing = await loadNiftyOptionsHistory<DailySnapshot>();
      // The API returns one snapshot record per date AND expiry. Merge every expiry
      // already saved for this date; selecting only the first date match could silently
      // drop contracts when a partial CSV is uploaded for another expiry.
      const sameDateRows = existing.filter(s => s.date === uploadDate).flatMap(s => s.rows || []);
      const replaceKeys = new Set(parsed.map(r => r.expiry + '|' + r.strike + '|' + r.type));
      const mergedRows = [...sameDateRows.filter(r => !replaceKeys.has(r.expiry + '|' + r.strike + '|' + r.type)), ...parsed];
      // Manual uploads are explicitly tagged as CSV IMPORT; this view evaluates only CSV history.
      await saveNiftyOptionsSnapshot({ date: uploadDate, spot, source: 'CSV IMPORT', updatedAt: new Date().toISOString(), rows: mergedRows } satisfies DailySnapshot);
      setUploadMessage(uploadDate + ' साठी ' + parsed.length + ' contracts upload झाले.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'CSV upload करता आला नाही.');
    } finally { setUploading(false); }
  };

  const downloadBackup = () => {
    if (!history.length) { setBackupMessage('Backup साठी saved CSV snapshots उपलब्ध नाहीत.'); return; }
    const backup = {
      app: 'MOTI NIFTY Snapshot Scanner',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      snapshotCount: history.length,
      snapshots: history
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'moti-nifty-snapshot-backup-' + indiaTodayKey() + '.json';
    anchor.click();
    URL.revokeObjectURL(url);
    setBackupMessage(history.length + ' saved expiry snapshots चा backup तयार झाला.');
  };

  const restoreBackup = async (file?: File) => {
    if (!file) return;
    setBackupBusy(true); setBackupMessage(''); setError('');
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('Backup फाइल 25 MB पेक्षा मोठी आहे.');
      const parsed = JSON.parse(await file.text()) as { schemaVersion?: number; snapshots?: DailySnapshot[] };
      if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.snapshots) || !parsed.snapshots.length || parsed.snapshots.length > 2000) {
        throw new Error('ही MOTI Snapshot Backup JSON फाइल नाही किंवा तिचा format समर्थित नाही.');
      }
      const incoming = parsed.snapshots;
      let incomingRows = 0;
      for (const snap of incoming) {
        if (!snap || !/^\\d{4}-\\d{2}-\\d{2}$/.test(String(snap.date || '')) ||
            !Array.isArray(snap.rows) || snap.rows.length > 200000 ||
            !snap.rows.every(row => row && /^\\d{4}-\\d{2}-\\d{2}$/.test(String(row.expiry || '')) &&
              Number.isFinite(Number(row.strike)) && Number(row.strike) > 0 &&
              (row.type === 'CE' || row.type === 'PE') &&
              Number.isFinite(Number(row.ltp)) && Number(row.ltp) >= 0 &&
              Number.isFinite(Number(row.oi)) && Number(row.oi) >= 0)) {
          throw new Error('Backup मध्ये invalid date, expiry किंवा option row आहे. Cloud data बदललेला नाही.');
        }
        incomingRows += snap.rows.length;
      }
      if (!incomingRows) throw new Error('Backup मध्ये restore करण्यासाठी option rows नाहीत.');
      const existing = await loadNiftyOptionsHistory<DailySnapshot>();
      const byDate = new Map<string, DailySnapshot[]>();
      for (const snap of [...existing, ...incoming]) {
        const list = byDate.get(snap.date) || [];
        list.push(snap);
        byDate.set(snap.date, list);
      }
      let restoredDates = 0;
      for (const [date, snapshots] of byDate) {
        const rowMap = new Map<string, SnapshotRow>();
        let spot = 0;
        let updatedAt: string | null = null;
        for (const snap of snapshots) {
          if (snap.source === 'CSV IMPORT' && Number(snap.spot) > 0) spot = Number(snap.spot);
          if (snap.updatedAt && (!updatedAt || snap.updatedAt > updatedAt)) updatedAt = snap.updatedAt;
          for (const row of snap.rows || []) {
            const key = row.expiry + '|' + row.strike + '|' + row.type;
            rowMap.set(key, row);
          }
        }
        const mergedRows = Array.from(rowMap.values());
        if (!mergedRows.length) continue;
        await saveNiftyOptionsSnapshot({
          date, spot, source: 'CSV IMPORT', updatedAt: updatedAt || new Date().toISOString(), rows: mergedRows
        } satisfies DailySnapshot);
        restoredDates++;
      }
      setBackupMessage('Restore merge पूर्ण: ' + incomingRows.toLocaleString('en-IN') + ' backup rows तपासले; ' + restoredDates + ' dates cloud मध्ये merge केल्या. आधीचे वेगळे contracts जतन केले.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Backup restore करता आला नाही.');
    } finally {
      setBackupBusy(false);
    }
  };

  const downloadTemplate = () => {
    const csv = 'Expiry,Strike,OptionType,LTP,OI,ChangeOI,Volume,IV,UnderlyingValue\n2026-12-03,26000,CE,150,120000,15000,45000,14.2,25950\n2026-12-03,26000,PE,175,145000,22000,51000,14.8,25950';
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'moti-nifty-snapshot-template.csv'; a.click(); URL.revokeObjectURL(url);
  };

  useEffect(() => { void refresh(); }, []);

  const dates = useMemo(() => Array.from(new Set(history.map(s => s.date))).sort(), [history]);
  const expiries = useMemo(() => Array.from(new Set(history.flatMap(s => s.rows.map(r => r.expiry)))).sort(), [history]);
  const latestSavedDate = dates[dates.length - 1] || '';
  const latestSavedExpiryCount = latestSavedDate
    ? new Set(history.filter(s => s.date === latestSavedDate).flatMap(s => s.rows.map(r => r.expiry))).size
    : 0;
  const selectedSnapshot = useMemo(() => history.filter(s => s.date === selectedDate && s.rows.some(r => r.expiry === selectedExpiry))
    .map(s => ({ ...s, rows: s.rows.filter(r => r.expiry === selectedExpiry) }))[0], [history, selectedDate, selectedExpiry]);
  const previousSnapshot = useMemo(() => {
    const prior = history.filter(s => s.date < selectedDate && s.rows.some(r => r.expiry === selectedExpiry)).sort((a, b) => b.date.localeCompare(a.date))[0];
    return prior ? { ...prior, rows: prior.rows.filter(r => r.expiry === selectedExpiry) } : undefined;
  }, [history, selectedDate, selectedExpiry]);
  const rows = selectedSnapshot?.rows || [];
  const currentSpot = Number(selectedSnapshot?.spot || 0);
  const comparisonRows = useMemo(() => currentSpot > 0 ? rows.filter(row => row.strike >= currentSpot - 1500 && row.strike <= currentSpot + 1500) : rows, [rows, currentSpot]);
  const previousByKey = useMemo(() => new Map((previousSnapshot?.rows || []).map(r => [r.strike + '|' + r.type, r])), [previousSnapshot]);
  const metrics = useMemo(() => dates.map(date => {
    const snap = history.find(s => s.date === date && s.rows.some(r => r.expiry === selectedExpiry));
    const filtered = snap?.rows.filter(r => r.expiry === selectedExpiry) || [];
    return { date, spot: snap?.spot || 0, pcr: pcrOf(filtered), contracts: filtered.length, source: snap?.source || 'Legacy / Unknown' };
  }).filter(x => x.contracts > 0), [dates, history, selectedExpiry]);
  // Positional OI wall migration across saved daily snapshots for the selected expiry.
  const oiWallMigration = useMemo(() => {
    const byDate = new Map<string, SnapshotRow[]>();
    for (const snapshot of history) {
      const matching = snapshot.rows.filter(row => row.expiry === selectedExpiry && row.oi > 0);
      if (!matching.length) continue;
      byDate.set(snapshot.date, [...(byDate.get(snapshot.date) || []), ...matching]);
    }
    const daily = Array.from(byDate.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([date, dailyRows]) => {
      const ce = dailyRows.filter(row => row.type === 'CE').sort((a, b) => b.oi - a.oi)[0];
      const pe = dailyRows.filter(row => row.type === 'PE').sort((a, b) => b.oi - a.oi)[0];
      return { date, ceStrike: ce?.strike ?? null, ceOi: ce?.oi ?? 0, peStrike: pe?.strike ?? null, peOi: pe?.oi ?? 0 };
    }).filter(day => day.ceStrike !== null || day.peStrike !== null).slice(-7);
    const first = daily[0], latest = daily[daily.length - 1];
    return { daily, first, latest,
      ceShift: first && latest && first.ceStrike !== null && latest.ceStrike !== null ? latest.ceStrike - first.ceStrike : null,
      peShift: first && latest && first.peStrike !== null && latest.peStrike !== null ? latest.peStrike - first.peStrike : null };
  }, [history, selectedExpiry]);
  const spotPcrContext = useMemo(() => {
    const window = metrics.filter(item => item.spot > 0 && item.pcr > 0).slice(-7);
    const first = window[0], latest = window[window.length - 1];
    if (!first || !latest) return { window, first, latest, spotChange: null as number | null, pcrChange: null as number | null, context: 'INSUFFICIENT DATA' };
    const spotChange = first.spot > 0 ? (latest.spot - first.spot) / first.spot * 100 : null;
    const pcrChange = latest.pcr - first.pcr;
    const context = spotChange === null || window.length < 2 ? 'INSUFFICIENT DATA'
      : spotChange >= 0.15 && pcrChange > 0.03 ? 'SPOT UP · PCR UP'
      : spotChange <= -0.15 && pcrChange < -0.03 ? 'SPOT DOWN · PCR DOWN'
      : (spotChange >= 0.15 && pcrChange < -0.03) || (spotChange <= -0.15 && pcrChange > 0.03) ? 'DIVERGENCE'
      : 'MIXED / FLAT';
    return { window, first, latest, spotChange, pcrChange, context };
  }, [metrics]);
  // Data-quality view: measure CE/PE strike pairing per saved day before trusting positional comparisons.
  const snapshotCoverage = useMemo(() => {
    const byDate = new Map<string, SnapshotRow[]>();
    for (const snapshot of history) {
      const matching = snapshot.rows.filter(row => row.expiry === selectedExpiry);
      if (matching.length) byDate.set(snapshot.date, [...(byDate.get(snapshot.date) || []), ...matching]);
    }
    return Array.from(byDate.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(-7).map(([date, dayRows]) => {
      const ce = new Set(dayRows.filter(row => row.type === 'CE' && row.ltp > 0).map(row => row.strike));
      const pe = new Set(dayRows.filter(row => row.type === 'PE' && row.ltp > 0).map(row => row.strike));
      const paired = Array.from(ce).filter(strike => pe.has(strike)).length;
      const total = new Set([...ce, ...pe]).size;
      return { date, ce: ce.size, pe: pe.size, paired, total, coverage: total ? paired / total * 100 : 0 };
    });
  }, [history, selectedExpiry]);
  const latestCoverage = snapshotCoverage[snapshotCoverage.length - 1];
  const activeExpirySet = useMemo(() => new Set(expiries), [expiries]);
  // Daily-only historical signal evaluation using consecutive manually uploaded CSV snapshot dates.
  const dailyAccuracy = useMemo(() => {
    const byExpiry = new Map<string, DailySnapshot[]>();
    for (const snapshot of history) {
      // Unknown legacy provenance must not be included in measured signal accuracy.
      if (snapshot.source !== 'CSV IMPORT') continue;
      for (const expiry of new Set(snapshot.rows.map(r => r.expiry).filter(expiry => activeExpirySet.has(expiry)))) {
      const list = byExpiry.get(expiry) || [];
      list.push({ ...snapshot, rows: snapshot.rows.filter(r => r.expiry === expiry) });
      byExpiry.set(expiry, list);
      }
    }
    const stats: Record<string, { total: number; correct: number; moveSum: number }> = {
      'LONG BUILDUP': { total: 0, correct: 0, moveSum: 0 }, 'SHORT BUILDUP': { total: 0, correct: 0, moveSum: 0 },
      'SHORT COVERING': { total: 0, correct: 0, moveSum: 0 }, 'LONG UNWINDING': { total: 0, correct: 0, moveSum: 0 },
    };
    let skippedDateGaps = 0;
    const calendarDaysBetween = (a: string, b: string) => {
      const start = new Date(a + 'T00:00:00Z').getTime();
      const end = new Date(b + 'T00:00:00Z').getTime();
      return Math.round((end - start) / 86_400_000);
    };
    for (const snapshots of byExpiry.values()) {
      const ordered = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
      for (let i = 1; i < ordered.length - 1; i++) {
        // Allow normal weekends/short market holidays, but do not treat long data gaps as the next trading day.
        if (calendarDaysBetween(ordered[i - 1].date, ordered[i].date) > 4 ||
            calendarDaysBetween(ordered[i].date, ordered[i + 1].date) > 4) {
          skippedDateGaps++;
          continue;
        }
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
    return { signals, total, correct, skippedDateGaps, accuracy: total ? correct / total * 100 : 0 };
  }, [history, activeExpirySet]);

  return <div className="space-y-5">
    <div className="rounded-2xl border border-amber-300/20 bg-gradient-to-br from-[#302516] via-[#171b2b] to-[#0d1527] p-5 sm:p-7">
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-200"><CalendarClock className="h-4 w-4" /> MOTI · Historical Data Module</div>
      <h1 className="mt-3 text-2xl font-black text-white sm:text-3xl">NIFTY Snapshot Scanner</h1>
      <p className="mt-2 max-w-3xl text-sm text-slate-300">इथे फक्त Cloud D1 मध्ये जतन केलेले manually uploaded CSV daily snapshots दिसतात. Live quotes किंवा trading signals या module मध्ये नाहीत.</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">Snapshot date
          <select value={selectedDate} onChange={e => setSelectedDate(e.target.value)} className="min-w-40 rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white">
            {dates.slice().reverse().map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">Expiry
          <select value={selectedExpiry} onChange={e => setSelectedExpiry(e.target.value)} className="min-w-40 rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white">
            {expiries.map(e => <option key={e} value={e}>{e}</option>)}
          </select>
        </label>
        <button onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-amber-300/30 px-3 py-2 text-xs font-bold text-amber-100 disabled:opacity-50"><RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')} /> Refresh history</button>
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">Snapshot date
          <input type="date" value={uploadDate} onChange={e => setUploadDate(e.target.value)} className="rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white" />
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">NSE CSV Expiry
          <input type="date" value={uploadExpiry} onChange={e => setUploadExpiry(e.target.value)} className="rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white" />
        </label>
        <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">NIFTY Spot
          <input type="number" min="0" step="0.05" value={uploadSpot} onChange={e => setUploadSpot(e.target.value)} placeholder="उदा. 26150" className="w-32 rounded-lg border border-slate-600 bg-[#080f1b] px-3 py-2 text-sm text-white" />
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-emerald-300/30 px-3 py-2 text-xs font-bold text-emerald-100 hover:bg-emerald-300/10">
          {uploading ? 'Uploading…' : 'UPLOAD NSE / MOTI CSV'}
          <input type="file" accept=".csv,text/csv" disabled={uploading} className="hidden" onChange={e => { void handleSnapshotUpload(e.target.files?.[0]); e.currentTarget.value = ''; }} />
        </label>
        <button onClick={downloadTemplate} className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-bold text-slate-200">CSV Template</button>
        <button onClick={downloadBackup} disabled={backupBusy || !history.length} className="inline-flex items-center gap-2 rounded-lg border border-sky-300/30 px-3 py-2 text-xs font-bold text-sky-100 disabled:opacity-50"><Download className="h-4 w-4" /> JSON Backup</button>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-violet-300/30 px-3 py-2 text-xs font-bold text-violet-100 hover:bg-violet-300/10">
          <Upload className="h-4 w-4" /> {backupBusy ? 'Restoring…' : 'Restore Backup'}
          <input type="file" accept=".json,application/json" disabled={backupBusy} className="hidden" onChange={e => { void restoreBackup(e.target.files?.[0]); e.currentTarget.value = ''; }} />
        </label>
      </div>
      {uploadMessage && <p className="mt-2 text-xs text-emerald-300">{uploadMessage}</p>}
      {backupMessage && <p className="mt-2 text-xs text-sky-200">{backupMessage}</p>}
      <p className="mt-2 text-[10px] text-slate-500">Backup = JSON export of currently loaded saved snapshots. Restore validates file and merges contracts; it does not clear existing cloud history.</p>
      <p className="mt-3 text-[10px] text-slate-400">{history.length} saved expiry snapshots · {dates.length} dates · last loaded {lastLoaded ? new Date(lastLoaded).toLocaleTimeString('en-IN') : '—'}</p>
    </div>
    {error && <div className="rounded-xl border border-rose-400/20 bg-rose-400/5 p-3 text-xs text-rose-200">{error}</div>}
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white">Manual NIFTY EOD Snapshot · CSV Upload</h2>
          <p className="mt-1 text-[11px] text-slate-400">Automatic EOD capture आणि live quote polling बंद आहेत. Market close नंतरचा NSE Option Chain CSV इथे upload करा; Futures Close साठी NSE F&O Bhavcopy ZIP/CSV upload करा.</p>
        </div>
        
      </div>
      <div className="mt-3 rounded-lg bg-[#080f1b] p-3">
        <p className="text-[10px] text-slate-400">Latest saved D1 archive</p>
        <p className="mt-1 text-sm font-bold text-white">{latestSavedDate || 'No CSV archive yet'}</p>
        <p className="mt-1 text-[10px] text-slate-500">{latestSavedExpiryCount ? latestSavedExpiryCount + ' expiry snapshots · CSV IMPORT · D1 history' : 'CSV upload केल्यानंतर archive इथे दिसेल.'}</p>
      </div>
    </section>

    <section className="rounded-2xl border border-sky-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-sm font-bold text-white">Snapshot Data Quality · CE / PE Coverage</h2><p className="mt-1 text-[11px] text-slate-400">निवडलेल्या expiry साठी प्रत्येक saved दिवसात किती CE/PE strikes आणि समान paired strikes आहेत ते तपासा.</p></div>
        <span className="rounded-lg bg-[#080f1b] px-3 py-2 text-[10px] text-sky-200">{latestCoverage ? latestCoverage.coverage.toFixed(0) + '% paired' : 'No data'}</span>
      </div>
      {snapshotCoverage.length ? <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr><th className="p-2">Date</th><th className="p-2">CE strikes</th><th className="p-2">PE strikes</th><th className="p-2">Paired</th><th className="p-2">Coverage</th></tr></thead><tbody>{snapshotCoverage.slice().reverse().map(day => <tr key={day.date} className="border-t border-slate-700"><td className="p-2 font-bold text-white">{day.date}</td><td className="p-2">{day.ce}</td><td className="p-2">{day.pe}</td><td className="p-2">{day.paired} / {day.total}</td><td className={'p-2 font-bold ' + (day.coverage >= 90 ? 'text-emerald-300' : day.coverage >= 70 ? 'text-amber-200' : 'text-rose-300')}>{day.coverage.toFixed(0)}%</td></tr>)}</tbody></table></div> : <p className="mt-3 text-xs text-amber-200">निवडलेल्या expiry साठी saved daily rows उपलब्ध नाहीत.</p>}
      <p className="mt-2 text-[10px] text-slate-500">Coverage = दोन्ही CE आणि PE LTP उपलब्ध असलेले समान strikes ÷ सर्व उपलब्ध unique strikes. कमी coverage असल्यास PCR, OI wall आणि historical comparisons अपूर्ण chain मुळे दिशाभूल करू शकतात; हा quality check आहे, trading signal नाही.</p>
    </section>
    {loading && !history.length && <div className="rounded-xl border border-slate-700 bg-[#0d1527] p-5 text-sm text-slate-300">Saved snapshots load होत आहेत…</div>}
    {!loading && !history.length && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-5 text-sm text-amber-100">अजून cloud मध्ये daily snapshots नाहीत. तुमचा manual CSV upload झाल्यावर इथे history दिसेल.</div>}
    {history.length > 0 && <>
      <div className="grid gap-3 sm:grid-cols-4">
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">Selected date</p><p className="mt-1 text-lg font-black text-white">{selectedDate || '—'}</p></div>
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">NIFTY Spot</p><p className="mt-1 text-lg font-black text-white">{selectedSnapshot ? fmt(selectedSnapshot.spot) : '—'}</p></div>
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">PCR · selected expiry</p><p className="mt-1 text-lg font-black text-white">{selectedSnapshot ? pcrOf(rows).toFixed(2) : '—'}</p></div>
        <div className="rounded-xl bg-[#0d1527] p-4"><p className="text-[10px] text-slate-400">Contracts saved</p><p className="mt-1 text-lg font-black text-white">{rows.length}</p></div>
      </div>
    <section className="rounded-2xl border border-cyan-300/20 bg-[#0d1527] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-white">Multi-day OI Wall Migration · Positional</h2><p className="mt-1 text-[11px] text-slate-400">Selected expiry मधील प्रत्येक saved day चा सर्वाधिक CE OI आणि PE OI strike. Intraday refresh यात वापरले जात नाहीत.</p></div><span className="rounded-lg bg-[#080f1b] px-3 py-2 text-[10px] text-cyan-200">{oiWallMigration.daily.length} daily snapshots</span></div>
      {!oiWallMigration.first || !oiWallMigration.latest || oiWallMigration.daily.length < 2 ? <p className="mt-3 text-xs text-amber-200">OI wall migration पाहण्यासाठी या expiry चे किमान दोन वेगवेगळ्या trading days चे snapshots आवश्यक आहेत.</p> : <>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-rose-200">Highest CE OI · Resistance candidate</p><p className="mt-1 text-lg font-black text-white">{fmt(oiWallMigration.latest.ceStrike || 0)}</p><p className="text-[10px] text-slate-400">Change from {oiWallMigration.first.date}: {oiWallMigration.ceShift === null ? '—' : (oiWallMigration.ceShift > 0 ? '+' : '') + fmt(oiWallMigration.ceShift) + ' points'}</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-emerald-200">Highest PE OI · Support candidate</p><p className="mt-1 text-lg font-black text-white">{fmt(oiWallMigration.latest.peStrike || 0)}</p><p className="text-[10px] text-slate-400">Change from {oiWallMigration.first.date}: {oiWallMigration.peShift === null ? '—' : (oiWallMigration.peShift > 0 ? '+' : '') + fmt(oiWallMigration.peShift) + ' points'}</p></div>
        </div>
        <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[540px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Date','Highest CE OI strike','CE OI','Highest PE OI strike','PE OI'].map(x=><th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{oiWallMigration.daily.map(day=><tr key={day.date}><td className="px-3 py-2 font-bold text-white">{day.date}</td><td className="px-3 py-2 text-rose-200">{day.ceStrike === null ? '—' : fmt(day.ceStrike)}</td><td className="px-3 py-2">{fmt(day.ceOi)}</td><td className="px-3 py-2 text-emerald-200">{day.peStrike === null ? '—' : fmt(day.peStrike)}</td><td className="px-3 py-2">{fmt(day.peOi)}</td></tr>)}</tbody></table></div>
      </>}
      <p className="mt-2 text-[10px] text-slate-500">OI wall strike shift हा positioning मधील बदल दाखवतो; तो guaranteed support/resistance किंवा price direction नाही. वेगवेगळ्या दिवसांचे snapshots आणि समान expiry असणे आवश्यक आहे.</p>
    </section>

    <div className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
      <h2 className="text-sm font-bold text-white">Daily Signal Accuracy · Saved Snapshot History</h2>
      <p className="mt-1 text-[11px] text-slate-400">मागील daily snapshot मधील OI + Premium signal नंतर पुढील जवळच्या trading-day snapshot मध्ये त्याच contract चा premium कोणत्या दिशेने बदलला ते मोजले आहे. 4 calendar days पेक्षा मोठा gap असलेले comparisons वगळले जातात. फक्त manually uploaded CSV snapshots वापरले जातात; हा intraday backtest नाही.</p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Historical Accuracy</p><p className="mt-1 text-xl font-black text-white">{dailyAccuracy.total ? dailyAccuracy.accuracy.toFixed(1) + '%' : '—'}</p></div>
        <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Correct Outcomes</p><p className="mt-1 text-xl font-black text-emerald-300">{dailyAccuracy.correct} / {dailyAccuracy.total}</p></div>
        <div className="col-span-2 rounded-lg bg-[#080f1b] p-3 sm:col-span-1"><p className="text-[10px] text-slate-400">History Requirement</p><p className="mt-1 text-sm font-bold text-white">3 snapshots · max 4-day gaps</p></div>
      </div>
      <p className="mt-2 text-[10px] text-amber-200">मोठ्या date gaps मुळे वगळलेले comparisons: {dailyAccuracy.skippedDateGaps}</p>
      <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr>{['Signal','Evaluated','Correct','Accuracy','Next-day Avg Premium Δ'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead><tbody className="divide-y divide-[#1e2e4f]">{dailyAccuracy.signals.map(x => <tr key={x.signal}><td className="px-3 py-2 font-bold text-white">{x.signal}</td><td className="px-3 py-2">{x.total}</td><td className="px-3 py-2 text-emerald-300">{x.correct}</td><td className="px-3 py-2">{x.total ? x.accuracy.toFixed(1) + '%' : '—'}</td><td className={'px-3 py-2 ' + (x.avgMove > 0 ? 'text-emerald-300' : x.avgMove < 0 ? 'text-rose-300' : 'text-slate-300')}>{x.total ? (x.avgMove > 0 ? '+' : '') + x.avgMove.toFixed(2) + '%' : '—'}</td></tr>)}</tbody></table></div>
      <p className="mt-2 text-[10px] leading-5 text-slate-500">Accuracy म्हणजे पुढील saved snapshot मध्ये premium signal च्या दिशेने हलला का. हा historical descriptive score आहे; profitable trades किंवा future returns ची हमी नाही. प्रत्येक expiry साठी 3 जवळचे daily snapshots लागतात; weekend/short holiday साठी 4 calendar days पर्यंत gap मान्य आहे. मोठे gaps वगळले जातात.</p>
    </div>
            <section className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
        <h2 className="text-sm font-bold text-white">Historical snapshot comparison</h2>
        <p className="mt-1 text-[11px] text-slate-400">Selected date चा प्रत्येक contract मागील उपलब्ध snapshot शी compare केला आहे. सध्याच्या NIFTY Spot पासून ±1,500 points मधील strikes दाखवले आहेत.</p>
        <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[850px] text-left text-xs">
          <thead className="text-[10px] uppercase text-slate-400"><tr>{['Type','Strike','LTP','Previous LTP','Price Δ %','OI','OI Δ','Change OI','Volume'].map(x => <th key={x} className="px-3 py-2">{x}</th>)}</tr></thead>
          <tbody className="divide-y divide-[#1e2e4f]">{comparisonRows.slice().sort((a,b)=>a.strike-b.strike || a.type.localeCompare(b.type)).map(r => {
            const prior = previousByKey.get(r.strike + '|' + r.type);
            const delta = prior && prior.ltp > 0 ? (r.ltp - prior.ltp) / prior.ltp * 100 : undefined;
            return <tr key={r.strike + r.type}><td className="px-3 py-2 font-bold text-white">{r.type}</td><td className="px-3 py-2">{fmt(r.strike)}</td><td className="px-3 py-2">₹{fmt(r.ltp)}</td><td className="px-3 py-2">{prior ? '₹' + fmt(prior.ltp) : '—'}</td><td className={'px-3 py-2 ' + (delta === undefined ? 'text-slate-400' : delta >= 0 ? 'text-emerald-300' : 'text-rose-300')}>{delta === undefined ? '—' : (delta >= 0 ? '+' : '') + delta.toFixed(2) + '%'}</td><td className="px-3 py-2">{fmt(r.oi)}</td><td className="px-3 py-2">{prior ? fmt(r.oi - prior.oi) : '—'}</td><td className="px-3 py-2">{fmt(r.changeOi || 0)}</td><td className="px-3 py-2">{fmt(r.volume || 0)}</td></tr>;
          })}</tbody>
        </table></div>
        <p className="mt-2 text-[10px] text-slate-500">Previous snapshot: {previousSnapshot?.date || 'उपलब्ध नाही'} · Source: {selectedSnapshot?.source || 'Legacy / Unknown'} · ही historical comparison आहे; live quote नाही.</p>
      </section>
      <section className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
        <h2 className="text-sm font-bold text-white">Multi-day Spot vs PCR Context · Positional</h2>
        <p className="mt-1 text-[11px] text-slate-400">Selected expiry चे शेवटचे 7 उपलब्ध daily snapshots. Spot return आणि PCR मधील बदल एकत्र दाखवले आहेत.</p>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Observation window</p><p className="mt-1 text-sm font-bold text-white">{spotPcrContext.window.length} days</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Spot change</p><p className={'mt-1 text-sm font-bold ' + ((spotPcrContext.spotChange || 0) > 0 ? 'text-emerald-300' : (spotPcrContext.spotChange || 0) < 0 ? 'text-rose-300' : 'text-white')}>{spotPcrContext.spotChange === null ? '—' : (spotPcrContext.spotChange > 0 ? '+' : '') + spotPcrContext.spotChange.toFixed(2) + '%'}</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">PCR change</p><p className="mt-1 text-sm font-bold text-white">{spotPcrContext.pcrChange === null ? '—' : (spotPcrContext.pcrChange > 0 ? '+' : '') + spotPcrContext.pcrChange.toFixed(2)}</p></div>
          <div className="rounded-lg bg-[#080f1b] p-3"><p className="text-[10px] text-slate-400">Context</p><p className="mt-1 text-sm font-bold text-cyan-200">{spotPcrContext.context}</p></div>
        </div>
        <p className="mt-2 text-[10px] text-slate-500">तुलना {spotPcrContext.first?.date || '—'} ते {spotPcrContext.latest?.date || '—'}. PCR वाढ म्हणजे PE OI चे CE OI च्या तुलनेतील प्रमाण वाढले; ते स्वतंत्र bullish/bearish signal नाही. कमी history किंवा flat movement असल्यास निष्कर्ष काढू नका.</p>
      </section>
      <section className="rounded-2xl border border-[#1e2e4f] bg-[#0d1527] p-4 sm:p-5">
        <h2 className="text-sm font-bold text-white">Daily PCR & Spot History</h2>
        <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[540px] text-left text-xs"><thead className="text-[10px] uppercase text-slate-400"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Spot</th><th className="px-3 py-2">PCR</th><th className="px-3 py-2">Contracts</th><th className="px-3 py-2">Source</th></tr></thead><tbody className="divide-y divide-[#1e2e4f]">{metrics.map(m=><tr key={m.date}><td className="px-3 py-2 font-bold text-white">{m.date}</td><td className="px-3 py-2">{fmt(m.spot)}</td><td className="px-3 py-2">{m.pcr ? m.pcr.toFixed(2) : '—'}</td><td className="px-3 py-2">{m.contracts}</td><td className="px-3 py-2 text-slate-400">{m.source}</td></tr>)}</tbody></table></div>
      </section>
    </>}
  </div>;
};
