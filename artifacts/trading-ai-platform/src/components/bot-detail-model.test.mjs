import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BotDetailPanel } from "./bot-detail-panel.tsx";
import { berto10TradeContext } from "./berto10-trade-context.ts";
import { ComparisonStandardMetrics } from "./comparison-standard-metrics.tsx";
import { I18nProvider } from "../lib/i18n.tsx";
import {
  buildAndrea10Detail,
  buildAndrea9Detail,
  buildBertoSimulationDetail,
  buildFiveBrainsDetail,
  buildNativeBertoDetail,
} from "./bot-detail-model.ts";

globalThis.React = React;
globalThis.window ??= { localStorage: { getItem: () => "it", setItem: () => {} } };
const renderPanel = (props) => {
  const client = new QueryClient();
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client },
    React.createElement(I18nProvider, null, React.createElement(BotDetailPanel, props))));
};

const at = "2026-10-28T12:00:00.000Z";
const tx = (_key, fallback) => fallback ?? _key;
const f = {
  money: (value, currency) => value == null ? "—" : `${Number(value).toFixed(2)}${currency ? ` ${currency}` : ""}`,
  num: (value, suffix = "") => value == null ? "—" : `${Number(value).toFixed(2)}${suffix}`,
  date: (value) => value ?? "—",
};
const trade = (id, netProfit, closedAt = at) => ({
  id, group: id, side: "buy", entry: 100, exit: 110, volume: 1, netProfit, costs: 0,
  riskAmount: 5, openedAt: at, closedAt, reason: "verified close",
});

test("ANDREA10 PAPER detail builds an isolated closed-trade performance curve", () => {
  const model = buildAndrea10Detail({
    botId: "ANDREA10", mode: "SIMULATION", phase: "MONITORING", reason: "",
    liveEnabled: false, demoAllowed: false, blockers: [], signals: [],
    closedTrades: 1, netProfit: 12.5, winRate: 100, lastCycleAt: at,
    strategy: "H1 breakout", validation: "Out-of-sample profitability not verified.",
    initialCapital: 5000, equity: 5012.5, openProfit: 0, stopRisk: 0,
    marketObservedAt: at,
    trades: [
      { id: "paper-closed", mode: "SIMULATION", symbol: "US500", side: "BUY", status: "CLOSED",
        openedAt: at, closedAt: at, entry: 100, stop: 90, target: 110, volume: 1, netProfit: 12.5 },
      { id: "demo-closed", mode: "DEMO", symbol: "USTECH", side: "SELL", status: "CLOSED",
        openedAt: at, closedAt: at, entry: 100, stop: 110, target: 90, volume: 1, netProfit: 99 },
      { id: "paper-open", mode: "SIMULATION", symbol: "USTECH", side: "BUY", status: "OPEN",
        openedAt: at, closedAt: null, entry: 100, stop: 90, target: 110, volume: 1, netProfit: null },
    ],
  }, tx, f);
  assert.equal(model.id, "ANDREA10_PAPER");
  assert.equal(model.closedTrades.length, 1);
  assert.equal(model.openTrades.length, 1);
  assert.equal(model.closedCurve.length, 1);
  assert.equal(model.closedCurve[0].netProfit, 12.5);
  assert.equal(model.closedTrades[0].id, "paper-closed");
});

test("BERTO 10 separates closed groups from four open positions and labels their recorded methods", () => {
  const ids = [
    "B10:RS:2026-11-09:1:7499.00:1:1",
    "B10:RS:2026-11-09:2:7499.00:1:1",
    "B10:RR:2026-11-09:2026-11-09T14:33:00.000Z:7452.00:1:1",
    "B10:RS:2026-11-09:2:7452.00:2:REV:1",
  ];
  const portfolio = {
    strategyId: "BERTO_VARIANT_10", number: 10, symbol: "US500", label: "B10",
    enabled: true, phase: "MONITORING", currency: "EUR", initialCapital: 5000,
    balance: 5010, equity: 5020, closedTrades: 2, rules: [], riskPercent: 1,
    riskBasis: "LEVEL_GROUP", lastCycleAt: at, startedAt: at,
    positions: ids.map(id => ({ id, status: "OPEN", side: "buy", volume: 1,
      entry: 100, stop: 95, openedAt: at, pnlHistory: [{ at, netProfit: 2 }] })),
    trades: [
      { ...trade("B10:RS:2026-11-09:2:7452.00:1:1", 3), group: "first" },
      { ...trade("B10:RS:2026-11-09:2:7452.00:2:1", 4), group: "second" },
      { ...trade("B10:RS:2026-11-09:2:7452.00:2:2", 3), group: "second" },
    ],
  };
  const model = buildBertoSimulationDetail(portfolio, tx, f, Date.parse(at));
  assert.equal(model.metrics.find(m => m.label === "botDetail.closedGroups").value, "2");
  assert.equal(model.metrics.find(m => m.label === "botDetail.openPositions").value, "4");
  assert.equal(model.metrics.find(m => m.label === "botDetail.pendingPositions").value, "0");
  assert.equal(model.closedTrades.length, 3);
  assert.match(model.openTrades[0].context, /methodRespinta.*session 1/);
  assert.match(model.openTrades[1].context, /methodRespinta.*session 2/);
  assert.match(model.openTrades[2].context, /methodBreakout15.*14:33/);
  assert.match(model.openTrades[3].context, /methodReversal/);
  assert.match(model.closedTrades[2].context, /leg 2/);
  const html = renderPanel({ model, tx, f });
  assert.match(html, /Open positions: 4/);
  assert.match(html, /Pending entries: 0/);
  assert.match(html, /Recorded closed positions: 3/);
  assert.match(html, /methodRespinta/);
  const pendingModel = buildBertoSimulationDetail({
    ...portfolio, positions: [...portfolio.positions, { id: "B10:RS:2026-11-09:2:7510.00:1:2", status: "PENDING" }],
  }, tx, f, Date.parse(at));
  assert.equal(pendingModel.metrics.find(m => m.label === "botDetail.openPositions").value, "4");
  assert.equal(pendingModel.metrics.find(m => m.label === "botDetail.pendingPositions").value, "1");
});

test("BERTO 10 does not infer a method from an unknown identifier", () => {
  assert.equal(berto10TradeContext("legacy-id", tx, f), "botDetail.reference: legacy-id");
});

test("comparison metrics distinguish closed groups, open positions and pending entries", () => {
  const html = renderToStaticMarkup(React.createElement(ComparisonStandardMetrics, {
    tx, f, testIdPrefix: "counts", closedTrades: 2, closedTradesLabel: "Gruppi chiusi",
    openPositions: 4, pendingPositions: 0,
    totalPnl: 0, totalPct: 0, openPnl: 0, riskAtStop: 0, equity: 5000, capital: 5000,
  }));
  assert.match(html, /Gruppi chiusi/);
  assert.match(html, /data-testid="counts-trades">2/);
  assert.match(html, /data-testid="counts-open-positions">4/);
  assert.match(html, /data-testid="counts-pending-positions">0/);
});

test("BERTO PAPER, Five Brains, and Andrea9 details use their own recorded trades", () => {
  const portfolio = {
    strategyId: "BERTO_VARIANT_2", number: 2, label: "Breakout", symbol: "US500",
    riskPercent: 1, riskBasis: "TRADE", rules: ["recorded rule"], enabled: true,
    phase: "MONITORING", reason: null, brokerSymbol: null, initialCapital: 1000,
    currency: "EUR", balance: 1010, equity: 1015, netProfit: 10, netReturnPct: 1.5,
    maxDrawdownPct: 0, closedTrades: 1, winRate: 100, profitFactor: 2,
    averageR: 1, totalCosts: 0, startedAt: at, lastCycleAt: at,
    commissionPerLot: 0, slippagePoints: 0,
    positions: [
      { id: "open-1", side: "buy", entry: 100, stop: 95, takeProfit: null, volume: 1,
        status: "OPEN", openedAt: at, exitAt: at, riskAmount: 5, pnlHistory: [{ at, netProfit: 3 }] },
      { id: "pending-1", side: "sell", entry: 105, stop: 110, takeProfit: null, volume: 1,
        status: "PENDING", openedAt: null, exitAt: at, riskAmount: 5 },
    ],
    trades: [trade("berto-close", 10)],
  };
  const berto = buildBertoSimulationDetail(portfolio, tx, f, Date.parse(at), {
    number: 2, marketId: "US500", status: "CLOSED", timeZone: "America/New_York", checkedAt: at,
  });
  assert.equal(berto.openTrades.length, 1);
  assert.equal(berto.pendingTrades.length, 1);
  assert.equal(berto.closedTrades[0].id, "berto-close");
  assert.equal(berto.closedCurve[0].netProfit, 10);
  assert.equal(berto.state, "cmp.stateActivePosition");
  assert.match(berto.marketStatuses[0].value, /cmp.marketStatus.CLOSED/);
  const bertoWaitingSession = buildBertoSimulationDetail({
    ...portfolio, positions: [], phase: "MONITORING",
  }, tx, f, Date.parse(at), {
    number: 2, marketId: "US500", status: "CLOSED", timeZone: "America/New_York", checkedAt: at,
  });
  assert.equal(bertoWaitingSession.state, "cmp.waitSessionOpen");

  const fiveBrains = buildFiveBrainsDetail({
    enabled: true, phase: "POSITION_OPEN", reason: null, initialCapital: 5000, currency: "EUR",
    balance: 5010, equity: 5015, openPnl: 5, netProfit: 10, netReturnPct: 0.3,
    maxDrawdownPct: 1, closedTrades: 1, winRatePct: 100, riskAtStop: 10, lastCycleAt: at,
    runtime: {
      ready: true, proposal: { decision: "BUY", finalScore: 0.8, sizeMultiplier: 1, hardVeto: false },
      evidence: {}, bertoLearning: {
        applied: true, sampleSize: 4, minimumSampleSize: 8, winRatePct: 62.5,
        baselineDecision: "SELL", baselineScore: 0.7,
        sourceSummary: { BERTO_1_DEMO: { closedTrades: 3 }, BERTO_2_10_PAPER: { closedTrades: 6 } },
      },
    },
    position: { side: "buy", entry: 100, stop: 95, volume: 1, riskAmount: 10, openedAt: at, openPnl: 5 },
    trades: [trade("five-brains-close", 10)],
  }, tx, f, Date.parse(at), [
    { number: 1, marketId: "US500", status: "CLOSED", timeZone: "America/New_York", checkedAt: at },
  ]);
  assert.equal(fiveBrains.openTrades[0].netProfit, 5);
  assert.equal(fiveBrains.closedTrades[0].id, "five-brains-close");
  assert.equal(fiveBrains.closedCurve[0].netProfit, 10);
  assert.equal(fiveBrains.state, "cmp.stateActivePosition");
  assert.match(fiveBrains.marketStatuses[0].value, /cmp.marketStatus.CLOSED/);
  const learning = fiveBrains.extraSections.find(section => section.title === "bsp.fiveBrainsLearning");
  assert.ok(learning.fields.some((field) => field.value === "4 / 8"));
  assert.ok(learning.fields.some((field) => field.value === "3"));
  assert.ok(learning.fields.some((field) => field.value === "SELL · 0.70"));

  const andrea9 = buildAndrea9Detail({
    strategyId: "STATISTICAL_MEAN_REVERSION_V1", label: "Andrea9", executionMode: "INTERNAL_SIMULATION",
    liveEnabled: false, enabled: true, phase: "POSITION_OPEN", reason: null, initialCapital: 1000,
    currency: "EUR", balance: 1004, equity: 1006, netProfit: 4, openPnl: 2, maxDrawdownPct: 1,
    lastCycleAt: at, lastMarkedAt: at,
    position: { symbol: "US500", side: "buy", volume: 1, entry: 100, stop: 95, takeProfit: 110, riskAmount: 5 },
    params: { riskPercent: 1 }, diagnostics: {
      berto10OutcomeEvidence: { closedTrades: 12, winRatePct: 75, realizedPnl: 123.45,
        lastClosedAt: at, lookbackDays: 90, use: "EVIDENCE_ONLY_NOT_ADDED_TO_ANDREA9_PNL_OR_SIGNALS" },
    }, brokerSymbols: { US500: "US500" },
    closedTrades: 1, winRate: 100, profitFactor: 2, expectancy: 4, validation: "PAPER",
    research: {
      status: "NOT_RUN", reason: "NO_VERIFIED_DATASET", source: "MT5_NATIVE_RATES_BRIDGE",
      minimumHistoryYears: 5, actualPeriodStart: null, actualPeriodEnd: null,
      nativeTimeframes: ["H1", "H4"], verifiedCandles: null,
      contracts: [
        { strategySymbol: "US500", requiredBrokerSymbol: "US500", verifiedBrokerSymbol: null },
        { strategySymbol: "NASDAQ", requiredBrokerSymbol: "USTECH", verifiedBrokerSymbol: null },
      ],
      recentFeedSnapshots: [
        { strategySymbol: "US500", requiredBrokerSymbol: "US500", verifiedBrokerSymbol: "US500",
          status: "VERIFIED", observedAt: at, h1Candles: 500, h1Start: at, h1End: at,
          h4Candles: 300, h4Start: at, h4End: at },
        { strategySymbol: "NASDAQ", requiredBrokerSymbol: "USTECH", verifiedBrokerSymbol: "USTECH",
          status: "VERIFIED", observedAt: at, h1Candles: 500, h1Start: at, h1End: at,
          h4Candles: 300, h4Start: at, h4End: at },
      ],
      walkForward: {
        status: "NOT_RUN", trainingMonths: 24, testMonths: 6, purgeHoldingBars: 48,
        parameterSelection: "Training only", baseline: "No edge; not run",
      },
      costs: {
        status: "CONFIGURED_ESTIMATES_ONLY", commissionPerLotPerSide: 1,
        slippageAtrPerSide: .02, swapReserveDays: 30, negativeSwapUnitsPerDay: 3,
      },
      metrics: null,
      limitations: ["DATA_QUALITY_UNVERIFIED", "METRICS_NOT_RUN", "ESTIMATED_COSTS",
        "PAPER_NOT_EVIDENCE", "CYCLE_HISTORY_LIMITED"],
    },
    warnings: [], events: [{ id: "a9-close", at, type: "CLOSE", symbol: "US500",
      detail: { entry: 100, exit: 110, volume: 1, netProfit: 4, costs: 0, reason: "verified close" } }],
  }, tx, f, Date.parse(at), [
    { number: 1, marketId: "US500", status: "OPEN", timeZone: "America/New_York", checkedAt: at },
    { number: 6, marketId: "NASDAQ", status: "CLOSED", timeZone: "America/New_York", checkedAt: at },
  ]);
  assert.equal(andrea9.openTrades[0].netProfit, 2);
  assert.equal(andrea9.state, "cmp.stateActivePosition");
  assert.equal(andrea9.closedTrades[0].id, "a9-close");
  assert.equal(andrea9.closedCurve[0].netProfit, 4);
  const evidence = andrea9.extraSections.find(section => section.title === "a9.berto10EvidenceTitle");
  assert.ok(evidence);
  assert.ok(evidence.fields.some(field => field.value === "123.45 EUR"));
  assert.ok(evidence.fields.some(field => field.value === "a9.berto10EvidenceOnly"));
  assert.equal(andrea9.openTrades[0].netProfit, 2, "B10 results must not alter Andrea9 open P&L");
  assert.ok(andrea9.marketStatuses.some((item) => item.label.endsWith("US500") && item.value.includes("cmp.marketStatus.OPEN")));
  assert.ok(andrea9.marketStatuses.some((item) => item.label.endsWith("US100") && item.value.includes("cmp.marketStatus.CLOSED")));
  const research = andrea9.extraSections.find(section => section.title === "a9.researchTitle");
  assert.ok(research);
  assert.equal(research.collapsible, true);
  assert.ok(research.fields.some((field) => field.value === "a9.researchStatus.NOT_RUN"));
  assert.ok(research.fields.some((field) => field.value === "a9.researchNoPeriod"));
  assert.ok(research.fields.some((field) => field.value === "a9.researchNotCalculated"));
  assert.ok(research.fields.some((field) => field.value.includes("USTECH") && field.value.includes("H1 500")));
  assert.ok(andrea9.extraSections.some(section => section.fields.some((field) => field.value.includes("verified close"))));
});

test("native BERTO keeps whole-account values separate and omits unverified P&L points", () => {
  const fill = (entry, price, positionId) => ({
    ticket: `${entry}-${price}`, orderId: "order", positionId, entry, price, volume: 1,
    profit: 0, commission: 0, swap: 0, fee: 0, at,
  });
  const comparison = {
    executionMode: "INTERNAL_SIMULATION", liveEnabled: false,
    native: {
      enabled: true, liveEnabled: false, phase: "MONITORING", message: "Native report",
      error: null, activatedAt: at, lastCycleAt: at, currency: "EUR", closedTrades: 1,
      netProfit: 10, orders: [
        { id: "verified", status: "CLOSED", level: "L1", brokerOrderId: "b1", positionId: "p1",
          createdAt: at, updatedAt: at, error: null, netProfit: 10,
          fills: [fill(0, 100, "p1"), fill(1, 110, "p1")] },
        { id: "unverified", status: "CLOSED", level: "L2", brokerOrderId: "b2", positionId: "p2",
          createdAt: at, updatedAt: at, error: null, netProfit: null, fills: [fill(0, 100, "p2")] },
        { id: "open", status: "OPEN", level: "L3", brokerOrderId: "b3", positionId: "p3",
          createdAt: at, updatedAt: at, error: null, netProfit: null, fills: [fill(0, 100, "p3")] },
      ],
    },
    nativeMetrics: {
      closedTrades: 1, initialCapital: 1000, finalCapital: 1010, netProfit: 10, netReturnPct: 1,
      maxDrawdownPct: 0, maxConsecutiveLosses: 0, profitFactor: 2, totalCosts: 0, from: at, to: at,
    },
    nativeAccount: {
      status: "READY", reason: null, currency: "EUR", observedAt: at, balance: 20000, equity: 20100,
      margin: 100, freeMargin: 20000, strategyOpenPnl: 6, strategyObservedAt: at,
    },
    simulations: [], marketSessions: [{ number: 1, marketId: "US500", status: "CLOSED", checkedAt: at }],
    sourceDevice: null, sourceOnline: false, capitalDefault: 1000, currency: "EUR", warnings: [],
  };
  const native = buildNativeBertoDetail(comparison, tx, f, Date.parse(at), {
    riskPercent: 1, fixedLots: 0.01, maximumLots: 50, stopPoints: 13,
    trailingDistancePoints: 25, maximumPreviousRangePct: 1.3,
    maximumDistanceFromOpenPoints: 50, dataSource: "YAHOO",
  }, false, false, at);
  assert.equal(native.openTrades.length, 1);
  assert.equal(native.closedTrades.length, 2);
  assert.equal(native.closedCurve.length, 1);
  assert.equal(native.closedCurve[0].netProfit, 10);
  assert.equal(native.state, "cmp.stateActivePosition");
  assert.match(native.marketStatuses[0].value, /cmp.marketStatus.CLOSED/);
  assert.ok(native.metrics.some((item) => item.value === "6.00 EUR"));
  assert.ok(native.metrics.some((item) => item.value === "20100.00 EUR"));
  assert.ok(native.extraSections.find(section => section.title === "cmp.accountDetailsTitle").fields.some((item) => item.value === "100.00 EUR"));
  assert.ok(native.parameters.some((item) => item.value === "1.00%"));
  assert.ok(native.parameters.some((item) => item.value === "YAHOO"));
});

test("the shared detail panel renders the common sections and recorded P&L chart", () => {
  const model = buildBertoSimulationDetail({
    strategyId: "BERTO_VARIANT_2", number: 2, label: "Breakout", symbol: "US500",
    riskPercent: 1, riskBasis: "TRADE", rules: [], enabled: false, phase: "PAUSED",
    reason: null, brokerSymbol: null, initialCapital: 1000, currency: "EUR", balance: 1000,
    equity: 1000, netProfit: 0, netReturnPct: 0, maxDrawdownPct: 0, closedTrades: 2,
    winRate: 50, profitFactor: 1, averageR: 0, totalCosts: 0, startedAt: at,
    lastCycleAt: at, commissionPerLot: 0, slippagePoints: 0, positions: [],
    trades: [trade("first", 2, "2026-10-28T12:00:00.000Z"), trade("second", -1, "2026-10-28T13:00:00.000Z")],
  }, tx, f, Date.parse(at), {
    number: 2, marketId: "US500", status: "CLOSED", timeZone: "America/New_York", checkedAt: at,
  });
  const html = renderPanel({ model, tx, f });
  assert.match(html, /Selected bot/);
  assert.match(html, /Parameters/);
  assert.match(html, /Open positions: 0/);
  assert.match(html, /Closed trades/);
  assert.match(html, /chart-berto-position-pnl/);
  assert.match(html, /US500: cmp\.marketStatus\.CLOSED/);
  assert.match(html, /1\.00 EUR/);
  const withAndreaParameters = renderPanel({
    model: { ...model, extraSections: [{ title: "Extra information", fields: [{ label: "Sample", value: "4 / 8" }] }] },
    tx, f, parametersContent: React.createElement("div", null, "Andrea9 parameters editor"),
  });
  assert.match(withAndreaParameters, /Andrea9 parameters editor/);
  assert.match(withAndreaParameters, /Extra information/);
  assert.match(withAndreaParameters, /4 \/ 8/);
});
