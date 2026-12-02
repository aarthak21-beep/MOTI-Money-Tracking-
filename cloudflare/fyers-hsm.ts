/**
 * Defensive parser for FYERS HSM index snapshot frames.
 *
 * Based on FyersDev/fyers-c-sdk (fyers_data_ws.c, HSM v1-5).
 * This module deliberately supports index snapshot frames only. It does not
 * guess at unknown/full/lite frame layouts or turn receipt time into feed time.
 */

export type FyersIndexSnapshot = {
  topicId: number;
  topic: string;
  symbol: string;
  exchange: string;
  exchangeToken: string;
  ltpRaw: number | null;
  prevCloseRaw: number | null;
  highRaw: number | null;
  lowRaw: number | null;
  openRaw: number | null;
  multiplier: number;
  precision: number;
  exchFeedTime: number;
};

const MSG_DATA_FEED = 6;
const DATA_SNAPSHOT = 83;
const INDEX_FIELDS = [
  "ltp",
  "prev_close_price",
  "exch_feed_time",
  "high_price",
  "low_price",
  "open_price",
  "type",
  "symbol",
] as const;

function readU16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readI32(bytes: Uint8Array, offset: number): number {
  const value = (
    (bytes[offset] * 0x1000000) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function readString(bytes: Uint8Array, offset: number): { value: string; next: number } {
  if (offset >= bytes.length) throw new Error("Truncated HSM string length");
  const length = bytes[offset];
  const start = offset + 1;
  const end = start + length;
  if (end > bytes.length) throw new Error("Truncated HSM string value");
  return { value: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end)), next: end };
}

function skipSnapshotRecord(bytes: Uint8Array, offset: number): number {
  if (offset + 3 > bytes.length) throw new Error("Truncated HSM snapshot header");
  offset += 2; // topic ID
  const topic = readString(bytes, offset); offset = topic.next;
  if (offset >= bytes.length) throw new Error("Missing HSM snapshot field count");
  const fieldCount = bytes[offset++];
  if (fieldCount > INDEX_FIELDS.length) throw new Error("Unexpected HSM index field count");
  const fieldsEnd = offset + fieldCount * 4;
  if (fieldsEnd + 5 > bytes.length) throw new Error("Truncated HSM index fields");
  offset = fieldsEnd + 5; // values, reserved bytes, multiplier, precision
  for (let i = 0; i < 3; i++) {
    const value = readString(bytes, offset); offset = value.next;
  }
  return offset;
}

/**
 * Extracts the HSM key from a FYERS JWT. This decodes claims but does not
 * verify the JWT signature; callers must only pass the token retrieved from
 * the trusted, encrypted server-side credential store.
 */
export function extractFyersHsmKey(accessToken: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const token = accessToken.includes(":") ? accessToken.slice(accessToken.indexOf(":") + 1) : accessToken;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) throw new Error("Invalid FYERS JWT");

  const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  let decoded: string;
  try {
    decoded = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  } catch {
    throw new Error("Invalid FYERS JWT payload encoding");
  }

  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(decoded) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid FYERS JWT payload");
  }

  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp <= nowSeconds) {
    throw new Error("FYERS JWT is expired or has no valid expiry");
  }
  if (typeof claims.hsm_key !== "string" || !claims.hsm_key.trim()) {
    throw new Error("FYERS JWT is missing hsm_key");
  }
  return claims.hsm_key;
}

/**
 * Parses one complete HSM DATA_FEED binary message and returns a matching
 * NIFTY index snapshot. Full/lite updates are intentionally ignored because
 * they cannot independently establish a fresh exchange feed timestamp.
 */
export function parseFyersNiftyIndexSnapshot(
  input: ArrayBuffer | Uint8Array,
  expectedSymbol = "NSE:NIFTY50-INDEX",
): FyersIndexSnapshot | null {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 9) throw new Error("HSM frame is too short");

  const declaredPayloadLength = readU16(bytes, 0);
  if (declaredPayloadLength !== bytes.length - 2) {
    throw new Error("HSM frame length mismatch");
  }
  if (bytes[2] !== MSG_DATA_FEED) return null;

  const recordCount = readU16(bytes, 7);
  let offset = 9;
  let match: FyersIndexSnapshot | null = null;

  for (let record = 0; record < recordCount; record++) {
    if (offset >= bytes.length) throw new Error("Truncated HSM record type");
    const dataType = bytes[offset++];

    if (dataType === DATA_SNAPSHOT) {
      if (offset + 3 > bytes.length) throw new Error("Truncated HSM snapshot header");
      const topicId = readU16(bytes, offset);
      offset += 2;
      const topicName = readString(bytes, offset);
      offset = topicName.next;

      if (offset >= bytes.length) throw new Error("Missing HSM snapshot field count");
      const fieldCount = bytes[offset++];
      if (fieldCount > INDEX_FIELDS.length) throw new Error("Unexpected HSM index field count");
      if (offset + fieldCount * 4 + 5 > bytes.length) throw new Error("Truncated HSM index fields");

      const fields: number[] = [];
      for (let i = 0; i < fieldCount; i++) {
        fields.push(readI32(bytes, offset));
        offset += 4;
      }

      // SDK layout: 2 reserved bytes, uint16 multiplier, uint8 precision.
      offset += 2;
      const multiplier = readU16(bytes, offset); offset += 2;
      const precision = bytes[offset++];
      const exchange = readString(bytes, offset); offset = exchange.next;
      const exchangeToken = readString(bytes, offset); offset = exchangeToken.next;
      const symbol = readString(bytes, offset); offset = symbol.next;

      if (topicName.value.startsWith("if|") && symbol.value === expectedSymbol) {
        if (fieldCount < 3) throw new Error("Index snapshot has no exchange feed timestamp");
        const exchFeedTime = fields[2];
        if (!Number.isSafeInteger(exchFeedTime) || exchFeedTime <= 0) {
          throw new Error("Invalid index exchange feed timestamp");
        }
        match = {
          topicId,
          topic: topicName.value,
          symbol: symbol.value,
          exchange: exchange.value,
          exchangeToken: exchangeToken.value,
          ltpRaw: fields[0] === -2147483648 ? null : fields[0],
          prevCloseRaw: fields[1] === -2147483648 ? null : fields[1],
          highRaw: fields[3] === -2147483648 ? null : fields[3],
          lowRaw: fields[4] === -2147483648 ? null : fields[4],
          openRaw: fields[5] === -2147483648 ? null : fields[5],
          multiplier,
          precision,
          exchFeedTime,
        };
      }
    } else if (dataType === 85) {
      // Full updates have a fixed, length-delimited layout and can safely be
      // skipped here; the matching update parser applies them after snapshot.
      if (offset + 3 > bytes.length) throw new Error("Truncated HSM full-update header");
      offset += 2; // topic ID
      const fieldCount = bytes[offset++];
      if (fieldCount > INDEX_FIELDS.length) throw new Error("Unexpected HSM index update field count");
      offset += fieldCount * 4;
      if (offset > bytes.length) throw new Error("Truncated HSM index full-update fields");
    } else {
      throw new Error("Unsupported HSM record type; expected snapshot or full update");
    }
  }

  if (offset !== bytes.length) throw new Error("Unexpected trailing bytes in HSM frame");
  return match;
}


/**
 * Parses HSM full-mode (85) updates for a topic ID learned from its snapshot.
 * The SDK format is topic_id (u16), field_count (u8), then signed BE int32
 * values in the index_val order. INT32_MIN means "field not updated".
 * This parser never treats receipt time as an exchange timestamp.
 */
export type FyersIndexFullUpdate = {
  topicId: number;
  ltpRaw?: number;
  exchFeedTime?: number;
};

export function parseFyersNiftyIndexFullUpdate(
  input: ArrayBuffer | Uint8Array,
  expectedTopicId: number,
): FyersIndexFullUpdate | null {
  if (!Number.isInteger(expectedTopicId) || expectedTopicId < 0 || expectedTopicId > 0xffff) {
    throw new Error("Invalid expected HSM topic ID");
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 9) throw new Error("HSM frame is too short");
  if (readU16(bytes, 0) !== bytes.length - 2) throw new Error("HSM frame length mismatch");
  if (bytes[2] !== MSG_DATA_FEED) return null;

  const recordCount = readU16(bytes, 7);
  let offset = 9;
  let match: FyersIndexFullUpdate | null = null;
  for (let record = 0; record < recordCount; record++) {
    if (offset + 3 > bytes.length) throw new Error("Truncated HSM full-update header");
    const dataType = bytes[offset++];
    if (dataType === 83) {
      // Snapshot records establish topic IDs and may share a packet with
      // subsequent incremental updates. Skip their complete known layout.
      offset = skipSnapshotRecord(bytes, offset);
      continue;
    }
    if (dataType !== 85) throw new Error("Unsupported HSM record type; expected snapshot or full update");
    const topicId = readU16(bytes, offset);
    offset += 2;
    const fieldCount = bytes[offset++];
    if (fieldCount > INDEX_FIELDS.length) throw new Error("Unexpected HSM index update field count");
    const end = offset + fieldCount * 4;
    if (end > bytes.length) throw new Error("Truncated HSM index full-update fields");

    if (topicId === expectedTopicId) {
      const update: FyersIndexFullUpdate = { topicId };
      for (let i = 0; i < fieldCount; i++) {
        const value = readI32(bytes, offset + i * 4);
        if (value === -2147483648) continue;
        if (i === 0) update.ltpRaw = value;
        if (i === 2) {
          if (!Number.isSafeInteger(value) || value <= 0) {
            throw new Error("Invalid index exchange feed timestamp");
          }
          update.exchFeedTime = value;
        }
      }
      match = update;
    }
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("Unexpected trailing bytes in HSM frame");
  return match;
}

const DEFAULT_HSM_SOURCE = "CSDK-3.1.8";
const MAX_FRAME_LENGTH = 0xffff;

function pushU16BE(out: number[], value: number): void {
  out.push((value >>> 8) & 0xff, value & 0xff);
}

function pushFieldHeader(out: number[], fieldId: number, length: number): void {
  out.push(fieldId);
  pushU16BE(out, length);
}

function finishHsmFrame(body: number[]): Uint8Array {
  if (body.length > MAX_FRAME_LENGTH) throw new Error("FYERS HSM frame is too large");
  return new Uint8Array([((body.length >>> 8) & 0xff), body.length & 0xff, ...body]);
}

/** Builds the HSM v1-5 authentication frame used by the official FYERS C SDK. */
export function buildFyersHsmAuthFrame(
  hsmKey: string,
  source = DEFAULT_HSM_SOURCE,
): Uint8Array {
  const encoder = new TextEncoder();
  const tokenBytes = encoder.encode(hsmKey);
  const sourceBytes = encoder.encode(source);
  if (!hsmKey || tokenBytes.length > MAX_FRAME_LENGTH || sourceBytes.length === 0 || sourceBytes.length > MAX_FRAME_LENGTH) {
    throw new Error("Invalid FYERS HSM authentication fields");
  }
  const body: number[] = [1, 4];
  pushFieldHeader(body, 1, tokenBytes.length);
  body.push(...tokenBytes);
  pushFieldHeader(body, 2, 1);
  body.push(0x50); // Production mode: "P"
  pushFieldHeader(body, 3, 1);
  body.push(1);
  pushFieldHeader(body, 4, sourceBytes.length);
  body.push(...sourceBytes);
  return finishHsmFrame(body);
}

/**
 * Builds the SDK's mode frame. The channel bitset is serialized little-endian,
 * matching the official C SDK's uint64_t memcpy on its supported targets.
 */
export function buildFyersHsmModeFrame(channel: number, mode: "F" | "L" = "F"): Uint8Array {
  if (!Number.isInteger(channel) || channel < 1 || channel > 30) {
    throw new Error("FYERS HSM channel must be between 1 and 30");
  }
  if (mode !== "F" && mode !== "L") throw new Error("Unsupported FYERS HSM mode");
  let bits = 1n << BigInt(channel);
  const body: number[] = [12, 2];
  pushFieldHeader(body, 1, 8);
  for (let i = 0; i < 8; i++) {
    body.push(Number(bits & 0xffn));
    bits >>= 8n;
  }
  pushFieldHeader(body, 2, 1);
  body.push(mode === "L" ? 76 : 70);
  return finishHsmFrame(body);
}

/** Builds a subscribe frame for already-converted FYERS HSM symbol tokens. */
export function buildFyersHsmSubscribeFrame(tokens: string[], channel: number): Uint8Array {
  if (!Number.isInteger(channel) || channel < 1 || channel > 30) {
    throw new Error("FYERS HSM channel must be between 1 and 30");
  }
  if (!Array.isArray(tokens) || tokens.length === 0 || tokens.length > 0xffff) {
    throw new Error("FYERS HSM subscription requires 1 to 65535 tokens");
  }
  const encoder = new TextEncoder();
  const encoded = tokens.map((token) => {
    const bytes = encoder.encode(token);
    if (!token || bytes.length === 0 || bytes.length > 0xff) {
      throw new Error("Invalid FYERS HSM symbol token");
    }
    return bytes;
  });
  const symbolsData: number[] = [];
  pushU16BE(symbolsData, encoded.length);
  for (const token of encoded) symbolsData.push(token.length, ...token);

  const body: number[] = [4, 2];
  pushFieldHeader(body, 1, symbolsData.length);
  body.push(...symbolsData);
  pushFieldHeader(body, 2, 1);
  body.push(channel);
  return finishHsmFrame(body);
}

/** Official FYERS C SDK assigns the default NIFTY symbol-update channel to 11. */
export const FYERS_HSM_NIFTY_CHANNEL = 11;

/** NIFTY-specific wrappers keep the verified SDK channel out of call sites. */
export function buildFyersNiftyHsmModeFrame(mode: "F" | "L" = "F"): Uint8Array {
  return buildFyersHsmModeFrame(FYERS_HSM_NIFTY_CHANNEL, mode);
}

export function buildFyersNiftyHsmSubscribeFrame(tokens: string[]): Uint8Array {
  return buildFyersHsmSubscribeFrame(tokens, FYERS_HSM_NIFTY_CHANNEL);
}

/** FYERS HSM application-level ping frame (send every 10 seconds). */
export const FYERS_HSM_PING_FRAME = new Uint8Array([0, 1, 11]);


/**
 * Resolves the HSM token for the NIFTY 50 index from FYERS' symbol-token API
 * response. The mapping is intentionally narrow: do not guess unknown
 * exchange segments or derive index labels from arbitrary user input.
 */
export function resolveFyersNiftyHsmToken(
  payload: unknown,
  expectedSymbol = "NSE:NIFTY50-INDEX",
): string {
  if (!payload || typeof payload !== "object") throw new Error("Invalid FYERS symbol-token response");
  const response = payload as { s?: unknown; validSymbol?: unknown; message?: unknown };
  if (response.s !== "ok" || !response.validSymbol || typeof response.validSymbol !== "object") {
    throw new Error(typeof response.message === "string" ? response.message : "FYERS symbol-token lookup failed");
  }
  if (expectedSymbol !== "NSE:NIFTY50-INDEX") {
    throw new Error("Only the NIFTY 50 index token is currently supported");
  }
  const fytoken = (response.validSymbol as Record<string, unknown>)[expectedSymbol];
  if (typeof fytoken !== "string" || fytoken.slice(0, 4) !== "1010") {
    throw new Error("FYERS did not return a valid NSE cash-market token for NIFTY 50");
  }
  return "if|nse_cm|Nifty 50";
}

/**
 * Applies a parsed full-mode update only to the snapshot that established its
 * topic ID. Omitted HSM fields retain their last known values; receipt time is
 * never substituted for the exchange feed timestamp.
 */
export function applyFyersNiftyIndexFullUpdate(
  snapshot: FyersIndexSnapshot,
  update: FyersIndexFullUpdate,
): FyersIndexSnapshot | null {
  if (update.topicId !== snapshot.topicId) return null;
  if (update.ltpRaw !== undefined && !Number.isSafeInteger(update.ltpRaw)) {
    throw new Error("Invalid NIFTY index LTP update");
  }
  if (update.exchFeedTime !== undefined &&
      (!Number.isSafeInteger(update.exchFeedTime) || update.exchFeedTime <= 0)) {
    throw new Error("Invalid NIFTY index exchange feed timestamp update");
  }
  return {
    ...snapshot,
    ltpRaw: update.ltpRaw !== undefined ? update.ltpRaw : snapshot.ltpRaw,
    exchFeedTime: update.exchFeedTime !== undefined ? update.exchFeedTime : snapshot.exchFeedTime,
  };
}


/**
 * Reads the application-level acknowledgement used by FYERS HSM AUTH (1)
 * and SUBSCRIBE (4) responses. The SDK response carries a length-prefixed
 * status string after the message header and field identifier.
 */
export function parseFyersHsmAcknowledgement(
  input: ArrayBuffer | Uint8Array,
  expectedMessageType: 1 | 4,
): { ok: boolean; status: string } {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 7) throw new Error("FYERS HSM acknowledgement is too short");
  if (readU16(bytes, 0) !== bytes.length - 2) throw new Error("FYERS HSM acknowledgement length mismatch");
  if (bytes[2] !== expectedMessageType) return { ok: false, status: "unexpected-message-type" };
  const statusLength = readU16(bytes, 5);
  const statusEnd = 7 + statusLength;
  if (statusEnd > bytes.length) throw new Error("Truncated FYERS HSM acknowledgement status");
  const status = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(7, statusEnd));
  return { ok: status === "K", status };
}
