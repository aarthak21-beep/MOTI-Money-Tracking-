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
      offset += 2;
      offset += 1;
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
          exchFeedTime,
        };
      }
    } else {
      // Unknown/full/lite layouts cannot be safely skipped without their
      // topic context and field count. Fail closed instead of desynchronizing.
      throw new Error("Unsupported HSM record type; expected index snapshot");
    }
  }

  if (offset !== bytes.length) throw new Error("Unexpected trailing bytes in HSM frame");
  return match;
}
