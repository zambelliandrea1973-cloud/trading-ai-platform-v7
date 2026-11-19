import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Berto3DemoSummary } from "@workspace/api-client-react";
import { Berto3DemoMetrics } from "./berto3-demo-card";

const NOW = Date.parse("2026-11-19T22:00:00Z");
const observedAt = new Date(NOW).toISOString();
const demo: Berto3DemoSummary = {
  report: {
    enabled: true, liveEnabled: false, phase: "MONITORING", message: "Native MT5 report",
    error: null, activatedAt: observedAt, lastCycleAt: observedAt, lastBrokerReadAt: observedAt,
    currency: "EUR", closedTrades: 2, netProfit: 37, orders: [],
    positionMetrics: {
      status: "READY", source: "AXI_DEMO_MT5", observedAt,
      expiresAt: new Date(NOW + 15_000).toISOString(), currency: "EUR",
      openPnl: 5, openPositions: 1,
    },
  },
  metrics: {
    closedTrades: 2, initialCapital: 5000, finalCapital: 5037, netProfit: 37,
    netReturnPct: 0.74, maxDrawdownPct: 0, maxConsecutiveLosses: 0,
    profitFactor: 2, totalCosts: 0, from: observedAt, to: observedAt,
  },
};
const tx = (key: string) => ({
  "cmp.unavailable": "N/D",
  "cmp.totalPnl": "P&L totale",
  "cmp.totalPct": "Rendimento",
  "cmp.openPnl": "P&L aperto",
  "cmp.equity": "Equity",
  "cmp.capital": "Capitale",
  "cmp.trades": "Trade chiusi",
  "botDetail.openPositions": "Posizioni aperte",
  "lab.mt4.margin": "Margine",
  "b3demo.metricsTitle": "Ambito dati",
  "b3demo.metricsScope": "Metriche native",
}[key] ?? key);
const f = {
  date: (value: string | null) => value ?? "—",
  money: (value: number | null, currency?: string | null) => value == null ? "N/D" : `${value.toFixed(2)} ${currency ?? ""}`.trim(),
  num: (value: number | null, suffix = "") => value == null ? "N/D" : `${value}${suffix}`,
};
const html = (input: Berto3DemoSummary | null, now = NOW, readFailed = false) =>
  renderToStaticMarkup(<Berto3DemoMetrics demo={input} now={now} readFailed={readFailed} tx={tx} f={f} />);

test("BERTO 3 native card exposes comparable Axi metrics without treating account capital as bot capital", () => {
  const output = html(demo);
  assert.match(output, /text-compare-berto-3-demo-open-positions[^>]*>1/);
  assert.match(output, /text-compare-berto-3-demo-open-pnl[^>]*>5\.00 EUR/);
  assert.match(output, /text-compare-berto-3-demo-pnl[^>]*>37\.00 EUR/);
  assert.match(output, /text-compare-berto-3-demo-trades[^>]*>2/);
  assert.match(output, /text-compare-berto-3-demo-pct[^>]*>N\/D/);
  assert.match(output, /text-compare-berto-3-demo-equity[^>]*>N\/D/);
  assert.match(output, /text-compare-berto-3-demo-capital[^>]*>N\/D/);
  assert.match(output, /text-compare-berto-3-demo-margin[^>]*>N\/D/);
  assert.doesNotMatch(output, />0\.74%/);
});

test("BERTO 3 hides expired open-position values and marks old realized data", () => {
  const output = html(demo, NOW + 20_000, true);
  assert.match(output, /text-compare-berto-3-demo-open-positions[^>]*>N\/D/);
  assert.match(output, /text-compare-berto-3-demo-open-pnl[^>]*>N\/D/);
  assert.match(output, /text-compare-berto-3-demo-pnl[^>]*data-stale="true"/);
  assert.match(output, /text-compare-berto-3-demo-trades[^>]*data-stale="true"/);
});
