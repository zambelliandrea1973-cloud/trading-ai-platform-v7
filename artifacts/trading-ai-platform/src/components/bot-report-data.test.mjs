import assert from "node:assert/strict";
import test from "node:test";
import { buildBotReportData } from "./bot-report-data.ts";

const now = Date.parse("2026-11-18T12:00:00.000Z");

function row(key, channel, initialCapital, records, overrides = {}) {
  return {
    key,
    name: key,
    symbol: "US500",
    channel,
    platform: channel === "AXI_DEMO" ? "MT5" : null,
    currency: "EUR",
    historyComplete: true,
    historyNote: null,
    historyRecords: records.map(([at, netProfit], index) => ({ id: `${key}-${index}`, at, netProfit })),
    initialCapital,
    ...overrides,
  };
}

const sampleRecords = [
  ["2026-10-28T10:00:00.000Z", -100],
  ["2026-11-02T10:00:00.000Z", 200],
  ["2026-11-05T10:00:00.000Z", -50],
  ["2026-11-10T10:00:00.000Z", -30],
  ["2026-11-15T10:00:00.000Z", 80],
];

test("monthly report computes verified counts, returns, averages and realized drawdown", () => {
  const data = buildBotReportData([row("P1", "PAPER", 5_000, sampleRecords)], "MONTH", "PAPER", now);
  const report = data.rows[0];
  assert.equal(report.periodStart, "2026-10-31T23:00:00.000Z");
  assert.equal(report.tradeCount, 4);
  assert.equal(report.winRatePct, 50);
  assert.equal(report.netPnl, 200);
  assert.ok(Math.abs(report.returnPct - (200 / 4_900 * 100)) < 0.0001);
  assert.equal(report.averageTradePnl, 50);
  assert.equal(report.averageWinPnl, 140);
  assert.equal(report.averageLossPnl, -40);
  assert.equal(report.maxLossPnl, -50);
  assert.equal(report.maxDrawdownPnl, -80);
  assert.equal(report.maxDrawdownAt, "2026-11-10T10:00:00.000Z");
  assert.ok(Math.abs(report.maxDrawdownPct - (-80 / 5_100 * 100)) < 0.0001);
  assert.equal(data.summary.returnPct, report.returnPct);
});

test("lifetime starts at each bot's first verified closed trade", () => {
  const data = buildBotReportData([row("P1", "PAPER", 5_000, sampleRecords)], "LIFETIME", "PAPER", now);
  assert.equal(data.rows[0].periodStart, "2026-10-28T10:00:00.000Z");
  assert.equal(data.rows[0].tradeCount, 5);
  assert.equal(data.rows[0].netPnl, 100);
  assert.equal(data.rows[0].returnPct, 2);
});

test("year filter uses the Europe/Rome calendar boundary and opening-period capital", () => {
  const yearly = row("P1", "PAPER", 1_000, [
    ["2025-12-31T22:59:59.000Z", -100],
    ["2025-12-31T23:00:00.000Z", 100],
  ]);
  const data = buildBotReportData([yearly], "YEAR", "PAPER", now);
  assert.equal(data.rows[0].periodStart, "2025-12-31T23:00:00.000Z");
  assert.equal(data.rows[0].tradeCount, 1);
  assert.equal(data.rows[0].netPnl, 100);
  assert.ok(Math.abs(data.rows[0].returnPct - (100 / 900 * 100)) < 0.0001);
});

test("incomplete or capped histories never become report totals", () => {
  const limited = row("BERTO-10-AXI-MT4", "AXI_DEMO", null, sampleRecords, {
    historyComplete: false,
    historyNote: "mt4Limited",
    historyRecords: [],
  });
  const data = buildBotReportData([limited], "LIFETIME", "AXI_DEMO", now);
  assert.equal(data.rows[0].historyState, "incomplete");
  assert.equal(data.rows[0].tradeCount, null);
  assert.equal(data.rows[0].netPnl, null);
  assert.equal(data.rows[0].returnPct, null);
  assert.equal(data.summary.netPnl, null);
  assert.match(data.summary.notice, /mt4Limit/);
});

test("missing capital or currency does not produce unsupported percentages or money", () => {
  const noCapital = row("P1", "PAPER", null, [["2026-11-02T10:00:00.000Z", 100]]);
  const capitalMissing = buildBotReportData([noCapital], "MONTH", "PAPER", now);
  assert.equal(capitalMissing.rows[0].netPnl, 100);
  assert.equal(capitalMissing.rows[0].returnPct, null);

  const noCurrency = row("P2", "PAPER", 1_000, [["2026-11-02T10:00:00.000Z", 100]], { currency: null });
  const currencyMissing = buildBotReportData([noCurrency], "MONTH", "PAPER", now);
  assert.equal(currencyMissing.rows[0].netPnl, null);
  assert.equal(currencyMissing.rows[0].returnPct, null);
});

test("PAPER aggregation uses verified separate capital; DEMO and mixed totals stay separate", () => {
  const paperA = row("PAPER-A", "PAPER", 1_000, [["2026-11-02T10:00:00.000Z", 100]]);
  const paperB = row("PAPER-B", "PAPER", 3_000, [["2026-11-03T10:00:00.000Z", 300]]);
  const paper = buildBotReportData([paperA, paperB], "MONTH", "PAPER", now);
  assert.equal(paper.summary.netPnl, 400);
  assert.equal(paper.summary.returnPct, 10);

  const demoA = row("DEMO-A", "AXI_DEMO", 5_000, [["2026-11-02T10:00:00.000Z", 100]]);
  const demoB = row("DEMO-B", "AXI_DEMO", 5_000, [["2026-11-03T10:00:00.000Z", 100]]);
  const demo = buildBotReportData([demoA, demoB], "MONTH", "AXI_DEMO", now);
  assert.equal(demo.summary.netPnl, 200);
  assert.equal(demo.summary.returnPct, null);
  assert.equal(demo.summary.maxDrawdownPct, null);

  const mixed = buildBotReportData([paperA, demoA], "MONTH", "ALL", now);
  assert.equal(mixed.summary.netPnl, null);
  assert.equal(mixed.summary.returnPct, null);
  assert.match(mixed.summary.notice, /allChannels/);
});

test("lifetime return and drawdown are not pooled across different bot start dates", () => {
  const first = row("PAPER-A", "PAPER", 1_000, [["2026-11-02T10:00:00.000Z", 100]]);
  const second = row("PAPER-B", "PAPER", 2_000, [["2026-11-05T10:00:00.000Z", 200]]);
  const data = buildBotReportData([first, second], "LIFETIME", "PAPER", now);
  assert.equal(data.rows[0].returnPct, 10);
  assert.equal(data.rows[1].returnPct, 10);
  assert.equal(data.summary.returnPct, null);
  assert.equal(data.summary.maxDrawdownPct, null);
});
