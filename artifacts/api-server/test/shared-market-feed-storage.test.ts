import assert from "node:assert/strict";
import test from "node:test";
import { hydrateMarketFeed, prepareMarketBroadcast, splitMarketPayload } from "../src/lib/shared-market-feed-storage";

const version = "a".repeat(64), otherVersion = "b".repeat(64);
const bars = { m1: [{ time: 1, open: 10, high: 11, low: 9, close: 10 }] };
const quote = { observedAt: "2026-11-04T15:00:00Z", quoteTime: 1234, bid: 10, ask: 11 };
const split = { payload: quote, hasHistory: true, historyVersion: version, fallbackHistory: false };
const delta = { streamId: "fixture", baseHistoryVersion: version, payload: quote };

test("a quote patch never needs native history in memory or persistence input", () => {
  const result = prepareMarketBroadcast("simulation/market-data", split, delta);
  assert.equal(result.history, undefined);
  assert.equal(result.historyVersion, version);
  assert.equal(result.restoreHistory, false);
  assert.deepEqual(result.payload, quote);
  assert.ok(JSON.stringify(result).length < 500);
});

test("full publications split the quote without changing clocks, history or the native input", () => {
  const payload = { ...quote, bars };
  const original = structuredClone(payload);
  const result = prepareMarketBroadcast("simulation/market-data", split,
    { streamId: "fixture", historyVersion: otherVersion, payload });
  assert.deepEqual(result.payload, quote);
  assert.deepEqual(result.history, { bars });
  assert.equal(result.historyVersion, otherVersion);
  assert.deepEqual(payload, original);
  assert.deepEqual(hydrateMarketFeed({
    payload: result.payload, history: result.history, historyVersion: otherVersion,
  }).payload, { ...quote, bars, broadcastHistoryVersion: otherVersion });
});

test("a fallback snapshot requests an atomic restore of acknowledged history", () => {
  const result = prepareMarketBroadcast("simulation/market-data", { ...split, fallbackHistory: true }, delta);
  assert.equal(result.history, undefined);
  assert.equal(result.restoreHistory, true);
  assert.equal(result.fallbackHistory, false);
});

test("legacy quote patches move only the exact PC-acknowledged history", () => {
  const fallbackBars = { m1: [{ time: 2, close: 999 }] };
  const previous = { payload: { ...quote, bars: fallbackBars, broadcastHistoryBars: bars,
    broadcastHistoryVersion: version }, historyVersion: null, hasHistory: false, fallbackHistory: false };
  const result = prepareMarketBroadcast("simulation/market-data", previous, delta);
  assert.deepEqual(result.history, { bars });
  assert.equal(result.payload.observedAt, quote.observedAt);
  assert.equal(result.restoreHistory, false);
});

test("mismatched bases, unsolicited histories and missing histories fail closed", () => {
  for (const sample of [
    { ...delta, baseHistoryVersion: otherVersion },
    { ...delta, historyVersion: version },
    { ...delta, payload: { ...quote, bars } },
  ]) assert.throws(() => prepareMarketBroadcast("simulation/market-data", split, sample), /ripubblicare/);
  assert.throws(() => prepareMarketBroadcast("simulation/market-data", {
    ...split, hasHistory: false, payload: quote,
  }, delta), /ripubblicare/);
  assert.throws(() => prepareMarketBroadcast("simulation/market-data", split, {
    streamId: "fixture", historyVersion: version, payload: quote,
  }), /storico nativo completo/);
});

test("split fallback payloads preserve both distinct histories and clocks", () => {
  const native = { ...quote, bars, broadcastHistoryVersion: version,
    broadcastHistoryBars: { m1: [{ time: 0 }] } };
  const separated = splitMarketPayload(native);
  assert.equal(separated.fallbackHistory, true);
  assert.deepEqual(separated.payload, quote);
  assert.deepEqual(hydrateMarketFeed({ payload: separated.payload, history: separated.history,
    historyVersion: separated.historyVersion }).payload, native);
  assert.deepEqual(hydrateMarketFeed({ payload: native, history: null, historyVersion: null }).payload, native);
});

test("inventory has no history handshake and keeps its existing data contract", () => {
  const payload = { accountId: "fixture", symbols: [] };
  const result = prepareMarketBroadcast("simulation/inventory", split, { streamId: "fixture", payload });
  assert.deepEqual(result.payload, payload);
  assert.equal(result.history, undefined);
  assert.throws(() => prepareMarketBroadcast("simulation/inventory", split,
    { streamId: "fixture", payload, historyVersion: version }), /inventario/);
});

test("a legacy instance's full write wins during rolling Publish", () => {
  const legacy = { ...quote, bars: { m1: [{ time: 99 }] }, broadcastHistoryVersion: otherVersion };
  const hydrated = hydrateMarketFeed({ payload: legacy, history: { bars }, historyVersion: version });
  assert.deepEqual(hydrated.payload, legacy);
  assert.notDeepEqual(hydrated.payload.bars, bars);
});
