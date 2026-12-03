import assert from "node:assert/strict";
import test from "node:test";
import { isBridgeEvidenceFresh, mt4NativeReadEvidence, nativeReadEvidence } from "./bridge-evidence";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const report = { deviceId: "work", checkedAt: new Date(NOW).toISOString(),
  accountVerified: true, candlesVerified: true, clockAligned: true };

test("old or future evidence never turns green due to polling or render time", () => {
  assert.equal(nativeReadEvidence(report, "work", NOW).candles, true);
  assert.equal(nativeReadEvidence(report, "work", NOW + 90_001).candles, false);
  assert.equal(nativeReadEvidence(report, "work", NOW - 1).account, false);
  assert.equal(nativeReadEvidence(report, "home", NOW).account, false);
  assert.equal(nativeReadEvidence(report, null, NOW).candles, false);
  assert.equal(nativeReadEvidence({ ...report, clockAligned: false }, "work", NOW).candles, false);
  assert.equal(nativeReadEvidence(report, "work", NOW + 2000, {
    status: "UNREACHABLE", checkedAt: new Date(NOW + 1000).toISOString(),
  }).current, false);
});

test("quotes expire after ten seconds independently of historical candle verification", () => {
  assert.equal(isBridgeEvidenceFresh(report.checkedAt, NOW + 10_000, 10_000), true);
  assert.equal(isBridgeEvidenceFresh(report.checkedAt, NOW + 10_001, 10_000), false);
  assert.equal(isBridgeEvidenceFresh("invalid", NOW, 10_000), false);
  assert.equal(isBridgeEvidenceFresh(null, NOW, 10_000), false);
});

test("MT4 account and candle evidence expire on their own source clocks", () => {
  const diagnostics = {
    checkedAt: new Date(NOW).toISOString(), bridge: "CONNECTED", account: "VERIFIED",
    market: "VERIFIED", quoteAt: new Date(NOW).toISOString(), latestCandleAt: new Date(NOW - 60_000).toISOString(),
  };
  assert.deepEqual(mt4NativeReadEvidence(diagnostics, NOW), {
    current: true, quoteCurrent: true, bridge: "CONNECTED", account: "VERIFIED", market: "VERIFIED", candles: true,
  });
  const oldQuote = mt4NativeReadEvidence(diagnostics, NOW + 10_001);
  assert.equal(oldQuote.account, "VERIFIED");
  assert.equal(oldQuote.market, "NOT_CHECKED");
  assert.equal(oldQuote.candles, false);
  const oldCheck = mt4NativeReadEvidence(diagnostics, NOW + 30_001);
  assert.equal(oldCheck.current, false);
  assert.equal(oldCheck.account, "NOT_CHECKED");
  assert.equal(oldCheck.bridge, "UNKNOWN");
  assert.equal(mt4NativeReadEvidence({ ...diagnostics, latestCandleAt: new Date(NOW - 120_001).toISOString() }, NOW).candles, false);
});
