import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComparisonMarketLine } from "./comparison-market-line";
import { bertoCardLabelKey } from "./berto-card-status";

const labels: Record<string, string> = {
  "cmp.market": "Mercato",
  "cmp.marketStatus.OPEN": "Aperto",
  "cmp.marketAsOf": "calcolato alle",
};
const tx = (key: string) => labels[key] ?? key;
const f = { date: () => "04/12/2026, 14:14", money: () => "—", num: () => "—" };

test("the Axi CFD calendar is named without claiming live source verification", () => {
  (globalThis as { React?: typeof React }).React = React;
  const html = renderToStaticMarkup(React.createElement(ComparisonMarketLine, {
    symbol: "US500", status: "OPEN", checkedAt: "2026-12-04T13:14:00Z",
    calendarLabel: "Orari CFD Axi", tx, f, testId: "status-market-11",
  }));
  assert.match(html, /US500/);
  assert.match(html, /Aperto/);
  assert.match(html, /Orari CFD Axi/);
  assert.match(html, /calcolato alle/);
});

test("BERTO 11 resolves its own calendar, never BERTO 1's cash calendar", () => {
  const source = readFileSync(new URL("./berto-comparison-grid.tsx", import.meta.url), "utf8");
  assert.match(source, /const marketNumber = x\.number;/);
  assert.doesNotMatch(source, /x\.number === 11 \? 1/);
  assert.match(source, /number === 10 \|\| number === 11 \? tx\("cmp\.axiCfdCalendar"\)/);
});

test("an open CFD does not override a strategy waiting for its entry window", () => {
  assert.equal(bertoCardLabelKey({
    enabled: true, hasOpen: false, hasPending: false, stale: false,
    phase: "WAIT_SESSION", marketStatus: "OPEN",
  }), "cmp.methodWindow");
});
