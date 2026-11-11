import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyDisplayFreshness, DISPLAY_FRESHNESS_HOLD_MS } from "./display-freshness.ts";
import { isSourceCurrent, mergeMetrics } from "./metric-retention.ts";
import { ComparisonMetricCell, staleFields } from "../components/comparison-standard-metrics.tsx";

globalThis.React = React;

const t0 = Date.parse("2026-11-11T10:00:00Z");
const fresh = { value: -1.78, at: "2026-11-11T09:59:52Z", stale: false };
const old = { ...fresh, stale: true };
const run = (prev, metric, time, scope = "owner|bot|PAPER", epoch = "p1") =>
  applyDisplayFreshness(prev?.state, scope, { pnl: metric }, time, { pnl: epoch });

test("read failure at 3 seconds does not mark the value last-known before 15 seconds", () => {
  const initial = run(null, fresh, t0);
  assert.equal(run(initial, old, t0 + 3_000).view.pnl.stale, false);
  assert.equal(run(initial, old, t0 + 14_999).view.pnl.stale, false);
  assert.equal(run(initial, old, t0 + DISPLAY_FRESHNESS_HOLD_MS).view.pnl.stale, true);
  assert.equal(run(initial, old, t0 + 15_000).view.pnl.at, fresh.at, "original clock preserved");
});

test("fresh data resets the per-value counter, even with unchanged profit", () => {
  let r = run(null, fresh, t0);
  r = run(r, old, t0 + 3_000);
  const next = { ...fresh, at: "2026-11-11T10:00:08Z" };
  r = run(r, next, t0 + 12_000);
  r = run(r, { ...next, stale: true }, t0 + 20_000);
  assert.equal(r.view.pnl.stale, false);
  assert.equal(run(r, { ...next, stale: true }, t0 + 26_999).view.pnl.stale, false);
  assert.equal(run(r, { ...next, stale: true }, t0 + 27_000).view.pnl.stale, true);
});

test("rerenders and repeated cached values cannot restart the counter", () => {
  let r = run(null, fresh, t0);
  r = run(r, fresh, t0 + 2_000);
  r = run(r, old, t0 + 3_000);
  r = run(r, old, t0 + 10_000);
  assert.equal(run(r, old, t0 + 15_000).view.pnl.stale, true);
});

test("a changed noncurrent report cannot erase or restart the last fresh receipt clock", () => {
  let r = run(null, fresh, t0);
  const changed = { value: -2.05, at: "2026-11-11T09:59:53Z", stale: true };
  r = run(r, changed, t0 + 3_000);
  assert.equal(r.view.pnl.stale, false, "a changed cached value must not bypass the hold");
  const changedAgain = { ...changed, value: -2.15, at: "2026-11-11T09:59:54Z" };
  r = run(r, changedAgain, t0 + 14_999);
  assert.equal(r.view.pnl.stale, false);
  assert.equal(run(r, changedAgain, t0 + 15_000).view.pnl.stale, true,
    "noncurrent revisions must not restart the hold");
  assert.equal(run(r, changedAgain, t0 + 15_000).view.pnl.at, changedAgain.at);
});

test("a changed noncurrent report cannot transfer grace across position identities", () => {
  const r = run(null, fresh, t0);
  const changed = { value: -2.05, at: "2026-11-11T09:59:53Z", stale: true };
  assert.equal(run(r, changed, t0 + 3_000, undefined, "p2").view.pnl.stale, true);
});

test("report retention and rendered last-known label respect the full 15-second hold", () => {
  const scope = "owner|bot|PAPER";
  const initial = mergeMetrics(null, scope, {
    pnl: { value: fresh.value, at: fresh.at, epoch: "p1", current: true },
  });
  const firstDisplay = applyDisplayFreshness(null, scope, initial.view, t0, { pnl: "p1" }, 1);
  const changed = mergeMetrics(initial.state, scope, {
    pnl: { value: -2.05, at: "2026-11-11T09:59:53Z", epoch: "p1", current: false },
  });
  const tx = key => key === "cmp.lastKnown" ? "Ultimo noto" : key;
  const f = { date: at => at };
  const render = view => renderToStaticMarkup(React.createElement(ComparisonMetricCell, {
    k: "P&L", v: String(view.pnl.value), testId: "pnl",
    stale: staleFields(view, { pnl: "pnl" }).pnl, tx, f,
  }));
  const waiting = applyDisplayFreshness(firstDisplay.state, scope, changed.view,
    t0 + 3_000, { pnl: "p1" }, 2);
  assert.doesNotMatch(render(waiting.view), /Ultimo noto|data-stale="true"|metric-stale-note/);
  const due = applyDisplayFreshness(waiting.state, scope, changed.view,
    t0 + 15_000, { pnl: "p1" }, 3);
  assert.match(render(due.view), /Ultimo noto/);
  assert.match(render(due.view), /data-stale="true"/);
});

test("a fresh successful response resets unchanged ledger metrics; cached stale responses do not", () => {
  const metric = { value: 5000, at: null, stale: false };
  let r = applyDisplayFreshness(null, "scope", { capital: metric }, t0, {}, 1);
  r = applyDisplayFreshness(r.state, "scope", { capital: metric }, t0 + 60_000, {}, 2);
  r = applyDisplayFreshness(r.state, "scope", { capital: { ...metric, stale: true } }, t0 + 63_000, {}, 3);
  assert.equal(r.view.capital.stale, false);
  assert.equal(applyDisplayFreshness(r.state, "scope", { capital: { ...metric, stale: true } },
    t0 + 75_000, {}, 4).view.capital.stale, true);
});

test("fresh recovery restarts the clock; stale data from another scope or position gets no grace", () => {
  let r = run(null, fresh, t0);
  r = run(r, old, t0 + 15_000);
  r = run(r, fresh, t0 + 16_000);
  assert.equal(run(r, old, t0 + 30_999).view.pnl.stale, false);
  assert.equal(run(r, old, t0 + 31_000).view.pnl.stale, true);
  assert.equal(run(r, old, t0 + 17_000, "other|bot|PAPER").view.pnl.stale, true);
  assert.equal(run(r, old, t0 + 17_000, undefined, "p2").view.pnl.stale, true);
  assert.equal(run(null, old, t0).view.pnl.stale, true);
});

test("fields age independently and the execution-price threshold is unchanged", () => {
  const a = applyDisplayFreshness(null, "scope", { pnl: fresh, equity: fresh }, t0);
  const b = applyDisplayFreshness(a.state, "scope", {
    pnl: { ...fresh, at: "2026-11-11T10:00:10Z" }, equity: old,
  }, t0 + 10_000);
  const c = applyDisplayFreshness(b.state, "scope", {
    pnl: { ...b.view.pnl, stale: true }, equity: old,
  }, t0 + 15_000);
  assert.equal(c.view.pnl.stale, false);
  assert.equal(c.view.equity.stale, true);
  assert.equal(isSourceCurrent("2026-11-11T10:00:00Z", t0 + 10_001), false);
});
