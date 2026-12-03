import assert from "node:assert/strict";
import test from "node:test";
import { isBridgeEvidenceFresh, nativeReadEvidence } from "./bridge-evidence";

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
