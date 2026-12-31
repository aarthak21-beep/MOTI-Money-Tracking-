import { buildFyersNiftyHsmModeFrame, buildFyersNiftyHsmSubscribeFrame, extractFyersHsmKey, parseFyersHsmAcknowledgement, parseFyersNiftyIndexSnapshot, resolveFyersNiftyHsmToken } from "./fyers-hsm";

const SCANNERS = new Set(['moti-tips-wallet', 'swing', 'nifty-options', 'nifty-options-csv', 'nifty-options-trade-ledger', 'nifty-options-trade-funds', 'nifty-options-fund-ledger', 'smart-money', 'nifty-chart-patterns', 'technical-wealth']);

// NSE F&O holidays from NSE circular NSE/FAOP/71777 (2026).
// Append future dates with Worker variable NSE_FO_HOLIDAYS=YYYY-MM-DD,...
const NSE_FO_HOLIDAYS_2026 = new Set(['2026-01-26','2026-03-03','2026-03-26','2026-03-31','2026-04-03','2026-04-14','2026-05-01','2026-05-28','2026-06-26','2026-09-14','2026-10-02','2026-10-20','2026-11-10','2026-11-24','2026-12-25']);
function indiaTradingDateParts(date = new Date()) { const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date); const get=k=>parts.find(x=>x.type===k)?.value||''; return {date:get('year')+'-'+get('month')+'-'+get('day'),weekday:get('weekday'),hour:Number(get('hour')),minute:Number(get('minute'))}; }
function isNseFoTradingDay(date = new Date(), env = {}) { const p=indiaTradingDateParts(date); const extra=String(env.NSE_FO_HOLIDAYS||'').split(',').map(x=>x.trim()).filter(Boolean); return ['Mon','Tue','Wed','Thu','Fri'].includes(p.weekday) && !NSE_FO_HOLIDAYS_2026.has(p.date) && !extra.includes(p.date); }
function isNseFoMarketOpen(date = new Date(), env = {}) { const p=indiaTradingDateParts(date); const m=p.hour*60+p.minute; return isNseFoTradingDay(date,env) && m>=555 && m<930; }
function fyersEpochSeconds(value) { const n=Number(value||0); if(!Number.isFinite(n)||n<=0)return 0; return Math.floor(n>1e12?n/1000:n); }
function fyersQuoteTimestamp(...values) { return Math.max(0, ...values.map(fyersEpochSeconds)); }

// FYERS Symbol Master is the authoritative source for the current NIFTY F&O lot size.
// Keep it in the Worker isolate for 12 hours to avoid downloading the large master on every refresh.
let niftyFoMasterCache = { fetchedAt: 0, records: null };
async function getNiftyOptionLotSize(expiryDate) {
  const now = Date.now();
  if (!niftyFoMasterCache.records || now - niftyFoMasterCache.fetchedAt > 12 * 60 * 60 * 1000) {
    const masterResponse = await fetch('https://public.fyers.in/sym_details/NSE_FO_sym_master.json', { cf: { cacheTtl: 43200 } });
    if (!masterResponse.ok) throw new Error('FYERS NSE F&O Symbol Master unavailable.');
    const master = await masterResponse.json();
    niftyFoMasterCache = { fetchedAt: now, records: master };
  }
  const targetDay = String(expiryDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDay)) return 0;
  const records = Object.values(niftyFoMasterCache.records || {});
  const match = records.find(item => {
    const underlying = String(item.underSym || item.underlying || '').toUpperCase();
    const optionType = String(item.optType || '').toUpperCase();
    const expiryRaw = Number(item.expiryDate || 0);
    if (underlying !== 'NIFTY' || !['CE', 'PE'].includes(optionType) || !(expiryRaw > 0)) return false;
    const expiryDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(expiryRaw * 1000));
    return expiryDay === targetDay && Number(item.minLotSize) > 0;
  });
  return match ? Number(match.minLotSize) : 0;
}

function normalizeSwingDate(value) {
  const raw = String(value ?? '').trim();
  let m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    const [, y, mo, d] = m;
    const date = new Date(Date.UTC(+y, +mo - 1, +d));
    if (date.getUTCFullYear() === +y && date.getUTCMonth() === +mo - 1 && date.getUTCDate() === +d) return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  m = raw.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,})[-/. ](\d{4})$/);
  if (m) {
    const [, d, monthName, y] = m;
    const mo = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(monthName.slice(0, 3).toLowerCase()) + 1;
    const date = new Date(Date.UTC(+y, mo - 1, +d));
    if (mo && date.getUTCFullYear() === +y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === +d) return `${y}-${String(mo).padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  m = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const [, d, mo, y] = m;
    const date = new Date(Date.UTC(+y, +mo - 1, +d));
    if (date.getUTCFullYear() === +y && date.getUTCMonth() === +mo - 1 && date.getUTCDate() === +d) return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return '';
}
// All market-data requests pass through one Durable Object so mobile and laptop
// share the same FYERS rate budget, response cache and in-flight request coalescing.
async function fyersRequest(env, url, headers, cacheTtlSeconds = 0, feature = 'shared-market-data') {
  if (!env.FYERS_COORDINATOR) {
    return new Response(JSON.stringify({ error: 'Shared FYERS request coordinator is not configured.' }), {
      status: 503, headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }
  const id = env.FYERS_COORDINATOR.idFromName('fyers-primary-account');
  const stub = env.FYERS_COORDINATOR.get(id);
  return stub.fetch('https://fyers-coordinator.internal/fetch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url: url.toString(),
      headers: Object.fromEntries(new Headers(headers).entries()),
      cacheTtlSeconds,
      feature
    })
  });
}

const ALLOWED_ORIGINS = new Set(['https://moti-money-tracking.pages.dev', 'https://finova.themotigroup.co.in', 'https://aarthak21-beep.github.io']);

function isAllowedOrigin(value, env = {}) {
  if (!value) return true;
  const configured = String(env.ALLOWED_ORIGINS || '').split(',').map(item => item.trim()).filter(Boolean);
  if (ALLOWED_ORIGINS.has(value) || configured.includes(value) || value === env.ALLOWED_ORIGIN) return true;
  try {
    const parsed = new URL(value);
    // Allow only this Cloudflare Pages project's preview deployments.
    if (parsed.protocol === 'https:' && (parsed.hostname === 'moti-money-tracking.pages.dev' || parsed.hostname.endsWith('.moti-money-tracking.pages.dev'))) return true;
    // Local Vite/preview origins are limited to loopback and known dev ports.
    if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname) && ['5173', '4173'].includes(parsed.port)) return true;
  } catch { return false; }
  return false;
}

function response(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': 'content-type, authorization, x-finova-feature',
      'vary': 'Origin',
    },
  });
}

// Official NSE/NSE Indices constituent CSVs provide symbol-to-industry metadata.
let nseIndustryCache = { fetchedAt: 0, map: null };
async function getNseIndustryMap() {
  const now = Date.now();
  if (nseIndustryCache.map && now - nseIndustryCache.fetchedAt < 12 * 60 * 60 * 1000) {
    return { map: nseIndustryCache.map, fetchedAt: nseIndustryCache.fetchedAt };
  }

  // NSE archive hostnames are intermittently blocked from cloud runtimes.
  // Try the archive aliases and NSE Indices' own constituent mirror per index.
  const files = [
    ['ind_niftytotalmarket_list.csv', 'total-market'],
    ['ind_nifty500list.csv', 'nifty-500'],
    ['ind_niftymicrocap250_list.csv', 'microcap-250'],
    ['ind_niftymidcap150list.csv', 'midcap-150'],
    ['ind_niftysmallcap250list.csv', 'smallcap-250']
  ];
  const errors = [];
  const fetchIndexCsv = async (file, label) => {
    const urls = [
      'https://nsearchives.nseindia.com/content/indices/' + file,
      'https://archives.nseindia.com/content/indices/' + file,
      'https://www.niftyindices.com/IndexConstituent/' + file,
      'https://niftyindices.com/IndexConstituent/' + file
    ];
    for (const url of urls) {
      try {
        const upstream = await fetch(url, { headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
          'accept': 'text/csv,application/octet-stream,*/*',
          'referer': 'https://www.niftyindices.com/'
        }, cf: { cacheTtl: 43200 } });
        if (!upstream.ok) { errors.push(label + ': HTTP ' + upstream.status + ' (' + new URL(url).host + ')'); continue; }
        const csv = (await upstream.text()).replace(/^\uFEFF/, '');
        const lines = csv.split(/\r?\n/).filter(Boolean);
        if (!lines.length) { errors.push(label + ': empty CSV (' + new URL(url).host + ')'); continue; }
        const headers = nseCsvCells(lines[0]).map(x => x.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[^a-z]/g, ''));
        const symbolIndex = headers.indexOf('symbol');
        const industryIndex = headers.indexOf('industry');
        if (symbolIndex < 0 || industryIndex < 0) { errors.push(label + ': expected columns missing (' + new URL(url).host + ')'); continue; }
        return lines.slice(1).map(line => nseCsvCells(line)).filter(cells => cells.length > Math.max(symbolIndex, industryIndex))
          .map(cells => [String(cells[symbolIndex] || '').trim().toUpperCase(), String(cells[industryIndex] || '').trim()])
          .filter(([symbol, industry]) => symbol && industry);
      } catch (error) {
        errors.push(label + ': ' + String(error?.message || error) + ' (' + new URL(url).host + ')');
      }
    }
    return [];
  };

  const results = await Promise.all(files.map(([file, label]) => fetchIndexCsv(file, label)));
  const map = {};
  for (const rows of results) for (const [symbol, industry] of rows) if (!map[symbol]) map[symbol] = industry;
  if (!Object.keys(map).length) {
    throw new Error('NSE industry data could not be fetched from NSE archive or NSE Indices mirrors. ' + errors.slice(-12).join('; '));
  }
  nseIndustryCache = { fetchedAt: now, map };
  return { map, fetchedAt: now };
}

const SESSION_TTL_SECONDS = 12 * 60 * 60;
const PIN_FAILURE_LIMIT = 5;
const PIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_LOCK_MS = 15 * 60 * 1000;

function base64UrlEncode(bytes) {
  return bytesToBase64(bytes).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  return base64ToBytes(normalized + '='.repeat((4 - normalized.length % 4) % 4));
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function signSession(payload, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return body + '.' + base64UrlEncode(signature);
}
async function verifySession(token, secret) {
  if (!token || !secret || secret.length < 32) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  try {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('HMAC', key, base64UrlDecode(parts[1]), new TextEncoder().encode(parts[0]));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    const now = Math.floor(Date.now() / 1000);
    return payload.sub === 'usr_default' && Number.isInteger(payload.exp) && payload.exp > now && payload.iat <= now + 60;
  } catch { return false; }
}
async function constantTimePinMatch(candidate, expected) {
  const [a, b] = await Promise.all([sha256Hex(candidate), sha256Hex(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function authorizeFinovaUser(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  return await verifySession(token, env.MOTI_SESSION_SECRET) ? 'usr_default' : false;
}
async function authenticatePin(request, env, origin) {
  if (!env.MOTI_ACCESS_PIN || !env.MOTI_SESSION_SECRET || env.MOTI_SESSION_SECRET.length < 32) {
    return response({ error: 'Cloudflare PIN authentication is not configured. Check Worker secrets.' }, 503, origin);
  }
  let body;
  try { body = await request.json(); } catch { return response({ error: 'Invalid request body.' }, 400, origin); }
  const pin = String(body?.pin || '');
  if (!/^\d{4,12}$/.test(pin)) return response({ error: 'Enter a valid access PIN.' }, 400, origin);
  if (!env.MOTI_DB) return response({ error: 'Cloud authentication database is unavailable.' }, 503, origin);

  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_pin_login_attempts (
    ip_hash TEXT PRIMARY KEY NOT NULL,
    window_started_at INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0
  )`).run();
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown-client';
  const ipHash = await sha256Hex(ip);
  const now = Date.now();
  const attempt = await env.MOTI_DB.prepare(
    'SELECT window_started_at, failures, locked_until FROM moti_pin_login_attempts WHERE ip_hash = ?1'
  ).bind(ipHash).first();
  if (attempt && Number(attempt.locked_until) > now) {
    return response({ error: 'Too many incorrect PIN attempts. Access is temporarily locked.', retryAfterSeconds: Math.ceil((Number(attempt.locked_until) - now) / 1000) }, 429, origin);
  }

  const matches = await constantTimePinMatch(pin, env.MOTI_ACCESS_PIN);
  if (!matches) {
    const resetWindow = !attempt || now - Number(attempt.window_started_at) >= PIN_WINDOW_MS;
    const failures = resetWindow ? 1 : Number(attempt.failures || 0) + 1;
    const lockedUntil = failures >= PIN_FAILURE_LIMIT ? now + PIN_LOCK_MS : 0;
    await env.MOTI_DB.prepare(`INSERT INTO moti_pin_login_attempts (ip_hash, window_started_at, failures, locked_until)
      VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT(ip_hash) DO UPDATE SET
        window_started_at = excluded.window_started_at,
        failures = excluded.failures,
        locked_until = excluded.locked_until`)
      .bind(ipHash, resetWindow ? now : Number(attempt.window_started_at), failures, lockedUntil).run();
    return response({
      error: lockedUntil ? 'Too many incorrect PIN attempts. Access is temporarily locked.' : 'Incorrect access PIN.',
      retryAfterSeconds: lockedUntil ? Math.ceil(PIN_LOCK_MS / 1000) : undefined
    }, lockedUntil ? 429 : 401, origin);
  }

  await env.MOTI_DB.prepare('DELETE FROM moti_pin_login_attempts WHERE ip_hash = ?1').bind(ipHash).run();
  const issuedAt = Math.floor(now / 1000);
  const expiresAt = issuedAt + SESSION_TTL_SECONDS;
  const token = await signSession({ sub: 'usr_default', iat: issuedAt, exp: expiresAt }, env.MOTI_SESSION_SECRET);
  return response({ token, expiresAt: expiresAt * 1000 }, 200, origin);
}

function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function encryptFyersToken(token, keyText) {
  if (!keyText || new TextEncoder().encode(keyText).length !== 32) throw new Error('FYERS_TOKEN_ENCRYPTION_KEY must be exactly 32 characters.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keyText), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
  return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(encrypted)) };
}


function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function decryptFyersToken(ivText, ciphertextText, keyText) {
  if (!keyText || new TextEncoder().encode(keyText).length !== 32) throw new Error('FYERS_TOKEN_ENCRYPTION_KEY must be exactly 32 characters.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keyText), 'AES-GCM', false, ['decrypt']);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(ivText) }, key, base64ToBytes(ciphertextText));
  return new TextDecoder().decode(plaintext);
}


function nseCsvCells(line) {
  const cells = [];
  let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === ',' && !quoted) { cells.push(value.trim()); value = ''; }
    else value += ch;
  }
  cells.push(value.trim());
  return cells;
}
function nseNumber(value) {
  if (value == null || !String(value).trim() || ['-', 'na', 'n/a'].includes(String(value).trim().toLowerCase())) return undefined;
  const number = Number(String(value).replace(/[,₹%\s]/g, ''));
  return Number.isFinite(number) ? number : undefined;
}
function nseDateParts(date) {
  const [year, month, day] = date.split('-');
  return { ddmmyyyy: day + month + year, ddmmyy: day + month + year.slice(2), year, month };
}
async function ensureFundamentalStorage(env) {
  if (!env.MOTI_DB) throw new Error('MOTI_DB binding is missing.');
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_fundamental_filings (
    filing_id TEXT PRIMARY KEY NOT NULL,
    symbol TEXT NOT NULL,
    isin TEXT,
    company_name TEXT,
    period_end TEXT NOT NULL,
    financial_year TEXT,
    quarter TEXT,
    taxonomy TEXT NOT NULL,
    filing_type TEXT NOT NULL,
    basis TEXT NOT NULL,
    filed_at TEXT,
    source_url TEXT NOT NULL,
    source_hash TEXT,
    revision_of TEXT,
    imported_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DISCOVERED'
  )`).run();
  await env.MOTI_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_moti_fundamental_filings_symbol_period
    ON moti_fundamental_filings (symbol, period_end DESC)`).run();
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_fundamental_metrics (
    filing_id TEXT NOT NULL,
    metric_key TEXT NOT NULL,
    metric_value REAL,
    unit TEXT,
    context TEXT,
    source_tag TEXT,
    PRIMARY KEY (filing_id, metric_key),
    FOREIGN KEY (filing_id) REFERENCES moti_fundamental_filings(filing_id)
  )`).run();
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_shareholding_history (
    filing_id TEXT PRIMARY KEY NOT NULL,
    symbol TEXT NOT NULL,
    period_end TEXT NOT NULL,
    filed_at TEXT,
    promoter_holding REAL,
    promoter_pledged REAL,
    public_holding REAL,
    source_url TEXT NOT NULL,
    source_hash TEXT,
    imported_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DISCOVERED'
  )`).run();
  await env.MOTI_DB.prepare(`CREATE INDEX IF NOT EXISTS idx_moti_shareholding_symbol_period
    ON moti_shareholding_history (symbol, period_end DESC)`).run();
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_fundamental_import_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_at TEXT NOT NULL,
    run_type TEXT NOT NULL,
    status TEXT NOT NULL,
    discovered INTEGER NOT NULL DEFAULT 0,
    imported INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    details_json TEXT
  )`).run();
}

async function runNseD1Operation(context, operation) {
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const message = String(error?.message || error);
      if (!message.includes('D1 DB reset because its code was updated') || attempt === maxAttempts) {
        console.error('NSE import D1 operation failed:', context, message);
        throw new Error('NSE import D1 failure at ' + context + ': ' + message);
      }
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
}
 
async function runWeeklyNseImport(env, options = {}) {
  // D1 may briefly reset its connection while a Worker version is being activated.
  // Retry only this exact transient error. Import writes are keyed by scanner/date
  // and use UPSERT, so replaying a partially completed import is idempotent.
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await runWeeklyNseImportAttempt(env, options);
    } catch (error) {
      const message = String(error?.message || error);
      const isTransientD1Reset = message.includes('D1 DB reset because its code was updated');
      if (!isTransientD1Reset || attempt === maxAttempts) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
  throw new Error('NSE import retry loop ended unexpectedly.');
}

async function runWeeklyNseImportAttempt(env, options = {}) {
  if (!env.MOTI_DB) throw new Error('MOTI_DB binding is missing.');
  await runNseD1Operation('create scanner chunks table', () => env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_scanner_data_chunks (
    scanner TEXT NOT NULL, chunk_key TEXT NOT NULL, data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL, PRIMARY KEY (scanner, chunk_key)
  )`).run());
  // Saturday cron imports the previous Monday-Friday; manual import fetches this Monday through today.
  const indiaToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  const [yy, mm, dd] = indiaToday.split('-').map(Number);
  const todayUtc = new Date(Date.UTC(yy, mm - 1, dd));
  const mondayOffset = (todayUtc.getUTCDay() + 6) % 7;
  const thisMonday = new Date(todayUtc.getTime() - mondayOffset * 86400000);
  const dates = options.startDate && options.endDate
    ? (() => {
        const start = new Date(options.startDate + 'T00:00:00Z');
        const end = new Date(options.endDate + 'T00:00:00Z');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(options.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(options.endDate) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end || (end - start) / 86400000 > 120) throw new Error('Invalid NSE backfill date range (maximum 121 calendar days).');
        return Array.from({ length: Math.floor((end - start) / 86400000) + 1 }, (_, i) => new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10));
      })()
    : options.month
      ? (() => {
          const [year, month] = String(options.month).split('-').map(Number);
          if (!year || month < 1 || month > 12) throw new Error('Invalid monthly backfill month.');
          const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
          return Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month - 1, i + 1)).toISOString().slice(0, 10));
        })()
      : options.period === 'current-day'
        ? [indiaToday]
        : options.period === 'current-week'
          ? Array.from({ length: Math.max(0, Math.min(5, Math.floor((todayUtc.getTime() - thisMonday.getTime()) / 86400000) + 1)) }, (_, i) => new Date(thisMonday.getTime() + i * 86400000).toISOString().slice(0, 10))
          : Array.from({ length: 5 }, (_, i) => new Date(thisMonday.getTime() - (7 - i) * 86400000).toISOString().slice(0, 10));
  const updatedAt = new Date().toISOString();
  const summary = { datesChecked: dates, datesImported: [], rowsImported: 0, skipped: [], errors: [] };

  for (const date of dates) {
    const parts = nseDateParts(date);
    const url = 'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_' + parts.ddmmyyyy + '.csv';
    let response;
    let csv = '';
    const nseController = new AbortController();
    const nseTimeout = setTimeout(() => nseController.abort(), 12000);
    try {
      response = await fetch(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; MOTI-Finova/1.0)',
          'accept': 'text/csv,*/*',
          'referer': 'https://www.nseindia.com/all-reports'
        },
        cf: { cacheTtl: 0 },
        signal: nseController.signal
      });
      if (response.ok) csv = await response.text();
    } catch (error) {
      const detail = nseController.signal.aborted ? 'NSE request timed out after 12 seconds' : String(error?.message || error);
      summary.errors.push(date + ': ' + detail);
      continue;
    } finally {
      clearTimeout(nseTimeout);
    }
    if (!response) { summary.errors.push(date + ': NSE returned no response'); continue; }
    if (response.status === 404 || response.status === 400) { const day = new Date(date + 'T00:00:00Z').getUTCDay(); const extraHolidays = String(env.NSE_FO_HOLIDAYS || '').split(',').map(value => value.trim()).filter(Boolean); const knownNonTradingDay = day === 0 || day === 6 || NSE_FO_HOLIDAYS_2026.has(date) || extraHolidays.includes(date); if (knownNonTradingDay) summary.skipped.push(date + ': NSE holiday/non-trading day (report not expected)'); else summary.errors.push(date + ': NSE report not available yet or archive returned HTTP ' + response.status + '; retry this date later'); continue; }
    if (!response.ok) { summary.errors.push(date + ': NSE HTTP ' + response.status); continue; }
    const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
    if (lines.length < 100) { summary.errors.push(date + ': NSE CSV too short; rejected'); continue; }
    const headers = nseCsvCells(lines[0]).map(value => value.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const ix = (...names) => headers.findIndex(name => names.includes(name));
    const col = {
      symbol: ix('symbol', 'tckrsymb'), series: ix('series', 'sctysrs'),
      open: ix('openprice', 'open'), high: ix('highprice', 'high'),
      low: ix('lowprice', 'low'), close: ix('closeprice', 'close', 'clspric'),
      prev: ix('prevclose', 'previousclose', 'prvsclsgpric'),
      volume: ix('ttltrdqnty', 'ttltrdqty', 'totaltradedquantity', 'ttltradgvol', 'volume'),
      deliveryQty: ix('delivqty', 'deliveryquantity', 'deliveredquantity'),
      deliveryPct: ix('delivper', 'deliverypercentage', 'deliverypct'),
    };
    if ([col.symbol, col.series, col.close, col.volume].some(index => index < 0)) {
      summary.errors.push(date + ': NSE CSV header mismatch; rejected');
      continue;
    }
    const swingRows = [], smartRows = [];
    for (const line of lines.slice(1)) {
      const cells = nseCsvCells(line);
      const symbol = String(cells[col.symbol] || '').trim().toUpperCase();
      const series = String(cells[col.series] || '').trim().toUpperCase();
      const close = nseNumber(cells[col.close]);
      const volume = nseNumber(cells[col.volume]);
      if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol) || !['EQ', 'BE'].includes(series) || !(close > 0) || !(volume >= 0)) continue;
      const prevClose = col.prev >= 0 ? nseNumber(cells[col.prev]) : undefined;
      const high = col.high >= 0 ? nseNumber(cells[col.high]) : undefined;
      const low = col.low >= 0 ? nseNumber(cells[col.low]) : undefined;
      const open = col.open >= 0 ? nseNumber(cells[col.open]) : undefined;
      const deliveryQty = col.deliveryQty >= 0 ? nseNumber(cells[col.deliveryQty]) : undefined;
      const deliveryPct = col.deliveryPct >= 0 ? nseNumber(cells[col.deliveryPct]) : undefined;
      const base = { date, symbol, series, open, high, low, close, prevClose, volume,
        turnover: close * volume, deliveryQty, deliveryPct };
      swingRows.push({ ...base, pctChange: prevClose ? (close / prevClose - 1) * 100 : undefined, sources: ['bhavcopy'] });
      if (series === 'EQ') {
        smartRows.push(base);
      }
    }
    if (swingRows.length < 100 || smartRows.length < 100) {
      summary.errors.push(date + ': parsed rows below safety threshold; rejected');
      continue;
    }

    for (const [scanner, incoming] of (options.targetScanner ? [[options.targetScanner, swingRows.filter(row => row.series === 'EQ')]] : [['swing', swingRows], ['smart-money', smartRows]])) {
      const existing = await runNseD1Operation(scanner + ' read ' + date, () => env.MOTI_DB.prepare(
        'SELECT data_json FROM moti_scanner_data_chunks WHERE scanner = ?1 AND chunk_key = ?2'
      ).bind(scanner, date).first());
      let oldRows = [];
      if (existing?.data_json) {
        try { oldRows = JSON.parse(existing.data_json); }
        catch { throw new Error(scanner + ' existing history for ' + date + ' is invalid; refusing overwrite.'); }
      }
      const bySymbol = new Map();
      for (const row of [...(Array.isArray(oldRows) ? oldRows : []), ...incoming]) {
        const previous = bySymbol.get(row.symbol);
        bySymbol.set(row.symbol, previous ? {
          ...previous, ...Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== undefined && key !== 'sources')),
          sources: Array.from(new Set([...(previous.sources || []), ...(row.sources || [])]))
        } : row);
      }
      const json = JSON.stringify(Array.from(bySymbol.values()).sort((a, b) => a.symbol.localeCompare(b.symbol)));
      if (new TextEncoder().encode(json).byteLength > 5 * 1024 * 1024) throw new Error(scanner + ' ' + date + ' chunk exceeds 5 MB.');
      await runNseD1Operation(scanner + ' save ' + date, () => env.MOTI_DB.prepare(
        'INSERT INTO moti_scanner_data_chunks (scanner, chunk_key, data_json, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(scanner, chunk_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at'
      ).bind(scanner, date, json, updatedAt).run());
    }
    summary.datesImported.push(date);
    summary.rowsImported += options.targetScanner ? swingRows.filter(row => row.series === 'EQ').length : swingRows.length + smartRows.length;
  }
  // A batch containing only weekends or NSE holidays is a successful no-op. Return its skipped dates so the caller can advance the resume cursor.

  // Historical NSE chunks are retained; imports must never prune the user's saved history.
  await runNseD1Operation('create import log table', () => env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_nse_weekly_import_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL, summary_json TEXT NOT NULL
  )`).run());
  await runNseD1Operation('write import log', () => env.MOTI_DB.prepare('INSERT INTO moti_nse_weekly_import_log (ran_at, summary_json) VALUES (?1, ?2)')
    .bind(updatedAt, JSON.stringify(summary)).run());
  return summary;
}


async function runNiftyFuturesBhavcopy(env) {
  if (!env.MOTI_DB) throw new Error('MOTI_DB binding is missing.');
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_futures_eod (
    trade_date TEXT PRIMARY KEY, expiry_date TEXT NOT NULL, close_price REAL NOT NULL,
    updated_at TEXT NOT NULL, source TEXT NOT NULL
  )`).run();
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).split('-');
  const tradeDate = parts.join('-');
  const compactDate = parts.join('');
  const fileName = 'BhavCopy_NSE_FO_0_0_0_' + compactDate + '_F_0000.csv.zip';
  const urls = [
    'https://nsearchives.nseindia.com/content/fo/' + fileName,
    'https://archives.nseindia.com/content/fo/' + fileName
  ];
  let zipResponse = null;
  for (const url of urls) {
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; MOTI-Finova/1.0)', 'accept': 'application/zip,*/*', 'referer': 'https://www.nseindia.com/all-reports-derivatives' }, cf: { cacheTtl: 0 } });
      if (response.ok) { zipResponse = response; break; }
      if (response.status !== 404) throw new Error('NSE F&O Bhavcopy HTTP ' + response.status);
    } catch (error) {
      if (String(error?.message || error).includes('HTTP')) throw error;
    }
  }
  if (!zipResponse) throw new Error('NSE UDiFF F&O Bhavcopy not published/fetchable for ' + tradeDate);
  const zip = new Uint8Array(await zipResponse.arrayBuffer());
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let local = -1;
  for (let i = 0; i < Math.min(zip.length - 4, 4096); i++) if (view.getUint32(i, true) === 0x04034b50) { local = i; break; }
  if (local < 0 || zip.length < local + 30) throw new Error('NSE Bhavcopy ZIP local header invalid.');
  const method = view.getUint16(local + 8, true);
  const compressedSize = view.getUint32(local + 18, true);
  const nameLength = view.getUint16(local + 26, true);
  const extraLength = view.getUint16(local + 28, true);
  const start = local + 30 + nameLength + extraLength;
  if (!(compressedSize > 0) || start + compressedSize > zip.length) throw new Error('NSE Bhavcopy ZIP entry size invalid.');
  const compressed = zip.slice(start, start + compressedSize);
  let csvText;
  if (method === 0) csvText = new TextDecoder().decode(compressed);
  else if (method === 8) csvText = await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  else throw new Error('Unsupported NSE Bhavcopy ZIP compression: ' + method);
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 1000) throw new Error('NSE F&O Bhavcopy CSV too short; rejected.');
  const headers = nseCsvCells(lines[0]).map(v => String(v).toLowerCase().replace(/[^a-z0-9]/g, ''));
  const ix = (...names) => headers.findIndex(h => names.includes(h));
  const col = {
    date: ix('bizdt', 'businessdate'), instrument: ix('fininstrmtp', 'instrumenttype'),
    symbol: ix('tckrsymb', 'symbol'), expiry: ix('xprydt', 'expirydate'),
    close: ix('clspric', 'closeprice', 'close')
  };
  if (Object.values(col).some(i => i < 0)) throw new Error('NSE UDiFF Bhavcopy columns mismatch.');
  const parseDate = value => {
    const v = String(value || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    const m = v.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    if (m) { const months = { jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12' }; return months[m[2].toLowerCase()] ? m[3] + '-' + months[m[2].toLowerCase()] + '-' + m[1].padStart(2,'0') : ''; }
    return '';
  };
  const rows = [];
  for (const line of lines.slice(1)) {
    const c = nseCsvCells(line);
    const instrument = String(c[col.instrument] || '').trim().toUpperCase();
    const symbol = String(c[col.symbol] || '').trim().toUpperCase();
    const expiry = parseDate(c[col.expiry]);
    const price = nseNumber(c[col.close]);
    const rowDate = parseDate(c[col.date]);
    if (['IDF', 'FUTIDX'].includes(instrument) && symbol === 'NIFTY' && expiry >= tradeDate && price > 0 && (!rowDate || rowDate === tradeDate)) rows.push({ expiry, price });
  }
  rows.sort((a,b) => a.expiry.localeCompare(b.expiry));
  if (!rows.length) throw new Error('NIFTY index futures (IDF) contract not found in NSE Bhavcopy.');
  const selected = rows[0];
  const updatedAt = new Date().toISOString();
  await env.MOTI_DB.prepare('INSERT INTO nifty_futures_eod (trade_date, expiry_date, close_price, updated_at, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(trade_date) DO UPDATE SET expiry_date=excluded.expiry_date, close_price=excluded.close_price, updated_at=excluded.updated_at, source=excluded.source')
    .bind(tradeDate, selected.expiry, selected.price, updatedAt, 'NSE UDiFF F&O BHAVCOPY').run();
  return { status: 'success', tradeDate, expiry: selected.expiry, close: selected.price, contractsFound: rows.length };
}

async function runNiftyEodSnapshot(env) {
  const ranAt = new Date().toISOString();
  const summary = { ranAt, status: 'started', expiriesSaved: [], rowsSaved: 0, errors: [] };
  const indiaParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const part = key => indiaParts.find(item => item.type === key)?.value || '';
  const snapshotDate = part('year') + '-' + part('month') + '-' + part('day');
  if (!env.MOTI_DB) throw new Error('MOTI_DB binding is missing.');
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_options_history_by_expiry (
    snapshot_date TEXT NOT NULL, expiry_date TEXT NOT NULL, spot REAL NOT NULL,
    data_json TEXT NOT NULL, updated_at TEXT NOT NULL, source TEXT,
    mixed_uploads INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (snapshot_date, expiry_date)
  )`).run();
  try {
    await env.MOTI_DB.prepare('ALTER TABLE nifty_options_history_by_expiry ADD COLUMN source TEXT').run();
  } catch (error) {
    if (!String(error?.message || error).toLowerCase().includes('duplicate column')) throw error;
  }
  try {
    await env.MOTI_DB.prepare('ALTER TABLE nifty_options_history_by_expiry ADD COLUMN mixed_uploads INTEGER NOT NULL DEFAULT 0').run();
  } catch (error) {
    if (!String(error?.message || error).toLowerCase().includes('duplicate column')) throw error;
  }
  await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_options_eod_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_date TEXT NOT NULL,
    ran_at TEXT NOT NULL, status TEXT NOT NULL, summary_json TEXT NOT NULL
  )`).run();
  // Log non-trading days explicitly; a skipped holiday is not a failed capture.
  if (!isNseFoTradingDay(new Date(), env)) {
    summary.status = 'skipped'; summary.reason = 'NSE F&O holiday / non-trading day: ' + snapshotDate;
    await env.MOTI_DB.prepare('INSERT INTO nifty_options_eod_runs (snapshot_date, ran_at, status, summary_json) VALUES (?1, ?2, ?3, ?4)').bind(snapshotDate, ranAt, 'skipped', JSON.stringify(summary)).run();
    return summary;
  }
  if (!env.FYERS_APP_ID || !env.FYERS_TOKEN_ENCRYPTION_KEY) throw new Error('NIFTY EOD capture requires FYERS_APP_ID and FYERS_TOKEN_ENCRYPTION_KEY.');
  // Persist RUNNING before calling FYERS so interrupted executions remain visible.
  await env.MOTI_DB.prepare('INSERT INTO nifty_options_eod_runs (snapshot_date, ran_at, status, summary_json) VALUES (?1, ?2, ?3, ?4)').bind(snapshotDate, ranAt, 'running', JSON.stringify(summary)).run();

  const credentials = await env.MOTI_DB.prepare(
    'SELECT token_iv, token_ciphertext FROM fyers_credentials WHERE id = ?1'
  ).bind('primary').first();
  if (!credentials) throw new Error('FYERS is not connected; scheduled EOD capture skipped.');
  const accessToken = await decryptFyersToken(credentials.token_iv, credentials.token_ciphertext, env.FYERS_TOKEN_ENCRYPTION_KEY);
  const authHeaders = { Authorization: env.FYERS_APP_ID + ':' + accessToken };

  const baseUrl = new URL('https://api-t1.fyers.in/data/options-chain-v3');
  baseUrl.searchParams.set('symbol', 'NSE:NIFTY50-INDEX');
  baseUrl.searchParams.set('strikecount', '50');
  baseUrl.searchParams.set('greeks', '1');
  const discoveryResponse = await fyersRequest(env, baseUrl, authHeaders, 0, 'nifty-options-scanner');
  const discoveryBody = await discoveryResponse.json();
  if (!discoveryResponse.ok || discoveryBody.s !== 'ok' || !Array.isArray(discoveryBody.data?.expiryData)) {
    throw new Error(String(discoveryBody.message || 'FYERS expiry list unavailable for EOD capture.'));
  }
  const todayUtc = new Date(snapshotDate + 'T00:00:00Z');
  const expiryList = discoveryBody.data.expiryData.map(item => ({
    date: normalizeSwingDate(item.date),
    timestamp: String(item.expiry || '')
  })).filter(item => {
    if (!item.date || !/^\d{9,12}$/.test(item.timestamp)) return false;
    const expiryUtc = new Date(item.date + 'T00:00:00Z');
    const days = Math.round((expiryUtc.getTime() - todayUtc.getTime()) / 86400000);
    // Include every current/future expiry, including near-term expiries.
    // Do not cap the list: each expiry is fetched and stored independently below.
    return Number.isFinite(days) && days >= 0;
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (!expiryList.length) throw new Error('FYERS returned no current or future NIFTY expiries for EOD capture.');

  let spot = 0;
  try {
    const quoteUrl = new URL('https://api-t1.fyers.in/data/quotes');
    quoteUrl.searchParams.set('symbols', 'NSE:NIFTY50-INDEX');
    const quoteResponse = await fyersRequest(env, quoteUrl, authHeaders, 0, 'nifty-options-scanner');
    const quoteBody = await quoteResponse.json();
    const quote = (quoteBody.d || []).find(item => item.n === 'NSE:NIFTY50-INDEX' || item.v?.symbol === 'NSE:NIFTY50-INDEX');
    spot = Number(quote?.v?.lp || 0);
  } catch (error) {
    summary.errors.push('Spot quote: ' + String(error?.message || error));
  }

  for (const expiry of expiryList) {
    try {
      const chainUrl = new URL(baseUrl.toString());
      chainUrl.searchParams.set('timestamp', expiry.timestamp);
      const chainResponse = await fyersRequest(env, chainUrl, authHeaders, 0, 'nifty-options-scanner');
      const chainBody = await chainResponse.json();
      if (!chainResponse.ok || chainBody.s !== 'ok' || !Array.isArray(chainBody.data?.optionsChain)) {
        throw new Error(String(chainBody.message || 'Option-chain response incomplete.'));
      }
      const chainSpot = Number(chainBody.data.underlyingValue || 0);
      const expirySpot = spot > 0 ? spot : chainSpot;
      if (!(expirySpot > 0)) throw new Error('Valid NIFTY spot value unavailable.');
      const lotSize = await getNiftyOptionLotSize(expiry.date);
      if (!(lotSize > 0)) throw new Error('FYERS Symbol Master lot size unavailable; refusing incorrect OI/volume conversion.');
      const rows = chainBody.data.optionsChain.flatMap(item => {
        const type = String(item.option_type || '').toUpperCase();
        const strike = Number(item.strike_price || 0);
        const ltp = Number(item.ltp || 0);
        if (!['CE', 'PE'].includes(type) || !(strike > 0) || !(ltp > 0)) return [];
        return [{
          expiry: expiry.date, strike, type, ltp,
          oi: Math.round(Number(item.oi || 0) / lotSize),
          changeOi: Math.round(Number(item.oich || 0) / lotSize),
          volume: Math.round(Number(item.volume || 0) / lotSize),
          iv: Number(item.greeks?.iv || item.iv || 0) || undefined
        }];
      });
      if (!rows.length) throw new Error('No valid CE/PE option rows returned.');
      const updatedAt = new Date().toISOString();
      await env.MOTI_DB.prepare(
        'INSERT INTO nifty_options_history_by_expiry (snapshot_date, expiry_date, spot, data_json, updated_at, source, mixed_uploads) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(snapshot_date, expiry_date) DO UPDATE SET spot = excluded.spot, data_json = excluded.data_json, updated_at = excluded.updated_at, source = excluded.source, mixed_uploads = excluded.mixed_uploads'
      ).bind(snapshotDate, expiry.date, expirySpot, JSON.stringify(rows), updatedAt, 'FYERS EOD', 0).run();
      summary.expiriesSaved.push(expiry.date);
      summary.rowsSaved += rows.length;
    } catch (error) {
      summary.errors.push(expiry.date + ': ' + String(error?.message || error));
    }
  }
  summary.status = summary.expiriesSaved.length ? (summary.errors.length ? 'partial' : 'success') : 'failed';
  await env.MOTI_DB.prepare(
    'UPDATE nifty_options_eod_runs SET status = ?1, summary_json = ?2 WHERE snapshot_date = ?3 AND ran_at = ?4'
  ).bind(summary.status, JSON.stringify(summary), snapshotDate, ranAt).run();
  return summary;
}

async function pruneExpiredNiftyCsvSnapshots(env, now = new Date()) {
  if (!env.MOTI_DB) throw new Error('MOTI_DB binding is missing.');
  await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS moti_scanner_data (scanner TEXT PRIMARY KEY NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
  const stored = await env.MOTI_DB.prepare("SELECT data_json FROM moti_scanner_data WHERE scanner = 'nifty-options-csv'").first();
  if (!stored?.data_json) return { deleted: 0, remaining: 0 };
  const snapshots = JSON.parse(stored.data_json);
  if (!Array.isArray(snapshots)) throw new Error('NIFTY CSV history is not an array; retention cleanup cancelled.');
  const indiaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const cutoff = new Date(indiaToday + 'T00:00:00Z');
  cutoff.setUTCDate(cutoff.getUTCDate() - 10);
  const cutoffDate = cutoff.toISOString().slice(0, 10);
  const retained = [];
  let deleted = 0;
  for (const snapshot of snapshots) {
    const expiryDate = normalizeSwingDate(snapshot?.expiry || snapshot?.rows?.find(row => row?.expiry)?.expiry || '');
    if (expiryDate && expiryDate <= cutoffDate) deleted++;
    else retained.push(snapshot);
  }
  if (deleted) {
    const updatedAt = now.toISOString();
    if (retained.length) {
      const json = JSON.stringify(retained);
      if (new TextEncoder().encode(json).byteLength > 5 * 1024 * 1024) throw new Error('Retained NIFTY CSV history exceeds 5 MB; cleanup cancelled.');
      await env.MOTI_DB.prepare("UPDATE moti_scanner_data SET data_json = ?1, updated_at = ?2 WHERE scanner = 'nifty-options-csv'").bind(json, updatedAt).run();
    } else {
      await env.MOTI_DB.prepare("DELETE FROM moti_scanner_data WHERE scanner = 'nifty-options-csv'").run();
    }
  }
  return { deleted, remaining: retained.length, cutoffDate };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const requestOrigin = request.headers.get('Origin') || '';
    const origin = requestOrigin && isAllowedOrigin(requestOrigin, env) ? requestOrigin : 'https://moti-money-tracking.pages.dev';

    if (request.method === 'OPTIONS') {
      if (requestOrigin && !isAllowedOrigin(requestOrigin, env)) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'access-control-allow-headers': 'content-type, authorization, x-finova-feature',
          'access-control-max-age': '86400',
          'vary': 'Origin',
        },
      });
    }

    if (requestOrigin && !isAllowedOrigin(requestOrigin, env)) {
      return response({ error: 'Origin not allowed' }, 403, origin);
    }

    if (url.pathname === '/api/nse-industry-map' && request.method === 'GET') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        const result = await getNseIndustryMap();
        return response({ sectorBySymbol: result.map, source: 'NSE India index constituent CSV industry field', fetchedAt: new Date(result.fetchedAt).toISOString(), classification: 'Industry label from official NSE constituent files; symbols outside covered indices remain unclassified.' }, 200, origin);
      } catch (error) {
        return response({ error: 'NSE industry classification unavailable.', details: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      if (!env.MOTI_DB) return response({ status: 'degraded', service: 'MOTI Cloud Storage', d1: 'missing_binding' }, 503, origin);
      try {
        await env.MOTI_DB.prepare('SELECT 1 AS ok').first();
        return response({ status: 'ok', service: 'MOTI Cloud Storage', d1: 'connected' }, 200, origin);
      } catch (error) {
        console.error('D1 health check failed:', error);
        return response({ status: 'degraded', service: 'MOTI Cloud Storage', d1: 'query_failed' }, 503, origin);
      }
    }

    if (url.pathname === '/api/auth/pin' && request.method === 'POST') {
      return await authenticatePin(request, env, origin);
    }

    if (url.pathname === '/api/nifty-futures-eod' && ['GET', 'PUT'].includes(request.method)) {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      if (!env.MOTI_DB) return response({ error: 'Cloud database is unavailable.' }, 503, origin);
      try {
        await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_futures_eod (
          trade_date TEXT PRIMARY KEY, expiry_date TEXT NOT NULL, close_price REAL NOT NULL,
          updated_at TEXT NOT NULL, source TEXT NOT NULL
        )`).run();
        if (request.method === 'GET') {
          const latest = await env.MOTI_DB.prepare('SELECT trade_date, expiry_date, close_price, updated_at, source FROM nifty_futures_eod ORDER BY trade_date DESC LIMIT 1').first();
          return response({ data: latest ? { tradeDate: latest.trade_date, expiry: latest.expiry_date, price: Number(latest.close_price), updatedAt: latest.updated_at, source: latest.source } : null }, 200, origin);
        }
        const payload = await request.json().catch(() => null);
        const data = payload?.data;
        const tradeDate = String(data?.tradeDate || '');
        const expiry = String(data?.expiry || '');
        const price = Number(data?.price);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !(Number.isFinite(price) && price > 0) || expiry < tradeDate) {
          return response({ error: 'Invalid NIFTY Futures EOD data. Trade date, expiry and positive close price are required.' }, 400, origin);
        }
        const updatedAt = new Date().toISOString();
        await env.MOTI_DB.prepare('INSERT INTO nifty_futures_eod (trade_date, expiry_date, close_price, updated_at, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(trade_date) DO UPDATE SET expiry_date=excluded.expiry_date, close_price=excluded.close_price, updated_at=excluded.updated_at, source=excluded.source')
          .bind(tradeDate, expiry, price, updatedAt, 'MANUAL NSE F&O BHAVCOPY CSV UPLOAD').run();
        return response({ ok: true, data: { tradeDate, expiry, price, updatedAt, source: 'MANUAL NSE F&O BHAVCOPY CSV UPLOAD' } }, 200, origin);
      } catch (error) { return response({ error: String(error?.message || error) }, 500, origin); }
    }

    if (url.pathname === '/api/nifty-eod-status' && request.method === 'GET') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        if (!env.MOTI_DB) return response({ error: 'Cloud database is unavailable.' }, 503, origin);
        await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_options_eod_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_date TEXT NOT NULL,
          ran_at TEXT NOT NULL, status TEXT NOT NULL, summary_json TEXT NOT NULL
        )`).run();
        await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_options_history_by_expiry (
          snapshot_date TEXT NOT NULL, expiry_date TEXT NOT NULL, spot REAL NOT NULL,
          data_json TEXT NOT NULL, updated_at TEXT NOT NULL, source TEXT,
          PRIMARY KEY (snapshot_date, expiry_date)
        )`).run();
        const latestRun = await env.MOTI_DB.prepare(
          'SELECT snapshot_date, ran_at, status, summary_json FROM nifty_options_eod_runs ORDER BY id DESC LIMIT 1'
        ).first();
        const latestSaved = await env.MOTI_DB.prepare(
          'SELECT snapshot_date, COUNT(*) AS expiries_saved, MAX(updated_at) AS updated_at FROM nifty_options_history_by_expiry GROUP BY snapshot_date ORDER BY snapshot_date DESC LIMIT 1'
        ).first();
        let summary = null;
        if (latestRun?.summary_json) {
          try { summary = JSON.parse(latestRun.summary_json); }
          catch { summary = { errors: ['Saved EOD run summary is invalid JSON.'] }; }
        }
        return response({
          latestRun: latestRun ? { snapshotDate: latestRun.snapshot_date, ranAt: latestRun.ran_at, status: latestRun.status, summary } : null,
          latestSaved: latestSaved ? { snapshotDate: latestSaved.snapshot_date, expiriesSaved: Number(latestSaved.expiries_saved || 0), updatedAt: latestSaved.updated_at } : null
        }, 200, origin);
      } catch (error) {
        return response({ error: String(error?.message || error) }, 500, origin);
      }
    }

    if (url.pathname === '/api/nifty-pattern-status' && request.method === 'GET') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS moti_scanner_data (scanner TEXT PRIMARY KEY NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
        await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS nifty_pattern_refresh_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL, status TEXT NOT NULL, candle_count INTEGER NOT NULL, last_updated_at TEXT)').run();
        const stored = await env.MOTI_DB.prepare("SELECT data_json, updated_at FROM moti_scanner_data WHERE scanner = 'nifty-chart-patterns'").first();
        const latest = await env.MOTI_DB.prepare('SELECT ran_at, status, candle_count, last_updated_at FROM nifty_pattern_refresh_runs ORDER BY id DESC LIMIT 1').first();
        const history = await env.MOTI_DB.prepare('SELECT ran_at, status, candle_count FROM nifty_pattern_refresh_runs ORDER BY id DESC LIMIT 10').all();
        const candles = stored?.data_json ? JSON.parse(stored.data_json) : [];
        const validCandles = Array.isArray(candles) ? candles.filter(row => row && /^\d{4}-\d{2}-\d{2}$/.test(String(row.date || '')) && [row.open, row.high, row.low, row.close].every(value => Number.isFinite(Number(value)))) : [];
        return response({
          status: validCandles.length ? 'ready' : 'data_missing',
          candleCount: validCandles.length,
          firstDate: validCandles.length ? validCandles[0].date : null,
          lastDate: validCandles.length ? validCandles[validCandles.length - 1].date : null,
          lastUploadAt: stored?.updated_at || null,
          latestRun: latest ? { ranAt: latest.ran_at, status: latest.status, candleCount: Number(latest.candle_count || 0), lastUpdatedAt: latest.last_updated_at } : null,
          history: (history.results || []).map(row => ({ ranAt: row.ran_at, status: row.status, candleCount: Number(row.candle_count || 0) })),
          nextRun: 'Weekdays at 17:00 IST',
          source: 'User-uploaded NIFTY OHLC CSV only; scheduled job does not fetch market data.'
        }, 200, origin);
      } catch (error) { return response({ error: String(error?.message || error) }, 500, origin); }
    }

    if (url.pathname === '/api/nifty-pattern-check' && request.method === 'POST') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS moti_scanner_data (scanner TEXT PRIMARY KEY NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
        await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS nifty_pattern_refresh_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL, status TEXT NOT NULL, candle_count INTEGER NOT NULL, last_updated_at TEXT)').run();
        const stored = await env.MOTI_DB.prepare("SELECT data_json, updated_at FROM moti_scanner_data WHERE scanner = 'nifty-chart-patterns'").first();
        const candles = stored?.data_json ? JSON.parse(stored.data_json) : [];
        const validCount = Array.isArray(candles) ? candles.filter(row => row && /^\d{4}-\d{2}-\d{2}$/.test(String(row.date || '')) && [row.open, row.high, row.low, row.close].every(value => Number.isFinite(Number(value)))).length : 0;
        const status = validCount ? 'ready' : 'data_missing';
        const ranAt = new Date().toISOString();
        await env.MOTI_DB.prepare('INSERT INTO nifty_pattern_refresh_runs (ran_at, status, candle_count, last_updated_at) VALUES (?1, ?2, ?3, ?4)')
          .bind(ranAt, status, validCount, stored?.updated_at || null).run();
        return response({ status, candleCount: validCount, ranAt, message: validCount ? 'Saved OHLC history checked. Pattern calculations run in the NIFTY Chart Pattern Scanner.' : 'Data Missing: upload a valid NIFTY OHLC CSV first.' }, 200, origin);
      } catch (error) { return response({ error: String(error?.message || error) }, 500, origin); }
    }

    if (url.pathname === '/api/nse-historical-backfill' && request.method === 'POST') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        let range = {};
        try { range = await request.json(); } catch { return response({ error: 'Provide startDate and endDate.' }, 400, origin); }
        const startDate = String(range?.startDate || '');
        const endDate = String(range?.endDate || '');
        if (!/^2026-\d{2}-\d{2}$/.test(startDate) || !/^2026-\d{2}-\d{2}$/.test(endDate)) {
          return response({ error: 'Invalid historical import date range.' }, 400, origin);
        }
        const start = new Date(startDate + 'T00:00:00Z');
        const end = new Date(endDate + 'T00:00:00Z');
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end || (end - start) / 86400000 > 6) {
          return response({ error: 'Historical import batches are limited to 7 calendar days.' }, 400, origin);
        }
        const summary = await runWeeklyNseImport(env, { startDate, endDate, skipRetention: true });
        return response({ status: summary.errors.length || summary.rowsImported === 0 ? 'warning' : 'success', lastRunAt: new Date().toISOString(), summary }, 200, origin);
      } catch (error) {
        return response({ status: 'error', error: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/technical-wealth-backfill' && request.method === 'POST') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        const range = await request.json();
        const startDate = String(range?.startDate || '');
        const endDate = String(range?.endDate || '');
        if (!/^2026-\d{2}-\d{2}$/.test(startDate) || !/^2026-\d{2}-\d{2}$/.test(endDate)) return response({ error: 'Invalid 2026 date range.' }, 400, origin);
        const start = new Date(startDate + 'T00:00:00Z'); const end = new Date(endDate + 'T00:00:00Z');
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end || (end - start) / 86400000 > 6) return response({ error: 'Batches are limited to 7 calendar days.' }, 400, origin);
        const summary = await runWeeklyNseImport(env, { startDate, endDate, skipRetention: true, targetScanner: 'technical-wealth' });
        return response({ status: summary.errors.length || summary.rowsImported === 0 ? 'warning' : 'success', summary }, 200, origin);
      } catch (error) { return response({ status: 'error', error: String(error?.message || error) }, 502, origin); }
    }

    if (url.pathname === '/api/nse-weekly-import' && request.method === 'POST') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) {
        return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      }
      try {
        const summary = await runWeeklyNseImport(env, { period: 'current-day' });
        return response({ status: summary.errors.length ? 'warning' : 'success', lastRunAt: new Date().toISOString(), summary }, 200, origin);
      } catch (error) {
        const message = String(error?.message || error);
        try {
          await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS moti_nse_weekly_import_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL, summary_json TEXT NOT NULL)').run();
          await env.MOTI_DB.prepare('INSERT INTO moti_nse_weekly_import_log (ran_at, summary_json) VALUES (?1, ?2)').bind(new Date().toISOString(), JSON.stringify({ errors: [message], datesImported: [], rowsImported: 0 })).run();
        } catch (logError) { console.error('NSE manual import status logging failed:', logError); }
        return response({ status: 'error', error: message }, 502, origin);
      }
    }


    if (url.pathname === '/api/nse-weekly-status' && request.method === 'GET') {
      try {
        await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS moti_nse_weekly_import_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ran_at TEXT NOT NULL, summary_json TEXT NOT NULL)').run();
        const latest = await env.MOTI_DB.prepare('SELECT ran_at, summary_json FROM moti_nse_weekly_import_log ORDER BY id DESC LIMIT 1').first();
        let summary = null;
        if (latest?.summary_json) { try { summary = JSON.parse(latest.summary_json); } catch { summary = { errors: ['Saved import summary is invalid JSON'] }; } }
        // Compute today's calendar date in India locally for weekly progress.
        const indiaToday = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(new Date());
        const [year, month, day] = indiaToday.split('-').map(Number);
        const todayUtc = new Date(Date.UTC(year, month - 1, day));
        if (summary) {
          const imported = new Set(Array.isArray(summary.datesImported) ? summary.datesImported : []);
          const weekStart = new Date(todayUtc);
          weekStart.setDate(todayUtc.getDate() - ((todayUtc.getDay() + 6) % 7));
          const weekDates = Array.from({ length: 5 }, (_, i) => {
            const d = new Date(weekStart);
            d.setDate(weekStart.getDate() + i);
            return d.toISOString().slice(0, 10);
          });
          summary.weeklyProgress = weekDates.filter(day => imported.has(day)).length;
        }
        return response({ status: summary?.errors?.length ? 'warning' : latest ? 'success' : 'pending', lastRunAt: latest?.ran_at || null, automation: 'manual-only', summary }, 200, origin);
      } catch (error) { return response({ status: 'error', error: String(error?.message || error) }, 500, origin); }
    }


    // FYERS OAuth callback is public by design: FYERS redirects the browser here.
    // A short-lived, single-use state value protects this route against CSRF.
    if (url.pathname === '/api/fyers/callback' && request.method === 'GET') {
      const authCode = url.searchParams.get('auth_code') || '';
      const state = url.searchParams.get('state') || '';
      if (!authCode || !state || !env.FYERS_APP_ID || !env.FYERS_APP_SECRET || !env.FYERS_TOKEN_ENCRYPTION_KEY || !env.FYERS_REDIRECT_URI) {
        return response({ error: 'FYERS callback configuration or authorization response is incomplete.' }, 400, origin);
      }
      try {
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS fyers_oauth_state (
            state TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL
          )
        `).run();
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS fyers_credentials (
            id TEXT PRIMARY KEY,
            token_iv TEXT NOT NULL,
            token_ciphertext TEXT NOT NULL,
            connected_at TEXT NOT NULL
          )
        `).run();
        const stateRow = await env.MOTI_DB.prepare(
          'SELECT state, created_at FROM fyers_oauth_state WHERE state = ?1'
        ).bind(state).first();
        await env.MOTI_DB.prepare('DELETE FROM fyers_oauth_state WHERE state = ?1').bind(state).run();
        const nowSeconds = Math.floor(Date.now() / 1000);
        if (!stateRow || nowSeconds - Number(stateRow.created_at) > 600 || nowSeconds < Number(stateRow.created_at)) {
          return response({ error: 'FYERS login session expired. Start Connect again from MOTI.' }, 400, origin);
        }
        const appIdHashBytes = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(env.FYERS_APP_ID + ':' + env.FYERS_APP_SECRET)
        );
        const appIdHash = Array.from(new Uint8Array(appIdHashBytes), b => b.toString(16).padStart(2, '0')).join('');
        const tokenResponse = await fetch('https://api-t1.fyers.in/api/v3/validate-authcode', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ grant_type: 'authorization_code', appIdHash, code: authCode })
        });
        const tokenResult = await tokenResponse.json();
        if (!tokenResponse.ok || tokenResult.s !== 'ok' || !tokenResult.access_token) {
          return response({ error: 'FYERS authorization failed. Please retry Connect.', details: tokenResult.message || tokenResult.code || 'Token exchange failed' }, 502, origin);
        }
        const encrypted = await encryptFyersToken(tokenResult.access_token, env.FYERS_TOKEN_ENCRYPTION_KEY);
        await env.MOTI_DB.prepare(
          'INSERT INTO fyers_credentials (id, token_iv, token_ciphertext, connected_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET token_iv = excluded.token_iv, token_ciphertext = excluded.token_ciphertext, connected_at = excluded.connected_at'
        ).bind('primary', encrypted.iv, encrypted.ciphertext, new Date().toISOString()).run();
        return response({ ok: true, message: 'FYERS connected. You can return to MOTI.' }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to complete FYERS connection.', details: String(error?.message || error) }, 500, origin);
      }
    }

    const authorizedUserId = await authorizeFinovaUser(request, env);
    if (!authorizedUserId) {
      return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
    }

    if (url.pathname === '/api/fundamentals/source-check' && request.method === 'GET') {
      const sourceUrl = new URL('https://www.nseindia.com/api/integrated-filing-results');
      sourceUrl.searchParams.set('index', 'equities');
      sourceUrl.searchParams.set('type', 'Integrated Filing- Financials');
      sourceUrl.searchParams.set('page', '1');
      sourceUrl.searchParams.set('size', '2');
      sourceUrl.searchParams.set('period_ended', 'all');
      try {
        const upstream = await fetch(sourceUrl.toString(), {
          headers: {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'accept': 'application/json, text/plain, */*',
            'referer': 'https://www.nseindia.com/companies-listing/corporate-integrated-filing',
            'accept-language': 'en-IN,en;q=0.9'
          },
          cf: { cacheTtl: 0 }
        });
        const contentType = upstream.headers.get('content-type') || '';
        const body = await upstream.text();
        let parsed = null;
        if (contentType.includes('json') || body.trim().startsWith('{')) {
          try { parsed = JSON.parse(body); } catch { parsed = null; }
        }
        const records = Array.isArray(parsed?.data) ? parsed.data : [];
        const sample = records[0] || null;
        const xbrlUrl = sample?.xbrl || sample?.xbrlFile || sample?.attachmentFile || null;
        const isValidFeed = upstream.ok && parsed && Array.isArray(parsed.data) && Number.isFinite(Number(parsed.totalCount));
        return response({
          ok: Boolean(isValidFeed),
          source: 'NSE Integrated Filing - Financials',
          endpoint: sourceUrl.origin + sourceUrl.pathname,
          httpStatus: upstream.status,
          contentType,
          feedReachable: Boolean(isValidFeed),
          totalCount: isValidFeed ? Number(parsed.totalCount) : null,
          sampleCount: records.length,
          sampleFields: sample && typeof sample === 'object' ? Object.keys(sample).slice(0, 30) : [],
          sampleHasXbrlUrl: Boolean(xbrlUrl),
          checkedAt: new Date().toISOString(),
          note: isValidFeed ? 'Metadata feed returned valid JSON. No filings or metrics were saved.' : 'NSE did not return the expected JSON feed. This can indicate bot protection, a changed endpoint, or an upstream error; no data was saved.',
          responsePreview: isValidFeed ? undefined : body.slice(0, 240).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
        }, isValidFeed ? 200 : 502, origin);
      } catch (error) {
        return response({
          ok: false,
          source: 'NSE Integrated Filing - Financials',
          feedReachable: false,
          checkedAt: new Date().toISOString(),
          error: String(error?.message || error),
          note: 'Connectivity check failed. No data was saved.'
        }, 502, origin);
      }
    }

    if (url.pathname === '/api/fundamentals/filing-preview' && request.method === 'GET') {
      const sourceUrl = new URL('https://www.nseindia.com/api/integrated-filing-results');
      sourceUrl.searchParams.set('index', 'equities');
      sourceUrl.searchParams.set('type', 'Integrated Filing- Financials');
      sourceUrl.searchParams.set('page', '1');
      sourceUrl.searchParams.set('size', '10');
      sourceUrl.searchParams.set('period_ended', 'all');
      try {
        const upstream = await fetch(sourceUrl.toString(), {
          headers: {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'accept': 'application/json, text/plain, */*',
            'referer': 'https://www.nseindia.com/companies-listing/corporate-integrated-filing',
            'accept-language': 'en-IN,en;q=0.9'
          },
          cf: { cacheTtl: 0 }
        });
        const parsed = await upstream.json().catch(() => null);
        if (!upstream.ok || !Array.isArray(parsed?.data)) {
          return response({ ok: false, error: 'NSE filing metadata unavailable.', httpStatus: upstream.status, checkedAt: new Date().toISOString() }, 502, origin);
        }
        const filings = parsed.data.slice(0, 10).map((row) => {
          const pick = (...keys) => {
            for (const key of keys) {
              const found = Object.keys(row || {}).find((name) => name.toLowerCase() === key.toLowerCase());
              if (found && row[found] !== null && row[found] !== undefined && String(row[found]).trim() !== '') return row[found];
            }
            return null;
          };
          const asUrl = (value) => {
            if (value && typeof value === 'object') value = value.url || value.href || value.uri || value.fileUrl || value.path || null;
            if (typeof value !== 'string' || !value.trim()) return null;
            const candidate = value.trim().replace(/&amp;/g, '&');
            if (/^(null|undefined|na|n\/a)$/i.test(candidate)) return null;
            if (!/^(https?:\/\/|\/)/i.test(candidate)) return null;
            try {
              const resolved = new URL(candidate, 'https://www.nseindia.com');
              const host = resolved.hostname.toLowerCase();
              if (!(host === 'nseindia.com' || host.endsWith('.nseindia.com') || host === 'nseindia.in' || host.endsWith('.nseindia.in'))) return null;
              return resolved.toString();
            } catch { return null; }
          };
          // Prefer the human-readable iXBRL HTML page; fall back to raw XBRL XML.
          const xbrlValue = pick('ixbrl', 'ixbrl_url', 'ixbrlFile', 'xbrl', 'xbrl_url', 'xbrlFile');
          const pdfValue = pick('pdf_attach', 'pdfAttach', 'pdf_url');
          const xbrlUrl = asUrl(xbrlValue);
          const pdfUrl = asUrl(pdfValue);
          return {
            symbol: pick('symbol'),
            companyName: pick('cmName', 'smName'),
            periodEnd: pick('qe_Date'),
            filingType: pick('type', 'type_Sub'),
            audited: pick('audited'),
            consolidated: pick('consolidated'),
            filedAt: pick('broadcast_Date', 'creation_Date'),
            revisedAt: pick('revised_Date'),
            revisionRemark: pick('revision_Remark'),
            xbrlUrl,
            hasXbrl: Boolean(xbrlUrl),
            pdfUrl,
            urlFieldDiagnostics: {
              xbrl: { type: typeof xbrlValue, value: typeof xbrlValue === 'string' ? xbrlValue.slice(0, 280) : xbrlValue ? '[object]' : null },
              ixbrl: { type: typeof pick('ixbrl'), value: typeof pick('ixbrl') === 'string' ? pick('ixbrl').slice(0, 280) : pick('ixbrl') ? '[object]' : null },
              pdf_attach: { type: typeof pdfValue, value: typeof pdfValue === 'string' ? pdfValue.slice(0, 280) : pdfValue ? '[object]' : null }
            }
          };
        });
        return response({ ok: true, readOnly: true, totalCount: Number(parsed.totalCount || 0), sampleCount: filings.length, filings, checkedAt: new Date().toISOString(), note: 'Preview only. No filing documents or metrics were saved.' }, 200, origin);
      } catch (error) {
        return response({ ok: false, error: 'Unable to preview NSE filings.', details: String(error?.message || error), checkedAt: new Date().toISOString() }, 502, origin);
      }
    }

    if (url.pathname === '/api/fundamentals/filing-inspect' && request.method === 'GET') {
      const requestedSymbol = String(url.searchParams.get('symbol') || '').trim().toUpperCase();
      if (!/^[A-Z0-9&.-]{1,30}$/.test(requestedSymbol)) {
        return response({ ok: false, error: 'Pass a valid NSE symbol, e.g. KSOILS.' }, 400, origin);
      }
      try {
        const headers = {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'accept': 'application/json, text/plain, */*',
          'referer': 'https://www.nseindia.com/companies-listing/corporate-integrated-filing',
          'accept-language': 'en-IN,en;q=0.9'
        };
        // Use NSE's native symbol filter instead of scanning market-wide pages.
        const feedUrl = new URL('https://www.nseindia.com/api/integrated-filing-results');
        feedUrl.searchParams.set('index', 'equities');
        feedUrl.searchParams.set('symbol', requestedSymbol);
        feedUrl.searchParams.set('type', 'Integrated Filing- Financials');
        feedUrl.searchParams.set('page', '1');
        feedUrl.searchParams.set('size', '100');
        feedUrl.searchParams.set('period_ended', 'all');
        const feedResponse = await fetch(feedUrl.toString(), { headers, cf: { cacheTtl: 0 } });
        const feed = await feedResponse.json().catch(() => null);
        if (!feedResponse.ok || !Array.isArray(feed?.data)) {
          return response({ ok: false, error: 'NSE filing feed unavailable for the requested symbol.', httpStatus: feedResponse.status, symbol: requestedSymbol }, 502, origin);
        }
        const totalCount = Number(feed.totalCount || 0);
        const filing = feed.data.find(row => String(row.symbol || '').trim().toUpperCase() === requestedSymbol) || null;
        if (!filing) return response({ ok: false, error: totalCount ? 'NSE returned filing records, but none matched the requested symbol.' : 'NSE returned no financial filings for this symbol.', symbol: requestedSymbol, totalCount, readOnly: true }, 404, origin);
        const rawUrl = filing.ixbrl || filing.xbrl || filing.ixbrlFile || filing.xbrlFile;
        if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
          return response({ ok: false, error: 'NSE filing has no iXBRL/XBRL document URL.', symbol: requestedSymbol }, 404, origin);
        }
        const documentUrl = new URL(rawUrl.trim(), 'https://www.nseindia.com');
        const host = documentUrl.hostname.toLowerCase();
        if (!(host === 'nseindia.com' || host.endsWith('.nseindia.com') || host === 'nseindia.in' || host.endsWith('.nseindia.in')) ||
            !documentUrl.pathname.startsWith('/corporate/ixbrl/')) {
          return response({ ok: false, error: 'NSE document URL failed the archive-host/path safety check.' }, 400, origin);
        }
        const documentResponse = await fetch(documentUrl.toString(), { headers, cf: { cacheTtl: 0 } });
        if (!documentResponse.ok) {
          return response({ ok: false, error: 'NSE XBRL document fetch failed.', httpStatus: documentResponse.status, symbol: requestedSymbol }, 502, origin);
        }
        const html = await documentResponse.text();
        const byteLength = new TextEncoder().encode(html).byteLength;
        if (byteLength > 8 * 1024 * 1024) return response({ ok: false, error: 'NSE XBRL document exceeds the 8 MB inspection limit.', byteLength }, 413, origin);
        const decodeText = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/\s+/g, ' ').trim();
        const attrs = raw => {
          const out = {};
          const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
          let match;
          while ((match = re.exec(raw))) out[match[1].toLowerCase()] = match[2] ?? match[3] ?? '';
          return out;
        };
        const contexts = [];
        const contextRe = /<(?:[\w.-]+:)?context\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?context\s*>/gi;
        let contextMatch;
        while ((contextMatch = contextRe.exec(html)) && contexts.length < 250) {
          const a = attrs(contextMatch[1]), body = contextMatch[2];
          const period = body.match(/<(?:[\w.-]+:)?(instant|startdate|enddate)\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?\1\s*>/i);
          const identifier = body.match(/<(?:[\w.-]+:)?identifier\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?identifier\s*>/i);
          contexts.push({ id: a.id || null, periodType: period?.[1]?.toLowerCase() || null, periodDate: period ? decodeText(period[2]) : null, entity: identifier ? decodeText(identifier[1]) : null });
        }
        const facts = [];
        const factRe = /<ix:(nonfraction|nonnumeric|fraction)\b([^>]*)>([\s\S]*?)<\/ix:\1\s*>/gi;
        let factMatch;
        while ((factMatch = factRe.exec(html)) && facts.length < 12000) {
          const a = attrs(factMatch[2]);
          const tag = a.name || null;
          if (!tag) continue;
          let value = decodeText(factMatch[3]);
          if (factMatch[1].toLowerCase() === 'nonfraction') {
            const numericText = value.replace(/,/g, '').replace(/[₹$€£%\s]/g, '');
            let numeric = Number(numericText);
            if (!Number.isFinite(numeric)) {
              const paren = numericText.match(/^\((.*)\)$/);
              if (paren) numeric = -Number(paren[1]);
            }
            if (Number.isFinite(numeric)) {
              numeric *= Math.pow(10, Number(a.scale || 0));
              if (a.sign === '-') numeric *= -1;
              value = Number.isFinite(numeric) ? numeric : value;
            }
          }
          facts.push({ tag, contextRef: a.contextref || null, unitRef: a.unitref || null, scale: a.scale || null, decimals: a.decimals || null, value });
        }
        const relevant = facts.filter(f => /revenue|income|expense|profit|loss|eps|earningpershare|asset|borrow|debt|cashflow|equity|operatingmargin|currentratio|interestcoverage/i.test(f.tag));
        const uniqueTags = Array.from(new Set(facts.map(f => f.tag)));
        const taxonomyMatch = html.match(/(?:schemaRef|href)\s*=\s*["']([^"']+\.xsd(?:\?[^"']*)?)["']/i);
        const markerCounts = Object.fromEntries(['nonfraction','nonnumeric','fraction','context','ix:','nonFraction','ixbrl','xbrl','schemaRef'].map(marker => [marker, (html.match(new RegExp(marker, 'gi')) || []).length]));
        const snippets = {};
        for (const marker of ['nonfraction','nonnumeric','context','ix:','ixbrl','xbrl']) {
          const at = html.toLowerCase().indexOf(marker.toLowerCase());
          if (at >= 0) snippets[marker] = html.slice(Math.max(0, at - 220), Math.min(html.length, at + 650)).replace(/\s+/g, ' ').slice(0, 900);
        }
        const tableSamples = [];
        const tableRe = /<table\b([^>]*)>([\s\S]*?)<\/table\s*>/gi;
        let tableMatch;
        while ((tableMatch = tableRe.exec(html)) && tableSamples.length < 12) {
          const tableAttrs = attrs(tableMatch[1]);
          const rows = [];
          const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
          let rowMatch;
          while ((rowMatch = rowRe.exec(tableMatch[2])) && rows.length < 12) {
            const cells = [];
            const cellRe = /<(?:td|th)\b([^>]*)>([\s\S]*?)<\/(?:td|th)\s*>/gi;
            let cellMatch;
            while ((cellMatch = cellRe.exec(rowMatch[1])) && cells.length < 16) {
              const cellAttrs = attrs(cellMatch[1]);
              const textValue = decodeText(cellMatch[2]);
              if (textValue) cells.push({ text: textValue.slice(0, 240), colspan: cellAttrs.colspan || null, rowspan: cellAttrs.rowspan || null });
            }
            if (cells.length) rows.push(cells);
          }
          tableSamples.push({ id: tableAttrs.id || null, className: tableAttrs.class || null, rows });
        }
        const financialRows = [];
        const allTableRe = /<table\b([^>]*)>([\s\S]*?)<\/table\s*>/gi;
        let allTableMatch, tableIndex = 0;
        const parseFinancialNumber = raw => {
          const value = decodeText(raw).replace(/[₹$€£]/g, '').replace(/,/g, '').replace(/%/g, '').trim();
          if (!value || /^(?:-|—|NA|N\/?A)$/i.test(value)) return null;
          const paren = value.match(/^\((.*)\)$/);
          const number = Number(paren ? paren[1] : value);
          return Number.isFinite(number) ? (paren ? -number : number) : null;
        };
        while ((allTableMatch = allTableRe.exec(html)) && tableIndex < 100) {
          const tableAttrs = attrs(allTableMatch[1]);
          const tableClass = String(tableAttrs.class || '').toLowerCase();
          const rowReAll = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
          let rowMatchAll;
          while ((rowMatchAll = rowReAll.exec(allTableMatch[2])) && financialRows.length < 300) {
            const cells = [];
            const cellReAll = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)\s*>/gi;
            let cellMatchAll;
            while ((cellMatchAll = cellReAll.exec(rowMatchAll[1])) && cells.length < 20) cells.push(decodeText(cellMatchAll[1]));
            if (!cells.length) continue;
            // NSE XHTML often puts a serial number in the first cell. Ignore it:
            // the first descriptive cell is the label; numeric values follow it.
            const labelIndex = cells.findIndex(value => value && parseFinancialNumber(value) === null && !/^\(?[a-z]\)?$/i.test(value));
            if (labelIndex < 0) continue;
            const label = cells[labelIndex].replace(/\s+/g, ' ').trim();
            const valueCells = cells.slice(labelIndex + 1);
            const numbers = valueCells.map(parseFinancialNumber).filter(value => value !== null);
            if (numbers.length && /revenue|income|expense|material|purchase|profit|loss|earning|eps|asset|liabilit|borrow|debt|equity|cash|receivable|inventory|depreciation|finance cost|tax|dividend|capital|reserve|margin|ratio|turnover|sales/i.test(label)) {
              financialRows.push({ tableIndex, tableClass, label: label.slice(0, 220), cells: cells.slice(0, 12), numericValues: numbers.slice(0, 8) });
            }
          }
          tableIndex++;
        }
        const plainDocumentText = decodeText(html).replace(/\s+/g, ' ').trim();
        // NSE legacy XHTML states the unit as "Amount in (Lakhs)" in decoded table text.
        const unitPatterns = [
          /amounts?\s+in\s*\(?\s*(lakhs?|millions?|crores?)\s*\)?/i,
          /(?:₹|rs\.?|inr)\s*(?:in\s*)?\(?\s*(lakhs?|millions?|crores?)\b/i,
          /\b(lakhs?|millions?|crores?)\s*(?:of\s+)?(?:rupees|inr)\b/i
        ];
        let amountUnitHint = null;
        let amountUnitEvidence = null;
        for (const pattern of unitPatterns) {
          const match = plainDocumentText.match(pattern);
          if (match) {
            amountUnitHint = match[1].toLowerCase().replace(/s$/, '');
            amountUnitEvidence = plainDocumentText.slice(Math.max(0, match.index - 100), Math.min(plainDocumentText.length, match.index + match[0].length + 100));
            break;
          }
        }
        const unitEvidenceCandidates = [];
        const unitEvidenceRe = /(?:amounts?\s+in|rupees?\s+in|\b(?:inr|rs\.?|₹)\s*(?:in\s*)?|\b(?:lakhs?|millions?|crores?)\b|\b(?:rupees|indian rupees)\b)/gi;
        let unitEvidenceMatch;
        while ((unitEvidenceMatch = unitEvidenceRe.exec(plainDocumentText)) && unitEvidenceCandidates.length < 20) {
          const excerpt = plainDocumentText.slice(Math.max(0, unitEvidenceMatch.index - 100), Math.min(plainDocumentText.length, unitEvidenceMatch.index + unitEvidenceMatch[0].length + 140)).trim();
          if (!unitEvidenceCandidates.includes(excerpt)) unitEvidenceCandidates.push(excerpt);
        }
        const periodEvidenceCandidates = [];
        const periodEvidenceRe = /(?:quarter ended|three months ended|six months ended|nine months ended|year ended|half year ended|year to date|corresponding period|previous year|current year|30[- ]sep(?:tember)?[- ]2026|30[- ]sep(?:tember)?[- ]2025)/gi;
        let periodEvidenceMatch;
        while ((periodEvidenceMatch = periodEvidenceRe.exec(plainDocumentText)) && periodEvidenceCandidates.length < 20) {
          const excerpt = plainDocumentText.slice(Math.max(0, periodEvidenceMatch.index - 100), Math.min(plainDocumentText.length, periodEvidenceMatch.index + periodEvidenceMatch[0].length + 140)).trim();
          if (!periodEvidenceCandidates.includes(excerpt)) periodEvidenceCandidates.push(excerpt);
        }
        return response({
          ok: true,
          readOnly: true,
          symbol: requestedSymbol,
          companyName: filing.cmName || filing.smName || null,
          periodEnd: filing.qe_Date || null,
          filingBasis: filing.consolidated || null,
          audited: filing.audited || null,
          filingUrl: documentUrl.toString(),
          documentHttpStatus: documentResponse.status,
          contentType: documentResponse.headers.get('content-type') || null,
          documentBytes: byteLength,
          taxonomyHint: taxonomyMatch?.[1] || (documentUrl.pathname.match(/INTEGRATED_FILING_([A-Z0-9]+)_/i)?.[1] || null),
          contextCount: contexts.length,
          contexts: contexts.slice(0, 30),
          inlineFactCount: facts.length,
          uniqueTagCount: uniqueTags.length,
          relevantFactCount: relevant.length,
          relevantFacts: relevant.slice(0, 100),
          sampleTags: uniqueTags.slice(0, 100),
          markerCounts,
          snippets,
          tableCount: (html.match(/<table\b/gi) || []).length,
          tableSamples,
          financialRowCount: financialRows.length,
          financialRows: financialRows.slice(0, 120),
          amountUnitHint,
          amountUnitEvidence,
          unitEvidenceCandidates,
          periodEvidenceCandidates,
          htmlStart: html.slice(0, 1800).replace(/\s+/g, ' '),
          inspectedAt: new Date().toISOString(),
          note: 'Read-only XBRL inspection. No filing metadata, facts, or metrics were saved.'
        }, 200, origin);
      } catch (error) {
        return response({ ok: false, error: 'Unable to inspect NSE XBRL filing.', details: String(error?.message || error), symbol: requestedSymbol }, 502, origin);
      }
    }

    if (url.pathname === '/api/fundamentals/status' && request.method === 'GET') {
      try {
        await ensureFundamentalStorage(env);
        const [filings, metrics, shareholdings, latestRun] = await Promise.all([
          env.MOTI_DB.prepare('SELECT COUNT(*) AS count FROM moti_fundamental_filings').first(),
          env.MOTI_DB.prepare('SELECT COUNT(*) AS count FROM moti_fundamental_metrics').first(),
          env.MOTI_DB.prepare('SELECT COUNT(*) AS count FROM moti_shareholding_history').first(),
          env.MOTI_DB.prepare('SELECT run_at, run_type, status, discovered, imported, skipped, error FROM moti_fundamental_import_log ORDER BY id DESC LIMIT 1').first()
        ]);
        const latestFiling = await env.MOTI_DB.prepare(
          'SELECT symbol, period_end, taxonomy, basis, filed_at, imported_at, status FROM moti_fundamental_filings ORDER BY period_end DESC, filed_at DESC LIMIT 1'
        ).first();
        return response({
          ok: true,
          readOnly: true,
          storageReady: true,
          counts: {
            filings: Number(filings?.count || 0),
            metrics: Number(metrics?.count || 0),
            shareholdingRecords: Number(shareholdings?.count || 0)
          },
          latestFiling: latestFiling || null,
          latestRun: latestRun || null,
          checkedAt: new Date().toISOString()
        }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to read fundamental storage status.', details: String(error?.message || error) }, 500, origin);
      }
    }


    if (url.pathname === '/api/tradex/portfolio') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      if (!env.MOTI_DB) return response({ error: 'Cloud database is unavailable.' }, 503, origin);
      try {
        await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS moti_tradex_portfolios (user_id TEXT PRIMARY KEY, portfolio_json TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
        if (request.method === 'GET') {
          const row = await env.MOTI_DB.prepare('SELECT portfolio_json, updated_at FROM moti_tradex_portfolios WHERE user_id = ?1').bind(authorizedUserId).first();
          if (!row) return response({ portfolio: null, updatedAt: null }, 200, origin);
          let portfolio;
          try { portfolio = JSON.parse(row.portfolio_json); } catch { return response({ error: 'Saved Tradex portfolio is invalid JSON.' }, 500, origin); }
          return response({ portfolio, updatedAt: row.updated_at }, 200, origin);
        }
        if (request.method === 'PUT') {
          const contentLength = Number(request.headers.get('content-length') || 0);
          if (contentLength > 2 * 1024 * 1024) return response({ error: 'Tradex portfolio exceeds 2 MB.' }, 413, origin);
          let payload;
          try { payload = await request.json(); } catch { return response({ error: 'Invalid JSON body.' }, 400, origin); }
          const portfolio = payload?.portfolio;
          if (!portfolio || !Array.isArray(portfolio.holdings) || !Array.isArray(portfolio.options) || !portfolio.settings || typeof portfolio.settings !== 'object') {
            return response({ error: 'Portfolio must include holdings, options and settings arrays/objects.' }, 400, origin);
          }
          if (portfolio.holdings.length > 5000 || portfolio.options.length > 5000) return response({ error: 'Portfolio contains too many records.' }, 413, origin);
          const json = JSON.stringify(portfolio);
          if (new TextEncoder().encode(json).byteLength > 2 * 1024 * 1024) return response({ error: 'Tradex portfolio exceeds 2 MB.' }, 413, origin);
          const updatedAt = new Date().toISOString();
          await env.MOTI_DB.prepare('INSERT INTO moti_tradex_portfolios (user_id, portfolio_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET portfolio_json = excluded.portfolio_json, updated_at = excluded.updated_at').bind(authorizedUserId, json, updatedAt).run();
          return response({ ok: true, updatedAt }, 200, origin);
        }
        return response({ error: 'Method not allowed' }, 405, origin);
      } catch (error) {
        return response({ error: 'Unable to sync Tradex portfolio.', details: String(error?.message || error) }, 500, origin);
      }
    }

    if (url.pathname === '/api/fyers/usage' && request.method === 'GET') {
      try {
        const id = env.FYERS_COORDINATOR.idFromName('fyers-primary-account');
        const stub = env.FYERS_COORDINATOR.get(id);
        const usageResponse = await stub.fetch('https://fyers-coordinator.internal/fetch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'usage' }) });
        const usage = await usageResponse.json();
        return response(usage, usageResponse.status, origin);
      } catch (error) {
        return response({ error: 'Unable to read FYERS usage statistics.', details: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/fyers/status' && request.method === 'GET') {
      try {
        await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS fyers_credentials (id TEXT PRIMARY KEY, token_iv TEXT NOT NULL, token_ciphertext TEXT NOT NULL, connected_at TEXT NOT NULL)`).run();
        const row = await env.MOTI_DB.prepare('SELECT connected_at FROM fyers_credentials WHERE id = ?1').bind('primary').first();
        return response({ connected: Boolean(row), connectedAt: row?.connected_at || null }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to read FYERS connection status.', details: String(error?.message || error) }, 500, origin);
      }
    }

    const requestedUsageFeature = request.headers.get('x-finova-feature') || '';
    const usageFeature = ['nifty-options-scanner', 'moti-tradex'].includes(requestedUsageFeature) ? requestedUsageFeature : 'shared-market-data';

    if (url.pathname === '/api/fii-dii' && request.method === 'GET') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        await env.MOTI_DB.prepare("CREATE TABLE IF NOT EXISTS moti_fii_dii_cache (id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)").run();
        const cached = await env.MOTI_DB.prepare("SELECT payload_json, updated_at FROM moti_fii_dii_cache WHERE id='latest'").first().catch(()=>null);
        if (cached && Date.now()-new Date(cached.updated_at).getTime()<30*60*1000) {
          return response({ ...JSON.parse(cached.payload_json), cacheStatus:'CACHED', cacheUpdatedAt:cached.updated_at },200,origin);
        }
        const headers = {
          'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'accept':'application/json, text/plain, */*',
          'accept-language':'en-US,en;q=0.9',
          'referer':'https://www.nseindia.com/reports/fii-dii'
        };
        const cookieJar = new Map();
        const absorbCookies = (res) => {
          const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')||''];
          for (const line of list) {
            const first = String(line).split(';')[0];
            const eq = first.indexOf('=');
            if (eq>0) cookieJar.set(first.slice(0,eq).trim(),first.slice(eq+1).trim());
          }
        };
        const home = await fetch('https://www.nseindia.com/',{headers,redirect:'follow'});
        absorbCookies(home);
        const report = await fetch('https://www.nseindia.com/reports/fii-dii',{headers:{...headers,cookie:[...cookieJar].map(([k,v])=>k+'='+v).join('; ')},redirect:'follow'});
        absorbCookies(report);
        const upstream = await fetch('https://www.nseindia.com/api/fiidiiTradeReact',{headers:{...headers,cookie:[...cookieJar].map(([k,v])=>k+'='+v).join('; ')},cf:{cacheTtl:0}});
        if(!upstream.ok) throw new Error('NSE FII/DII API HTTP '+upstream.status);
        const rows = await upstream.json();
        if(!Array.isArray(rows)) throw new Error('NSE FII/DII response format changed');
        const valid = rows.map(row=>{
          const category=String(row.category||'').toUpperCase();
          const dateRaw=String(row.date||'');
          const m=dateRaw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
          const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          const date=m?m[3]+'-'+String(months.findIndex(x=>x.toLowerCase()===m[2].toLowerCase())+1).padStart(2,'0')+'-'+m[1].padStart(2,'0'):dateRaw;
          const buy=Number(row.buyValue),sell=Number(row.sellValue),net=Number(row.netValue);
          if(!date||!Number.isFinite(buy)||!Number.isFinite(sell)||!Number.isFinite(net))return null;
          const type=category.startsWith('FII')?'FII':category.startsWith('DII')?'DII':null;
          return type?{type,date,buy,sell,net}:null;
        }).filter(Boolean);
        if(!valid.length) throw new Error('NSE returned no valid FII/DII rows');
        const dates=valid.map(x=>x.date).sort();
        const latestDate=dates[dates.length-1];
        const latest=valid.filter(x=>x.date===latestDate);
        const payload={date:latestDate,flows:latest,source:'NSE India · Capital Market Segment',provisional:true,updatedAt:new Date().toISOString(),note:'Daily cash-market data published after market close; provisional and subject to revision.'};
        const updatedAt=payload.updatedAt;
        await env.MOTI_DB.prepare("INSERT INTO moti_fii_dii_cache (id,payload_json,updated_at) VALUES ('latest',?1,?2) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at").bind(JSON.stringify(payload),updatedAt).run();
        return response(payload,200,origin);
      } catch(error) {
        const cached = await env.MOTI_DB.prepare("SELECT payload_json, updated_at FROM moti_fii_dii_cache WHERE id='latest'").first().catch(()=>null);
        if(cached) return response({ ...JSON.parse(cached.payload_json),status:'STALE_CACHE',cacheUpdatedAt:cached.updated_at,warning:'NSE refresh failed; showing previously saved verified data.' },200,origin);
        return response({error:'FII/DII data fetch failed.',details:String(error?.message||error)},502,origin);
      }
    }

    if (url.pathname === '/api/global-markets' && request.method === 'GET') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      const instruments = [
        ['India','NIFTY 50','^NSEI'],['India','GIFT NIFTY',null],['India','SENSEX','^BSESN'],['India','NIFTY BANK','^NSEBANK'],['India','NIFTY IT','^CNXIT'],['India','NIFTY MIDCAP 100','NIFTY_MIDCAP_100.NS'],['India','INDIA VIX','^INDIAVIX'],
        ['USA','S&P 500','^GSPC'],['USA','NASDAQ 100','^NDX'],['USA','Dow Jones','^DJI'],['USA','Russell 2000','^RUT'],['USA','VIX','^VIX'],
        ['Macro','USD/INR','INR=X'],['Macro','WTI Crude Oil','CL=F'],
        ['Europe','FTSE 100','^FTSE'],['Europe','DAX 40','^GDAXI'],['Europe','CAC 40','^FCHI'],['Europe','EURO STOXX 50','^STOXX50E'],
        ['China','Shanghai Composite','000001.SS'],['China','CSI 300','000300.SS'],['China','Shenzhen Composite','399001.SZ'],
        ['Hong Kong','Hang Seng','^HSI'],['Japan','Nikkei 225','^N225'],
        ['South Korea','KOSPI','^KS11'],['Taiwan','Taiwan Weighted','^TWII'],['Australia','ASX 200','^AXJO'],['Singapore','STI','^STI']
      ];
      try {
        const cached = await env.MOTI_DB.prepare("SELECT payload_json, updated_at FROM nifty_global_markets_cache WHERE id='global'").first().catch(()=>null);
        if (cached && Date.now()-new Date(cached.updated_at).getTime()<300000) {
          return response({ ...JSON.parse(cached.payload_json), cacheStatus:'CACHED', cacheUpdatedAt:cached.updated_at },200,origin);
        }
        const quotes = await Promise.all(instruments.map(async ([region,name,symbol]) => {
          if (!symbol) return {region,name,symbol:null,price:null,status:'UNAVAILABLE',error:'Yahoo Finance does not provide a verified GIFT NIFTY futures symbol; showing no substitute price.'};
          try {
            const target = 'https://query1.finance.yahoo.com/v8/finance/chart/'+encodeURIComponent(symbol)+'?range=5d&interval=1d';
            const upstream = await fetch(target,{headers:{'user-agent':'Mozilla/5.0','accept':'application/json'},cf:{cacheTtl:120}});
            if(!upstream.ok) throw new Error('Provider HTTP '+upstream.status);
            const body = await upstream.json();
            const result = body?.chart?.result?.[0];
            if(!result) throw new Error(body?.chart?.error?.description || 'No quote data');
            const meta=result.meta||{};
            const quote=result.indicators?.quote?.[0]||{};
            const timestamps=result.timestamp||[];
            const candleRows=timestamps.map((time,index)=>({time,close:quote.close?.[index]}))
              .filter(row=>Number.isFinite(Number(row.close))&&Number(row.close)>0&&Number.isFinite(Number(row.time)));
            const latest=candleRows[candleRows.length-1];
            const previousRow=candleRows.length>1?candleRows[candleRows.length-2]:null;
            const price=latest?Number(latest.close):NaN;
            const previous=previousRow?Number(previousRow.close):NaN;
            if(!(price>0)) throw new Error('No valid daily candle close');
            if(!(previous>0)) throw new Error('Previous trading-day close unavailable; refusing to calculate an unreliable change');
            const marketState=String(meta.marketState||'').toUpperCase();
            const status=marketState==='REGULAR'?'DELAYED':'LAST CLOSE';
            const change=price-previous;
            const quoteEpoch=Number(latest.time);
            return {region,name,symbol,price,previousClose:previous,change,changePercent:change/previous*100,currency:meta.currency||'',status,marketState,quoteTime:quoteEpoch>0?new Date(quoteEpoch*1000).toISOString():null};
          } catch(error) { return {region,name,symbol,price:null,status:'UNAVAILABLE',error:String(error?.message||error)}; }
        }));
        const payload={quotes,provider:'Yahoo Finance chart data',updatedAt:new Date().toISOString(),note:'Indicative market data; may be delayed. LAST CLOSE means latest completed daily close.'};
        await env.MOTI_DB.prepare("CREATE TABLE IF NOT EXISTS nifty_global_markets_cache (id TEXT PRIMARY KEY,payload_json TEXT NOT NULL,updated_at TEXT NOT NULL)").run();
        await env.MOTI_DB.prepare("INSERT INTO nifty_global_markets_cache (id,payload_json,updated_at) VALUES ('global',?1,?2) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at").bind(JSON.stringify(payload),payload.updatedAt).run();
        return response(payload,200,origin);
      } catch(error) {
        return response({error:'Global market data fetch failed.',details:String(error?.message||error)},502,origin);
      }
    }

    if (url.pathname === '/api/fyers/quote' && request.method === 'GET') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      try {
        await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_market_quote_cache (id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
        const marketHours = isNseFoMarketOpen(new Date(), env);
        if (!marketHours) {
          const cached = await env.MOTI_DB.prepare('SELECT payload_json, updated_at FROM nifty_market_quote_cache WHERE id = ?1').bind('nifty50').first();
          if (!cached) return response({ error: 'No previously saved NIFTY Cash/Futures quote is available yet. Open NIFTY LIVE during market hours to save the first quote.' }, 404, origin);
          const payload = JSON.parse(cached.payload_json);
          return response({ ...payload, cacheSource: 'CLOUD LAST MARKET QUOTE', marketClosed: true, updatedAt: cached.updated_at }, 200, origin);
        }
        if (!env.FYERS_APP_ID || !env.FYERS_TOKEN_ENCRYPTION_KEY) {
          return response({ error: 'FYERS app or token encryption configuration is missing.' }, 503, origin);
        }
        const row = await env.MOTI_DB.prepare(
          'SELECT token_iv, token_ciphertext, connected_at FROM fyers_credentials WHERE id = ?1'
        ).bind('primary').first();
        if (!row) return response({ error: 'FYERS is not connected. Connect FYERS first.' }, 409, origin);
        const accessToken = await decryptFyersToken(row.token_iv, row.token_ciphertext, env.FYERS_TOKEN_ENCRYPTION_KEY);
        const symbols = ['NSE:NIFTY50-INDEX', 'NSE:INDIAVIX-INDEX'];
        const quoteUrl = new URL('https://api-t1.fyers.in/data/quotes');
        quoteUrl.searchParams.set('symbols', symbols.join(','));
        const quoteResponse = await fyersRequest(env, quoteUrl, { 'Authorization': env.FYERS_APP_ID + ':' + accessToken }, 15, usageFeature);
        const quoteBody = await quoteResponse.json();
        if (!quoteResponse.ok || quoteBody.s !== 'ok') {
          const message = String(quoteBody.message || quoteBody.error || 'FYERS quote request failed.');
          return response({ error: message, code: quoteBody.code || quoteResponse.status }, 502, origin);
        }
        const quotes = {};
        for (const symbol of symbols) {
          const item = (quoteBody.d || []).find(entry => entry.n === symbol || entry.v?.symbol === symbol);
          if (!item || item.s !== 'ok' || !item.v) {
            quotes[symbol] = { error: 'FYERS returned no valid quote for ' + symbol };
            continue;
          }
          const v = item.v;
          // Use the timestamp fields from the FYERS quote payload for the cash index.
          // Index Market Depth can omit ltt; Quotes API tt is the session start and is
          // deliberately excluded from the live-freshness check.
          const quoteFeedTimestamp = fyersQuoteTimestamp(v.exch_feed_time, v.last_traded_time, v.ltt);
          const lastTradeTimestamp = quoteFeedTimestamp;
          quotes[symbol] = {
            symbol,
            ltp: v.lp ?? null,
            lastTradeAt: lastTradeTimestamp || null,
            timestampFields: { source: quoteFeedTimestamp > 0 ? 'quote-feed' : 'missing', exchFeedTime: v.exch_feed_time ?? null, lastTradedTime: v.last_traded_time ?? null, ltt: v.ltt ?? null, quoteApiTt: v.tt ?? null },
            change: v.ch ?? null,
            changePercent: v.chp ?? null,
            open: v.open_price ?? null,
            high: v.high_price ?? null,
            low: v.low_price ?? null,
            previousClose: v.prev_close_price ?? null
          };
        }
        // FYERS Quotes API may omit a usable exchange timestamp for cash indices.
        // Ask the official HSM WebSocket for an exchange-timestamped NIFTY snapshot.
        let cashHsmError = '';
        try {
          const coordinatorId = env.FYERS_COORDINATOR.idFromName('fyers-primary-account');
          const coordinator = env.FYERS_COORDINATOR.get(coordinatorId);
          const hsmResponse = await coordinator.fetch('https://fyers-coordinator.internal/hsm-index', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'nifty-index-hsm', accessToken })
          });
          const hsmBody = await hsmResponse.json();
          if (!hsmResponse.ok || !(Number(hsmBody?.exchFeedTime) > 0)) {
            throw new Error(String(hsmBody?.error || 'FYERS HSM index timestamp unavailable.'));
          }
          const multiplier = Number(hsmBody.multiplier);
          const precision = Number(hsmBody.precision);
          const rawLtp = Number(hsmBody.ltpRaw);
          const scale = multiplier * Math.pow(10, precision);
          if (!(rawLtp > 0) || !Number.isFinite(scale) || scale <= 0 || !Number.isInteger(precision) || precision < 0 || precision > 8) {
            throw new Error('FYERS HSM returned an invalid NIFTY index price or precision metadata.');
          }
          const hsmLtp = rawLtp / scale;
          if (!Number.isFinite(hsmLtp) || hsmLtp <= 0) throw new Error('FYERS HSM NIFTY index price is invalid after scaling.');
          const rawPreviousClose = Number(hsmBody.prevCloseRaw);
          const hsmPreviousClose = rawPreviousClose > 0 ? rawPreviousClose / scale : null;
          const cashQuote = quotes['NSE:NIFTY50-INDEX'];
          if (cashQuote) {
            // Price and exchange timestamp now come from the SAME HSM snapshot.
            cashQuote.ltp = hsmLtp;
            if (hsmPreviousClose && Number.isFinite(hsmPreviousClose)) {
              cashQuote.previousClose = hsmPreviousClose;
              cashQuote.change = hsmLtp - hsmPreviousClose;
              cashQuote.changePercent = cashQuote.change / hsmPreviousClose * 100;
            }
            const scaled = (raw) => Number(raw) > 0 ? Number(raw) / scale : null;
            cashQuote.open = scaled(hsmBody.openRaw) ?? cashQuote.open;
            cashQuote.high = scaled(hsmBody.highRaw) ?? cashQuote.high;
            cashQuote.low = scaled(hsmBody.lowRaw) ?? cashQuote.low;
            cashQuote.lastTradeAt = Number(hsmBody.exchFeedTime);
            cashQuote.timestampFields = {
              source: 'hsm-websocket',
              hsmExchFeedTime: Number(hsmBody.exchFeedTime),
              hsmSymbol: hsmBody.symbol || 'NSE:NIFTY50-INDEX',
              multiplier,
              precision
            };
          }
        } catch (hsmError) {
          cashHsmError = String(hsmError?.message || 'FYERS HSM index timestamp unavailable.');
        }

        let niftyFuture = null;
        let niftyFutureError = '';
        try {
          const futuresUrl = new URL('https://api-t1.fyers.in/data/futures-chain');
          futuresUrl.searchParams.set('symbol', 'NSE:NIFTY50-INDEX');
          const futuresResponse = await fyersRequest(env, futuresUrl, { 'Authorization': env.FYERS_APP_ID + ':' + accessToken }, 15, usageFeature);
          const futuresBody = await futuresResponse.json();
          const nowSeconds = Math.floor(Date.now() / 1000);
          const contract = (Array.isArray(futuresBody.data) ? futuresBody.data : [])
            .filter(item => item && typeof item.symbol === 'string' && item.symbol.startsWith('NSE:NIFTY') && item.symbol.endsWith('FUT') && Number(item.expiry) > nowSeconds)
            .sort((a, b) => Number(a.expiry) - Number(b.expiry))[0];
          if (!futuresResponse.ok || futuresBody.s !== 'ok' || !contract) {
            niftyFutureError = String(futuresBody.message || 'Active NIFTY futures quote unavailable.');
          } else {
            // Use Market Depth's ltt for the actual last-trade time.
            // Quotes API "tt" is only today's start date and must never be used for freshness.
            const futureDepthUrl = new URL('https://api-t1.fyers.in/data/depth');
            futureDepthUrl.searchParams.set('symbol', contract.symbol);
            futureDepthUrl.searchParams.set('ohlcv_flag', '1');
            const futureDepthResponse = await fyersRequest(env, futureDepthUrl, { 'Authorization': env.FYERS_APP_ID + ':' + accessToken }, 15, usageFeature);
            const futureDepthBody = await futureDepthResponse.json();
            const futureDepth = futureDepthBody?.d?.[contract.symbol];
            const futureLastTradeAt = Number(futureDepth?.ltt || 0);
            if (!futureDepthResponse.ok || futureDepthBody.s !== 'ok' || !futureDepth || !(futureLastTradeAt > 0)) {
              throw new Error(String(futureDepthBody.message || 'NIFTY futures last-trade timestamp unavailable from market depth.'));
            }
            niftyFuture = {
              symbol: contract.symbol,
              ltp: futureDepth.ltp ?? contract.lp ?? null,
              lastTradeAt: futureLastTradeAt || null,
              timestampFields: { source: 'market-depth', ltt: futureDepth.ltt ?? null, quoteApiTt: contract.tt ?? null },
              change: futureDepth.ch ?? contract.ch ?? null,
              changePercent: futureDepth.chp ?? contract.chp ?? null,
              expiry: contract.expiry ? new Date(Number(contract.expiry) * 1000).toISOString().slice(0, 10) : null
            };
          }
        } catch (futureError) {
          niftyFutureError = String(futureError?.message || 'NIFTY futures quote unavailable.');
        }
        const cashLtp=Number(quotes['NSE:NIFTY50-INDEX']?.ltp||0), futureLtp=Number(niftyFuture?.ltp||0);
        const nowSeconds=Math.floor(Date.now()/1000);
        const cashTimestamp=Number(quotes['NSE:NIFTY50-INDEX']?.lastTradeAt||0);
        const futuresTimestamp=Number(niftyFuture?.lastTradeAt||0);
        const cashAgeSeconds=cashTimestamp?nowSeconds-cashTimestamp:null;
        const futuresAgeSeconds=futuresTimestamp?nowSeconds-futuresTimestamp:null;
        const marketOpen=isNseFoMarketOpen(new Date(),env);
        const staleCash=cashAgeSeconds!==null&&(cashAgeSeconds<0||cashAgeSeconds>180);
        const staleFutures=futuresAgeSeconds!==null&&(futuresAgeSeconds<0||futuresAgeSeconds>180);
        // During market hours, stale/missing timestamps must fail closed. Outside
        // market hours, return the last FYERS snapshot as explicitly non-live data.
        if(marketOpen&&(staleCash||staleFutures||!cashTimestamp||!futuresTimestamp)) {
          return response({
            error:'FYERS quote timestamp check failed; cached live quote was not overwritten. Cash age='+(cashAgeSeconds===null?'missing':cashAgeSeconds+'s')+', futures age='+(futuresAgeSeconds===null?'missing':futuresAgeSeconds+'s')+', max age=180s; cash index HSM error='+(cashHsmError||'none')+'; futures error='+(niftyFutureError||'none')+'.',
            stale:true,
            maxAgeSeconds:180,
            quoteDiagnostics:{
              fetchedAt:new Date().toISOString(),
              cash:{symbol:'NSE:NIFTY50-INDEX',lastTradeAt:cashTimestamp||null,ageSeconds:cashAgeSeconds,stale:staleCash,hasLtp:Number(quotes['NSE:NIFTY50-INDEX']?.ltp)>0,timestampFields:quotes['NSE:NIFTY50-INDEX']?.timestampFields||null},
              cashHsmError:cashHsmError||null,
              futures:{symbol:niftyFuture?.symbol||null,lastTradeAt:futuresTimestamp||null,ageSeconds:futuresAgeSeconds,stale:staleFutures,hasLtp:Number(niftyFuture?.ltp)>0,timestampFields:niftyFuture?.timestampFields||null,error:niftyFutureError||null}
            }
          },409,origin);
        }
        const basis=cashLtp>0&&futureLtp>0?futureLtp-cashLtp:null; let basisChange=null;
        if (basis!==null) {
          await env.MOTI_DB.prepare(`CREATE TABLE IF NOT EXISTS nifty_market_basis_history (id INTEGER PRIMARY KEY AUTOINCREMENT, session_date TEXT NOT NULL, basis REAL NOT NULL, cash_ltp REAL NOT NULL, future_ltp REAL NOT NULL, captured_at TEXT NOT NULL)`).run();
          const sessionDate=indiaTradingDateParts().date;
          const previous=await env.MOTI_DB.prepare('SELECT basis FROM nifty_market_basis_history WHERE session_date=?1 ORDER BY id DESC LIMIT 1').bind(sessionDate).first();
          if(previous&&Number.isFinite(Number(previous.basis))) basisChange=basis-Number(previous.basis);
          await env.MOTI_DB.prepare('INSERT INTO nifty_market_basis_history (session_date,basis,cash_ltp,future_ltp,captured_at) VALUES (?1,?2,?3,?4,?5)').bind(sessionDate,basis,cashLtp,futureLtp,new Date().toISOString()).run();
          await env.MOTI_DB.prepare('DELETE FROM nifty_market_basis_history WHERE captured_at < ?1').bind(new Date(Date.now()-30*86400000).toISOString()).run();
        }
        const payload={
          quotes,niftyFuture,niftyFutureError,basis,basisChange,
          marketStatus:marketOpen?'OPEN':'CLOSED',
          quoteFreshness:marketOpen?'LIVE':'LAST_AVAILABLE',
          quoteDiagnostics:{
            cash:{symbol:'NSE:NIFTY50-INDEX',lastTradeAt:cashTimestamp||null,ageSeconds:cashAgeSeconds,stale:staleCash},
            futures:{symbol:niftyFuture?.symbol||null,lastTradeAt:futuresTimestamp||null,ageSeconds:futuresAgeSeconds,stale:staleFutures}
          },
          updatedAt:new Date().toISOString(),connectedAt:row.connected_at
        };
        // Never replace the shared live snapshot with an out-of-session quote.
        if(marketOpen&&cashLtp>0&&futureLtp>0) await env.MOTI_DB.prepare(`INSERT INTO nifty_market_quote_cache (id,payload_json,updated_at) VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at`).bind('nifty50',JSON.stringify(payload),payload.updatedAt).run();
        return response(payload,200,origin);
      } catch (error) {
        return response({ error: 'Unable to fetch FYERS index quotes.', details: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/fyers/vwap' && request.method === 'GET') {
      if (!isNseFoMarketOpen(new Date(), env)) return response({ error: 'NSE F&O market is closed or holiday; VWAP is not live.', stale: true }, 409, origin);
      try {
        if (!env.FYERS_APP_ID || !env.FYERS_TOKEN_ENCRYPTION_KEY) {
          return response({ error: 'FYERS app or token encryption configuration is missing.' }, 503, origin);
        }
        const row = await env.MOTI_DB.prepare(
          'SELECT token_iv, token_ciphertext FROM fyers_credentials WHERE id = ?1'
        ).bind('primary').first();
        if (!row) return response({ error: 'FYERS is not connected. Connect FYERS first.' }, 409, origin);
        const accessToken = await decryptFyersToken(row.token_iv, row.token_ciphertext, env.FYERS_TOKEN_ENCRYPTION_KEY);
        const authHeaders = { 'Authorization': env.FYERS_APP_ID + ':' + accessToken };
        const futuresUrl = new URL('https://api-t1.fyers.in/data/futures-chain');
        futuresUrl.searchParams.set('symbol', 'NSE:NIFTY50-INDEX');
        const futuresResponse = await fyersRequest(env, futuresUrl, authHeaders, 60, 'shared-market-data');
        const futuresBody = await futuresResponse.json();
        if (!futuresResponse.ok || futuresBody.s !== 'ok' || !Array.isArray(futuresBody.data)) {
          return response({ error: String(futuresBody.message || 'FYERS NIFTY futures chain unavailable.') }, 502, origin);
        }
        const nowSeconds = Math.floor(Date.now() / 1000);
        const contract = futuresBody.data
          .filter(item => item && typeof item.symbol === 'string' && item.symbol.startsWith('NSE:NIFTY') && item.symbol.endsWith('FUT') && Number(item.expiry) > nowSeconds)
          .sort((a, b) => Number(a.expiry) - Number(b.expiry))[0];
        if (!contract) return response({ error: 'No active NIFTY futures contract found in FYERS futures chain.' }, 404, origin);

        const indiaNow = new Date(Date.now() + 330 * 60 * 1000);
        const year = indiaNow.getUTCFullYear();
        const month = indiaNow.getUTCMonth();
        const day = indiaNow.getUTCDate();
        const sessionStart = Math.floor(Date.UTC(year, month, day, 3, 45, 0) / 1000);
        const completedMinuteEnd = Math.floor(Date.now() / 60000) * 60 - 60;
        if (completedMinuteEnd <= sessionStart) {
          return response({ error: 'NIFTY futures VWAP साठी आजची पूर्ण candle उपलब्ध नाही.' }, 409, origin);
        }
        const historyUrl = new URL('https://api-t1.fyers.in/data/history');
        historyUrl.searchParams.set('symbol', contract.symbol);
        historyUrl.searchParams.set('resolution', '1');
        historyUrl.searchParams.set('date_format', '0');
        historyUrl.searchParams.set('range_from', String(sessionStart));
        historyUrl.searchParams.set('range_to', String(completedMinuteEnd));
        const historyResponse = await fyersRequest(env, historyUrl, authHeaders, 60, usageFeature);
        const historyBody = await historyResponse.json();
        if (!historyResponse.ok || historyBody.s !== 'ok' || !Array.isArray(historyBody.candles)) {
          return response({ error: String(historyBody.message || 'FYERS NIFTY futures candles unavailable.') }, 502, origin);
        }
        const candles = historyBody.candles.filter(candle =>
          Array.isArray(candle) && candle.length >= 6 &&
          Number(candle[0]) >= sessionStart && Number(candle[0]) <= completedMinuteEnd &&
          Number(candle[2]) > 0 && Number(candle[3]) > 0 && Number(candle[4]) > 0 && Number(candle[5]) > 0
        );
        let pv = 0;
        let volume = 0;
        for (const candle of candles) {
          const typicalPrice = (Number(candle[2]) + Number(candle[3]) + Number(candle[4])) / 3;
          const candleVolume = Number(candle[5]);
          pv += typicalPrice * candleVolume;
          volume += candleVolume;
        }
        if (!candles.length || !(volume > 0)) {
          return response({ error: 'FYERS कडून आजच्या NIFTY futures साठी पुरेशा volume candles मिळाल्या नाहीत.' }, 409, origin);
        }
        const lastCandleAt = Number(candles[candles.length - 1][0]);
        const ageSeconds = nowSeconds - (lastCandleAt + 60);
        if (ageSeconds > 180 || ageSeconds < 0) {
          return response({ error: 'NIFTY futures candles stale आहेत; VWAP confirmation बंद ठेवले आहे.', stale: true }, 409, origin);
        }
        return response({
          symbol: contract.symbol,
          expiry: Number(contract.expiry),
          vwap: pv / volume,
          candleCount: candles.length,
          lastCandleAt,
          updatedAt: new Date().toISOString()
        }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to calculate NIFTY futures VWAP.', details: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/fyers/futures-buildup' && request.method === 'GET') {
      if (!isNseFoMarketOpen(new Date(), env)) return response({ error: 'NSE F&O market is closed or holiday; futures buildup is not live.', stale: true }, 409, origin);
      try {
        if (!env.FYERS_APP_ID || !env.FYERS_TOKEN_ENCRYPTION_KEY) {
          return response({ error: 'FYERS app or token encryption configuration is missing.' }, 503, origin);
        }
        const row = await env.MOTI_DB.prepare(
          'SELECT token_iv, token_ciphertext FROM fyers_credentials WHERE id = ?1'
        ).bind('primary').first();
        if (!row) return response({ error: 'FYERS is not connected. Connect FYERS first.' }, 409, origin);
        const accessToken = await decryptFyersToken(row.token_iv, row.token_ciphertext, env.FYERS_TOKEN_ENCRYPTION_KEY);
        const authHeaders = { 'Authorization': env.FYERS_APP_ID + ':' + accessToken };
        const futuresUrl = new URL('https://api-t1.fyers.in/data/futures-chain');
        futuresUrl.searchParams.set('symbol', 'NSE:NIFTY50-INDEX');
        const futuresResponse = await fyersRequest(env, futuresUrl, authHeaders, 60);
        const futuresBody = await futuresResponse.json();
        if (!futuresResponse.ok || futuresBody.s !== 'ok' || !Array.isArray(futuresBody.data)) {
          return response({ error: String(futuresBody.message || 'FYERS NIFTY futures chain unavailable.') }, 502, origin);
        }
        const nowSeconds = Math.floor(Date.now() / 1000);
        const contract = futuresBody.data
          .filter(item => item && typeof item.symbol === 'string' && item.symbol.startsWith('NSE:NIFTY') && item.symbol.endsWith('FUT') && Number(item.expiry) > nowSeconds)
          .sort((a, b) => Number(a.expiry) - Number(b.expiry))[0];
        if (!contract) return response({ error: 'No active NIFTY futures contract found in FYERS futures chain.' }, 404, origin);

        const depthUrl = new URL('https://api-t1.fyers.in/data/depth');
        depthUrl.searchParams.set('symbol', contract.symbol);
        depthUrl.searchParams.set('ohlcv_flag', '1');
        const depthResponse = await fyersRequest(env, depthUrl, authHeaders, 15, usageFeature);
        const depthBody = await depthResponse.json();
        const depth = depthBody?.d?.[contract.symbol];
        if (!depthResponse.ok || depthBody.s !== 'ok' || !depth) {
          return response({ error: String(depthBody.message || 'FYERS NIFTY futures market depth unavailable.') }, 502, origin);
        }
        const ltp = Number(depth.ltp || 0);
        const previousClose = Number(depth.c || 0);
        const oi = Number(depth.oi || 0);
        const previousOi = Number(depth.pdoi || 0);
        const lastTradeAt = Number(depth.ltt || 0);
        const missingFields = [
          ...(depth.oiflag !== true ? ['OI flag'] : []),
          ...(oi > 0 ? [] : ['current OI']),
          ...(previousOi > 0 ? [] : ['previous-day OI']),
          ...(ltp > 0 ? [] : ['LTP']),
          ...(previousClose > 0 ? [] : ['previous close']),
          ...(lastTradeAt > 0 ? [] : ['last-trade timestamp'])
        ];
        if (missingFields.length) {
          return response({
            error: 'FYERS Futures depth fields incomplete: ' + missingFields.join(', ') + '. Buildup confirmation बंद आहे.',
            unavailableFields: missingFields,
            contract: contract.symbol,
            depthFieldStatus: {
              oiFlagEnabled: depth.oiflag === true,
              currentOiAvailable: oi > 0,
              previousDayOiAvailable: previousOi > 0,
              ltpAvailable: ltp > 0,
              previousCloseAvailable: previousClose > 0,
              lastTradeTimestampAvailable: lastTradeAt > 0
            }
          }, 409, origin);
        }
        const ageSeconds = nowSeconds - lastTradeAt;
        // FYERS timestamps can be a few seconds ahead of the Worker clock; tolerate small skew, not genuinely stale data.
        if (ageSeconds < -5 || ageSeconds > 180) {
          return response({
            error: 'NIFTY Futures depth timestamp stale आहे (' + ageSeconds + ' seconds); 180 seconds च्या आत live data आवश्यक.',
            stale: true,
            ageSeconds,
            maxAgeSeconds: 180,
            contract: contract.symbol
          }, 409, origin);
        }
        const priceChange = ltp - previousClose;
        const oiChange = oi - previousOi;
        const priceChangePct = previousClose ? priceChange / previousClose * 100 : 0;
        const oiChangePct = previousOi ? oiChange / previousOi * 100 : 0;
        let classification = 'NEUTRAL';
        let label = 'Neutral / mixed';
        if (priceChange > 0 && oiChange > 0) { classification = 'LONG_BUILDUP'; label = 'Long Buildup'; }
        else if (priceChange < 0 && oiChange > 0) { classification = 'SHORT_BUILDUP'; label = 'Short Buildup'; }
        else if (priceChange > 0 && oiChange < 0) { classification = 'SHORT_COVERING'; label = 'Short Covering'; }
        else if (priceChange < 0 && oiChange < 0) { classification = 'LONG_UNWINDING'; label = 'Long Unwinding'; }
        return response({
          symbol: contract.symbol,
          expiry: Number(contract.expiry),
          ltp,
          previousClose,
          priceChange,
          priceChangePct,
          oi,
          previousOi,
          oiChange,
          oiChangePct,
          classification,
          label,
          lastTradeAt,
          updatedAt: new Date().toISOString()
        }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to fetch NIFTY futures buildup context.', details: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/fyers/option-chain/cache' && ['GET', 'PUT'].includes(request.method)) {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to access saved option-chain data.' }, 401, origin);
      try {
        const indexKey = (url.searchParams.get('index') || 'NIFTY').toUpperCase();
        if (indexKey !== 'NIFTY') return response({ error: 'Unsupported option-chain cache index.' }, 400, origin);
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_fyers_option_chain_cache (
            index_key TEXT PRIMARY KEY NOT NULL,
            data_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `).run();
        if (request.method === 'PUT') {
          const contentLength = Number(request.headers.get('content-length') || 0);
          if (contentLength > 2 * 1024 * 1024) return response({ error: 'Option-chain cache exceeds 2 MB.' }, 413, origin);
          let payload;
          try { payload = await request.json(); } catch { return response({ error: 'Invalid option-chain cache JSON.' }, 400, origin); }
          const data = payload?.data;
          if (!data || typeof data !== 'object' || !Array.isArray(data.optionsChain) || !data.optionsChain.length) {
            return response({ error: 'Option-chain cache data is incomplete.' }, 400, origin);
          }
          const json = JSON.stringify(data);
          if (new TextEncoder().encode(json).byteLength > 2 * 1024 * 1024) return response({ error: 'Option-chain cache exceeds 2 MB.' }, 413, origin);
          const updatedAt = typeof payload.updatedAt === 'string' && !Number.isNaN(Date.parse(payload.updatedAt))
            ? payload.updatedAt : new Date().toISOString();
          await env.MOTI_DB.prepare(
            'INSERT INTO moti_fyers_option_chain_cache (index_key, data_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(index_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at'
          ).bind(indexKey, json, updatedAt).run();
          const saved = await env.MOTI_DB.prepare(
            'SELECT data_json, updated_at FROM moti_fyers_option_chain_cache WHERE index_key = ?1'
          ).bind(indexKey).first();
          return response({ ok: true, index: indexKey, updatedAt: saved?.updated_at || updatedAt, migrated: true }, 200, origin);
        }
        const saved = await env.MOTI_DB.prepare(
          'SELECT data_json, updated_at FROM moti_fyers_option_chain_cache WHERE index_key = ?1'
        ).bind(indexKey).first();
        if (!saved) return response({ index: indexKey, data: null, updatedAt: null }, 200, origin);
        return response({ index: indexKey, data: JSON.parse(saved.data_json), updatedAt: saved.updated_at, cached: true }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to access saved FYERS option chain.', details: String(error?.message || error) }, 500, origin);
      }
    }

    if (url.pathname === '/api/fyers/option-chain' && request.method === 'GET') {
      try {
        if (!env.FYERS_APP_ID || !env.FYERS_TOKEN_ENCRYPTION_KEY) {
          return response({ error: 'FYERS app or token encryption configuration is missing.' }, 503, origin);
        }
        const indexKey = (url.searchParams.get('index') || 'NIFTY').toUpperCase();
        if (indexKey === 'BANKNIFTY') return response({ error: 'BANKNIFTY data requests are temporarily disabled.' }, 410, origin);
        const symbols = { NIFTY: 'NSE:NIFTY50-INDEX' };
        const symbol = symbols[indexKey];
        if (!symbol) return response({ error: 'Unsupported option-chain index.' }, 400, origin);
        const rawCount = Number(url.searchParams.get('strikecount') || 10);
        const strikecount = Number.isInteger(rawCount) ? Math.min(50, Math.max(1, rawCount)) : 10;
        const timestamp = url.searchParams.get('timestamp') || '';
        if (timestamp && !/^\d{9,12}$/.test(timestamp)) {
          return response({ error: 'Invalid option expiry timestamp.' }, 400, origin);
        }
        const row = await env.MOTI_DB.prepare(
          'SELECT token_iv, token_ciphertext, connected_at FROM fyers_credentials WHERE id = ?1'
        ).bind('primary').first();
        if (!row) return response({ error: 'FYERS is not connected. Connect FYERS first.' }, 409, origin);
        const accessToken = await decryptFyersToken(row.token_iv, row.token_ciphertext, env.FYERS_TOKEN_ENCRYPTION_KEY);
        const chainUrl = new URL('https://api-t1.fyers.in/data/options-chain-v3');
        chainUrl.searchParams.set('symbol', symbol);
        chainUrl.searchParams.set('strikecount', String(strikecount));
        chainUrl.searchParams.set('greeks', '1');
        if (timestamp) chainUrl.searchParams.set('timestamp', timestamp);
        const chainResponse = await fyersRequest(env, chainUrl, { 'Authorization': env.FYERS_APP_ID + ':' + accessToken }, 70, usageFeature);
        const chainBody = await chainResponse.json();
        if (!chainResponse.ok || chainBody.s !== 'ok' || !chainBody.data) {
          return response({
            error: String(chainBody.message || 'FYERS option-chain request failed.'),
            code: chainBody.code || chainResponse.status
          }, 502, origin);
        }
        const updatedAt = new Date().toISOString();
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_fyers_option_chain_cache (
            index_key TEXT PRIMARY KEY NOT NULL,
            data_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `).run();
        await env.MOTI_DB.prepare(
          'INSERT INTO moti_fyers_option_chain_cache (index_key, data_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(index_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at'
        ).bind(indexKey, JSON.stringify(chainBody.data), updatedAt).run();
        const requestedExpiryDate = timestamp
          ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Number(timestamp) * 1000))
          : String(chainBody.data.expiryData?.[0]?.date || '').split('-').reverse().join('-');
        let lotSize = 0;
        try { lotSize = await getNiftyOptionLotSize(requestedExpiryDate); } catch (error) {
          console.warn('FYERS NIFTY lot-size lookup failed:', String(error?.message || error));
        }
        return response({
          index: indexKey,
          symbol,
          data: chainBody.data,
          lotSize,
          updatedAt,
          sourceTimestamp: chainBody.data?.timestamp || chainBody.data?.updatedAt || chainBody.data?.updated_at || null,
          connectedAt: row.connected_at
        }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to fetch FYERS option chain.', details: String(error?.message || error) }, 502, origin);
      }
    }

    if (url.pathname === '/api/fyers/login' && request.method === 'GET') {
      if (!env.FYERS_APP_ID || !env.FYERS_REDIRECT_URI) {
        return response({ error: 'FYERS_APP_ID and FYERS_REDIRECT_URI Worker secrets are required.' }, 503, origin);
      }
      try {
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS fyers_oauth_state (
            state TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL
          )
        `).run();
        const stateBytes = crypto.getRandomValues(new Uint8Array(24));
        const state = Array.from(stateBytes, b => b.toString(16).padStart(2, '0')).join('');
        await env.MOTI_DB.prepare('DELETE FROM fyers_oauth_state WHERE created_at < ?1').bind(Math.floor(Date.now() / 1000) - 600).run();
        await env.MOTI_DB.prepare('INSERT INTO fyers_oauth_state (state, created_at) VALUES (?1, ?2)').bind(state, Math.floor(Date.now() / 1000)).run();
        const loginUrl = new URL('https://api-t1.fyers.in/api/v3/generate-authcode');
        loginUrl.searchParams.set('client_id', env.FYERS_APP_ID);
        loginUrl.searchParams.set('redirect_uri', env.FYERS_REDIRECT_URI);
        loginUrl.searchParams.set('response_type', 'code');
        loginUrl.searchParams.set('state', state);
        return response({ loginUrl: loginUrl.toString() }, 200, origin);
      } catch (error) {
        return response({ error: 'Unable to start FYERS login.', details: String(error?.message || error) }, 500, origin);
      }
    }

    if (url.pathname === '/api/auth/check' && request.method === 'GET') {
      const authorized = Boolean(await authorizeFinovaUser(request, env));
      return response({ authorized }, authorized ? 200 : 401, origin);
    }

    if (url.pathname === '/api/app-backup') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) {
        return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      }
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS moti_app_backup (
          id TEXT PRIMARY KEY,
          backup_json TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `).run();

      if (request.method === 'GET') {
        const row = await env.MOTI_DB.prepare(
          'SELECT backup_json, revision, updated_at FROM moti_app_backup WHERE id = ?1'
        ).bind('default').first();
        if (!row) return response({ backup: null, revision: 0, updatedAt: null }, 200, origin);
        try {
          return response({ backup: row.backup_json, revision: row.revision, updatedAt: row.updated_at }, 200, origin);
        } catch {
          return response({ error: 'Stored app backup is invalid' }, 500, origin);
        }
      }

      if (request.method === 'PUT') {
        const contentLength = Number(request.headers.get('content-length') || 0);
        if (contentLength > 5 * 1024 * 1024) return response({ error: 'Payload exceeds 5 MB' }, 413, origin);
        let payload;
        try {
          payload = await request.json();
        } catch {
          return response({ error: 'Invalid JSON body' }, 400, origin);
        }
        if (typeof payload.backup !== 'string' || !Number.isInteger(payload.expectedRevision) || Number(payload.expectedRevision) < 0) {
          return response({ error: 'Invalid backup or expected revision' }, 400, origin);
        }
        if (new TextEncoder().encode(payload.backup).byteLength > 5 * 1024 * 1024) {
          return response({ error: 'Payload exceeds 5 MB' }, 413, origin);
        }
        try {
          const parsed = JSON.parse(payload.backup);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return response({ error: 'Backup must be a JSON object' }, 400, origin);
          }
        } catch {
          return response({ error: 'Backup is not valid JSON' }, 400, origin);
        }
        const expectedRevision = Number(payload.expectedRevision);
        const updatedAt = new Date().toISOString();
        const result = expectedRevision === 0
          ? await env.MOTI_DB.prepare(
              'INSERT INTO moti_app_backup (id, backup_json, revision, updated_at) VALUES (?1, ?2, 1, ?3) ON CONFLICT(id) DO NOTHING'
            ).bind('default', payload.backup, updatedAt).run()
          : await env.MOTI_DB.prepare(
              'UPDATE moti_app_backup SET backup_json = ?1, revision = revision + 1, updated_at = ?2 WHERE id = ?3 AND revision = ?4'
            ).bind(payload.backup, updatedAt, 'default', expectedRevision).run();
        if (Number(result.meta?.changes || 0) === 0) {
          return response({ error: 'Cloud backup changed on another device. Latest copy was not overwritten.' }, 409, origin);
        }
        return response({ ok: true, revision: expectedRevision + 1, updatedAt }, 200, origin);
      }
      return response({ error: 'Method not allowed' }, 405, origin);
    }


    if (url.pathname === '/api/nifty-options/history') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      if (!env.MOTI_DB) return response({ error: 'Cloud database is unavailable.' }, 503, origin);
      // Keep the original table for a safe, one-time migration of existing daily snapshots.
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS nifty_options_history (
          snapshot_date TEXT PRIMARY KEY NOT NULL,
          spot REAL NOT NULL,
          data_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `).run();
      // New history key: one row per trading date AND option expiry.
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS nifty_options_history_by_expiry (
          snapshot_date TEXT NOT NULL,
          expiry_date TEXT NOT NULL,
          spot REAL NOT NULL,
          data_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (snapshot_date, expiry_date)
        )
      `).run();
      // Add source attribution without relabelling historical rows. Existing rows
      // remain NULL and are exposed to the UI as LEGACY / UNKNOWN.
      try {
        await env.MOTI_DB.prepare('ALTER TABLE nifty_options_history_by_expiry ADD COLUMN source TEXT').run();
      } catch (error) {
        if (!String(error?.message || error).toLowerCase().includes('duplicate column')) throw error;
      }
      try {
        await env.MOTI_DB.prepare('ALTER TABLE nifty_options_history_by_expiry ADD COLUMN mixed_uploads INTEGER NOT NULL DEFAULT 0').run();
      } catch (error) {
        if (!String(error?.message || error).toLowerCase().includes('duplicate column')) throw error;
      }

      if (request.method === 'DELETE') {
        await env.MOTI_DB.prepare('DELETE FROM nifty_options_history_by_expiry').run();
        await env.MOTI_DB.prepare('DELETE FROM nifty_options_history').run();
        return response({ ok: true, cleared: true }, 200, origin);
      }

      // Retain a rolling 100-calendar-day window across expiries; expiry changes must not reset Spot history.
      const niftyHistoryCutoff = new Date(indiaTradingDateParts().date + 'T00:00:00Z');
      niftyHistoryCutoff.setUTCDate(niftyHistoryCutoff.getUTCDate() - 99);
      const niftyHistoryCutoffDate = niftyHistoryCutoff.toISOString().slice(0, 10);
      await env.MOTI_DB.prepare('DELETE FROM nifty_options_history_by_expiry WHERE snapshot_date < ?1').bind(niftyHistoryCutoffDate).run();
      await env.MOTI_DB.prepare('DELETE FROM nifty_options_history WHERE snapshot_date < ?1').bind(niftyHistoryCutoffDate).run();

      // Import any legacy snapshots that are not already present in the new table.
      const legacy = await env.MOTI_DB.prepare(
        'SELECT snapshot_date, spot, data_json, updated_at FROM nifty_options_history ORDER BY snapshot_date DESC'
      ).all();
      for (const old of (legacy.results || [])) {
        try {
          const oldRows = JSON.parse(old.data_json);
          if (!Array.isArray(oldRows)) continue;
          const byExpiry = new Map();
          for (const row of oldRows) {
            const expiry = String(row?.expiry || '').trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) continue;
            const list = byExpiry.get(expiry) || [];
            list.push(row);
            byExpiry.set(expiry, list);
          }
          for (const [expiry, expiryRows] of byExpiry) {
            await env.MOTI_DB.prepare(
              'INSERT INTO nifty_options_history_by_expiry (snapshot_date, expiry_date, spot, data_json, updated_at, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(snapshot_date, expiry_date) DO NOTHING'
            ).bind(old.snapshot_date, expiry, old.spot, JSON.stringify(expiryRows), old.updated_at || new Date().toISOString(), 'LEGACY / UNKNOWN').run();
          }
        } catch {
          // Leave malformed legacy data untouched; valid snapshots continue to migrate.
        }
      }

      if (request.method === 'GET' && url.searchParams.get('view') === 'spot-history') {
        const result = await env.MOTI_DB.prepare(`
          SELECT snapshot_date, spot, updated_at
          FROM (
            SELECT snapshot_date, spot, updated_at,
              ROW_NUMBER() OVER (PARTITION BY snapshot_date ORDER BY updated_at DESC, expiry_date DESC) AS row_num
            FROM nifty_options_history_by_expiry
          )
          WHERE row_num = 1
          ORDER BY snapshot_date ASC
        `).all();
        const snapshots = (result.results || []).map(row => ({ date: row.snapshot_date, spot: Number(row.spot), updatedAt: row.updated_at || null }));
        return response({ snapshots }, 200, origin);
      }

      if (request.method === 'GET') {
        const result = await env.MOTI_DB.prepare(`
          SELECT snapshot_date, expiry_date, spot, data_json, source, updated_at, mixed_uploads
          FROM nifty_options_history_by_expiry
          WHERE snapshot_date IN (
            SELECT DISTINCT snapshot_date FROM nifty_options_history_by_expiry
            ORDER BY snapshot_date DESC LIMIT 30
          )
          ORDER BY snapshot_date DESC, expiry_date ASC
        `).all();
        const snapshots = (result.results || []).flatMap(row => {
          try {
            return [{
              date: row.snapshot_date,
              expiry: row.expiry_date,
              spot: row.spot,
              source: ['FYERS LIVE', 'FYERS EOD', 'CSV IMPORT'].includes(row.source) ? row.source : 'LEGACY / UNKNOWN',
              updatedAt: row.updated_at || null,
              mixedUploads: Boolean(row.mixed_uploads),
              rows: JSON.parse(row.data_json)
            }];
          } catch { return []; }
        });
        return response({ snapshots }, 200, origin);
      }

      if (request.method === 'PUT') {
        const contentLength = Number(request.headers.get('content-length') || 0);
        if (contentLength > 4 * 1024 * 1024) return response({ error: 'Snapshot exceeds 4 MB' }, 413, origin);
        let payload;
        try { payload = await request.json(); }
        catch { return response({ error: 'Invalid JSON body' }, 400, origin); }
        const snapshot = payload.snapshot;
        if (!snapshot || typeof snapshot.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.date)
          || typeof snapshot.spot !== 'number' || !Number.isFinite(snapshot.spot)
          || !Array.isArray(snapshot.rows) || snapshot.rows.length === 0) {
          return response({ error: 'Invalid NIFTY option snapshot' }, 400, origin);
        }
        const byExpiry = new Map();
        for (const row of snapshot.rows) {
          const expiry = String(row?.expiry || '').trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) {
            return response({ error: 'Every option row must include a valid expiry date.' }, 400, origin);
          }
          const list = byExpiry.get(expiry) || [];
          list.push(row);
          byExpiry.set(expiry, list);
        }
        const updatedAt = new Date().toISOString();
        for (const [expiry, expiryRows] of byExpiry) {
          const json = JSON.stringify(expiryRows);
          if (new TextEncoder().encode(json).byteLength > 4 * 1024 * 1024) {
            return response({ error: 'Snapshot exceeds 4 MB' }, 413, origin);
          }
          await env.MOTI_DB.prepare(
            'INSERT INTO nifty_options_history_by_expiry (snapshot_date, expiry_date, spot, data_json, updated_at, source, mixed_uploads) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(snapshot_date, expiry_date) DO UPDATE SET spot = excluded.spot, data_json = excluded.data_json, updated_at = excluded.updated_at, source = excluded.source, mixed_uploads = excluded.mixed_uploads'
          ).bind(snapshot.date, expiry, snapshot.spot, json, updatedAt, ['FYERS LIVE', 'FYERS EOD', 'CSV IMPORT'].includes(snapshot.source) ? snapshot.source : 'LEGACY / UNKNOWN', snapshot.source === 'CSV IMPORT' && snapshot.mixedUploads === true ? 1 : 0).run();
        }
        await env.MOTI_DB.prepare('DELETE FROM nifty_options_history_by_expiry WHERE snapshot_date < ?1').bind(niftyHistoryCutoffDate).run();
        await env.MOTI_DB.prepare('DELETE FROM nifty_options_history WHERE snapshot_date < ?1').bind(niftyHistoryCutoffDate).run();
        // Keep 100 calendar days of EOD Spot history, independent of which expiry was uploaded.
        return response({ ok: true, date: snapshot.date, expiriesSaved: byExpiry.size, updatedAt, retentionDays: 100 }, 200, origin);
      }
      return response({ error: 'Method not allowed' }, 405, origin);
    }


    if (url.pathname === '/api/nifty-options/csv-snapshots') {
      const authorizedUserId = await authorizeFinovaUser(request, env);
      if (!authorizedUserId) return response({ error: 'Sign in with an approved MOTI Finova account to continue.' }, 401, origin);
      if (!env.MOTI_DB) return response({ error: 'Cloud database is unavailable.' }, 503, origin);
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS nifty_options_csv_snapshots (
          id TEXT PRIMARY KEY NOT NULL,
          snapshot_date TEXT NOT NULL,
          expiry_date TEXT NOT NULL,
          uploaded_at TEXT NOT NULL,
          file_name TEXT NOT NULL,
          spot_price REAL NOT NULL,
          data_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `).run();

      // CSV option-chain snapshots use the same rolling 100-calendar-day retention window.
      const csvHistoryCutoff = new Date(indiaTradingDateParts().date + 'T00:00:00Z');
      csvHistoryCutoff.setUTCDate(csvHistoryCutoff.getUTCDate() - 99);
      const csvHistoryCutoffDate = csvHistoryCutoff.toISOString().slice(0, 10);
      await env.MOTI_DB.prepare('DELETE FROM nifty_options_csv_snapshots WHERE snapshot_date < ?1').bind(csvHistoryCutoffDate).run();

      // One-time, non-destructive migration from the previous whole-array scanner record.
      if (request.method === 'GET') {
        await env.MOTI_DB.prepare('CREATE TABLE IF NOT EXISTS moti_scanner_data (scanner TEXT PRIMARY KEY NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL)').run();
        // Always resume the idempotent legacy import, even when the new table
        // already contains some snapshots. A partially populated table must not
        // permanently block older expiries from being copied across.
        const legacy = await env.MOTI_DB.prepare("SELECT data_json FROM moti_scanner_data WHERE scanner = 'nifty-options-csv'").first();
          if (legacy?.data_json) {
            try {
              const oldSnapshots = JSON.parse(legacy.data_json);
              if (Array.isArray(oldSnapshots)) {
                const statements = [];
                for (const item of oldSnapshots) {
                  if (!item?.id || !/^\d{4}-\d{2}-\d{2}$/.test(String(item.date || '')) || !Array.isArray(item.rows) || !item.rows.length) continue;
                  const spot = Number(item.spotPrice);
                  if (!Number.isFinite(spot) || spot <= 0) continue;
                  statements.push(env.MOTI_DB.prepare(
                    'INSERT OR IGNORE INTO nifty_options_csv_snapshots (id, snapshot_date, expiry_date, uploaded_at, file_name, spot_price, data_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
                  ).bind(String(item.id), String(item.date), String(item.expiry || 'Unknown'), String(item.uploadedAt || new Date().toISOString()), String(item.fileName || ''), spot, JSON.stringify(item.rows), new Date().toISOString()));
                }
                for (let offset = 0; offset < statements.length; offset += 50) await env.MOTI_DB.batch(statements.slice(offset, offset + 50));
              }
            } catch (error) {
              console.error('Legacy NIFTY CSV snapshot migration skipped:', error);
            }
          }
        await env.MOTI_DB.prepare('DELETE FROM nifty_options_csv_snapshots WHERE snapshot_date < ?1').bind(csvHistoryCutoffDate).run();
        const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0);
        const pageSize = 20;
        const [page, total] = await Promise.all([
          env.MOTI_DB.prepare('SELECT id, snapshot_date, expiry_date, uploaded_at, file_name, spot_price, data_json FROM nifty_options_csv_snapshots ORDER BY snapshot_date DESC, uploaded_at DESC, id DESC LIMIT ?1 OFFSET ?2').bind(pageSize, offset).all(),
          env.MOTI_DB.prepare('SELECT COUNT(*) AS total FROM nifty_options_csv_snapshots').first()
        ]);
        const snapshots = [];
        for (const item of page.results || []) {
          try {
            const rows = JSON.parse(item.data_json);
            if (Array.isArray(rows)) snapshots.push({ id: item.id, date: item.snapshot_date, expiry: item.expiry_date, uploadedAt: item.uploaded_at, fileName: item.file_name, spotPrice: String(item.spot_price), rows });
          } catch { /* Keep malformed stored rows isolated; never delete them during a read. */ }
        }
        const totalRows = Number(total?.total || 0);
        return response({ snapshots, total: totalRows, nextOffset: offset + (page.results || []).length < totalRows ? offset + (page.results || []).length : null }, 200, origin);
      }

      if (request.method === 'PUT') {
        let payload;
        try { payload = await request.json(); } catch { return response({ error: 'Invalid JSON body' }, 400, origin); }
        const snapshot = payload?.snapshot;
        const spot = Number(snapshot?.spotPrice);
        if (!snapshot || typeof snapshot.id !== 'string' || !snapshot.id.trim() || snapshot.id.length > 512
          || !/^\d{4}-\d{2}-\d{2}$/.test(String(snapshot.date || ''))
          || typeof snapshot.expiry !== 'string' || !snapshot.expiry.trim() || snapshot.expiry.length > 40
          || typeof snapshot.uploadedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.uploadedAt))
          || typeof snapshot.fileName !== 'string' || snapshot.fileName.length > 512
          || !Number.isFinite(spot) || spot <= 0 || !Array.isArray(snapshot.rows) || !snapshot.rows.length) {
          return response({ error: 'Invalid NIFTY CSV snapshot metadata or rows.' }, 400, origin);
        }
        const json = JSON.stringify(snapshot.rows);
        if (new TextEncoder().encode(json).byteLength > 4 * 1024 * 1024) return response({ error: 'Snapshot exceeds 4 MB.' }, 413, origin);
        const seen = new Set();
        const numericFields = ['oi', 'oiChange', 'volume', 'iv', 'ltp', 'change', 'bid', 'ask'];
        for (const row of snapshot.rows) {
          const strike = row?.strike;
          const side = row?.side;
          if (typeof strike !== 'number' || !Number.isFinite(strike) || strike <= 0 || !['CE', 'PE'].includes(side)) {
            return response({ error: 'Every row needs a positive numeric strike and CE/PE side.' }, 400, origin);
          }
          const key = strike + '|' + side;
          if (seen.has(key)) return response({ error: 'Duplicate strike/side row in snapshot.' }, 400, origin);
          seen.add(key);
          // Missing OI is retained as unavailable; analytics must not treat it as zero.
          if (row.oi !== undefined && (typeof row.oi !== 'number' || !Number.isFinite(row.oi) || row.oi < 0)) {
            return response({ error: 'Open Interest must be a non-negative number when supplied.' }, 400, origin);
          }
          for (const field of numericFields) {
            const value = row[field];
            if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
              return response({ error: 'Invalid numeric ' + field + ' value.' }, 400, origin);
            }
            if (value !== undefined && ['volume', 'iv', 'ltp', 'bid', 'ask'].includes(field) && value < 0) {
              return response({ error: field + ' cannot be negative.' }, 400, origin);
            }
          }
        }
        const updatedAt = new Date().toISOString();
        await env.MOTI_DB.prepare(
          'INSERT INTO nifty_options_csv_snapshots (id, snapshot_date, expiry_date, uploaded_at, file_name, spot_price, data_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(id) DO UPDATE SET snapshot_date = excluded.snapshot_date, expiry_date = excluded.expiry_date, uploaded_at = excluded.uploaded_at, file_name = excluded.file_name, spot_price = excluded.spot_price, data_json = excluded.data_json, updated_at = excluded.updated_at'
        ).bind(snapshot.id, snapshot.date, snapshot.expiry, snapshot.uploadedAt, snapshot.fileName, spot, json, updatedAt).run();
        await env.MOTI_DB.prepare('DELETE FROM nifty_options_csv_snapshots WHERE snapshot_date < ?1').bind(csvHistoryCutoffDate).run();
        return response({ ok: true, id: snapshot.id, updatedAt }, 200, origin);
      }

      if (request.method === 'PATCH') {
        let payload;
        try { payload = await request.json(); } catch { return response({ error: 'Invalid JSON body' }, 400, origin); }
        const spot = Number(payload?.spotPrice);
        if (typeof payload?.id !== 'string' || !payload.id || !Number.isFinite(spot) || spot <= 0) return response({ error: 'Snapshot id and positive Spot Price are required.' }, 400, origin);
        const result = await env.MOTI_DB.prepare('UPDATE nifty_options_csv_snapshots SET spot_price = ?1, updated_at = ?2 WHERE id = ?3').bind(spot, new Date().toISOString(), payload.id).run();
        if (!Number(result.meta?.changes || 0)) return response({ error: 'Snapshot not found.' }, 404, origin);
        return response({ ok: true, id: payload.id }, 200, origin);
      }

      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id') || '';
        if (!id) return response({ error: 'Snapshot id is required.' }, 400, origin);
        const result = await env.MOTI_DB.prepare('DELETE FROM nifty_options_csv_snapshots WHERE id = ?1').bind(id).run();
        return response({ ok: true, id, deleted: Number(result.meta?.changes || 0) }, 200, origin);
      }
      return response({ error: 'Method not allowed' }, 405, origin);
    }

    if (url.pathname === '/api/penny-history') {
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS moti_penny_stock_history (
          trading_date TEXT NOT NULL,
          symbol TEXT NOT NULL,
          row_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (trading_date, symbol)
        )
      `).run();



      if (request.method === 'GET') {
        const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0);
        const pageSize = 400;
        const result = await env.MOTI_DB.prepare(
          "SELECT row_json FROM moti_penny_stock_history ORDER BY trading_date ASC, symbol ASC LIMIT ?1 OFFSET ?2"
        ).bind(pageSize, offset).all();
        const count = await env.MOTI_DB.prepare("SELECT COUNT(*) AS total FROM moti_penny_stock_history").first();
        try {
          const rows = (result.results || []).map(item => JSON.parse(item.row_json));
          const nextOffset = rows.length === pageSize && offset + rows.length < Number(count?.total || 0) ? offset + rows.length : null;
          return response({ rows, nextOffset, total: Number(count?.total || 0) }, 200, origin);
        } catch {
          return response({ error: 'Stored Penny Scanner history is invalid JSON' }, 500, origin);
        }
      }

      if (request.method === 'PUT') {
        const contentLength = Number(request.headers.get('content-length') || 0);
        if (contentLength > 5 * 1024 * 1024) return response({ error: 'Penny history upload exceeds 5 MB' }, 413, origin);
        let payload;
        try { payload = await request.json(); }
        catch { return response({ error: 'Invalid JSON body' }, 400, origin); }
        if (!Array.isArray(payload.rows) || payload.rows.length === 0) {
          return response({ error: 'Penny history rows are required' }, 400, origin);
        }
        const updatedAt = new Date().toISOString();
        const statements = [];
        for (const row of payload.rows) {
          const date = String(row?.date || '');
          const symbol = String(row?.symbol || '').trim().toUpperCase();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !symbol || !Number.isFinite(Number(row?.close))) {
            return response({ error: 'Each Penny Scanner row needs a valid ISO trading date, symbol and close price.' }, 400, origin);
          }
          const json = JSON.stringify({ ...row, date, symbol });
          if (new TextEncoder().encode(json).byteLength > 16000) {
            return response({ error: 'A Penny Scanner row exceeds the safe storage size.' }, 413, origin);
          }
          statements.push(env.MOTI_DB.prepare(
            'INSERT INTO moti_penny_stock_history (trading_date, symbol, row_json, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(trading_date, symbol) DO UPDATE SET row_json = excluded.row_json, updated_at = excluded.updated_at'
          ).bind(date, symbol, json, updatedAt));
        }
        for (let i = 0; i < statements.length; i += 80) {
          await env.MOTI_DB.batch(statements.slice(i, i + 80));
        }
        return response({ ok: true, saved: statements.length, updatedAt }, 200, origin);
      }
      return response({ error: 'Method not allowed' }, 405, origin);
    }

    if (url.pathname === '/api/penny-metrics') {
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS moti_penny_stock_metrics (
          symbol TEXT PRIMARY KEY,
          promoter_holding REAL,
          roce REAL,
          updated_at TEXT NOT NULL
        )
      `).run();

      if (request.method === 'GET') {
        const result = await env.MOTI_DB.prepare(
          'SELECT symbol, promoter_holding AS promoterHolding, roce, updated_at AS updatedAt FROM moti_penny_stock_metrics ORDER BY symbol'
        ).all();
        return response({ metrics: result.results || [] }, 200, origin);
      }

      if (request.method === 'PUT') {
        const contentLength = Number(request.headers.get('content-length') || 0);
        if (contentLength > 1024 * 1024) return response({ error: 'Penny metrics upload exceeds 1 MB' }, 413, origin);
        let payload;
        try { payload = await request.json(); }
        catch { return response({ error: 'Invalid JSON body' }, 400, origin); }
        if (!Array.isArray(payload.metrics) || payload.metrics.length === 0) {
          return response({ error: 'Penny metrics are required' }, 400, origin);
        }
        const updatedAt = new Date().toISOString();
        const statements = [];
        for (const item of payload.metrics) {
          const symbol = String(item?.symbol || '').trim().toUpperCase();
          const promoter = item?.promoterHolding == null ? null : Number(item.promoterHolding);
          const roce = item?.roce == null ? null : Number(item.roce);
          if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol) ||
              (promoter !== null && (!Number.isFinite(promoter) || promoter < 0 || promoter > 100)) ||
              (roce !== null && (!Number.isFinite(roce) || Math.abs(roce) > 10000)) ||
              (promoter === null && roce === null)) {
            return response({ error: 'Each metric needs a valid NSE symbol and at least one valid Promoter Holding (0–100%) or ROCE value.' }, 400, origin);
          }
          statements.push(env.MOTI_DB.prepare(
            'INSERT INTO moti_penny_stock_metrics (symbol, promoter_holding, roce, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(symbol) DO UPDATE SET promoter_holding = COALESCE(excluded.promoter_holding, moti_penny_stock_metrics.promoter_holding), roce = COALESCE(excluded.roce, moti_penny_stock_metrics.roce), updated_at = excluded.updated_at'
          ).bind(symbol, promoter, roce, updatedAt));
        }
        for (let i = 0; i < statements.length; i += 80) await env.MOTI_DB.batch(statements.slice(i, i + 80));
        return response({ ok: true, saved: statements.length, updatedAt }, 200, origin);
      }
      return response({ error: 'Method not allowed' }, 405, origin);
    }

    if (url.pathname === '/api/nse-data-audit') {
      if (request.method !== 'GET') return response({ error: 'Method not allowed' }, 405, origin);
      if (!env.MOTI_DB) return response({ error: 'MOTI_DB binding is missing' }, 500, origin);
      // Read-only audit: never inserts, updates, or deletes stored scanner rows.
      try {
        // Create empty schema if this database has never used scanner storage.
        // These DDL statements do not alter or delete existing scanner records.
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_scanner_data (
            scanner TEXT PRIMARY KEY NOT NULL,
            data_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )
        `).run();
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_scanner_data_chunks (
            scanner TEXT NOT NULL,
            chunk_key TEXT NOT NULL,
            data_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (scanner, chunk_key)
          )
        `).run();
      const output = {};
      for (const scanner of ['swing', 'smart-money']) {
        // Read only compact metadata. Never select the potentially huge data_json
        // blobs here: D1 caps a single query result at 50 MB.
        const chunks = await env.MOTI_DB.prepare(
          `SELECT chunk_key, updated_at,
             CASE WHEN json_valid(data_json) THEN json_array_length(data_json) ELSE -1 END AS row_count
           FROM moti_scanner_data_chunks WHERE scanner = ?1 ORDER BY chunk_key`
        ).bind(scanner).all();
        let chunkRows = 0;
        const dates = [];
        let latestChunkUpdate = null;
        const invalidChunks = [];
        for (const chunk of (chunks.results || [])) {
          if (Number(chunk.row_count) < 0) {
            invalidChunks.push(chunk.chunk_key);
            continue;
          }
          chunkRows += Number(chunk.row_count || 0);
          dates.push(chunk.chunk_key);
          if (!latestChunkUpdate || String(chunk.updated_at) > latestChunkUpdate) latestChunkUpdate = chunk.updated_at;
        }
        let legacyRows = 0;
        let legacyUpdatedAt = null;
        let legacyAvailable = true;
        try {
          const legacy = await env.MOTI_DB.prepare(
            `SELECT updated_at,
               CASE WHEN json_valid(data_json) THEN json_array_length(data_json) ELSE -1 END AS row_count
             FROM moti_scanner_data WHERE scanner = ?1`
          ).bind(scanner).first();
          if (legacy) {
            legacyRows = Number(legacy.row_count) >= 0 ? Number(legacy.row_count) : 0;
            if (Number(legacy.row_count) < 0) legacyAvailable = false;
            legacyUpdatedAt = legacy.updated_at || null;
          }
        } catch (error) {
          legacyAvailable = false;
        }
        output[scanner] = {
          chunkCount: (chunks.results || []).length,
          chunkRows,
          legacyRows,
          totalRowsBeforeDeduplication: chunkRows + legacyRows,
          firstDate: dates[0] || null,
          lastDate: dates[dates.length - 1] || null,
          latestUpdatedAt: [latestChunkUpdate, legacyUpdatedAt].filter(Boolean).sort().pop() || null,
          invalidChunks,
          legacyAvailable
        };
      }
      return response({ ok: true, readOnly: true, auditedAt: new Date().toISOString(), scanners: output }, 200, origin);
      } catch (error) {
        return response({ error: 'Read-only audit failed: ' + String(error?.message || error) }, 500, origin);
      }
    }

    if (url.pathname !== '/api/data') {
      return response({ error: 'Not found' }, 404, origin);
    }

    if (request.method === 'GET') {
      const scanner = url.searchParams.get('scanner') || '';
      if (!SCANNERS.has(scanner)) return response({ error: 'Unknown scanner' }, 400, origin);
      try {
      // Ensure the legacy snapshot table exists before reading it. Older deployments
      // created it through the write path; a fresh D1 database otherwise throws a
      // SQL "no such table" error here, which the browser surfaces as Failed to fetch.
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS moti_scanner_data (
          scanner TEXT PRIMARY KEY NOT NULL,
          data_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `).run();
      await env.MOTI_DB.prepare(`
        CREATE TABLE IF NOT EXISTS moti_scanner_data_chunks (
          scanner TEXT NOT NULL,
          chunk_key TEXT NOT NULL,
          data_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (scanner, chunk_key)
        )
      `).run();
      if (scanner === 'swing') {
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_scanner_data_state (
            scanner TEXT PRIMARY KEY,
            legacy_migration_blocked INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
          )
        `).run();
      }
      const pageSize = 3; // Keep each mobile response near 2 MB instead of up to 7 MB.
      const pageOffset = (scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth')
        ? Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0) : 0;
      const row = pageOffset === 0 || (scanner !== 'swing' && scanner !== 'smart-money')
        ? await env.MOTI_DB.prepare(
            'SELECT data_json, updated_at FROM moti_scanner_data WHERE scanner = ?1'
          ).bind(scanner).first()
        : null;
      const chunks = (scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth')
        ? await env.MOTI_DB.prepare(
            'SELECT data_json, updated_at FROM moti_scanner_data_chunks WHERE scanner = ?1 ORDER BY chunk_key LIMIT ?2 OFFSET ?3'
          ).bind(scanner, pageSize, pageOffset).all()
        : await env.MOTI_DB.prepare(
            'SELECT data_json, updated_at FROM moti_scanner_data_chunks WHERE scanner = ?1 ORDER BY chunk_key'
          ).bind(scanner).all();
      const chunkCount = (scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth')
        ? await env.MOTI_DB.prepare(
            'SELECT COUNT(*) AS total FROM moti_scanner_data_chunks WHERE scanner = ?1'
          ).bind(scanner).first()
        : null;
      const legacy = row?.data_json ? JSON.parse(row.data_json) : [];
      const chunkRows = (chunks.results || []).flatMap(item => {
        const parsed = JSON.parse(item.data_json);
        return Array.isArray(parsed) ? parsed : [];
      });
        if (scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') {
          const merged = new Map();
          for (const item of [...(Array.isArray(legacy) ? legacy : []), ...chunkRows]) {
            const key = String(item?.date || (scanner === 'smart-money' ? 'undated' : '')) + '|' + String(item?.symbol || '');
            if ((item?.date || scanner === 'smart-money') && item?.symbol) merged.set(key, { ...merged.get(key), ...item });
          }
          const data = Array.from(merged.values()).sort((a, b) =>
            String(a.date || '').localeCompare(String(b.date || '')) ||
            String(a.symbol || '').localeCompare(String(b.symbol || ''))
          );
          const state = scanner === 'swing' ? await env.MOTI_DB.prepare(
            'SELECT legacy_migration_blocked FROM moti_scanner_data_state WHERE scanner = ?1'
          ).bind('swing').first() : null;
          return response({
            scanner,
            data: data.length ? data : null,
            legacyMigrationBlocked: state?.legacy_migration_blocked === 1,
            updatedAt: chunks.results?.[0]?.updated_at || row?.updated_at || null,
            totalChunks: Number(chunkCount?.total || 0),
            nextOffset: pageOffset + (chunks.results || []).length < Number(chunkCount?.total || 0)
              ? pageOffset + (chunks.results || []).length : null
          }, 200, origin);
        }
        return response({ scanner, data: row ? JSON.parse(row.data_json) : null, updatedAt: row?.updated_at || null }, 200, origin);
      } catch (error) {
        console.error('Scanner data GET failed:', error);
        return response({ error: 'Unable to load scanner data', details: String(error?.message || error) }, 500, origin);
      }
    }

    if (request.method === 'PUT') {
      const contentLength = Number(request.headers.get('content-length') || 0);
      if (contentLength > 5 * 1024 * 1024) return response({ error: 'Payload exceeds 5 MB' }, 413, origin);
      let payload;
      try {
        payload = await request.json();
      } catch {
        return response({ error: 'Invalid JSON body' }, 400, origin);
      }
      const scanner = payload.scanner || '';
      if (!SCANNERS.has(scanner)) return response({ error: 'Unknown scanner' }, 400, origin);
      if (payload.data === undefined) return response({ error: 'Missing data' }, 400, origin);
      const incomingJson = JSON.stringify(payload.data);
      if (new TextEncoder().encode(incomingJson).byteLength > 5 * 1024 * 1024) {
        return response({ error: 'Payload exceeds 5 MB' }, 413, origin);
      }
      const updatedAt = new Date().toISOString();

      if ((scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') && (payload.mode === 'replace' || payload.mode === 'merge' || payload.mode === 'replace-date' || payload.mode === 'prune' || payload.mode === 'delete-symbol')) {
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_scanner_data_chunks (
            scanner TEXT NOT NULL,
            chunk_key TEXT NOT NULL,
            data_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (scanner, chunk_key)
          )
        `).run();
      }

      if ((scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') && payload.mode === 'delete-symbol') {
        const symbol = String(payload.symbol || '').trim().toUpperCase();
        if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol)) return response({ error: 'Invalid NSE symbol.' }, 400, origin);
        const chunks = await env.MOTI_DB.prepare(
          'SELECT chunk_key, data_json FROM moti_scanner_data_chunks WHERE scanner = ?1'
        ).bind(scanner).all();
        let rowsRemoved = 0;
        const writes = [];
        for (const chunk of chunks.results || []) {
          let rows = [];
          try {
            const parsed = JSON.parse(chunk.data_json || '[]');
            if (Array.isArray(parsed)) rows = parsed;
          } catch {
            return response({ error: 'Existing scanner history is invalid; refusing to delete.' }, 500, origin);
          }
          const kept = rows.filter(item => String(item?.symbol || '').trim().toUpperCase() !== symbol);
          rowsRemoved += rows.length - kept.length;
          if (kept.length === rows.length) continue;
          if (kept.length) {
            writes.push(env.MOTI_DB.prepare(
              'UPDATE moti_scanner_data_chunks SET data_json = ?1, updated_at = ?2 WHERE scanner = ?3 AND chunk_key = ?4'
            ).bind(JSON.stringify(kept), updatedAt, scanner, chunk.chunk_key));
          } else {
            writes.push(env.MOTI_DB.prepare(
              'DELETE FROM moti_scanner_data_chunks WHERE scanner = ?1 AND chunk_key = ?2'
            ).bind(scanner, chunk.chunk_key));
          }
        }
        const legacy = await env.MOTI_DB.prepare(
          'SELECT data_json FROM moti_scanner_data WHERE scanner = ?1'
        ).bind(scanner).first();
        if (legacy?.data_json) {
          try {
            const parsed = JSON.parse(legacy.data_json);
            if (Array.isArray(parsed)) {
              const kept = parsed.filter(item => String(item?.symbol || '').trim().toUpperCase() !== symbol);
              rowsRemoved += parsed.length - kept.length;
              if (kept.length) {
                writes.push(env.MOTI_DB.prepare(
                  'UPDATE moti_scanner_data SET data_json = ?1, updated_at = ?2 WHERE scanner = ?3'
                ).bind(JSON.stringify(kept), updatedAt, scanner));
              } else {
                writes.push(env.MOTI_DB.prepare('DELETE FROM moti_scanner_data WHERE scanner = ?1').bind(scanner));
              }
            }
          } catch {
            return response({ error: 'Legacy scanner history is invalid; refusing to delete.' }, 500, origin);
          }
        }
        // D1 batch applies the prepared mutations in a single transaction and avoids
        // a slow network round-trip for every affected trading-day chunk.
        for (let offset = 0; offset < writes.length; offset += 50) {
          await env.MOTI_DB.batch(writes.slice(offset, offset + 50));
        }
        return response({ ok: true, scanner, symbol, rowsRemoved, updatedAt }, 200, origin);
      }
      // An empty Swing replace is the explicit Clear History action.
      // Clear only Swing rows from both storage layers so GET cannot resurrect
      // the legacy snapshot after the date chunks have been removed.
      if ((scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') && payload.mode === 'replace' && Array.isArray(payload.data) && payload.data.length === 0) {
        await env.MOTI_DB.prepare(
          'DELETE FROM moti_scanner_data_chunks WHERE scanner = ?1'
        ).bind(scanner).run();
        await env.MOTI_DB.prepare(
          'DELETE FROM moti_scanner_data WHERE scanner = ?1'
        ).bind(scanner).run();
        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_scanner_data_state (
            scanner TEXT PRIMARY KEY,
            legacy_migration_blocked INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
          )
        `).run();
        if (scanner === 'swing') await env.MOTI_DB.prepare(
          'INSERT INTO moti_scanner_data_state (scanner, legacy_migration_blocked, updated_at) VALUES (?1, 1, ?2) ON CONFLICT(scanner) DO UPDATE SET legacy_migration_blocked = 1, updated_at = excluded.updated_at'
        ).bind('swing', updatedAt).run();
        return response({ ok: true, scanner, cleared: true, updatedAt }, 200, origin);
      }

      if ((scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') && payload.mode === 'replace') {
        await env.MOTI_DB.prepare(
          'DELETE FROM moti_scanner_data_chunks WHERE scanner = ?1'
        ).bind(scanner).run();
      }

      if ((scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') && (payload.mode === 'merge' || payload.mode === 'replace-date')) {
        if (!Array.isArray(payload.data) || payload.data.length === 0) {
          return response({
            error: 'No Swing rows supplied for D1 merge.'
          }, 400, origin);
        }

        const byDate = new Map();
        for (const rawItem of payload.data) {
          if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
            return response({
              error: 'Invalid Swing row: each row must be an object. No rows were saved.'
            }, 400, origin);
          }

          const item = rawItem;
          const date = normalizeSwingDate(item.date);
          const symbol = String(item.symbol ?? '').trim().toUpperCase();

          if (!date || !/^[A-Z0-9&.-]{1,30}$/.test(symbol)) {
            return response({
              error: `Invalid Swing row: valid date and NSE symbol are required. Received date="${String(item.date ?? '').slice(0, 40)}", symbol="${String(item.symbol ?? '').slice(0, 40)}". No rows were saved.`
            }, 400, origin);
          }

          const chunkKey = date;
          const rows = byDate.get(chunkKey) || [];
          rows.push({ ...item, date, symbol });
          byDate.set(chunkKey, rows);
        }

        await env.MOTI_DB.prepare(`
          CREATE TABLE IF NOT EXISTS moti_scanner_data_chunks (
            scanner TEXT NOT NULL,
            chunk_key TEXT NOT NULL,
            data_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (scanner, chunk_key)
          )
        `).run();
        for (const [date, incomingRows] of byDate) {
          const existing = payload.mode === 'merge' ? await env.MOTI_DB.prepare(
            'SELECT data_json FROM moti_scanner_data_chunks WHERE scanner = ?1 AND chunk_key = ?2'
          ).bind(scanner, date).first() : null;
          let oldRows = [];
          if (existing?.data_json) {
            try {
              const parsed = JSON.parse(existing.data_json);
              if (Array.isArray(parsed)) oldRows = parsed;
            } catch {
              return response({ error: 'Existing date history is invalid; refusing to overwrite it.' }, 500, origin);
            }
          }
          const merged = new Map();
          for (const item of [...oldRows, ...incomingRows]) {
            const key = String(item.symbol || '');
            const previous = merged.get(key);
            merged.set(key, previous ? {
              ...previous,
              ...Object.fromEntries(Object.entries(item).filter(([field, value]) => value !== undefined && field !== 'sources')),
              sources: Array.from(new Set([
                ...(Array.isArray(previous.sources) ? previous.sources : []),
                ...(Array.isArray(item.sources) ? item.sources : []),
              ])),
            } : item);
          }
          const json = JSON.stringify(Array.from(merged.values()).sort((a, b) => String(a.symbol).localeCompare(String(b.symbol))));
          if (new TextEncoder().encode(json).byteLength > 5 * 1024 * 1024) {
            return response({ error: 'A single trading-day chunk exceeds 5 MB; no data for that day was written.' }, 413, origin);
          }
          await env.MOTI_DB.prepare(
            'INSERT INTO moti_scanner_data_chunks (scanner, chunk_key, data_json, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(scanner, chunk_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at'
          ).bind(scanner, date, json, updatedAt).run();
        }
        return response({ ok: true, scanner, updatedAt, chunksSaved: byDate.size }, 200, origin);
      }

      if ((scanner === 'swing' || scanner === 'smart-money' || scanner === 'technical-wealth') && payload.mode === 'prune') {
        const keepDates = payload.data?.keepDates;
        if (!Array.isArray(keepDates) || keepDates.length === 0 || keepDates.length > 60 || keepDates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(String(date)))) {
          return response({ error: 'Invalid retained-date list; refusing to prune scanner history.' }, 400, origin);
        }
        const placeholders = keepDates.map((_, index) => '?' + (index + 2)).join(', ');
        await env.MOTI_DB.prepare(
          'DELETE FROM moti_scanner_data_chunks WHERE scanner = ?1 AND chunk_key NOT IN (' + placeholders + ')'
        ).bind(scanner, ...keepDates).run();
        // All replacement date chunks have been written before this point.
        await env.MOTI_DB.prepare('DELETE FROM moti_scanner_data WHERE scanner = ?1').bind(scanner).run();
        return response({ ok: true, scanner, retainedDates: keepDates.length, pruned: true, updatedAt }, 200, origin);
      }

      await env.MOTI_DB.prepare(
        'INSERT INTO moti_scanner_data (scanner, data_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(scanner) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at'
      ).bind(scanner, incomingJson, updatedAt).run();
      return response({ ok: true, scanner, updatedAt }, 200, origin);
    }

    return response({ error: 'Method not allowed' }, 405, origin);
  },

  async scheduled(controller, env, ctx) {
    // Cloudflare Cron is configured for 23:10 Asia/Kolkata (17:40 UTC), weekdays.
    // Guard against unexpected/manual trigger dates before requesting the NSE archive.
    const india = indiaTradingDateParts(new Date(controller.scheduledTime));
    if (!isNseFoTradingDay(new Date(controller.scheduledTime), env)) {
      console.log('NSE EQ scheduled import skipped: non-trading day', india.date);
      return;
    }
    const task = (async () => {
      try {
        const summary = await runWeeklyNseImport(env, { period: 'current-day' });
        const status = summary.errors.length || summary.rowsImported === 0 ? 'warning' : 'success';
        console.log('NSE EQ scheduled import completed', JSON.stringify({ date: india.date, status, rowsImported: summary.rowsImported, datesImported: summary.datesImported, skipped: summary.skipped, errors: summary.errors }));
      } catch (error) {
        console.error('NSE EQ scheduled import failed', india.date, String(error?.message || error));
      }
    })();
    ctx.waitUntil(task);
  },
};


// NSE EQ scheduled import is configured in wrangler.toml for 23:10 IST on weekdays.
// One globally named Durable Object coordinates every FYERS market-data call
// from every Finova device. It enforces a conservative 45/minute budget plus
// 1.3 seconds between requests, caches successful responses,
// and coalesces simultaneous identical requests.
export class FyersCoordinator {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.inFlight = new Map();
  }

  async fetch(request) {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    let payload;
    try { payload = await request.json(); } catch { return new Response('Invalid request', { status: 400 }); }
    if (payload.action === 'nifty-index-hsm') {
      try {
        const accessToken = String(payload.accessToken || '');
        if (!accessToken) return Response.json({ error: 'FYERS access token is required for HSM authentication.' }, { status: 400 });
        const hsmKey = extractFyersHsmKey(accessToken);
        const symbolResponse = await fetch('https://api-t1.fyers.in/data/symbol-token', {
          method: 'POST',
          headers: {
            'Authorization': this.env.FYERS_APP_ID + ':' + accessToken,
            'content-type': 'application/json'
          },
          body: JSON.stringify({ symbols: ['NSE:NIFTY50-INDEX'] })
        });
        const symbolBody = await symbolResponse.json();
        if (!symbolResponse.ok) throw new Error(String(symbolBody?.message || 'FYERS HSM symbol-token request failed.'));
        const hsmToken = resolveFyersNiftyHsmToken(symbolBody);
        const snapshot = await this.readNiftyHsmSnapshot(hsmKey, hsmToken);
        return Response.json(snapshot);
      } catch (error) {
        return Response.json({ error: String(error?.message || 'FYERS HSM snapshot failed.') }, { status: 502 });
      }
    }

    if (payload.action === 'usage') {
      const now = Date.now();
      const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
      const stats = await this.state.storage.get('usage:' + indiaDate) || { date: indiaDate, endpoints: {}, features: {}, updatedAt: null };
      const minute = (await this.state.storage.get('minuteReservations') || []).filter(t => t > now - 60000);
      const day = (await this.state.storage.get('dayReservations') || []).filter(t => t > now - 86400000);
      return Response.json({ ...stats, requestsLastMinute: minute.length, requestsToday: day.length, minuteLimit: 45, dailySafetyLimit: 4500, updatedAt: stats.updatedAt || null });
    }

    let target;
    try { target = new URL(String(payload.url || '')); } catch { return new Response('Invalid FYERS URL', { status: 400 }); }
    if (target.hostname !== 'api-t1.fyers.in' || !target.pathname.startsWith('/data/')) {
      return new Response(JSON.stringify({ error: 'Only FYERS market-data endpoints are allowed.' }), {
        status: 400, headers: { 'content-type': 'application/json' }
      });
    }

    const cacheKey = 'response:' + target.toString();
    const ttl = Math.max(0, Math.min(120, Number(payload.cacheTtlSeconds) || 0));
    if (ttl > 0) {
      const cached = await this.state.storage.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        await this.recordUsage(payload.feature, target.pathname, 'cacheHits');
        return new Response(cached.body, {
          status: cached.status,
          headers: { 'content-type': cached.contentType || 'application/json' }
        });
      }
      if (cached) await this.state.storage.delete(cacheKey);
    }

    let pending = this.inFlight.get(cacheKey);
    if (pending) await this.recordUsage(payload.feature, target.pathname, 'coalesced');
    if (!pending) {
      pending = this.fetchAndCache(target, payload.headers || {}, cacheKey, ttl, payload.feature);
      this.inFlight.set(cacheKey, pending);
      const cleanup = () => {
        if (this.inFlight.get(cacheKey) === pending) this.inFlight.delete(cacheKey);
      };
      pending.then(cleanup, cleanup);
    }
    const result = await pending;
    return new Response(result.body, {
      status: result.status,
      headers: { 'content-type': result.contentType || 'application/json' }
    });
  }

  async readNiftyHsmSnapshot(hsmKey, hsmToken) {
    return await new Promise((resolve, reject) => {
      let settled = false;
      let authenticated = false;
      let subscribed = false;
      let socket;
      const timeout = setTimeout(() => finish(new Error('FYERS HSM snapshot timed out before an exchange timestamp arrived.')), 8000);
      const finish = (error, snapshot) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try { if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'snapshot complete'); } catch {}
        if (error) reject(error);
        else resolve(snapshot);
      };
      try {
        socket = new WebSocket('wss://socket.fyers.in/hsm/v1-5/prod');
        socket.binaryType = 'arraybuffer';
        socket.addEventListener('open', () => {
          socket.send(buildFyersHsmAuthFrame(hsmKey));
        });
        socket.addEventListener('message', (event) => {
          try {
            if (!(event.data instanceof ArrayBuffer)) throw new Error('FYERS HSM returned a non-binary message.');
            const bytes = new Uint8Array(event.data);
            if (bytes.length >= 3 && bytes[2] === 1) {
              const ack = parseFyersHsmAcknowledgement(bytes, 1);
              if (!ack.ok) throw new Error('FYERS HSM authentication rejected: ' + ack.status);
              if (!authenticated) {
                authenticated = true;
                socket.send(buildFyersNiftyHsmModeFrame('F'));
                socket.send(buildFyersNiftyHsmSubscribeFrame([hsmToken]));
              }
              return;
            }
            if (bytes.length >= 3 && bytes[2] === 4) {
              const ack = parseFyersHsmAcknowledgement(bytes, 4);
              if (!ack.ok) throw new Error('FYERS HSM NIFTY subscription rejected: ' + ack.status);
              subscribed = true;
              return;
            }
            if (bytes.length >= 3 && bytes[2] === 6) {
              const snapshot = parseFyersNiftyIndexSnapshot(bytes);
              if (snapshot && snapshot.exchFeedTime > 0) {
                if (!subscribed) {
                  // The feed may publish its initial snapshot before the subscription ACK.
                  // The authenticated subscription frame was already sent; the symbol match
                  // and exchange timestamp are the required proof for this one-shot read.
                }
                finish(null, {
                  symbol: snapshot.symbol,
                  exchFeedTime: snapshot.exchFeedTime,
                  ltpRaw: snapshot.ltpRaw,
                  prevCloseRaw: snapshot.prevCloseRaw,
                  highRaw: snapshot.highRaw,
                  lowRaw: snapshot.lowRaw,
                  openRaw: snapshot.openRaw,
                  multiplier: snapshot.multiplier,
                  precision: snapshot.precision,
                  topicId: snapshot.topicId,
                  source: 'fyers-hsm-websocket'
                });
              }
            }
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        });
        socket.addEventListener('error', () => finish(new Error('FYERS HSM WebSocket connection failed.')));
        socket.addEventListener('close', (event) => {
          if (!settled) finish(new Error('FYERS HSM WebSocket closed before snapshot (' + event.code + ').'));
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async recordUsage(feature, pathname, field) {
    const now = Date.now();
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
    const key = 'usage:' + date;
    const endpoint = pathname.split('/').pop() || 'unknown';
    await this.state.storage.transaction(async txn => {
      const stats = await txn.get(key) || { date, endpoints: {}, features: {}, updatedAt: null };
      stats.features ||= {};
      const current = stats.endpoints[endpoint] || { upstreamRequests: 0, cacheHits: 0, coalesced: 0, errors: 0 };
      current[field] = (current[field] || 0) + 1;
      stats.endpoints[endpoint] = current;
      const featureKey = ['nifty-options-scanner', 'moti-tradex', 'shared-market-data'].includes(feature) ? feature : 'shared-market-data';
      const featureStats = stats.features[featureKey] || { upstreamRequests: 0, cacheHits: 0, coalesced: 0, errors: 0 };
      featureStats[field] = (featureStats[field] || 0) + 1;
      stats.features[featureKey] = featureStats;
      stats.updatedAt = new Date(now).toISOString();
      await txn.put(key, stats);
    });
  }

  async reserveSlot() {
    const now = Date.now();
    return this.state.storage.transaction(async txn => {
      const minute = (await txn.get('minuteReservations') || []).filter(t => t > now - 60000);
      const day = (await txn.get('dayReservations') || []).filter(t => t > now - 86400000);
      if (minute.length >= 45) {
        const retryAfterMs = Math.max(1000, minute[0] + 60000 - now);
        await txn.put('minuteReservations', minute);
        await txn.put('dayReservations', day);
        return { allowed: false, retryAfterMs, reason: 'FYERS safety limit reached (45 requests/minute).' };
      }
      if (day.length >= 4500) {
        const retryAfterMs = Math.max(60000, day[0] + 86400000 - now);
        await txn.put('minuteReservations', minute);
        await txn.put('dayReservations', day);
        return { allowed: false, retryAfterMs, reason: 'FYERS daily safety budget reached.' };
      }
      const nextAllowedAt = Number(await txn.get('nextAllowedAt') || 0);
      const scheduledAt = Math.max(now, nextAllowedAt);
      minute.push(scheduledAt);
      day.push(scheduledAt);
      await txn.put('minuteReservations', minute);
      await txn.put('dayReservations', day);
      await txn.put('nextAllowedAt', scheduledAt + 1300);
      return { allowed: true, scheduledAt };
    });
  }

  async fetchAndCache(target, headers, cacheKey, ttl, feature) {
    const slot = await this.reserveSlot();
    if (!slot.allowed) {
      const throttled = {
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          error: slot.reason,
          retryAfterSeconds: Math.ceil(slot.retryAfterMs / 1000)
        })
      };
      // Cache the coordinator's own throttle response briefly too, so repeated
      // refreshes cannot keep re-entering the rate-budget path for this URL.
      await this.state.storage.put(cacheKey, { ...throttled, expiresAt: Date.now() + Math.max(15000, Math.min(120000, slot.retryAfterMs)) });
      return throttled;
    }
    const waitMs = slot.scheduledAt - Date.now();
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));

    await this.recordUsage(feature, target.pathname, 'upstreamRequests');
    try {
      const upstream = await fetch(target.toString(), { headers: new Headers(headers) });
      const body = await upstream.text();
      const result = {
        status: upstream.status,
        contentType: upstream.headers.get('content-type') || 'application/json',
        body
      };
      if (!upstream.ok) await this.recordUsage(feature, target.pathname, 'errors');
      let isRateLimited = upstream.status === 429;
      const retryAfterHeader = Number(upstream.headers.get('retry-after') || 0);
      const rateLimitTtlMs = Math.max(15000, Math.min(120000, retryAfterHeader > 0 ? retryAfterHeader * 1000 : 60000));
      if (!isRateLimited) {
        try {
          const parsedBody = JSON.parse(body);
          const message = String(parsedBody?.message || parsedBody?.error || '');
          isRateLimited = /too many requests|rate[- ]?limit/i.test(message);
        } catch {
          // Non-JSON and malformed responses are not treated as rate limits.
        }
      }
      if (isRateLimited) {
        // FYERS may signal throttling as HTTP 429 or as an error inside HTTP 200.
        // Cache either form briefly to prevent refresh loops from hammering it.
        await this.state.storage.put(cacheKey, { ...result, expiresAt: Date.now() + rateLimitTtlMs });
      } else if (upstream.ok && ttl > 0) {
        await this.state.storage.put(cacheKey, { ...result, expiresAt: Date.now() + ttl * 1000 });
      }
      return result;
    } catch (error) {
      await this.recordUsage(feature, target.pathname, 'errors');
      return {
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'FYERS network request failed.', details: String(error?.message || error) })
      };
    }
  }
}
