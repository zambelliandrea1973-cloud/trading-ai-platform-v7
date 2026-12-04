import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { Andrea10Report, Andrea10NativeDemo } from "@workspace/api-client-react";
import { I18nProvider } from "../lib/i18n";
import { andrea10DemoView } from "../lib/andrea10-reporting-view";
import { Andrea10DemoEvidence } from "./andrea10-demo-evidence";
import { DemoStats, Header } from "../pages/andrea10";

// Existing components use the Vite JSX transform; SSR tests supply React explicitly.
Object.assign(globalThis, { React });
const NOW = Date.parse("2026-12-04T14:00:00Z"), at = new Date(NOW).toISOString();
const evidence: Andrea10NativeDemo = { status: "READY", reason: "Native proof",
  observedAt: at, expiresAt: new Date(NOW + 10_000).toISOString(), currency: "EUR",
  openPositions: 1, submitting: 0, uncertain: 0, confirmedTradeIds: ["trade"],
  openProfit: 12.5, stopRisk: null };
const report = {
  botId: "ANDREA10", mode: "DEMO", phase: "RECONCILING", reason: "No resend",
  liveEnabled: false, demoAllowed: true, blockers: [], signals: [], trades: [{
    id: "trade", mode: "DEMO", symbol: "US500", side: "BUY", status: "UNCERTAIN",
    openedAt: at, entry: 6000, stop: 5990, target: 6010, volume: .1,
  }], closedTrades: 0, netProfit: null, winRate: null, lastCycleAt: at,
  strategy: "H1_BREAKOUT_20_1R_V1", validation: "Not verified",
  initialCapital: null, equity: null, balance: null, nativeDemo: evidence,
  nativeAccountScope: "account-device",
  nativeAccount: { status: "READY", reason: null, currency: "EUR", observedAt: at,
    balance: 9000, equity: 9450, margin: 50, freeMargin: 9400,
    strategyOpenPnl: null, strategyObservedAt: null },
} satisfies Andrea10Report;

test("comparison view counts native OPEN only; intent states remain separate", () => {
  assert.equal(andrea10DemoView(report, NOW).openPositions, 1);
  assert.equal(andrea10DemoView(report, NOW).uncertain, 0, "current native proof supersedes ledger uncertainty for display");
  for (const status of ["OPEN", "SUBMITTING", "UNCERTAIN"]) {
    const input = { ...report, trades: [{ ...report.trades[0], status }],
      nativeDemo: { ...evidence, openPositions: 0, openProfit: 0,
        confirmedTradeIds: [], submitting: status === "SUBMITTING" ? 1 : 0,
        uncertain: status === "SUBMITTING" ? 0 : 1 } };
    const view = andrea10DemoView(input, NOW);
    assert.equal(view.openPositions, 0);
    assert.equal(view.positions?.length, 0);
    assert.equal(view.labelKey, status === "SUBMITTING" ? "a10.demo.submitting" : "a10.demo.uncertain");
  }
});

test("failed, expired, absent and stale native evidence cannot expose cached money as current", () => {
  for (const [input, now, failed] of [
    [report, NOW + 10_001, false],
    [report, NOW, true],
    [{ ...report, nativeDemo: null }, NOW, false],
    [{ ...report, nativeDemo: { ...evidence, status: "STALE" as const } }, NOW, false],
    [{ ...report, nativeDemo: { ...evidence, status: "UNAVAILABLE" as const } }, NOW, false],
  ] as const) {
    const view = andrea10DemoView(input, now, failed);
    assert.equal(view.openPositions, null);
    assert.equal(view.openProfit, null);
    assert.equal(view.stopRisk, null);
    assert.equal(view.positions, null);
    assert.equal(view.uncertain, 1);
  }
  const paperOnly = { ...report, nativeDemo: null,
    trades: [{ ...report.trades[0], mode: "SIMULATION", status: "OPEN" }] };
  assert.equal(andrea10DemoView(paperOnly, NOW).uncertain, 0);
});

test("shared comparison/detail rendering shows count, uncertainty and identical native time", context => {
  const prior = globalThis.window;
  Object.assign(globalThis, { window: { localStorage: { getItem: () => "it", setItem() {} } } });
  context.after(() => { if (prior === undefined) Reflect.deleteProperty(globalThis, "window");
    else globalThis.window = prior; });
  const tx = (key: string) => key;
  const render = (input: Andrea10Report, now = NOW, readFailed = false) =>
    parseHTML(renderToStaticMarkup(<I18nProvider><DemoStats report={input}
      t={tx} locale="it" now={now} readFailed={readFailed} /></I18nProvider>)).document;
  const confirmed = render(report);
  assert.equal(confirmed.querySelector('[data-testid="text-a10-native-open"]')?.textContent, "1");
  assert.match(confirmed.querySelector('[data-testid="text-a10-native-profit"]')!.textContent!, /12[.,]5 EUR/);
  assert.equal(confirmed.querySelector('[data-testid="text-a10-native-risk"]')?.textContent, "a10.unavailable");
  assert.match(confirmed.querySelector('[data-testid="text-a10-account-balance"]')!.textContent!, /9[.,\s]?000 EUR/);
  assert.doesNotMatch(confirmed.querySelector('[data-testid="text-a10-native-profit"]')!.textContent!, /450|9000|9450/);
  const uncertain = { ...report, nativeDemo: { ...evidence, openPositions: 0,
    openProfit: 0, confirmedTradeIds: [], uncertain: 1 } };
  const shared = renderToStaticMarkup(<I18nProvider><Andrea10DemoEvidence
    report={uncertain} now={NOW} tx={tx} date={value => value ?? "never"} /></I18nProvider>);
  assert.match(shared, /a10.demo.uncertain/);
  assert.match(shared, /2026-12-04T14:00:00.000Z/);
  const header = parseHTML(renderToStaticMarkup(<Header report={uncertain} now={NOW}
    t={tx} locale="it" refreshError={false} fetching={false} />)).document;
  assert.equal(header.querySelector('[data-testid="text-a10-phase"]')?.textContent, "a10.demo.uncertain");
  assert.equal(header.querySelector('[data-testid="text-a10-reason"]')?.textContent, evidence.reason);
  const confirmedHeader = parseHTML(renderToStaticMarkup(<Header report={report} now={NOW}
    t={tx} locale="it" refreshError={false} fetching={false} />)).document;
  assert.equal(confirmedHeader.querySelector('[data-testid="text-a10-phase"]')?.textContent, "cmp.stateActivePosition");
  assert.equal(render(uncertain).querySelector('[data-testid="text-a10-native-open"]')?.textContent, "0");
  const submitting = { ...uncertain, nativeDemo: { ...uncertain.nativeDemo, uncertain: 0, submitting: 1 } };
  assert.match(render(submitting).querySelector('[data-testid="andrea10-native-evidence"]')!.textContent!, /a10.demo.submitting/);
  for (const [now, failed] of [[NOW + 10_001, false], [NOW, true]] as const) {
    const doc = render(report, now, failed);
    for (const id of ["open", "profit", "risk"])
      assert.equal(doc.querySelector(`[data-testid="text-a10-native-${id}"]`)?.textContent, "a10.unavailable");
  }
  const empty = { ...report, trades: [], nativeDemo: {
    ...evidence, openPositions: 0, openProfit: 0, confirmedTradeIds: [], stopRisk: 0 } };
  assert.equal(render(empty).querySelector('[data-testid="text-a10-native-open"]')?.textContent, "0");
  const stale = { ...report, nativeDemo: { ...evidence, status: "STALE" as const } };
  assert.equal(render(stale).querySelector('[data-testid="text-a10-native-profit"]')?.textContent, "a10.unavailable");
  const unavailable = { ...report, nativeDemo: { ...evidence, status: "UNAVAILABLE" as const } };
  assert.equal(render(unavailable).querySelector('[data-testid="text-a10-native-profit"]')?.textContent, "a10.unavailable");
});

test("both DEMO surfaces use the same proof view; PAPER details remain PAPER-only", () => {
  const card = readFileSync(new URL("./andrea10-comparison-card.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../pages/andrea10.tsx", import.meta.url), "utf8");
  assert.match(card, /andrea10DemoView\(demoReport, now, demo.isError\)/);
  assert.match(card, /openPnl=\{demoView.openProfit\}/);
  assert.match(card, /openPositions=\{demoOpenCount\}/);
  assert.match(card, /<Andrea10DemoEvidence/);
  assert.match(page, /<Andrea10DemoEvidence/);
  assert.match(page, /a10.demo.recordedOpen/);
  const model = readFileSync(new URL("./bot-detail-model.ts", import.meta.url), "utf8")
    .split("export function buildAndrea10Detail")[1];
  assert.match(model, /trade.mode === "SIMULATION"/);
});
