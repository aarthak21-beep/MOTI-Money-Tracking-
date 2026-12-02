import test from "node:test";
import assert from "node:assert/strict";
import {
  extractFyersHsmKey,
  parseFyersNiftyIndexSnapshot,
  parseFyersNiftyIndexFullUpdate,
  buildFyersHsmAuthFrame,
  buildFyersHsmModeFrame,
  buildFyersHsmSubscribeFrame,
  resolveFyersNiftyHsmToken,
  parseFyersHsmAcknowledgement,
  applyFyersNiftyIndexFullUpdate,
  FYERS_HSM_PING_FRAME,
  FYERS_HSM_NIFTY_CHANNEL,
  buildFyersNiftyHsmModeFrame,
  buildFyersNiftyHsmSubscribeFrame,
} from "./fyers-hsm.ts";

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
  assert.equal(result?.ltpRaw, 2200000);
  assert.equal(result?.prevCloseRaw, 2180000);
  assert.equal(result?.multiplier, 100);
  assert.equal(result?.precision, 2);
  assert.equal(result!.ltpRaw! / (result!.multiplier * 10 ** result!.precision), 220);
});

test("parses a snapshot and following full update in one mixed feed frame", () => {
  const snapshot = frame();
  const update = [85, ...u16(7), 8, ...[2210000, -2147483648, 1796200005, -2147483648, -2147483648, -2147483648, -2147483648, -2147483648].flatMap(i32)];
  const body = [...snapshot.slice(2), ...update];
  body[5] = 0;
  body[6] = 2; // two DATA_FEED records
  const mixed = new Uint8Array([...u16(body.length), ...body]);

  const parsedSnapshot = parseFyersNiftyIndexSnapshot(mixed);
  assert.equal(parsedSnapshot?.topicId, 7);
  assert.equal(parsedSnapshot?.exchFeedTime, 1796200000);

  const parsedUpdate = parseFyersNiftyIndexFullUpdate(mixed, 7);
  assert.equal(parsedUpdate?.ltpRaw, 2210000);
  assert.equal(parsedUpdate?.exchFeedTime, 1796200005);
  const applied = applyFyersNiftyIndexFullUpdate(parsedSnapshot!, parsedUpdate!);
  assert.equal(applied?.ltpRaw, 2210000);
  assert.equal(applied?.exchFeedTime, 1796200005);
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
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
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

test("rejects unsupported lite HSM record types rather than guessing their layout", () => {
  const unsupported = frame();
  unsupported[9] = 76;
  assert.throws(() => parseFyersNiftyIndexSnapshot(unsupported), /Unsupported HSM record type/);
});

test("rejects JWTs without expiry or HSM key", () => {
  const encode = (claims: object) => btoa(JSON.stringify(claims))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const noExpiry = encode({ hsm_key: "key" });
  const noKey = encode({ exp: 2000 });
  assert.throws(() => extractFyersHsmKey("h." + noExpiry + ".s", 1000), /expiry/);
  assert.throws(() => extractFyersHsmKey("h." + noKey + ".s", 1000), /hsm_key/);
});



test("builds SDK-compatible authentication frame with HSM key only", () => {
  const frame = buildFyersHsmAuthFrame("hsm-secret", "TEST-SDK");
  assert.deepEqual([...frame.slice(0, 4)], [0, 34, 1, 4]);
  assert.equal(new TextDecoder().decode(frame).includes("hsm-secret"), true);
  assert.equal(new TextDecoder().decode(frame).includes("TEST-SDK"), true);
  assert.equal(frame[frame.length - 1], "K".charCodeAt(0));
});

test("builds full-mode frame with little-endian channel bitset", () => {
  const frame = buildFyersHsmModeFrame(11, "F");
  assert.deepEqual([...frame], [0, 17, 12, 2, 1, 0, 8, 0, 8, 0, 0, 0, 0, 0, 0, 2, 0, 1, 70]);
});

test("uses the official SDK NIFTY channel 11 for mode and subscription frames", () => {
  assert.equal(FYERS_HSM_NIFTY_CHANNEL, 11);
  const mode = buildFyersNiftyHsmModeFrame("F");
  assert.deepEqual([...mode.slice(7, 15)], [0, 8, 0, 0, 0, 0, 0, 0]);
  assert.equal(mode[18], 70);
  const subscribe = buildFyersNiftyHsmSubscribeFrame(["if|nse_cm|Nifty 50"]);
  assert.equal(subscribe[subscribe.length - 1], 11);
});

test("builds NIFTY index subscribe frame and ping", () => {
  const frame = buildFyersHsmSubscribeFrame(["if|nse_cm|Nifty 50"], 11);
  assert.equal(frame[2], 4);
  assert.equal(frame[3], 2);
  assert.equal(new TextDecoder().decode(frame).includes("if|nse_cm|Nifty 50"), true);
  assert.deepEqual([...FYERS_HSM_PING_FRAME], [0, 1, 11]);
});

test("rejects invalid HSM frame builder inputs", () => {
  assert.throws(() => buildFyersHsmAuthFrame(""));
  assert.throws(() => buildFyersHsmModeFrame(0));
  assert.throws(() => buildFyersHsmSubscribeFrame([], 11));
  assert.throws(() => buildFyersHsmSubscribeFrame([""], 11));
});


test("resolves the official NIFTY 50 HSM token from FYERS symbol-token response", () => {
  assert.equal(
    resolveFyersNiftyHsmToken({ s: "ok", validSymbol: { "NSE:NIFTY50-INDEX": "1010-999999" } }),
    "if|nse_cm|Nifty 50",
  );
});

test("rejects failed or unexpected symbol-token responses", () => {
  assert.throws(() => resolveFyersNiftyHsmToken({ s: "error", message: "bad symbol" }), /bad symbol/);
  assert.throws(() => resolveFyersNiftyHsmToken({ s: "ok", validSymbol: { "NSE:NIFTY50-INDEX": "1011-123" } }), /NSE cash-market/);
});

function fullUpdate(topicId = 7, fields = [-2147483648, -2147483648, 1796200012]) {
  const body = [6, 0, 0, 0, 2, ...u16(1), 85, ...u16(topicId), fields.length, ...fields.flatMap(i32)];
  return new Uint8Array([...u16(body.length), ...body]);
}

test("parses HSM full updates using the topic ID learned from snapshot", () => {
  const update = parseFyersNiftyIndexFullUpdate(fullUpdate(), 7);
  assert.equal(update?.topicId, 7);
  assert.equal(update?.exchFeedTime, 1796200012);
  assert.equal(update?.ltpRaw, undefined);
  assert.equal(parseFyersNiftyIndexFullUpdate(fullUpdate(8), 7), null);
});

test("full updates preserve omitted fields and reject malformed timestamps", () => {
  assert.equal(parseFyersNiftyIndexFullUpdate(fullUpdate(7, [2250000]), 7)?.ltpRaw, 2250000);
  assert.throws(() => parseFyersNiftyIndexFullUpdate(fullUpdate(7, [-2147483648, -2147483648, 0]), 7), /timestamp/);
  assert.throws(() => parseFyersNiftyIndexFullUpdate(fullUpdate().slice(0, 12), 7));
});

test("applies full-mode updates while preserving omitted snapshot fields", async () => {
  const { applyFyersNiftyIndexFullUpdate } = await import("./fyers-hsm.ts");
  const snapshot = parseFyersNiftyIndexSnapshot(frame());
  assert.ok(snapshot);
  const ltpOnly = parseFyersNiftyIndexFullUpdate(fullUpdate(7, [2250000]), 7);
  assert.ok(ltpOnly);
  const afterLtp = applyFyersNiftyIndexFullUpdate(snapshot, ltpOnly);
  assert.equal(afterLtp?.ltpRaw, 2250000);
  assert.equal(afterLtp?.exchFeedTime, snapshot.exchFeedTime);

  const timestampOnly = parseFyersNiftyIndexFullUpdate(
    fullUpdate(7, [-2147483648, -2147483648, 1796200025]), 7,
  );
  assert.ok(timestampOnly);
  const afterTimestamp = applyFyersNiftyIndexFullUpdate(afterLtp!, timestampOnly);
  assert.equal(afterTimestamp?.ltpRaw, 2250000);
  assert.equal(afterTimestamp?.exchFeedTime, 1796200025);
  assert.equal(applyFyersNiftyIndexFullUpdate(snapshot, { topicId: 8 }), null);
});

test("accumulator rejects invalid updates without changing snapshot", async () => {
  const { applyFyersNiftyIndexFullUpdate } = await import("./fyers-hsm.ts");
  const snapshot = parseFyersNiftyIndexSnapshot(frame());
  assert.ok(snapshot);
  assert.throws(() => applyFyersNiftyIndexFullUpdate(snapshot, { topicId: 7, exchFeedTime: 0 }), /timestamp/);
  assert.throws(() => applyFyersNiftyIndexFullUpdate(snapshot, { topicId: 7, ltpRaw: 1.5 }), /LTP/);
  assert.equal(snapshot.exchFeedTime, 1796200000);
});

test("parses FYERS HSM AUTH and SUBSCRIBE acknowledgements", () => {
  const ack = (type: number, status: string) => {
    const value = [...new TextEncoder().encode(status)];
    const body = [type, 0, 0, ...u16(value.length), ...value];
    return new Uint8Array([...u16(body.length), ...body]);
  };
  assert.deepEqual(parseFyersHsmAcknowledgement(ack(1, "K"), 1), { ok: true, status: "K" });
  assert.deepEqual(parseFyersHsmAcknowledgement(ack(4, "K"), 4), { ok: true, status: "K" });
  assert.deepEqual(parseFyersHsmAcknowledgement(ack(1, "N"), 1), { ok: false, status: "N" });
  assert.deepEqual(parseFyersHsmAcknowledgement(ack(4, "K"), 1), { ok: false, status: "unexpected-message-type" });
  assert.throws(() => parseFyersHsmAcknowledgement(ack(1, "K").slice(0, 7), 1));
});
