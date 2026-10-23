import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Router } from "wouter";
import { bertoCardStatus } from "./berto-card-status.ts";
import { BertoComparisonGrid } from "./berto-comparison-grid.tsx";

globalThis.React = React;

test("only recent healthy monitoring is green; closed sessions and missing data are orange", () => {
  assert.equal(bertoCardStatus("MONITORING", true, false).state, "ready");
  assert.match(bertoCardStatus("MONITORING", true, false).card, /emerald/);
  for (const phase of ["WAIT_SESSION", "WAIT_FIRST_CANDLE", "WAIT_DATA", "WAIT_QUOTE", "WAIT_MAPPING", "ERROR"]) {
    assert.equal(bertoCardStatus(phase, true, false).state, "waiting");
    assert.match(bertoCardStatus(phase, true, false).card, /orange/);
  }
  assert.equal(bertoCardStatus("MONITORING", true, true).state, "waiting");
  assert.equal(bertoCardStatus("MONITORING", true, false, true).state, "waiting");
  assert.equal(bertoCardStatus("MONITORING", false, false).state, "paused");
});

test("actual comparison cards show distinct session/data waits and change colour on the next response", () => {
  const at = "2026-10-23T08:20:00Z";
  const phases = ["WAIT_SESSION", "WAIT_FIRST_CANDLE", "WAIT_DATA", "MONITORING", "MONITORING", "MONITORING", "MONITORING"];
  const labels = {
    "bvp.phase.WAIT_SESSION": "In attesa della sessione",
    "bvp.phase.WAIT_FIRST_CANDLE": "In attesa della prima candela",
    "bvp.phase.WAIT_DATA": "In attesa dei dati",
    "bsp.waitSignal": "In attesa di segnale",
  };
  const sims = phases.map((phase, i) => ({
    number: i + 2, strategyId: `fixture-${i}`, phase, enabled: true, positions: [],
    startedAt: at, lastCycleAt: at, initialCapital: 5000, equity: 5000, balance: 5000, closedTrades: 0,
  }));
  const s = {
    native: { enabled: true, phase: "WAIT_SESSION", lastCycleAt: at },
    nativeMetrics: { netProfit: 0, closedTrades: 0 },
  };
  const render = () => parseHTML(renderToStaticMarkup(React.createElement(Router, { ssrPath: "/laboratory" },
    React.createElement(BertoComparisonGrid, {
    s, sims, now: Date.parse(at), selected: sims[3].strategyId, pending: false,
    tx: (key, fallback) => labels[key] ?? fallback ?? key,
    f: { date: () => at, money: () => "5000", num: () => "0" },
    onSelect() {}, onStart() {}, onPause() {}, startable: () => true,
  })))).document;
  const doc = render();
  assert.equal(doc.querySelectorAll("[data-session-state]").length, 8);
  for (const n of [1, 2, 3, 4]) {
    assert.match(doc.querySelector(`[data-testid=card-compare-berto-${n}]`).className, /orange/);
  }
  for (const n of [5, 6, 7, 8]) {
    const card = doc.querySelector(`[data-testid=card-compare-berto-${n}]`);
    assert.match(card.className, /emerald/);
    assert.match(card.textContent, /In attesa di segnale/);
  }
  assert.match(doc.querySelector("[data-testid=card-compare-berto-2]").textContent, /In attesa della sessione/);
  assert.match(doc.querySelector("[data-testid=card-compare-berto-3]").textContent, /In attesa della prima candela/);
  assert.match(doc.querySelector("[data-testid=card-compare-berto-4]").textContent, /In attesa dei dati/);
  sims[0].phase = "MONITORING";
  assert.match(render().querySelector("[data-testid=card-compare-berto-2]").className, /emerald/);
});
