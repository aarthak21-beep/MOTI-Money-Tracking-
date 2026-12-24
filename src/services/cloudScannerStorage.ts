const API_URL = 'https://moti-cloud-storage.motidiagnostics.workers.dev';
import { clearPinSession, getCloudSessionToken } from './pinAuth';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getCloudSessionToken();
  let response: Response | undefined;
  let body: (T & { error?: string; details?: string }) | undefined;
  let lastError: unknown;

  // Keep the timeout active until the complete response body has been read.
  // fetch() alone only waits for headers; large D1 JSON responses can stall later.
  const isRead = !init.method || init.method.toUpperCase() === 'GET';
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      response = await fetch(`${API_URL}${path}`, {
        ...init,
        signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(init.headers || {}) },
        cache: 'no-store',
      });
      body = await response.json().catch(() => ({})) as T & { error?: string; details?: string };
      break;
    } catch (error) {
      lastError = error;
      if (error instanceof Error && error.name === 'AbortError') {
        if (!isRead || attempt + 1 >= maxAttempts) {
          throw new Error(`Cloud request timed out after 45 seconds while reading ${path}. Check connection or unlock session and retry.`);
        }
      }
      response = undefined;
      body = undefined;
      if (attempt + 1 < maxAttempts) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    } finally {
      clearTimeout(timeout);
    }
  }
  if (!response) {
    const detail = lastError instanceof Error ? lastError.message : String(lastError || 'Network request failed');
    throw new Error(`Cloudflare request failed after ${maxAttempts} attempts: ${detail}`);
  }
  const parsed = body || ({} as T & { error?: string; details?: string });
  if (!response.ok) {
    if (response.status === 401) {
      // A token may remain in sessionStorage after server-side revocation or secret rotation.
      // Clear it and return the app to the PIN unlock screen instead of leaving a stale session.
      clearPinSession();
      window.dispatchEvent(new Event('moti-cloud-session-expired'));
      throw new Error('Secure session was rejected by Cloudflare. Unlock MOTI Finova again.');
    }
    const message = parsed.details ? `${parsed.error || 'Cloud storage request failed'}: ${parsed.details}` : parsed.error || `Cloud storage request failed (${response.status}).`;
    throw new Error(message);
  }
  return parsed as T;
}

export const loadNseIndustryMap = async (): Promise<{ sectorBySymbol: Record<string, string>; source?: string; fetchedAt?: string }> => {
  return await request<{ sectorBySymbol: Record<string, string>; source?: string; fetchedAt?: string }>('/api/nse-industry-map');
};

export const loadNiftyOptionsCsvSnapshots = async <T,>(): Promise<T[]> => {
  const snapshots: T[] = [];
  let offset = 0;
  while (true) {
    const page = await request<{ snapshots: T[]; nextOffset?: number | null }>(`/api/nifty-options/csv-snapshots?offset=${offset}`);
    snapshots.push(...(page.snapshots || []));
    if (page.nextOffset == null) break;
    if (page.nextOffset <= offset) throw new Error('NIFTY CSV history pagination did not advance.');
    offset = page.nextOffset;
  }
  return snapshots;
};

export const saveNiftyOptionsCsvSnapshot = async <T,>(snapshot: T): Promise<void> => {
  await request('/api/nifty-options/csv-snapshots', { method: 'PUT', body: JSON.stringify({ snapshot }) });
};

export const updateNiftyOptionsCsvSpot = async (id: string, spotPrice: string): Promise<void> => {
  await request('/api/nifty-options/csv-snapshots', { method: 'PATCH', body: JSON.stringify({ id, spotPrice }) });
};

export const deleteNiftyOptionsCsvSnapshot = async (id: string): Promise<void> => {
  await request(`/api/nifty-options/csv-snapshots?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
};

export const loadScannerData = async <T,>(scanner: string): Promise<T | null> => {
  if (scanner === 'nifty-options-csv') return await loadNiftyOptionsCsvSnapshots<T>() as T;
  if (scanner === 'nifty-options') {
    const result = await request<{ snapshots: Array<{ date: string; expiry?: string; spot: number; spotSource?: string; source?: string; updatedAt?: string | null; mixedUploads?: boolean; rows: Array<Record<string, unknown>> }> }>('/api/nifty-options/history');
    const latestByExpiry = new Map<string, { date: string; expiry: string; spot: number; spotSource?: string; updatedAt?: string | null; mixedUploads?: boolean; rows: Array<Record<string, unknown>> }>();
    for (const snapshot of result.snapshots || []) {
      if (snapshot.source !== 'CSV IMPORT') continue;
      const expiry = String(snapshot.expiry || snapshot.rows?.[0]?.expiry || '');
      if (!expiry) continue;
      const previous = latestByExpiry.get(expiry);
      if (!previous || snapshot.date > previous.date) latestByExpiry.set(expiry, { ...snapshot, expiry });
    }
    const rows = Array.from(latestByExpiry.values()).flatMap(snapshot => (snapshot.rows || []).map(row => ({
      ...row,
      expiry: String(row.expiry || snapshot.expiry),
      spot: Number(snapshot.spot || 0),
      spotSource: String(snapshot.spotSource || row.spotSource || 'OLD DATA'),
      source: 'CSV IMPORT',
      sourceUpdatedAt: snapshot.updatedAt || new Date(snapshot.date + 'T15:40:00+05:30').toISOString(),
      mixedSnapshot: Boolean(snapshot.mixedUploads)
    })));
    return rows as unknown as T;
  }

  if (scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') {
    const rows: unknown[] = [];
    const basePath = `/api/data?scanner=${encodeURIComponent(scanner)}&offset=`;
    const first = await request<{ data: unknown[] | null; nextOffset?: number | null; totalChunks?: number; legacyMigrationBlocked?: boolean }>(basePath + '0');
    let legacyMigrationBlocked = Boolean(first.legacyMigrationBlocked);
    if (Array.isArray(first.data)) rows.push(...first.data);

    // The Worker reports the chunk count on page one. Fetch remaining small
    // pages in bounded parallel batches instead of waiting for every page serially.
    const offsets: number[] = [];
    const totalChunks = Number(first.totalChunks || 0);
    for (let offset = first.nextOffset ?? -1; offset >= 0 && offset < totalChunks; offset += 3) offsets.push(offset);
    for (let index = 0; index < offsets.length; index += 2) {
      const pages = await Promise.all(offsets.slice(index, index + 2).map(offset =>
        request<{ data: unknown[] | null }>(basePath + String(offset))
      ));
      for (const page of pages) if (Array.isArray(page.data)) rows.push(...page.data);
    }

    if (scanner === 'swing' && legacyMigrationBlocked) {
      // A clear is global: remove stale browser-only copies on every device
      // before the screen can attempt the one-time legacy migration.
      try { localStorage.removeItem('moti_nse_daily_reports_v1'); } catch { /* storage may be unavailable */ }
    }
    const merged = new Map<string, unknown>();
    for (const item of rows as Array<{ date?: string; symbol?: string }>) {
      if (!item?.symbol) continue;
      const key = String(item.date || (scanner === 'smart-money' ? 'undated' : '')) + '|' + String(item.symbol);
      const previous = merged.get(key);
      merged.set(key, { ...(previous && typeof previous === 'object' ? previous as Record<string, unknown> : {}), ...item });
    }
    return Array.from(merged.values()).sort((a, b) =>
      String((a as { date?: string }).date || '').localeCompare(String((b as { date?: string }).date || '')) ||
      String((a as { symbol?: string }).symbol || '').localeCompare(String((b as { symbol?: string }).symbol || ''))
    ) as T;
  }

  const result = await request<{ data: T | null }>(`/api/data?scanner=${encodeURIComponent(scanner)}`);
  return result.data;
};

// The API stores one complete JSON snapshot per scanner. Serialize writes so an
// older, slower request cannot finish after a newer snapshot and roll data back.
const scannerSaveQueues = new Map<string, Promise<void>>();

const SCANNER_CHUNK_BYTES = 700 * 1024;

const splitScannerData = (data: unknown): unknown[] => {
  if (!Array.isArray(data) || data.length === 0) return [data];
  const batches: unknown[][] = [];
  let batch: unknown[] = [];
  let bytes = 2;
  for (const row of data) {
    const rowBytes = new TextEncoder().encode(JSON.stringify(row)).byteLength + 1;
    if (rowBytes > SCANNER_CHUNK_BYTES) throw new Error('A single scanner record exceeds the safe upload size.');
    if (batch.length && bytes + rowBytes > SCANNER_CHUNK_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    batch.push(row);
    bytes += rowBytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
};

const saveScannerDataInternal = async <T,>(scanner: string, data: T, mergeChunks = true): Promise<void> => {
  const shouldMerge = (scanner === 'swing' || scanner === 'smart-money') && mergeChunks && !(Array.isArray(data) && data.length === 0);
  const batches = shouldMerge ? splitScannerData(data) : [data];
  for (let index = 0; index < batches.length; index++) {
    await request('/api/data', {
      method: 'PUT',
      body: JSON.stringify({ scanner, data: batches[index], mode: shouldMerge ? 'merge' : 'replace' }),
    });
  }
};

export const saveScannerData = async <T,>(scanner: string, data: T): Promise<void> => {
  const previous = scannerSaveQueues.get(scanner) || Promise.resolve();
  const next = previous.catch(() => undefined).then(() => saveScannerDataInternal(scanner, data));
  scannerSaveQueues.set(scanner, next);
  try {
    await next;
  } finally {
    if (scannerSaveQueues.get(scanner) === next) scannerSaveQueues.delete(scanner);
  }
};
export const deleteScannerSymbol = async (scanner: string, symbol: string): Promise<void> => {
  const normalized = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9&.-]{1,30}$/.test(normalized)) throw new Error('Invalid NSE symbol.');
  const previous = scannerSaveQueues.get(scanner) || Promise.resolve();
  const next = previous.catch(() => undefined).then(() => request('/api/data', {
    method: 'PUT',
    body: JSON.stringify({ scanner, symbol: normalized, data: [], mode: 'delete-symbol' }),
  })).then(() => undefined);
  scannerSaveQueues.set(scanner, next);
  try { await next; } finally {
    if (scannerSaveQueues.get(scanner) === next) scannerSaveQueues.delete(scanner);
  }
};

export const deleteScannerData = async (scanner: string): Promise<void> => {
  const previous = scannerSaveQueues.get(scanner) || Promise.resolve();
  const next = previous.catch(() => undefined).then(() => saveScannerDataInternal(scanner, [], false));
  scannerSaveQueues.set(scanner, next);
  try { await next; } finally {
    if (scannerSaveQueues.get(scanner) === next) scannerSaveQueues.delete(scanner);
  }
};

export const loadNiftyOptionsSpotHistory = async (): Promise<Array<{date:string;spot:number;updatedAt?:string|null}>> => {
  const result = await request<{ snapshots: Array<{date:string;spot:number;updatedAt?:string|null}> }>('/api/nifty-options/history?view=spot-history');
  return result.snapshots || [];
};
export const loadNiftyOptionsHistory = async <T,>(): Promise<T[]> => {
  const result = await request<{ snapshots: T[] }>('/api/nifty-options/history');
  return result.snapshots || [];
};
export const saveNiftyOptionsSnapshot = async <T,>(snapshot: T): Promise<void> => {
  await request('/api/nifty-options/history', { method: 'PUT', body: JSON.stringify({ snapshot }) });
};

export const deleteNiftyOptionsHistory = async (): Promise<void> => {
  await request('/api/nifty-options/history', { method: 'DELETE' });
};

export const loadPennyStockHistory = async <T,>(): Promise<T[]> => {
  const rows: T[] = [];
  let offset = 0;
  while (true) {
    const result = await request<{ rows: T[]; nextOffset?: number | null }>(`/api/penny-history?offset=${offset}`);
    rows.push(...(result.rows || []));
    if (result.nextOffset == null) break;
    offset = result.nextOffset;
  }
  return rows;
};

export const savePennyStockHistory = async <T,>(rows: T[]): Promise<void> => {
  if (!rows.length) return;
  await request('/api/penny-history', {
    method: 'PUT',
    body: JSON.stringify({ rows }),
  });
};


export type PennyStockMetric = { symbol: string; promoterHolding: number | null; roce: number | null; updatedAt?: string };

export const loadPennyStockMetrics = async (): Promise<PennyStockMetric[]> => {
  const result = await request<{ metrics: PennyStockMetric[] }>('/api/penny-metrics');
  return result.metrics || [];
};

export const savePennyStockMetrics = async (metrics: PennyStockMetric[]): Promise<void> => {
  if (!metrics.length) return;
  await request('/api/penny-metrics', {
    method: 'PUT',
    body: JSON.stringify({ metrics }),
  });
};


// Keep the last six calendar weeks for every EQ symbol, regardless of price.
// Smart Money's own display range (₹1,000–₹2,900) must never prune source rows,
// because other scanners (such as Penny Stocks) need the full market price range.
export const compactScannerRows = <T extends { date?: string; symbol?: string; series?: string; close?: number }>(rows: T[], weeks = 6): T[] => {
  if (!Array.isArray(rows) || !rows.length) return [];
  const latestDate = rows.reduce((latest, row) => String(row.date || '') > latest ? String(row.date || '') : latest, '');
  if (!latestDate) return rows;
  const eligible = new Set(rows.filter(row => row.date === latestDate && String(row.series || '').toUpperCase() === 'EQ' && row.symbol).map(row => String(row.symbol).toUpperCase()));
  // Fail closed: never compact a dataset when its latest date has no EQ symbols.
  if (!eligible.size) return rows;
  const cutoffDate = new Date(latestDate + 'T00:00:00Z');
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - weeks * 7);
  const cutoff = cutoffDate.toISOString().slice(0, 10);
  const unique = new Map<string, T>();
  for (const row of rows) {
    const date = String(row.date || '');
    const symbol = String(row.symbol || '').toUpperCase();
    if (!eligible.has(symbol) || String(row.series || '').toUpperCase() !== 'EQ' || date < cutoff || date > latestDate) continue;
    unique.set(date + '|' + symbol, row);
  }
  return Array.from(unique.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.symbol).localeCompare(String(b.symbol)));
};

// Write a complete compact snapshot: overwrite each retained trading-day chunk,
// then prune stale chunks and the old monolithic legacy copy only after all writes succeed.
const saveScannerDataSnapshotInternal = async <T extends { date?: string }>(scanner: string, data: T[]): Promise<void> => {
  if (scanner !== 'swing' && scanner !== 'smart-money') throw new Error('Snapshot replacement is limited to Swing and Smart Money.');
  const byDate = new Map<string, T[]>();
  for (const row of data) {
    const date = String(row.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Snapshot contains an invalid trading date.');
    const bucket = byDate.get(date) || [];
    bucket.push(row);
    byDate.set(date, bucket);
  }
  if (!byDate.size) throw new Error('Refusing to replace scanner history with an empty snapshot.');
  const dateEntries = Array.from(byDate.entries());
  for (let offset = 0; offset < dateEntries.length; offset += 4) {
    await Promise.all(dateEntries.slice(offset, offset + 4).map(async ([date, rows]) => {
      const batches = splitScannerData(rows);
      for (let index = 0; index < batches.length; index++) {
        await request('/api/data', { method: 'PUT', body: JSON.stringify({ scanner, data: batches[index], mode: index === 0 ? 'replace-date' : 'merge' }) });
      }
    }));
  }
  await request('/api/data', { method: 'PUT', body: JSON.stringify({ scanner, data: { keepDates: Array.from(byDate.keys()) }, mode: 'prune' }) });
};

export const saveScannerDataSnapshot = async <T extends { date?: string }>(scanner: string, data: T[]): Promise<void> => {
  const previous = scannerSaveQueues.get(scanner) || Promise.resolve();
  const next = previous.catch(() => undefined).then(() => saveScannerDataSnapshotInternal(scanner, data));
  scannerSaveQueues.set(scanner, next);
  try {
    await next;
  } finally {
    if (scannerSaveQueues.get(scanner) === next) scannerSaveQueues.delete(scanner);
  }
};

export const loadNiftyFuturesEod = async <T,>(): Promise<T | null> => {
  const result = await request<{ data: T | null }>('/api/nifty-futures-eod');
  return result.data;
};

export const saveNiftyFuturesEod = async <T,>(data: T): Promise<void> => {
  await request('/api/nifty-futures-eod', { method: 'PUT', body: JSON.stringify({ data }) });
};


export const backfillTechnicalWealthBatch = async (startDate: string, endDate: string): Promise<{ status: string; summary: { datesImported?: string[]; rowsImported?: number; skipped?: string[]; errors?: string[] } }> => {
  return request('/api/technical-wealth-backfill', { method: 'POST', body: JSON.stringify({ startDate, endDate }) });
};
