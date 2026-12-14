import { normalize, hasNumericCell, number, parseDate, expiryFromFilename, strikeFromFilename, csvLines, splitCsvLine } from './niftyOptionsCsv';

export type OptionRow = {
  expiry: string; strike: number; type: 'CE' | 'PE'; ltp: number;
  oi: number; changeOi: number; volume: number; dataQuality?: { oi: boolean; changeOi: boolean; volume: boolean; ltp?: boolean }; iv?: number; bid?: number; ask?: number; spot: number;
  source?: 'FYERS LIVE' | 'CSV IMPORT' | 'HISTORICAL SNAPSHOT'; sourceUpdatedAt?: string; mixedSnapshot?: boolean; spotSource?: 'FYERS LIVE' | 'CHAIN UNDERLYING' | 'ESTIMATED' | 'CSV IMPORT' | 'OLD DATA' | 'MANUAL INPUT';
};

const hasNseOiCell = (value?: string) => hasNumericCell(value) || value?.trim() === '-' || value?.trim() === '—';
const estimateSpot = (samples: Array<{ strike: number; ce: number; pe: number }>) => {
  const values = samples.filter(x => x.ce > 5 && x.pe > 5).map(x => x.strike + x.ce - x.pe).filter(x => x > 0).sort((a, b) => a - b);
  if (!values.length) return 0;
  return values[Math.floor(values.length / 2)];
};
const parseNseOptionChain = (text: string, filename: string, fallbackSpot = 0): OptionRow[] => {
  const lines = csvLines(text);
  if (lines.length < 3) throw new Error('NSE Option Chain CSV मध्ये पुरेशा rows नाहीत.');
  // MotiQuant-style NSE exports may contain one or more title / metadata rows.
  // Detect the actual header row instead of assuming it is always physical row 2.
  let headerLineIndex = -1;
  let bestHeaderScore = -1;
  for (let i = 0; i < Math.min(lines.length, 25); i++) {
    const candidate = splitCsvLine(lines[i]).map(normalize);
    const hasStrike = candidate.some(h => ['strike', 'strikeprice', 'strikepr'].includes(h));
    const hasOptionFields = candidate.some(h => ['oi', 'openinterest'].includes(h))
      && candidate.some(h => ['ltp', 'lastprice', 'lasttradedprice'].includes(h));
    if (!hasStrike || !hasOptionFields) continue;
    const score = candidate.filter(h => ['oi', 'openinterest', 'ltp', 'lastprice', 'volume', 'iv', 'chnginoi', 'changeinoi'].includes(h)).length;
    if (score > bestHeaderScore) { bestHeaderScore = score; headerLineIndex = i; }
  }
  if (headerLineIndex < 0) headerLineIndex = 1;
  const headers = splitCsvLine(lines[headerLineIndex]).map(normalize);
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
  for (const line of lines.slice(headerLineIndex + 1)) {
    const c = splitCsvLine(line);
    const strike = fullChain ? number(c[strikeIndex]) : selectedStrike;
    const expiry = fullChain
      ? (expiryIndex >= 0 ? (parseDate(c[expiryIndex] || '') || defaultExpiry) : defaultExpiry)
      : parseDate(c[expiryIndex] || '') || defaultExpiry;
    if (!(strike > 0) || !expiry) continue;
    const ceLtp = number(c[ceLtpIndex]);
    const peLtp = number(c[peLtpIndex]);
    const ceHasData = [oiIndexes[0], changeOiIndexes[0], volumeIndexes[0], ivIndexes[0], ceLtpIndex, bidIndexes[0], askIndexes[0]].some(index => index != null && index >= 0 && hasNumericCell(c[index]));
    const peHasData = [oiIndexes[oiIndexes.length - 1], changeOiIndexes[changeOiIndexes.length - 1], volumeIndexes[volumeIndexes.length - 1], ivIndexes[ivIndexes.length - 1], peLtpIndex, bidIndexes[bidIndexes.length - 1], askIndexes[askIndexes.length - 1]].some(index => index != null && index >= 0 && hasNumericCell(c[index]));
    const rows: OptionRow[] = [];
    // Apply the same negative market-value checks to NSE's duplicate-column layout
    // as to flat CSVs. Missing/dash cells remain allowed; negative Change OI is valid.
    const hasNegativeValue = (indexesToCheck: number[]) => indexesToCheck.some(index =>
      index >= 0 && hasNumericCell(c[index]) && number(c[index]) < 0
    );
    if (ceHasData && hasNegativeValue([oiIndexes[0], volumeIndexes[0], ceLtpIndex, bidIndexes[0] ?? -1, askIndexes[0] ?? -1])) {
      throw new Error('NSE CSV मध्ये CE OI, Volume, LTP, Bid किंवा Ask negative आहे. मूळ CSV तपासा.');
    }
    if (peHasData && hasNegativeValue([oiIndexes[oiIndexes.length - 1], volumeIndexes[volumeIndexes.length - 1], peLtpIndex, bidIndexes[bidIndexes.length - 1] ?? -1, askIndexes[askIndexes.length - 1] ?? -1])) {
      throw new Error('NSE CSV मध्ये PE OI, Volume, LTP, Bid किंवा Ask negative आहे. मूळ CSV तपासा.');
    }
    // Preserve contracts with OI but no traded premium: they belong in OI / PCR / support analysis, never in strategy legs.
    if (ceHasData) rows.push({
      expiry, strike, type: 'CE', ltp: ceLtp,
      oi: number(c[oiIndexes[0]]), changeOi: number(c[changeOiIndexes[0]]),
      volume: number(c[volumeIndexes[0]]), dataQuality: { oi: hasNseOiCell(c[oiIndexes[0]]) && number(c[oiIndexes[0]]) >= 0, changeOi: hasNseOiCell(c[changeOiIndexes[0]]), volume: hasNumericCell(c[volumeIndexes[0]]) && number(c[volumeIndexes[0]]) >= 0, ltp: hasNumericCell(c[ceLtpIndex]) }, iv: number(c[ivIndexes[0]]) || undefined, bid: bidIndexes.length ? number(c[bidIndexes[0]]) || undefined : undefined, ask: askIndexes.length ? number(c[askIndexes[0]]) || undefined : undefined, spot: 0
    });
    if (peHasData) rows.push({
      expiry, strike, type: 'PE', ltp: peLtp,
      oi: number(c[oiIndexes[oiIndexes.length - 1]]),
      changeOi: number(c[changeOiIndexes[changeOiIndexes.length - 1]]),
      volume: number(c[volumeIndexes[volumeIndexes.length - 1]]), dataQuality: { oi: hasNseOiCell(c[oiIndexes[oiIndexes.length - 1]]) && number(c[oiIndexes[oiIndexes.length - 1]]) >= 0, changeOi: hasNseOiCell(c[changeOiIndexes[changeOiIndexes.length - 1]]), volume: hasNumericCell(c[volumeIndexes[volumeIndexes.length - 1]]) && number(c[volumeIndexes[volumeIndexes.length - 1]]) >= 0, ltp: hasNumericCell(c[peLtpIndex]) },
      iv: number(c[ivIndexes[ivIndexes.length - 1]]) || undefined, bid: bidIndexes.length ? number(c[bidIndexes[bidIndexes.length - 1]]) || undefined : undefined, ask: askIndexes.length ? number(c[askIndexes[askIndexes.length - 1]]) || undefined : undefined, spot: 0
    });
    if (rows.length) raw.push({ strike, expiry, ce: ceLtp, pe: peLtp, rows });
  }
  if (!raw.length) throw new Error('या NSE CSV मध्ये वाचता येणारे CE/PE rows सापडले नाहीत. Expiry filename मध्ये DD-MMM-YYYY स्वरूपात द्या किंवा CSV मध्ये Expiry column ठेवा.');
  const spot = fallbackSpot > 0 ? fallbackSpot : estimateSpot(raw);
  if (!(spot > 0)) throw new Error('NIFTY Spot काढता आला नाही. वर Manual NIFTY Spot भरा आणि CSV पुन्हा upload करा.');
  const spotSource = fallbackSpot > 0 ? 'MANUAL INPUT' : 'ESTIMATED';
  return raw.flatMap(x => x.rows.map(r => ({ ...r, spot, spotSource })));
};
export type CsvColumnMapping = Partial<Record<'expiry' | 'strike' | 'type' | 'ltp' | 'oi' | 'changeOi' | 'volume' | 'spot' | 'iv' | 'bid' | 'ask', string>>;

const parseCsv = (text: string, filename = '', fallbackSpot = 0, mapping: CsvColumnMapping = {}): OptionRow[] => {
  const lines = csvLines(text);
  if (lines.length < 2) throw new Error('CSV मध्ये option rows नाहीत.');
  let headerLineIndex = -1;
  const mappedRequired = (['expiry', 'strike', 'type', 'ltp', 'oi', 'changeOi', 'volume'] as const)
    .map(key => mapping[key] ? normalize(mapping[key]!) : '').filter(Boolean);
  for (let i = 0; i < Math.min(lines.length, 25); i++) {
    const candidate = splitCsvLine(lines[i]).map(normalize);
    const mappedHeaderMatch = mappedRequired.length > 0 && mappedRequired.every(header => candidate.includes(header));
    const hasStrike = candidate.some(h => ['strike', 'strikeprice', 'strikepr'].includes(h));
    const hasType = candidate.some(h => ['optiontype', 'type', 'cepe', 'instrumenttype', 'right'].includes(h));
    const hasPriceOrOi = candidate.some(h => ['ltp', 'lastprice', 'lasttradedprice', 'oi', 'openinterest', 'openint'].includes(h));
    if (mappedHeaderMatch || (hasStrike && hasType && hasPriceOrOi)) { headerLineIndex = i; break; }
  }
  if (headerLineIndex < 0) headerLineIndex = 0;
  const headers = splitCsvLine(lines[headerLineIndex]).map(normalize);
  const find = (field: keyof CsvColumnMapping, ...keys: string[]) => mapping[field] ? headers.indexOf(normalize(mapping[field]!)) : headers.findIndex(h => keys.includes(h));
  const expiry = find('expiry', 'expiry', 'expirydate', 'expdate');
  const strike = find('strike', 'strike', 'strikeprice', 'strikepr');
  const type = find('type', 'optiontype', 'type', 'cepe', 'instrumenttype', 'right');
  const ltp = find('ltp', 'ltp', 'lastprice', 'lasttradedprice', 'close');
  const oi = find('oi', 'oi', 'openinterest', 'openint');
  const coi = find('changeOi', 'changeoi', 'changeinopeninterest', 'chginoi');
  const volume = find('volume', 'volume', 'totaltradedvolume', 'tradedvolume', 'vol');
  const iv = find('iv', 'iv', 'impliedvolatility');
  const bid = find('bid', 'bidprice', 'bid');
  const ask = find('ask', 'askprice', 'ask');
  const spot = find('spot', 'underlyingvalue', 'underlyingprice', 'spot', 'indexvalue', 'underlying');
  if ([expiry, strike, type, ltp, oi, coi, volume].some(i => i < 0) || (spot < 0 && !(fallbackSpot > 0))) return parseNseOptionChain(text, filename, fallbackSpot);
  const parsed = lines.slice(headerLineIndex + 1).flatMap(line => {
    const cells = splitCsvLine(line);
    const exp = parseDate(cells[expiry] || '');
    const rawType = (cells[type] || '').trim().toUpperCase();
    const optType = rawType.includes('CE') || rawType === 'CALL' ? 'CE' : rawType.includes('PE') || rawType === 'PUT' ? 'PE' : '';
    const row: OptionRow = {
      expiry: exp, strike: number(cells[strike]), type: optType as 'CE' | 'PE',
      ltp: number(cells[ltp]), oi: number(cells[oi]), changeOi: number(cells[coi]), volume: number(cells[volume]),
      dataQuality: { oi: hasNumericCell(cells[oi]) && number(cells[oi]) >= 0, changeOi: hasNumericCell(cells[coi]), volume: hasNumericCell(cells[volume]) && number(cells[volume]) >= 0, ltp: hasNumericCell(cells[ltp]) },
      iv: iv >= 0 ? number(cells[iv]) : undefined, bid: bid >= 0 ? number(cells[bid]) || undefined : undefined, ask: ask >= 0 ? number(cells[ask]) || undefined : undefined,
      spot: (spot >= 0 ? number(cells[spot]) : 0) || fallbackSpot,
      spotSource: (spot >= 0 ? number(cells[spot]) : 0) > 0 ? 'CSV IMPORT' : fallbackSpot > 0 ? 'MANUAL INPUT' : undefined
    };
    const hasContractData = [oi, coi, volume, iv, ltp].some(index => index >= 0 && hasNumericCell(cells[index]));
    const validNumbers = row.oi >= 0 && row.volume >= 0 && row.ltp >= 0 && (row.bid === undefined || row.bid >= 0) && (row.ask === undefined || row.ask >= 0);
    return exp && optType && row.strike > 0 && row.spot > 0 && validNumbers && hasContractData ? [row] : [];
  });
  if (!parsed.length) throw new Error('CSV मधून वैध NIFTY 50 CE/PE rows मिळाले नाहीत. Expiry, Strike, OptionType, OI, ChangeOI, Volume आणि CSV Spot किंवा Manual Spot तपासा');
  return parsed;
};
export { parseCsv, parseNseOptionChain };
