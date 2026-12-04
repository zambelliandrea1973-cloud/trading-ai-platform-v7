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

test("the summary keeps all 18 bot channels separate and labels each DEMO terminal", () => {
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
      historyComplete: false,
      monthly: { complete: false, closedTrades: null, netProfit: null },
      yearly: { complete: false, closedTrades: null, netProfit: null },
    },
    simulations: [],
    fiveBrains: null,
  };
  const rows = buildBotPerformanceRows({
    comparison: comparison,
    now: Date.parse("2026-11-17T12:00:00Z"),
  });

  assert.equal(rows.length, 18);
  assert.equal(new Set(rows.map((row) => row.key)).size, 18);
  assert.deepEqual(
    rows.filter((row) => row.channel === "AXI_DEMO").map((row) => [row.name, row.platform]),
    [["BERTO 1", "MT5"], ["BERTO 3", "MT5"], ["BERTO 10", "MT4"], ["ANDREA10", "MT5"]],
  );
  assert.ok(rows.filter((row) => row.channel === "PAPER").every((row) => row.platform === null));
  assert.equal(rows.find((row) => row.key === "BERTO-10-AXI-MT4").monthPnl, null);
  assert.equal(rows.find((row) => row.key === "BERTO-10-AXI-MT4").totalPnl, null);
  assert.equal(rows.find((row) => row.key === "BERTO-11-PAPER").dataSource, "MT4");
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

test("BERTO11 performance is shown as its own PAPER portfolio with an MT4 data source", () => {
  const comparison = comparisonFixture();
  comparison.simulations.push({
    strategyId: "BERTO_VARIANT_11", number: 11, symbol: "US500",
    enabled: false, phase: "PAUSED", startedAt: OLD, lastCycleAt: AT,
    dataHealth: { ...health }, currency: "USD", initialCapital: 10_000,
    balance: 10_025, equity: 10_025, netProfit: 25, closedTrades: 1,
    positions: [], trades: [{ ...closed("berto11-close", 25), strategyVersion: "1.24",
      strategyRule: "RESPINTA", sourceEvidence: { terminal: "MT4", environment: "DEMO" } }],
  });
  const row = buildBotPerformanceRows({ comparison, now: NOW }).find(item => item.key === "BERTO-11-PAPER");
  assert.equal(row?.channel, "PAPER");
  assert.equal(row?.platform, null);
  assert.equal(row?.dataSource, "MT4");
  assert.equal(row?.closedTrades, 1);
  assert.equal(row?.monthPnl, 25);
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
  assert.equal(row.initialCapital, null);
});

// Sanitized fixtures follow the actual service serializers, not example profit figures
// from an account. Each channel deliberately has different results to expose mixing.
const NOW = Date.parse("2026-11-19T19:00:00Z");
const AT = new Date(NOW).toISOString();
const OLD = new Date(NOW - 20 * 60_000).toISOString();
const health = { lastVerifiedAt: AT, cause: null, operationalPhase: "POSITION_OPEN", issueSince: null };
const closed = (id, pnl) => ({
  id, group: id, side: "buy", entry: 100, exit: 101, volume: 1,
  netProfit: pnl, costs: 2, riskAmount: 10,
  openedAt: "2026-11-18T10:00:00Z", closedAt: "2026-11-18T11:00:00Z", reason: "STOP",
});
function nativeReport(pnl) {
  return {
    enabled: true, activatedAt: OLD, lastCycleAt: AT, lastBrokerReadAt: AT,
    currency: "EUR", closedTrades: 1, netProfit: pnl,
    positionMetrics: {
      status: "READY", source: "AXI_DEMO_MT5", currency: "EUR",
      observedAt: AT, expiresAt: new Date(NOW + 10_000).toISOString(), openPositions: 1, openPnl: pnl / 10,
    },
    orders: [{
      id: `native-${pnl}`, status: "CLOSED", netProfit: pnl,
      fills: [{ at: "2026-11-18T11:00:00Z", profit: pnl + 2, commission: -2, swap: 0, fee: 0 }],
    }],
  };
}
function comparisonFixture() {
  return {
    native: nativeReport(12),
    nativeMetrics: { closedTrades: 1, initialCapital: 99999, netProfit: 12 },
    nativeAccount: { status: "READY", balance: 99999, equity: 99901, strategyOpenPnl: 999, currency: "EUR" },
    berto3Demo: {
      report: nativeReport(-7), metrics: { closedTrades: 1, initialCapital: 99999, netProfit: -7 },
    },
    mt4Execution: {
      status: "READY", reason: "VERIFIED", observedAt: AT, currency: "EUR",
      openPositions: 2, closedTrades: 1, netProfit: -102, trades: [{
        ticket: "mt4-1", symbol: "US500", side: "sell", volume: 1,
        openPrice: 100, closePrice: 110, openedAt: OLD, closedAt: AT, netProfit: -102,
      }],
      historyComplete: true,
      monthly: { complete: true, closedTrades: 1, netProfit: -102 },
      yearly: { complete: true, closedTrades: 1, netProfit: -102 },
    },
    simulations: Array.from({ length: 10 }, (_, index) => ({
      strategyId: `BERTO_VARIANT_${index + 1}`, number: index + 1, symbol: "US500",
      enabled: index !== 8, phase: index === 8 ? "PAUSED" : "POSITION_OPEN", startedAt: OLD,
      lastCycleAt: AT, dataHealth: { ...health }, currency: "EUR",
      initialCapital: 5000, balance: 5000 + index + 1, equity: 5000 + index + 4,
      netProfit: index + 1, closedTrades: 1,
      positions: [{ id: `open-${index}`, status: "OPEN" }, { id: `pending-${index}`, status: "PENDING" }],
      trades: [closed(`paper-${index}`, index + 1)],
    })),
    fiveBrains: {
      enabled: true, phase: "POSITION_OPEN", lastCycleAt: AT, dataHealth: { ...health },
      currency: "EUR", initialCapital: 5000, balance: 5040, equity: 5045,
      openPnl: 5, netProfit: 40, closedTrades: 1, position: { symbol: "US500", openPnl: 5 },
      trades: [closed("brains", 40)],
    },
  };
}
function andrea10Fixture(mode, pnl) {
  return {
    botId: "ANDREA10", mode, phase: "POSITION_OPEN", lastCycleAt: AT, marketObservedAt: AT,
    closedTrades: 1, netProfit: pnl,
    initialCapital: mode === "SIMULATION" ? 5000 : null,
    equity: mode === "SIMULATION" ? 5000 + pnl + 4 : null,
    openProfit: mode === "SIMULATION" ? 4 : null,
    nativeAccount: { balance: 88888, equity: 88890, strategyOpenPnl: 999, currency: "EUR" },
    trades: [
      { id: `${mode}-closed`, mode, status: "CLOSED", openedAt: OLD, closedAt: AT, netProfit: pnl },
      { id: `${mode}-open`, mode, status: "OPEN", openedAt: AT, closedAt: null, netProfit: null },
    ],
  };
}
function andrea9Fixture() {
  return {
    enabled: true, phase: "POSITION_OPEN", initialCapital: 5000, currency: "EUR",
    balance: 5030, equity: 5036, netProfit: 30, openPnl: 6, closedTrades: 1,
    lastCycleAt: AT, lastMarkedAt: AT, dataHealth: { ...health }, position: { symbol: "US500", openPnl: 6 },
    events: [
      { id: "a9-close", type: "CLOSE", at: AT, symbol: "US500", detail: { netProfit: 30 } },
      { id: "a9-open", type: "OPEN", at: AT, symbol: "US500", detail: {} },
    ],
  };
}

test("all BERTO PAPER sources retain their own counts, P&L and state", () => {
  const rows = buildBotPerformanceRows({ comparison: comparisonFixture(), now: NOW });
  for (let number = 1; number <= 10; number++) {
    const row = rows.find(r => r.key === `BERTO-${number}-PAPER`);
    assert.equal(row.platform, null);
    assert.equal(row.channel, "PAPER");
    assert.equal(row.connection, "fresh");
    assert.equal(row.state, number === 9 ? "paused" : "active");
    assert.equal(row.openPositions, 1, "pending entries are not open positions");
    assert.equal(row.closedTrades, 1);
    assert.equal(row.openPnl, 3);
    assert.equal(row.totalPnl, number);
    assert.equal(row.monthPnl, number);
  }
});

test("BERTO native MT5 and MT4 never borrow PAPER or account results", () => {
  const rows = buildBotPerformanceRows({ comparison: comparisonFixture(), now: NOW });
  for (const [key, pnl] of [["BERTO-1-AXI-MT5", 12], ["BERTO-3-AXI-MT5", -7]]) {
    const row = rows.find(r => r.key === key);
    assert.equal(row.platform, "MT5");
    assert.equal(row.connection, "connected");
    assert.equal(row.openPositions, 1);
    assert.equal(row.closedTrades, 1);
    assert.equal(row.openPnl, pnl / 10);
    assert.equal(row.monthPnl, pnl);
    assert.equal(row.totalPnl, pnl);
    assert.equal(row.initialCapital, null);
    assert.equal(row.equity, null);
  }
  const mt4 = rows.find(r => r.key === "BERTO-10-AXI-MT4");
  assert.equal(mt4.platform, "MT4");
  assert.equal(mt4.connection, "connected");
  assert.equal(mt4.state, "unverified", "a read-only report cannot prove the EA is enabled");
  assert.equal(mt4.openPositions, 2);
  assert.equal(mt4.closedTrades, 1);
  assert.equal(mt4.openPnl, null);
  assert.equal(mt4.totalPnl, null, "the last 100 returned trades are not a lifetime total");
  assert.equal(mt4.monthPnl, -102);
  assert.equal(mt4.yearPnl, -102);
  assert.equal(mt4.historyNote, "mt4Aggregates");
});

test("MT4 keeps each period unavailable unless its own coverage is complete", () => {
  const comparison = comparisonFixture();
  comparison.mt4Execution.monthly = { complete: false, closedTrades: null, netProfit: null };
  comparison.mt4Execution.yearly = { complete: true, closedTrades: 1, netProfit: -102 };
  const row = buildBotPerformanceRows({ comparison, now: NOW })
    .find(item => item.key === "BERTO-10-AXI-MT4");
  assert.equal(row?.monthPnl, null);
  assert.equal(row?.yearPnl, -102);
  assert.equal(row?.historyNote, "mt4Aggregates");

  comparison.mt4Execution.yearly.complete = false;
  const unavailable = buildBotPerformanceRows({ comparison, now: NOW })
    .find(item => item.key === "BERTO-10-AXI-MT4");
  assert.equal(unavailable?.monthPnl, null);
  assert.equal(unavailable?.yearPnl, null);
  assert.equal(unavailable?.historyNote, "mt4Limited");
});

test("ANDREA9, both ANDREA10 channels and Five Brains use their own API records", () => {
  const rows = buildBotPerformanceRows({
    comparison: comparisonFixture(), andrea9: andrea9Fixture(),
    andrea10Paper: andrea10Fixture("SIMULATION", 21), andrea10Demo: andrea10Fixture("DEMO", -11), now: NOW,
  });
  for (const [key, pnl, openPnl, source] of [
    ["ANDREA9-PAPER", 30, 6, "fresh"], ["ANDREA10-SIMULATION", 21, 4, "connected"],
    ["ANDREA10-DEMO", -11, null, "fresh"], ["FIVE-BRAINS-PAPER", 40, 5, "fresh"],
  ]) {
    const row = rows.find(r => r.key === key);
    assert.equal(row.closedTrades, 1);
    assert.equal(row.openPositions, 1);
    assert.equal(row.state, "active");
    assert.equal(row.connection, source);
    assert.equal(row.totalPnl, pnl);
    assert.equal(row.monthPnl, pnl);
    assert.equal(row.openPnl, openPnl);
    assert.equal(row.platform, key === "ANDREA10-DEMO" ? "MT5" : null);
  }
});

test("an unavailable comparison preserves every bot row without invented zeroes", () => {
  const rows = buildBotPerformanceRows({ now: NOW });
  assert.equal(rows.length, 18);
  for (const row of rows) {
    assert.equal(row.state, "unavailable");
    assert.equal(row.connection, "unavailable");
    for (const key of ["openPositions", "closedTrades", "openPnl", "totalPnl", "monthPnl", "equity"]) {
      assert.equal(row[key], null, `${row.key}.${key}`);
    }
  }
});

test("expired open marks disappear while verified closed history remains available", () => {
  const comparison = comparisonFixture();
  for (const item of comparison.simulations) item.dataHealth.lastVerifiedAt = OLD;
  comparison.fiveBrains.dataHealth.lastVerifiedAt = OLD;
  comparison.native.positionMetrics.expiresAt = new Date(NOW - 1).toISOString();
  comparison.berto3Demo.report.positionMetrics.status = "STALE";
  comparison.mt4Execution.observedAt = OLD;
  const andrea9 = andrea9Fixture();
  andrea9.lastMarkedAt = OLD;
  andrea9.dataHealth.lastVerifiedAt = OLD;
  const paper = andrea10Fixture("SIMULATION", 21);
  paper.marketObservedAt = OLD;
  paper.lastCycleAt = OLD;
  const rows = buildBotPerformanceRows({ comparison, andrea9, andrea10Paper: paper, now: NOW });
  for (const row of rows.filter(r => r.channel === "PAPER" &&
    r.key !== "ANDREA10-DEMO" && r.key !== "BERTO-11-PAPER")) {
    assert.equal(row.openPnl, null, row.key);
    assert.equal(row.equity, null, row.key);
    assert.notEqual(row.monthPnl, null, "closed evidence is independent of the current quote");
    assert.equal(row.connection, "waiting");
  }
  for (const key of ["BERTO-1-AXI-MT5", "BERTO-3-AXI-MT5", "BERTO-10-AXI-MT4"]) {
    const row = rows.find(r => r.key === key);
    assert.equal(row.openPositions, null);
    assert.equal(row.openPnl, null);
  }
});

test("partial records and missing P&L cannot fabricate period results for any source", () => {
  const comparison = comparisonFixture();
  comparison.native.orders[0].netProfit = null;
  comparison.berto3Demo.metrics.closedTrades = 2;
  comparison.fiveBrains.trades[0].closedAt = null;
  comparison.simulations[8].trades = [];
  const a9 = andrea9Fixture();
  delete a9.events[0].detail.netProfit;
  const a10 = andrea10Fixture("DEMO", -11);
  a10.trades[0].netProfit = null;
  const rows = buildBotPerformanceRows({ comparison, andrea9: a9, andrea10Demo: a10, now: NOW });
  for (const key of ["BERTO-1-AXI-MT5", "BERTO-3-AXI-MT5", "BERTO-9-PAPER",
    "FIVE-BRAINS-PAPER", "ANDREA9-PAPER", "ANDREA10-DEMO"]) {
    const row = rows.find(r => r.key === key);
    assert.equal(row.monthPnl, null, key);
    assert.equal(row.yearPnl, null, key);
    assert.equal(row.historyComplete, false, key);
    assert.deepEqual(row.curve, [], key);
  }
});
