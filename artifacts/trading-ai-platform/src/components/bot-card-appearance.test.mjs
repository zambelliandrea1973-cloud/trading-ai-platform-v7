import assert from "node:assert/strict";
import test from "node:test";
import { botCardAppearance, financialTone, linkTone, staleMetricClass } from "./bot-card-appearance.ts";
import {
  isSourceCurrent, findStoredScope, loadRetention, mergeMetrics, purgeOtherOwners, retentionScope, saveRetention,
} from "../lib/metric-retention.ts";

const now = Date.parse("2026-10-23T08:20:05Z");
const fresh = { lastVerifiedAt: "2026-10-23T08:20:00Z", operationalPhase: "MONITORING", issueSince: null, cause: null };
const base = { phase: "MONITORING", enabled: true, stale: false, now, dataHealth: fresh };

test("background follows money only; border follows connection only", () => {
  assert.equal(financialTone({ totalPnl: 12.4 }), "positive");
  assert.equal(financialTone({ totalPnl: -3.1 }), "negative");
  assert.equal(financialTone({ totalPnl: 0 }), "neutral");
  assert.equal(financialTone({ totalPnl: 50, noVerifiedTrades: true }), "positive", "actual total wins");
  assert.equal(financialTone({ totalPnl: -5, noVerifiedTrades: true }), "negative");
  assert.equal(financialTone({ totalPnl: null, noVerifiedTrades: true }), "neutral");
  assert.equal(financialTone({ totalPnl: null }), "unknown");
  // loss with healthy link is not an alarm
  const loss = botCardAppearance(financialTone({ totalPnl: -80 }), linkTone(base));
  assert.equal(loss.data["data-financial"], "negative");
  assert.equal(loss.data["data-link"], "verified");
  // profit with intervention keeps green background and red border
  const fault = botCardAppearance(financialTone({ totalPnl: 80 }), linkTone({ ...base, error: true }));
  assert.equal(fault.data["data-financial"], "positive");
  assert.equal(fault.data["data-link"], "intervention");
});

test("waits, pending, OFF and paused are not connection failures; stale data is orange", () => {
  assert.equal(linkTone({ ...base, phase: "WAIT_SESSION", dataHealth: undefined, marketStatus: "CLOSED" }), "idle");
  assert.equal(linkTone({ ...base, enabled: false, phase: "NOT_STARTED", dataHealth: undefined }), "idle");
  assert.equal(linkTone({ ...base, hasPending: true }), "verified");
  assert.equal(linkTone({ ...base, stale: true }), "recovering");
  assert.equal(linkTone({ ...base, dataHealth: { ...fresh, lastVerifiedAt: "2026-10-23T08:10:00Z" } }), "recovering");
  assert.equal(linkTone(base, { readFailed: true }), "recovering");
  assert.notEqual(linkTone({ ...base, stale: true }), "intervention");
});

test("only stale values get pulse classes", () => {
  assert.equal(staleMetricClass(5, false), "");
  assert.match(staleMetricClass(5, true), /metric-stale-pos/);
  assert.match(staleMetricClass(-5, true), /metric-stale-neg/);
  assert.match(staleMetricClass(0, true), /metric-stale-zero/);
});

const scope = retentionScope("u1", "BERTO_2", "PAPER", [10000, "2026-01-01", "EUR"]);

test("partial nulls retain last verified value with its source time; recovery replaces it", () => {
  let r = mergeMetrics(null, scope, { equity: { value: 10120, at: "T1", epoch: "p1" }, openPnl: { value: 20, at: "T1", epoch: "p1" } });
  assert.deepEqual(r.view.equity, { value: 10120, at: "T1", stale: false });
  r = mergeMetrics(r.state, scope, { equity: { value: null, at: "T2", epoch: "p1" }, openPnl: { value: 25, at: "T2", epoch: "p1" } });
  assert.deepEqual(r.view.equity, { value: 10120, at: "T1", stale: true }, "timestamp not advanced by polling");
  assert.deepEqual(r.view.openPnl, { value: 25, at: "T2", stale: false });
  r = mergeMetrics(r.state, scope, null);
  assert.equal(r.view.equity.stale, true);
  assert.equal(r.view.openPnl.stale, true);
  r = mergeMetrics(r.state, scope, { equity: { value: 10130, at: "T3", epoch: "p1" }, openPnl: { value: 30, at: "T3", epoch: "p1" } });
  assert.deepEqual(r.view.equity, { value: 10130, at: "T3", stale: false });
});

test("closed/changed position or reset never resurrects marks", () => {
  let r = mergeMetrics(null, scope, { openPnl: { value: 20, at: "T1", epoch: "p1" } });
  r = mergeMetrics(r.state, scope, { openPnl: { value: null, at: "T2", epoch: "flat" } });
  assert.equal(r.view.openPnl, undefined);
  const reset = retentionScope("u1", "BERTO_2", "PAPER", [5000, "2026-02-01", "EUR"]);
  r = mergeMetrics(mergeMetrics(null, scope, { equity: { value: 1, at: "T", epoch: null } }).state, reset, { equity: { value: null, at: null, epoch: null } });
  assert.equal(r.view.equity, undefined);
});

function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}

test("storage isolates owner, channel and account fingerprint", () => {
  const store = memStore();
  const a = mergeMetrics(null, scope, { equity: { value: 1, at: "T", epoch: null } }).state;
  saveRetention(a, store);
  const demo = retentionScope("u1", "BERTO_2", "DEMO", [10000, "2026-01-01", "EUR"]);
  assert.equal(loadRetention(demo, store), null);
  assert.equal(loadRetention(retentionScope("u2", "BERTO_2", "PAPER", [10000, "2026-01-01", "EUR"]), store), null);
  assert.equal(loadRetention(scope, store).metrics.equity.value, 1);
  const reset = retentionScope("u1", "BERTO_2", "PAPER", [5000, "2026-02-01", "EUR"]);
  saveRetention(mergeMetrics(null, reset, {}).state, store);
  assert.equal(loadRetention(scope, store), null, "reset replaces old fingerprint");
  assert.equal(findStoredScope("u1|BERTO_2|PAPER|", store), reset);
  purgeOtherOwners("u2", store);
  assert.equal(store.length, 0);
  assert.equal(retentionScope(null, "BERTO_2", "PAPER", []), null);
});

test("finite value with an old source clock is never current", () => {
  const t0 = Date.parse("2026-10-23T08:00:00Z");
  const at = "2026-10-23T08:00:00Z";
  assert.equal(isSourceCurrent(at, t0 + 9_000), true);
  assert.equal(isSourceCurrent(at, t0 + 10_001), false);
  assert.equal(isSourceCurrent(at, t0 + 20_000, { maxAgeMs: 30_000 }), true, "native 30 s limit");
  assert.equal(isSourceCurrent(at, t0 + 1_000, { blocked: true }), false, "report cause / read failure");
  assert.equal(isSourceCurrent(null, t0), false);
  // unchanged non-null mark ages out while time passes
  const s1 = mergeMetrics(null, scope, { equity: { value: 10100, at, epoch: "p1", current: isSourceCurrent(at, t0 + 2_000) } });
  assert.equal(s1.view.equity.stale, false);
  const s2 = mergeMetrics(s1.state, scope, { equity: { value: 10100, at, epoch: "p1", current: isSourceCurrent(at, t0 + 60_000) } });
  assert.deepEqual(s2.view.equity, { value: 10100, at, stale: true });
});

test("cached numeric on HTTP error shows stale, also with empty cache after reload", () => {
  const at = "2026-10-23T08:00:00Z";
  const r = mergeMetrics(null, scope, { equity: { value: 9950, at, epoch: "flat", current: false } });
  assert.deepEqual(r.view.equity, { value: 9950, at, stale: true }, "never pretends fresh");
  const noTime = mergeMetrics(null, scope, { equity: { value: 9950, at: null, epoch: "flat", current: false } });
  assert.equal(noTime.view.equity, undefined, "no valid source time, no cache: not shown");
  // newer retained value beats an older stale server value
  const kept = mergeMetrics(null, scope, { equity: { value: 9990, at: "2026-10-23T08:05:00Z", epoch: "flat" } });
  const after = mergeMetrics(kept.state, scope, { equity: { value: 9950, at, epoch: "flat", current: false } });
  assert.deepEqual(after.view.equity, { value: 9990, at: "2026-10-23T08:05:00Z", stale: true });
});
