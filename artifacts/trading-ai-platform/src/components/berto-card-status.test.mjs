import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Router } from "wouter";
import { hasVerifiedFiveBrainsPerformance } from "./five-brains-verified-performance.ts";
import { GetBertoSimulationsResponse } from "../../../../lib/api-zod/src/generated/api.ts";
import { bertoCardLabelKey, bertoCardStatus, bertoDataStatus, isBertoScheduledWait, unavailableBotReport } from "./berto-card-status.ts";
import { BertoComparisonGrid } from "./berto-comparison-grid.tsx";

globalThis.React = React;
const healthAt = "2026-10-23T08:20:00Z";
const dataHealth = { lastVerifiedAt: healthAt, operationalPhase: "MONITORING", issueSince: null, cause: null };

test("Five Brains comparative figures require a complete unique ledger that reconciles with PAPER", () => {
  const paper = { initialCapital: 5000, balance: 5101, equity: 5101, openPnl: 0,
    netProfit: 101, closedTrades: 1 };
  const trade = { id: "paper-close-1", group: "position-1", side: "buy",
    entry: 99, exit: 100, volume: 101, netProfit: 101, costs: 0, riskAmount: 50,
    openedAt: "2026-11-05T14:00:00.000Z", closedAt: "2026-11-05T14:30:00.000Z",
    reason: "verified paper close" };
  assert.equal(hasVerifiedFiveBrainsPerformance(paper, [trade]), true);
  assert.equal(hasVerifiedFiveBrainsPerformance(paper, []), false);
  assert.equal(hasVerifiedFiveBrainsPerformance({ ...paper, netProfit: 102 }, [trade]), false);
  assert.equal(hasVerifiedFiveBrainsPerformance({ ...paper, closedTrades: 2 }, [trade]), false);
  assert.equal(hasVerifiedFiveBrainsPerformance({ ...paper, closedTrades: 2 }, [trade, trade]), false);
});

test("operational evidence survives feed failure without a green or current-data claim", () => {
  const input = { phase: "WAIT_QUOTE", enabled: true, stale: false, marketStatus: "OPEN",
    now: Date.parse(healthAt) + 11_000, dataHealth: { ...dataHealth, cause: "WAIT_QUOTE", issueSince: healthAt } };
  assert.equal(bertoCardLabelKey(input), "cmp.stateActiveSignal");
  assert.equal(bertoDataStatus(input).key, "botHealth.entrySuspended");
  assert.match(bertoCardStatus(input).card, /orange/);
  for (const phase of ["WAIT_DATA", "WAIT_QUOTE", "CLOSING"]) {
    for (const error of [false, true]) {
      const open = { ...input, phase, error, hasOpen: true };
      assert.equal(bertoCardLabelKey(open), "cmp.stateActivePosition");
      assert.equal(bertoDataStatus(open).blocked, true);
      assert.doesNotMatch(bertoCardStatus(open).card, /emerald/);
    }
  }
});

test("ten-second quote freshness is distinct from the cycle watchdog and scheduled idle time", () => {
  const input = { phase: "MONITORING", enabled: true, stale: false, dataHealth };
  assert.equal(bertoDataStatus({ ...input, now: Date.parse(healthAt) + 10_000 }).blocked, false);
  assert.equal(bertoDataStatus({ ...input, now: Date.parse(healthAt) + 10_001 }).blocked, true);
  assert.equal(bertoDataStatus({ ...input, now: Date.parse(healthAt) - 1001 }).blocked, true);
  assert.equal(bertoDataStatus({ ...input, dataHealth: undefined }).key, "botHealth.unrecorded");
  assert.doesNotMatch(bertoCardStatus({ ...input, dataHealth: undefined }).card, /emerald/);
  const scheduled = { ...input, phase: "WAIT_SESSION", marketStatus: "OPEN", stale: true,
    now: Date.parse(healthAt) + 86400_000 };
  assert.equal(bertoCardLabelKey(scheduled), "cmp.methodWindow");
  assert.equal(bertoDataStatus(scheduled).key, "botHealth.scheduled");
  assert.equal(bertoDataStatus({ ...scheduled, hasOpen: true }).blocked, true);
  assert.equal(bertoCardLabelKey({ ...scheduled, hasOpen: true }), "cmp.stateActivePosition");
});

test("cached exposure survives an unavailable report without fabricated clocks", () => {
  const saved = { dataHealth, position: { side: "buy" } };
  const unavailable = unavailableBotReport(saved, "Report unavailable");
  assert.equal(unavailable.position, saved.position);
  assert.equal(unavailable.dataHealth.lastVerifiedAt, healthAt);
  assert.equal(unavailable.dataHealth.issueSince, null);
  const input = { phase: "POSITION_OPEN", enabled: true, hasOpen: true, stale: false,
    now: Date.parse(healthAt), dataHealth: unavailable.dataHealth };
  assert.equal(bertoCardLabelKey(input), "cmp.stateActivePosition");
  assert.equal(bertoDataStatus(input).blocked, true);
  assert.doesNotMatch(bertoCardStatus(input).card, /emerald/);
});

test("status colors distinguish healthy positions, waiting states, stale data, pauses and native errors", () => {
  const status = (phase, options = {}) => bertoCardStatus({
    phase, enabled: true, stale: false, dataHealth, now: Date.parse(healthAt), ...options,
  });
  assert.equal(status("MONITORING").state, "ready");
  assert.match(status("MONITORING").card, /emerald/);
  assert.equal(status("MONITORING", { hasOpen: true }).state, "active");
  assert.match(status("MONITORING", { hasOpen: true }).card, /emerald/);
  assert.equal(status("MONITORING", { marketStatus: "CLOSED" }).state, "waiting-session");
  assert.match(status("MONITORING", { marketStatus: "CLOSED" }).card, /orange/);
  assert.equal(status("MONITORING", { hasOpen: true, marketStatus: "CLOSED" }).state, "active");
  assert.match(status("MONITORING", { hasOpen: true, marketStatus: "CLOSED" }).card, /emerald/);
  assert.equal(bertoCardLabelKey({
    phase: "MONITORING", enabled: true, stale: false, marketStatus: "CLOSED",
  }), "cmp.waitSessionOpen");
  assert.equal(bertoCardLabelKey({
    phase: "WAIT_DATA", enabled: true, stale: false, marketStatus: "OPEN",
  }), "cmp.stateActiveAxiData");
  assert.equal(bertoCardLabelKey({
    phase: "MONITORING", enabled: true, stale: false, marketStatus: "OPEN",
  }), "cmp.stateActiveSignal");
  for (const phase of ["WAIT_FIRST_CANDLE", "WAIT_DATA", "WAIT_QUOTE", "WAIT_MAPPING", "ERROR"]) {
    assert.equal(status(phase).state, ["WAIT_DATA", "WAIT_QUOTE", "WAIT_MAPPING"].includes(phase) ? "stale" : "waiting");
    assert.match(status(phase).card, /orange/);
  }
  assert.equal(status("MONITORING", { hasPending: true }).state, "pending");
  assert.equal(status("MONITORING", { stale: true }).state, "stale");
  assert.match(status("MONITORING", { stale: true, hasOpen: true }).card, /orange/);
  assert.equal(status("MONITORING", { error: true }).state, "error");
  assert.match(status("MONITORING", { error: true }).card, /destructive/);
  assert.equal(bertoCardStatus({ phase: "MONITORING", enabled: false, stale: false }).state, "paused");
  assert.equal(bertoCardStatus({ phase: "MONITORING", enabled: false, stale: false, hasOpen: true }).state, "paused-exposure");
});

test("scheduled waits keep their label and color despite elapsed cycles or old read errors", () => {
  for (const phase of ["MONITORING", "WAIT_SESSION", "WAIT_DATA", "WAIT_QUOTE"]) {
    for (const stale of [false, true]) for (const error of [false, true]) {
      const input = { phase, stale, error, enabled: true, marketStatus: "CLOSED" };
      assert.equal(isBertoScheduledWait(input), true);
      assert.equal(bertoCardStatus(input).state, "waiting-session");
      assert.match(bertoCardStatus(input).card, /orange/);
      assert.equal(bertoCardLabelKey(input), "cmp.waitSessionOpen");
    }
  }
  const windowWait = { phase: "WAIT_SESSION", enabled: true, stale: true, marketStatus: "OPEN" };
  assert.equal(bertoCardStatus(windowWait).state, "waiting-window");
  assert.equal(bertoCardLabelKey(windowWait), "cmp.methodWindow");
  assert.equal(bertoCardLabelKey({ ...windowWait, marketStatus: "UNKNOWN" }), "cmp.sessionUnverified");
  assert.equal(bertoCardStatus({ ...windowWait, phase: "MONITORING" }).state, "stale");
  for (const exposure of [{ hasOpen: true }, { hasPending: true }]) {
    assert.equal(isBertoScheduledWait({ ...windowWait, ...exposure }), false);
    assert.match(bertoCardStatus({ ...windowWait, ...exposure }).state, /stale/);
  }
  const pending = { ...windowWait, stale: false, hasPending: true, marketStatus: "CLOSED" };
  assert.equal(bertoCardStatus(pending).state, "pending");
  assert.equal(bertoCardLabelKey(pending), "bsp.waitExecution");
  assert.equal(bertoCardStatus({ ...windowWait, enabled: false }).state, "paused");
});

test("BERTO simulation response keeps exact stop-risk figures", () => {
  const at = "2026-10-27T14:00:00Z";
  const response = GetBertoSimulationsResponse.parse({
    executionMode: "INTERNAL_SIMULATION",
    liveEnabled: false,
    fiveBrains: {
      enabled: false, phase: "NOT_STARTED", reason: null, initialCapital: 5000, currency: "EUR",
      balance: 5000, equity: 5000, openPnl: 0, netProfit: 0, netReturnPct: 0,
      maxDrawdownPct: 0, closedTrades: 1, winRatePct: 100, riskAtStop: null,
      position: null, lastCycleAt: null, runtime: {},
      trades: [{ id: "five-brains-trade", group: "verified", side: "buy", entry: 100, exit: 101,
        volume: 1, netProfit: 1, costs: 0, riskAmount: 5, openedAt: at, closedAt: at, reason: "close" }],
    },
    native: {
      enabled: false, liveEnabled: false, phase: "PAUSED", message: "Paused", error: null,
      activatedAt: null, lastCycleAt: null, currency: null, closedTrades: 0, netProfit: null, orders: [],
    },
    nativeMetrics: {
      closedTrades: 0, initialCapital: null, finalCapital: null, netProfit: null, netReturnPct: null,
      maxDrawdownPct: null, maxConsecutiveLosses: null, profitFactor: null, totalCosts: null, from: null, to: null,
    },
    berto3Demo: {
      report: { enabled: false, liveEnabled: false, phase: "NOT_STARTED", message: "No DEMO trades",
        error: null, activatedAt: null, lastCycleAt: null, currency: null, closedTrades: 0, netProfit: null, orders: [] },
      metrics: { closedTrades: 0, initialCapital: null, finalCapital: null, netProfit: null, netReturnPct: null,
        maxDrawdownPct: null, maxConsecutiveLosses: null, profitFactor: null, totalCosts: null, from: null, to: null },
    },
    simulations: [{
      strategyId: "BERTO_TEST", number: 2, label: "Test", symbol: "US500", riskPercent: 1, riskBasis: "TRADE",
      rules: [], enabled: true, phase: "MONITORING", reason: null, brokerSymbol: null, initialCapital: 5000,
      currency: "EUR", balance: 5000, equity: 5000, netProfit: 0, netReturnPct: 0, maxDrawdownPct: 0,
      closedTrades: 0, winRate: null, profitFactor: null, averageR: null, totalCosts: 0, startedAt: at,
      lastCycleAt: at, commissionPerLot: 0, slippagePoints: 0,
      positions: [{
        id: "position-1", side: "buy", entry: 100, stop: 99, takeProfit: null, volume: 1,
        status: "OPEN", openedAt: at, exitAt: at, riskAmount: 50,
      }],
      trades: [],
    }],
    marketSessions: [],
    sourceDevice: null, sourceOnline: false, capitalDefault: 5000, currency: "EUR", warnings: [],
  });
  assert.equal(response.simulations[0].positions[0].riskAmount, 50);
  assert.equal(response.fiveBrains.trades[0].netProfit, 1);
});

test("comparison cards explain method windows separately from market hours", async (testContext) => {
  const { I18nProvider } = await import("../lib/i18n.tsx");
  const priorWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => "it", setItem() {} } };
  testContext.after(() => {
    if (priorWindow === undefined) delete globalThis.window;
    else globalThis.window = priorWindow;
  });
  const at = "2026-10-23T08:20:00Z";
  const phases = ["WAIT_SESSION", "WAIT_FIRST_CANDLE", "WAIT_DATA", "MONITORING", "MONITORING", "WAIT_SESSION", "MONITORING"];
  const labels = {
    "bsp.fiveBrainsTitle": "5 Brains",
    "cmp.native": "NATIVO DEMO",
    "cmp.virtual": "SIMULAZIONE",
    "botDetail.closedGroups": "Gruppi chiusi",
    "cmp.nativeError": "Errore nativo",
    "cmp.marketStatus.OPEN": "Aperto",
    "cmp.marketStatus.CLOSED": "Chiuso",
    "cmp.marketStatus.UNKNOWN": "Non verificato",
    "cmp.marketAsOf": "calcolato alle",
    "cmp.axiCfdCalendar": "Orari CFD Axi",
    "cmp.waitSessionOpen": "In attesa apertura sessione",
    "cmp.stateActiveAxiData": "Attivo, in attesa dati Axi DEMO",
    "cmp.stateActiveSignal": "Attivo, in attesa del segnale per ingresso",
    "cmp.stateActivePosition": "Attivo, posizione aperta",
    "cmp.methodWindow": "Finestra di ingresso orario impostato BOT non attiva",
    "cmp.sessionUnverified": "Sessione non verificata",
    "cmp.cycleStale": "Ciclo non aggiornato",
    "cmp.staleOpenPosition": "Posizione aperta · ciclo non aggiornato",
    "cmp.pausedOpenPosition": "In pausa · posizione ancora aperta",
    "bvp.phase.WAIT_FIRST_CANDLE": "In attesa della prima candela",
    "bvp.phase.MONITORING": "Monitoraggio",
    "bvp.phase.WAIT_QUOTE": "In attesa del prezzo",
    "bvp.phase.WAIT_MAPPING": "In attesa del simbolo broker",
    "bsp.waitExecution": "Ordine pendente · in attesa d’ingresso",
    "bsp.notStarted": "Non avviata",
    "bsp.paused": "In pausa",
    "bsp.fiveBrainsActive": "Attivo",
    "bsp.fiveBrainsPaused": "In pausa",
    "bsp.fiveBrainsPaperWaitSignal": "In attesa di segnale",
    "bsp.fiveBrainsNoBrokerOrders": "nessun ordine Axi",
    "bsp.fiveBrainsNotSimulated": "Non simulato",
    "bsp.riskControlsTitle": "Controlli di rischio",
    "cmp.riskAtStop": "Rischio iniziale allo stop",
    "cmp.unavailable": "Non disponibile",
    "capital.positionOpen": "Posizione aperta",
    "capital.positionFlat": "Nessuna posizione aperta",
    "capital.positionUnknown": "Stato posizione non disponibile",
  };
  const sims = phases.map((phase, i) => ({
    number: i + 2, strategyId: `fixture-${i}`, phase, enabled: true, positions: [],
    rules: [], riskPercent: 1, riskBasis: "TRADE", currency: "EUR",
    startedAt: at, lastCycleAt: at, initialCapital: 5000, equity: 5000, balance: 5000, closedTrades: 0,
    dataHealth,
  }));
  sims[4].positions = [{ status: "OPEN", riskAmount: 125 }];
  sims[6].lastCycleAt = new Date(Date.parse(at) - 6 * 60 * 1000).toISOString();
  sims.push({ ...sims[0], number: 10, strategyId: "BERTO_VARIANT_10", label: "BERTO 10",
    symbol: "US500", brokerSymbol: "US500", positions: [], closedTrades: 2, riskBasis: "LEVEL_GROUP" });
  sims.push({ ...sims[0], number: 11, strategyId: "BERTO_VARIANT_11", label: "BERTO 11 v1.24",
    symbol: "US500", brokerSymbol: "US500.cash", positions: [], closedTrades: 0, phase: "NOT_STARTED",
    enabled: false, startedAt: null });
  const s = {
    native: {
      enabled: true, phase: "WAIT_DATA", lastCycleAt: at, error: "health check failed", orders: [],
      positionMetrics: { status: "READY", observedAt: at, currency: "EUR", openPnl: 7 },
    },
    nativeMetrics: { netProfit: 0, closedTrades: 0 },
    nativeAccount: {
      status: "READY", reason: null, currency: "EUR", observedAt: at,
      balance: 5000, equity: 5200, margin: 100, freeMargin: 5100,
      strategyOpenPnl: 7, strategyObservedAt: at,
    },
    mt4Execution: { status: "READY", reason: "VERIFIED", observedAt: at, currency: "EUR",
      openPositions: 1, closedTrades: 3, netProfit: 987.65, trades: [] },
    marketSessions: [1, 2, 3, 4, 5, 6, 7, 8, 10, 11].map(number => ({
      number, marketId: "US500", status: [2, 6].includes(number) ? "CLOSED" : "OPEN", checkedAt: at,
    })),
  };
  const render = (extraCards = null) => parseHTML(renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(Router, { ssrPath: "/laboratory" },
    React.createElement(BertoComparisonGrid, {
    s, sims, mainPaper: {
      strategyId: "BERTO_GOLDEN_SETUP_PAPER", startedAt: null, enabled: false, phase: "NOT_STARTED",
      positions: [], lastCycleAt: null, dataHealth: undefined, initialCapital: 5000,
      currency: "EUR", balance: 5000, equity: 5000, closedTrades: 0, riskPercent: 0.25,
    }, now: Date.parse(at), selected: sims[3].strategyId, pending: false,
    fiveBrains: { state: "WAIT_SIGNAL", score: null, baselineScore: null, learningApplied: false,
      sampleSize: null, minimumSampleSize: null, winRatePct: null, berto1Closed: null, berto2to10Closed: null,
      paper: { enabled: true, phase: "WAIT_SIGNAL", initialCapital: 5000, currency: "EUR", balance: 5000,
        equity: 5000, openPnl: 0, netProfit: 0, netReturnPct: 0, maxDrawdownPct: 0, closedTrades: 0,
        winRatePct: null, riskAtStop: null, lastCycleAt: at, position: null } },
    tx: (key, fallback) => labels[key] ?? fallback ?? key,
    f: {
      date: () => at,
      money: (value) => value == null ? "n/a" : `${Number(value).toFixed(2)} EUR`,
      num: (value, suffix = "") => value == null ? "n/a" : `${Number(value).toFixed(2)}${suffix ? ` ${suffix}` : ""}`,
    },
    onSelect() {}, onStart() {}, onPause() {}, startable: () => true, extraCards,
  }))))).document;
  const doc = render();
  assert.equal(doc.querySelectorAll("[data-session-state]").length, 11);
  assert.equal(doc.querySelectorAll('[data-testid="card-compare-berto-1"]').length, 1);
  assert.equal(doc.querySelector('[data-testid="panel-berto-1-paper"]').closest("li").dataset.testid, "card-compare-berto-1",
    "BERTO 1 PAPER is a channel inside the first card, not a separate card");
  assert.ok(doc.querySelector('[data-testid="button-compare-detail-native"]'));
  const berto10Demo = doc.querySelector('[data-testid="card-compare-berto-10-mt4"]');
  const berto10Paper = doc.querySelector('[data-testid="card-compare-berto-10"]');
  assert.ok(berto10Demo);
  assert.ok(berto10Paper);
  assert.match(berto10Demo.textContent, /BERTO 10.*Axi DEMO · MT4.*NATIVO DEMO/);
  assert.ok(doc.querySelector('[data-testid="card-compare-berto-11"]'));
  assert.match(doc.querySelector('[data-testid="status-market-11"]').textContent, /US500/);
  s.marketSessions.find(session => session.number === 1).status = "CLOSED";
  const beforeCashOpen = render();
  for (const id of ["10", "11", "berto-10-mt4"]) {
    assert.match(beforeCashOpen.querySelector(`[data-testid="status-market-${id}"]`).textContent,
      /US500.*Aperto.*Orari CFD Axi/);
  }
  assert.match(beforeCashOpen.querySelector('[data-testid="status-market-1"]').textContent, /Chiuso/);
  s.marketSessions.find(session => session.number === 1).status = "OPEN";
  assert.match(berto10Demo.textContent, /987\.65 EUR/);
  assert.doesNotMatch(berto10Paper.textContent, /987\.65 EUR/);
  assert.match(berto10Paper.querySelector('[data-testid="text-compare-trades-10"]').parentElement.textContent, /Gruppi chiusi\s*2/);
  assert.match(doc.querySelector('[data-testid="panel-berto1-demo"]').textContent, /BERTO 1 · NATIVO DEMO Axi · MT5/);
  assert.ok(doc.querySelector('[data-testid="button-compare-detail-five-brains"]'));
  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    assert.ok(doc.querySelector(`[data-testid="button-compare-detail-${n}"]`));
  }
  assert.match(doc.querySelector("[data-testid=card-compare-berto-1]").className, /bot-card-link-(recovering|idle)/);
  assert.match(doc.querySelector("[data-testid=status-compare-berto-1]").textContent, /Attivo, in attesa dati Axi DEMO/);
  for (const n of [2, 3, 7, 8]) assert.match(doc.querySelector(`[data-testid=card-compare-berto-${n}]`).className, /bot-card-link-(verified|recovering|idle)/);
  for (const n of [2, 3, 4, 7, 8]) assert.doesNotMatch(doc.querySelector(`[data-testid=card-compare-berto-${n}]`).className, /link-intervention/);
  // Fresh verified data gives a green border regardless of the waiting label.
  assert.match(doc.querySelector("[data-testid=card-compare-berto-4]").className, /bot-card-link-(verified|recovering|idle)/);
  for (const n of [5, 6]) assert.match(doc.querySelector(`[data-testid=card-compare-berto-${n}]`).className, /bot-card-link-verified/);
   assert.match(doc.querySelector("[data-testid=card-compare-berto-2]").textContent, /In attesa apertura sessione/);
   assert.match(doc.querySelector("[data-testid=card-compare-berto-7]").textContent, /Finestra di ingresso orario impostato BOT non attiva/);
   assert.match(doc.querySelector("[data-testid=card-compare-berto-5]").textContent, /Attivo, in attesa del segnale per ingresso/);
   assert.match(doc.querySelector("[data-testid=card-compare-berto-6]").textContent, /Attivo, posizione aperta/);
   assert.match(doc.querySelector("[data-testid=risk-controls-berto-6]").textContent, /125\.00 EUR · 2\.50/);
  assert.match(doc.querySelector("[data-testid=card-compare-berto-8]").textContent, /Attivo, in attesa del segnale/);
  const fiveBrainsStatus = doc.querySelector("[data-testid=status-compare-five-brains]").textContent;
   assert.match(fiveBrainsStatus, /Attivo, in attesa del segnale per ingresso/);
  assert.match(doc.querySelector("[data-testid=card-compare-five-brains]").textContent, /Aperto/);
   assert.match(doc.querySelector("[data-testid=card-compare-berto-6]").textContent, /Attivo, posizione aperta/);
  assert.match(doc.querySelector("[data-testid=card-compare-berto-6]").textContent, /Chiuso/);
  assert.ok(doc.querySelector('[data-testid="status-market-five-brains"]'));
  assert.equal(doc.querySelector('[data-testid="button-extra-berto-1"]'), null);
  assert.equal(doc.querySelector('[data-testid="button-extra-five-brains"]'), null);
  for (const number of [3, 6]) {
    const market = doc.querySelector(`[data-testid="status-market-${number}"]`);
    assert.ok(market.classList.contains("comparison-market-line"));
    assert.equal(market.children[1].textContent, number === 3 ? "Aperto" : "Chiuso");
  }
  const appStyles = readFileSync(new URL("../index.css", import.meta.url), "utf8");
  assert.match(appStyles, /grid-auto-rows:\s*minmax\(52rem, 1fr\)/);
  const bodyStyles = appStyles.match(/\.comparison-grid \.comparison-card-body\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(bodyStyles);
  assert.doesNotMatch(bodyStyles, /overflow-y:\s*auto/);
  const metricLabels = (card) => Array.from(card.querySelectorAll("dl"), list =>
    list.closest("[data-capital-metrics], details:not([open])") ? [] : Array.from(list.querySelectorAll("dt"), el => el.textContent)).flat();
  assert.match(doc.querySelector("[data-testid=card-compare-five-brains]").textContent, /5 Brains/);
  assert.ok(doc.querySelector("[data-testid=grid-berto-compare]").classList.contains("comparison-grid"));
  for (const card of doc.querySelectorAll("[data-testid=grid-berto-compare] > li")) {
    assert.ok(card.classList.contains("comparison-card"));
    if (card.dataset.testid === "card-compare-berto-10-mt4") {
      assert.ok(card.querySelector('[data-testid="berto10-mt4-demo"]'),
        "the read-only MT4 report is a separate channel card, not a simulation control card");
      continue;
    }
    assert.ok(!card.querySelector(".comparison-card-body")?.classList.contains("overflow-y-auto"));
    for (const slot of ["head", "state", "rules", "markets", "body", "actions"]) {
      assert.ok(card.querySelector(`.comparison-card-${slot}`), `${card.dataset.testid} reserves its ${slot} slot`);
    }
  }
  assert.deepEqual(
    metricLabels(doc.querySelector("[data-testid=card-compare-five-brains]")),
    ["cmp.totalPnl", "cmp.totalPct", "cmp.openPnl", "cmp.equity", "cmp.capital", "cmp.trades"],
  );
  assert.ok(doc.querySelector('[data-testid="button-info-five-brains-learning"]'));
  assert.equal(doc.querySelector('[data-testid="metrics-five-brains"]'), null,
    "Five Brains learning details stay behind the clickable information button");
   for (const id of ["risk-controls-berto-1", "five-brains-risk-controls", "risk-controls-berto-6"]) {
     const disclosure = doc.querySelector(`[data-testid=${id}]`);
     assert.ok(disclosure);
     assert.equal(disclosure.hasAttribute("open"), false, `${id} starts collapsed`);
   }
   assert.match(doc.querySelector("[data-testid=capital-berto-6-position-state]").textContent, /Posizione aperta/);
   assert.match(doc.querySelector("[data-testid=capital-five-brains-position-state]").textContent, /Nessuna posizione aperta/);
  assert.equal(doc.querySelector("[data-testid=text-five-brains-pnl]").textContent, "Non simulato");
   const withAndrea9 = render(React.createElement(React.Fragment, null,
     React.createElement("li", { "data-testid": "card-compare-andrea10" }, "Andrea10"),
     React.createElement("li", { "data-testid": "card-compare-andrea9" }, "Andrea9")));
  const cards = Array.from(withAndrea9.querySelector("[data-testid=grid-berto-compare]").children);
    const expectedOrder = ["card-compare-berto-1", "card-compare-berto-10-mt4", "card-compare-andrea10", "card-compare-andrea9",
     "card-compare-five-brains", "card-compare-berto-2", "card-compare-berto-3",
     "card-compare-berto-4", "card-compare-berto-5", "card-compare-berto-6",
       "card-compare-berto-7", "card-compare-berto-8", "card-compare-berto-10", "card-compare-berto-11"];
   assert.deepEqual(cards.map(card => card.dataset.testid), expectedOrder);
  assert.match(doc.querySelector("[data-testid=card-compare-berto-3]").textContent, /In attesa della prima candela/);
   assert.match(doc.querySelector("[data-testid=card-compare-berto-4]").textContent, /Attivo, in attesa del segnale/);
  assert.equal(doc.querySelector("[data-testid=text-compare-equity-1]").textContent, "5200.00 EUR");
  assert.equal(doc.querySelector("[data-testid=text-compare-open-pnl-1]").textContent, "7.00 EUR");
   sims[0].phase = "MONITORING";
   s.marketSessions[1].status = "OPEN";
  assert.match(render().querySelector("[data-testid=card-compare-berto-2]").className, /bot-card-link-verified/);
   s.marketSessions[0].status = "CLOSED";
   const fiveBrainsClosedMarket = render().querySelector("[data-testid=card-compare-five-brains]");
   assert.match(fiveBrainsClosedMarket.textContent, /In attesa apertura sessione/);
   assert.match(fiveBrainsClosedMarket.className, /bot-card-link-(recovering|idle)/);
   s.marketSessions[0].status = "OPEN";
  s.native.failureKind = "READ_TIMEOUT";
  assert.match(render().querySelector("[data-testid=card-compare-berto-1]").className, /bot-card-link-(recovering|idle)/);
  s.native.orders = [{ status: "UNCERTAIN" }];
  assert.match(render().querySelector("[data-testid=card-compare-berto-1]").className, /bot-card-link-(recovering|idle)/);
  const staleAt = new Date(Date.parse(at) - 31000).toISOString();
  s.nativeAccount.observedAt = s.nativeAccount.strategyObservedAt = staleAt;
  s.native.positionMetrics.observedAt = staleAt;
  const stale = render();
  // Expired native reads are shown only as last-known values with their original source time.
  for (const id of ["text-compare-equity-1", "text-compare-open-pnl-1"]) {
    const cell = stale.querySelector(`[data-testid=${id}]`);
    assert.equal(cell.getAttribute("data-stale"), "true");
    assert.match(cell.textContent, /cmp\.lastKnown|ultimo noto/);
    assert.match(cell.textContent, /·/, "source time shown (test formatter is constant)");
  }
});

test("Five Brains keeps common PAPER metrics visible and hides learning details behind Info in both locales", async (testContext) => {
  const { I18nProvider, useI18n } = await import("../lib/i18n.tsx");
  const priorWindow = globalThis.window;
  testContext.after(() => {
    if (priorWindow === undefined) delete globalThis.window;
    else globalThis.window = priorWindow;
  });
  const at = "2026-11-05T14:30:00.000Z";
  const s = {
    native: { enabled: false, phase: "PAUSED", lastCycleAt: null, orders: [] },
    nativeMetrics: { netProfit: null, closedTrades: 0 },
    marketSessions: [],
  };
  const f = {
    date: (value) => value ?? "n/a",
    money: (value) => value == null ? "n/a" : `${Number(value).toFixed(2)} EUR`,
    num: (value, suffix = "") => value == null ? "n/a" : `${Number(value).toFixed(2)}${suffix}`,
  };
  function LocalizedGrid({ fiveBrains }) {
    const { t } = useI18n();
    return React.createElement(BertoComparisonGrid, {
      s, sims: [], fiveBrains, f, now: Date.parse(at), pending: false,
      tx: (key, fallback) => t(key) ?? fallback ?? key,
      onSelect() {}, onStart() {}, onPause() {}, startable: () => true,
    });
  }
  const renderLocale = (locale, fiveBrains) => {
    globalThis.window = { localStorage: { getItem: () => locale, setItem() {} } };
    return parseHTML(renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(Router, { ssrPath: "/laboratory" },
        React.createElement(LocalizedGrid, { fiveBrains })),
    ))).document;
  };
  for (const locale of ["it", "en"]) {
    const labels = locale === "it"
      ? {
        notStarted: "Non avviata", noCycle: "Nessun ciclo valutato",
        notRecorded: "Non registrato", notSimulated: "Non simulato",
        waitData: "Attivo, in attesa dati Axi DEMO", waiting: "In attesa",
      }
      : {
        notStarted: "Not started", noCycle: "No cycle evaluated",
        notRecorded: "Not recorded", notSimulated: "Not simulated",
        waitData: "Active, waiting for Axi DEMO data", waiting: "Waiting",
      };
    const initial = renderLocale(locale, {
      state: "NOT_STARTED", score: null, baselineScore: null, learningApplied: null,
      sampleSize: null, minimumSampleSize: null, winRatePct: null,
      berto1Closed: null, berto2to10Closed: null,
    });
    const initialCard = initial.querySelector('[data-testid="card-compare-five-brains"]');
    assert.match(initial.querySelector('[data-testid="status-compare-five-brains"]').textContent, new RegExp(labels.notStarted));
    assert.ok(initial.querySelector('[data-testid="button-info-five-brains-learning"]'));
    assert.equal(initial.querySelector('[data-testid="metrics-five-brains"]'), null);
    assert.equal(initial.querySelector('[data-testid="text-five-brains-pnl"]').textContent, labels.notSimulated);
    assert.match(initialCard.textContent, locale === "it" ? /SIMULAZIONE/ : /SIMULATION/);
    assert.ok(initial.querySelector('[data-testid="text-five-brains-trades"]'));

    const latestCycle = renderLocale(locale, {
      state: "WAIT_DATA", cycleAt: at, decision: "WAIT", score: 0.62,
      baselineDecision: "WAIT", baselineScore: 0.5, learningApplied: false,
      sampleSize: 3, minimumSampleSize: 5, winRatePct: 66.7,
      berto1Closed: 2, berto2to10Closed: 1,
      paper: {
        enabled: true, phase: "WAIT_DATA", initialCapital: 5000, currency: "EUR",
        balance: 5123, equity: 5123, openPnl: 42, netProfit: 123, netReturnPct: 2.46,
        maxDrawdownPct: 1, closedTrades: 20, winRatePct: 80, riskAtStop: 50,
        lastCycleAt: at, position: null,
      },
    });
    const latestCard = latestCycle.querySelector('[data-testid="card-compare-five-brains"]');
    assert.match(latestCycle.querySelector('[data-testid="status-compare-five-brains"]').textContent, new RegExp(labels.waitData));
    assert.ok(latestCycle.querySelector('[data-testid="button-info-five-brains-learning"]'));
    assert.equal(latestCycle.querySelector('[data-testid="metrics-five-brains"]'), null);
    assert.equal(latestCycle.querySelector('[data-testid="text-five-brains-pnl"]').textContent, labels.notSimulated);
    assert.match(latestCard.textContent, locale === "it" ? /SIMULAZIONE/ : /SIMULATION/);
    assert.equal(latestCycle.querySelector('[data-testid="text-five-brains-pct"]').textContent, labels.notSimulated);
    assert.equal(latestCycle.querySelector('[data-testid="text-five-brains-open-pnl"]').textContent, labels.notSimulated);
    assert.equal(latestCycle.querySelector('[data-testid="text-five-brains-equity"]').textContent, labels.notSimulated);
    assert.equal(latestCycle.querySelector('[data-testid="text-five-brains-capital"]').textContent, labels.notSimulated);
    assert.equal(latestCycle.querySelector('[data-testid="text-five-brains-trades"]').textContent, labels.notSimulated);
    for (const key of ["pnl", "pct", "open-pnl", "equity", "capital", "trades"]) {
      assert.equal(latestCycle.querySelector(`[data-testid="text-five-brains-${key}"]`).textContent,
        labels.notSimulated, `unverified Five Brains metric ${key} must not be reported`);
    }
    assert.match(latestCycle.querySelector('[data-testid="five-brains-risk-controls"]').textContent, /Unavailable|Non disponibile/);
    const open = renderLocale(locale, {
      state: "POSITION_OPEN", score: null, baselineScore: null,
      paper: {
        enabled: true, phase: "POSITION_OPEN", initialCapital: 5000, currency: "EUR",
        balance: 5100, equity: 5075, netProfit: 100, netReturnPct: 2,
        openPnl: -25, closedTrades: 2, riskAtStop: 50,
        lastCycleAt: at, position: { side: "buy", entry: 100, stop: 99, volume: 1 },
      },
    });
    assert.equal(open.querySelector('[data-testid="text-five-brains-pnl"]').textContent, labels.notSimulated);
    assert.equal(open.querySelector('[data-testid="text-five-brains-open-pnl"]').textContent, labels.notSimulated);
    assert.equal(open.querySelector('[data-testid="text-five-brains-trades"]').textContent, labels.notSimulated);

    const verified = renderLocale(locale, {
      state: "POSITION_OPEN", score: null, baselineScore: null,
      sampleSize: 3, berto1Closed: 2, berto2to10Closed: 1,
      paper: {
        enabled: true, phase: "POSITION_OPEN", initialCapital: 5000, currency: "EUR",
        balance: 5101, equity: 5091, netProfit: 101, netReturnPct: 2.02,
        openPnl: -10, closedTrades: 1, riskAtStop: 50,
        lastCycleAt: at,
        dataHealth: { lastVerifiedAt: at, operationalPhase: "MONITORING", issueSince: null, cause: null },
        position: { side: "buy", entry: 100, stop: 99, volume: 1, riskAmount: 50, openPnl: -10 },
        trades: [{
          id: "verified-five-brains-trade", group: "paper-position-1", side: "buy",
          entry: 99, exit: 100, volume: 101, netProfit: 101, costs: 0,
          riskAmount: 50, openedAt: "2026-11-05T14:00:00.000Z", closedAt: at,
          reason: "verified paper close",
        }],
      },
    });
    assert.equal(verified.querySelector('[data-testid="text-five-brains-pnl"]').textContent, "91.00 EUR");
    assert.equal(verified.querySelector('[data-testid="text-five-brains-pct"]').textContent, "1.82%");
    assert.equal(verified.querySelector('[data-testid="text-five-brains-open-pnl"]').textContent, "-10.00 EUR");
    assert.equal(verified.querySelector('[data-testid="text-five-brains-equity"]').textContent, "5091.00 EUR");
    assert.equal(verified.querySelector('[data-testid="text-five-brains-trades"]').textContent, "1");
    assert.match(verified.querySelector('[data-testid="five-brains-risk-controls"]').textContent, /50\.00 EUR · 1\.00%/);
    assert.equal(verified.querySelector('[data-testid="text-five-brains-learning-berto1-closed"]'), null);
    assert.equal(verified.querySelector('[data-testid="text-five-brains-learning-berto-paper-closed"]'), null);
  }
});
