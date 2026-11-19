import test from "node:test";
import assert from "node:assert/strict";
import { buildBotPerformanceRows, summarizeClosedRecords } from "./bot-performance-data.ts";

test("period totals use closed trades in the current Rome month and year", () => {
  const result = summarizeClosedRecords([
    { id: "year", at: "2026-01-01T00:00:00+01:00", netProfit: 100 },
    { id: "month-a", at: "2026-11-01T00:05:00+01:00", netProfit: 10 },
    { id: "month-b", at: "2026-11-05T13:00:00+01:00", netProfit: -4 },
    { id: "before-year", at: "2025-12-31T22:00:00Z", netProfit: 50 },
  ], 4, Date.parse("2026-11-17T12:00:00Z"));

  assert.equal(result.historyComplete, true);
  assert.equal(result.monthPnl, 6);
  assert.equal(result.yearPnl, 106);
  assert.equal(result.curve.length, 4);
});

test("period totals stay unavailable when the report is incomplete", () => {
  const result = summarizeClosedRecords([
    { id: "one", at: "2026-11-05T12:00:00Z", netProfit: 4 },
  ], 2, Date.parse("2026-11-17T12:00:00Z"));

  assert.equal(result.historyComplete, false);
  assert.equal(result.historyNote, "incomplete");
  assert.equal(result.monthPnl, null);
  assert.equal(result.yearPnl, null);
  assert.deepEqual(result.curve, []);
});

test("missing close times or profit never become zero", () => {
  const result = summarizeClosedRecords([
    { id: "invalid", at: null, netProfit: null },
  ], 1, Date.parse("2026-11-17T12:00:00Z"));

  assert.equal(result.historyComplete, false);
  assert.equal(result.monthPnl, null);
  assert.equal(result.yearPnl, null);
});

test("an explicitly limited source cannot produce period totals", () => {
  const result = summarizeClosedRecords([], null, Date.parse("2026-11-17T12:00:00Z"), true);

  assert.equal(result.historyComplete, false);
  assert.equal(result.historyNote, "unavailable");
  assert.equal(result.monthPnl, null);
  assert.equal(result.yearPnl, null);
});

test("the summary keeps all 17 bot channels separate and labels each DEMO terminal", () => {
  const unavailableDemo = {
    enabled: false,
    activatedAt: null,
    lastCycleAt: null,
    lastBrokerReadAt: null,
    currency: null,
    orders: [],
    positionMetrics: { status: "UNAVAILABLE", observedAt: null, openPositions: null, openPnl: null },
  };
  const comparison = {
    native: unavailableDemo,
    nativeMetrics: { closedTrades: 0, initialCapital: null, netProfit: null },
    berto3Demo: {
      report: { ...unavailableDemo },
      metrics: { closedTrades: 0, initialCapital: null, netProfit: null },
    },
    mt4Execution: {
      status: "UNAVAILABLE", reason: "BRIDGE_UNAVAILABLE", observedAt: null,
      currency: null, openPositions: null, closedTrades: null, netProfit: null, trades: [],
    },
    simulations: [],
    fiveBrains: null,
  };
  const rows = buildBotPerformanceRows({
    comparison: comparison,
    now: Date.parse("2026-11-17T12:00:00Z"),
  });

  assert.equal(rows.length, 17);
  assert.equal(new Set(rows.map((row) => row.key)).size, 17);
  assert.deepEqual(
    rows.filter((row) => row.channel === "AXI_DEMO").map((row) => [row.name, row.platform]),
    [["BERTO 1", "MT5"], ["BERTO 3", "MT5"], ["BERTO 10", "MT4"], ["ANDREA10", "MT5"]],
  );
  assert.ok(rows.filter((row) => row.channel === "PAPER").every((row) => row.platform === null));
  assert.equal(rows.find((row) => row.key === "BERTO-10-AXI-MT4").monthPnl, null);
  assert.equal(rows.find((row) => row.key === "BERTO-10-AXI-MT4").totalPnl, null);
});

test("monthly PAPER return uses verified opening capital and reconciled history", () => {
  const comparison = {
    native: { enabled: false, orders: [], positionMetrics: { status: "UNAVAILABLE" } },
    nativeMetrics: { closedTrades: 0 },
    berto3Demo: { report: { enabled: false, orders: [], positionMetrics: { status: "UNAVAILABLE" } }, metrics: { closedTrades: 0 } },
    mt4Execution: null,
    simulations: [{
      number: 2, symbol: "US500", enabled: true, startedAt: "2026-01-01T00:00:00Z",
      positions: [], closedTrades: 2, currency: "EUR", initialCapital: 1000,
      equity: 1110, balance: 1110, netProfit: 110, lastCycleAt: null,
      dataHealth: null,
      trades: [
        { id: "prior", closedAt: "2026-10-31T12:00:00Z", netProfit: 100 },
        { id: "current", closedAt: "2026-11-05T12:00:00Z", netProfit: 10 },
      ],
    }],
    fiveBrains: null,
  };
  const row = buildBotPerformanceRows({ comparison, now: Date.parse("2026-11-17T12:00:00Z") })
    .find((item) => item.key === "BERTO-2-PAPER");
  assert.ok(Math.abs(row.monthReturnPct - (10 / 1100 * 100)) < 1e-8);
});

test("percentage stays unavailable for missing currency or capital changes that break reconciliation", () => {
  const base = {
    native: { enabled: false, orders: [], positionMetrics: { status: "UNAVAILABLE" } },
    nativeMetrics: { closedTrades: 0 },
    berto3Demo: { report: { enabled: false, orders: [], positionMetrics: { status: "UNAVAILABLE" } }, metrics: { closedTrades: 0 } },
    mt4Execution: null,
    simulations: [{
      number: 2, symbol: "US500", enabled: true, startedAt: "2026-01-01T00:00:00Z",
      positions: [], closedTrades: 1, currency: "EUR", initialCapital: 1000,
      equity: 1200, balance: 1200, netProfit: 100, lastCycleAt: null, dataHealth: null,
      trades: [{ id: "current", closedAt: "2026-11-05T12:00:00Z", netProfit: 100 }],
    }],
    fiveBrains: null,
  };
  const rows = buildBotPerformanceRows({ comparison: base, now: Date.parse("2026-11-17T12:00:00Z") });
  assert.equal(rows.find((item) => item.key === "BERTO-2-PAPER").monthReturnPct, null);
  base.simulations[0].equity = 1100;
  base.simulations[0].currency = null;
  const missingCurrency = buildBotPerformanceRows({ comparison: base, now: Date.parse("2026-11-17T12:00:00Z") })
    .find((item) => item.key === "BERTO-2-PAPER");
  assert.equal(missingCurrency.monthReturnPct, null);
});

test("Axi DEMO percentages stay hidden when capital belongs to the shared account", () => {
  const native = {
    enabled: true, activatedAt: "2026-01-01T00:00:00Z", lastBrokerReadAt: "2026-11-17T12:00:00Z",
    currency: "EUR", orders: [{ id: "n1", status: "CLOSED", fills: [{ at: "2026-11-05T12:00:00Z" }], netProfit: 10 }],
    positionMetrics: { status: "READY", observedAt: "2026-11-17T12:00:00Z", openPositions: 0, openPnl: 0 },
  };
  const comparison = {
    native, nativeMetrics: { closedTrades: 1, initialCapital: 1000, netProfit: 10 },
    berto3Demo: { report: { enabled: false, orders: [], positionMetrics: { status: "UNAVAILABLE" } }, metrics: { closedTrades: 0 } },
    mt4Execution: null, simulations: [], fiveBrains: null,
  };
  const row = buildBotPerformanceRows({ comparison, now: Date.parse("2026-11-17T12:00:00Z") })
    .find((item) => item.key === "BERTO-1-AXI-MT5");
  assert.equal(row.monthReturnPct, null);
});
