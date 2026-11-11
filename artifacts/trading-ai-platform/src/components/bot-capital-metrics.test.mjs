import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotCapitalMetrics, usableCapitalMargin, positionMarginValue, capitalMarginText } from "./bot-capital-metrics.tsx";
import { I18nProvider } from "../lib/i18n.tsx";
globalThis.React = React;
globalThis.window ??= { localStorage: { getItem: () => "it", setItem: () => {} } };
const render = props => renderToStaticMarkup(React.createElement(I18nProvider, null,
  React.createElement(BotCapitalMetrics, props)));
const now = Date.now();
const report = { strategyId: "BERTO_VARIANT_10", mode: "PAPER", openPositions: 1, margin: 250,
  capital: 5000, currency: "EUR", observedAt: new Date(now).toISOString(),
  reason: "MT5_ORDER_CALC_MARGIN", positions: [{ id: "one", margin: 250 }] };
const tx = (key) => key;
const f = { money: (v, c) => `${v} ${c}`, num: (v, s = "") => `${v}${s}`, date: v => v };

test("margin shows euro amount and percent of assigned capital, never initial risk", () => {
  assert.equal(capitalMarginText(250, 5000, "EUR", f, tx), "250 EUR · 5%");
  const html = render({
    report, openPositions: 1, mode: "PAPER", tx, f, testId: "capital",
  });
  assert.match(html, /data-testid="capital-count">1/);
  assert.match(html, /capital\.positionOpen/);
  assert.match(html, /capital.paper/);
  assert.match(html, /250 EUR · 5%/);
  assert.match(html, /data-testid="capital-info"/);
});

test("the same position count distinguishes open, flat and unavailable across bot cards", () => {
  const make = (openPositions) => render({
    report: undefined, openPositions, mode: "PAPER", tx, f, testId: "position-state",
  });
  assert.match(make(1), /capital\.positionOpen/);
  assert.match(make(0), /capital\.positionFlat/);
  assert.match(make(null), /capital\.positionUnknown/);
});

test("unknown and expired margins stay unavailable; a verified flat book shows zero", () => {
  assert.equal(usableCapitalMargin(report, now), 250);
  assert.equal(usableCapitalMargin(report, now + 31_000), null);
  assert.equal(usableCapitalMargin({ ...report, margin: null }, now), null);
  assert.equal(usableCapitalMargin({ ...report, openPositions: 0, positions: [], margin: 0, reason: "FLAT" }, now), 0);
  assert.equal(usableCapitalMargin({ ...report, openPositions: 0, positions: [], margin: 0, reason: "FLAT" }, now + 31_000), null);
  assert.equal(positionMarginValue(report, "other-position", now), null);
  assert.equal(positionMarginValue(report, "one", now), 250);
  assert.equal(positionMarginValue(report, "one", now + 31_000), null);
});

test("DEMO is not labelled as simulated and a count mismatch suppresses the margin", () => {
  const html = render({
    report: { ...report, mode: "DEMO" }, openPositions: 2, mode: "DEMO", tx, f, testId: "capital",
  });
  assert.match(html, /capital.demo/);
  assert.match(html, /capital.unavailable/);
  assert.doesNotMatch(html, /250 EUR/);
});

import { mergeCapitalRetention } from "./bot-capital-metrics.tsx";

test("capital retention keeps last verified margin and count as stale, never invents zero", () => {
  const base = { scope: "u1|BERTO_2|PAPER|10000", epoch: "p1", countAt: null };
  let r = mergeCapitalRetention(null, { ...base, amount: 120.5, amountAt: "2026-10-23T08:00:00Z", count: 1 });
  assert.deepEqual(r.amount, { value: 120.5, at: "2026-10-23T08:00:00Z", stale: false });
  r = mergeCapitalRetention(r.state, { ...base, amount: null, amountAt: "2026-10-23T08:01:00Z", count: 1 });
  assert.deepEqual(r.amount, { value: 120.5, at: "2026-10-23T08:00:00Z", stale: true }, "original observedAt");
  assert.equal(r.count.stale, false, "fresh ledger count does not pulse");
  const failed = mergeCapitalRetention(r.state, { ...base, amount: null, amountAt: null, count: null, readFailed: true });
  assert.equal(failed.count.value, 1);
  assert.equal(failed.count.stale, true);
  assert.equal(failed.amount.stale, true);
  const moved = mergeCapitalRetention(r.state, { ...base, epoch: "p2", amount: null, amountAt: null, count: 1 });
  assert.equal(moved.amount, null, "position change clears margin");
  const recount = mergeCapitalRetention(r.state, { ...base, amount: null, amountAt: null, count: 2 });
  assert.equal(recount.amount, null, "different count context clears margin");
  const reset = mergeCapitalRetention(r.state, { ...base, scope: "u1|BERTO_2|PAPER|5000", amount: null, amountAt: null, count: null });
  assert.equal(reset.amount, null);
  assert.equal(reset.count, null);
  const other = mergeCapitalRetention(r.state, { ...base, scope: "u2|BERTO_2|PAPER|10000", amount: null, amountAt: null, count: 1 });
  assert.equal(other.amount, null, "owner isolation");
  const cached = mergeCapitalRetention(null, { ...base, amount: 80, amountAt: "2026-10-23T08:00:00Z", count: 1, readFailed: true });
  assert.deepEqual(cached.amount, { value: 80, at: "2026-10-23T08:00:00Z", stale: true });
  const none = mergeCapitalRetention(null, { ...base, amount: null, amountAt: null, count: 1 });
  assert.equal(none.amount, null);
});
