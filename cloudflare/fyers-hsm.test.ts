import test from "node:test";
import assert from "node:assert/strict";
import { extractFyersHsmKey, parseFyersNiftyIndexSnapshot } from "./fyers-hsm.ts";

function u16(n: number): number[] { return [(n >>> 8) & 255, n & 255]; }
function i32(n: number): number[] {
  const v = n >>> 0;
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
}
function str(s: string): number[] {
  const b = [...new TextEncoder().encode(s)];
  return [b.length, ...b];
}
function frame(timestamp = 1796200000): Uint8Array {
  const topic = "if|nse_cm|Nifty 50";
  const symbol = "NSE:NIFTY50-INDEX";
  const fields = [2200000, 2180000, timestamp, 2210000, 2170000, 2185000, 1, 0];
  const body = [
    6, 0, 0, 0, 1, ...u16(1),
    83, ...u16(7), ...str(topic), fields.length,
    ...fields.flatMap(i32), 0, 0, ...u16(100), 2,
    ...str("NSE"), ...str("Nifty 50"), ...str(symbol),
  ];
  return new Uint8Array([...u16(body.length), ...body]);
}

test("parses NIFTY index exchange feed timestamp", () => {
  const result = parseFyersNiftyIndexSnapshot(frame());
  assert.equal(result?.symbol, "NSE:NIFTY50-INDEX");
  assert.equal(result?.exchFeedTime, 1796200000);
  assert.equal(result?.topic, "if|nse_cm|Nifty 50");
});

test("rejects truncated and length-mismatched frames", () => {
  assert.throws(() => parseFyersNiftyIndexSnapshot(frame().slice(0, 12)));
  const bad = frame(); bad[1]--;
  assert.throws(() => parseFyersNiftyIndexSnapshot(bad), /length mismatch/);
});

test("rejects invalid exchange timestamps", () => {
  assert.throws(() => parseFyersNiftyIndexSnapshot(frame(0)), /timestamp/);
});

test("extracts HSM key and requires an unexpired JWT", () => {
  const payload = btoa(JSON.stringify({ hsm_key: "test-hsm-key", exp: 2000 }))
    .replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
  assert.equal(extractFyersHsmKey("client:header." + payload + ".signature", 1000), "test-hsm-key");
  assert.throws(() => extractFyersHsmKey("header." + payload + ".signature", 2000), /expired/);
});

test("returns null for a valid snapshot of a different symbol", () => {
  const other = frame();
  const encoded = new TextEncoder().encode("NSE:BANKNIFTY-INDEX");
  // Replace the final length-prefixed symbol without changing the frame shape.
  const oldSymbol = new TextEncoder().encode("NSE:NIFTY50-INDEX");
  const start = other.length - oldSymbol.length;
  other[start - 1] = encoded.length;
  const replacement = new Uint8Array([...other.slice(0, start), ...encoded]);
  const declared = replacement.length - 2;
  replacement[0] = (declared >>> 8) & 255;
  replacement[1] = declared & 255;
  assert.equal(parseFyersNiftyIndexSnapshot(replacement), null);
});

test("rejects unsupported HSM record types rather than guessing their layout", () => {
  const unsupported = frame();
  unsupported[9] = 85;
  assert.throws(() => parseFyersNiftyIndexSnapshot(unsupported), /Unsupported HSM record type/);
});

test("rejects JWTs without expiry or HSM key", () => {
  const encode = (claims: object) => btoa(JSON.stringify(claims))
    .replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
  const noExpiry = encode({ hsm_key: "key" });
  const noKey = encode({ exp: 2000 });
  assert.throws(() => extractFyersHsmKey("h." + noExpiry + ".s", 1000), /expiry/);
  assert.throws(() => extractFyersHsmKey("h." + noKey + ".s", 1000), /hsm_key/);
});
