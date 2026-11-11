import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { andrea10AccountSamples, andrea10PaperCapital } from "./andrea10-reporting-view.ts";
import { mergeMetrics, metricValue } from "./metric-retention.ts";
import { ComparisonStandardMetrics } from "../components/comparison-standard-metrics.tsx";

const now = Date.parse("2026-11-11T16:00:00Z");
const account = { status: "READY", reason: null, currency: "EUR",
  observedAt: new Date(now).toISOString(), balance: 5100, equity: 5150,
  margin: 10, freeMargin: 5140, strategyOpenPnl: null, strategyObservedAt: null };

test("PAPER allocation remains visible without a current quote, never uses DEMO balance", () => {
  assert.equal(andrea10PaperCapital({ initialCapital: 5000 }, null), 5000);
  assert.equal(andrea10PaperCapital({ initialCapital: null }, 5000), 5000);
  assert.equal(andrea10PaperCapital(undefined, null), null);
  assert.equal(andrea10PaperCapital({ initialCapital: NaN }, null), null);
});

test("DEMO account samples retain their own timestamps and cannot become bot performance", () => {
  const samples = andrea10AccountSamples(account, now, false);
  assert.deepEqual(Object.keys(samples), ["balance", "equity"]);
  assert.equal(samples.balance.current, true);
  assert.equal(samples.balance.value, 5100);
  assert.equal(andrea10AccountSamples(account, now + 30_001, false).balance.current, false);
  let merged = mergeMetrics(null, "owner|ANDREA10|DEMO|a", samples);
  merged = mergeMetrics(merged.state, "owner|ANDREA10|DEMO|a", andrea10AccountSamples(null, now, false));
  assert.equal(metricValue(merged.view, "balance"), 5100);
  assert.equal(merged.view.balance.stale, true);
  assert.equal(merged.view.balance.at, account.observedAt);
  assert.equal(andrea10AccountSamples(account, now, true), null);
  const other = mergeMetrics(merged.state, "owner|ANDREA10|DEMO|b", andrea10AccountSamples(null, now, false));
  assert.equal(metricValue(other.view, "balance"), null);
});

test("card labels distinguish account balance from initial capital and retain PAPER capital", () => {
  const props = { totalPnl: null, totalPct: null, openPnl: null, riskAtStop: null,
    closedTrades: 0, tx: key => key, f: { money: v => v == null ? "n/d" : String(v),
      num: v => v == null ? "n/d" : String(v), date: v => v ?? "n/d" }, testIdPrefix: "a10" };
  const demo = renderToStaticMarkup(React.createElement(ComparisonStandardMetrics, {
    ...props, equity: 5150, capital: 5100, capitalLabel: "Saldo conto Axi", equityLabel: "Equity conto Axi",
  }));
  assert.match(demo, /Saldo conto Axi/);
  assert.match(demo, /5100/);
  assert.doesNotMatch(demo, /cmp.capital/);
  assert.match(demo, /data-testid="a10-pnl"[^>]*>n\/d/);
  const paper = renderToStaticMarkup(React.createElement(ComparisonStandardMetrics, {
    ...props, equity: null, capital: 5000,
  }));
  assert.match(paper, /cmp.capital/);
  assert.match(paper, /data-testid="a10-capital"[^>]*>5000/);
});
