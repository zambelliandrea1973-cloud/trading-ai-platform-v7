import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BertoMt4ConnectionStatus, getBertoMt4ConnectionViewState } from "./berto-mt4-connection-panel";
import type { BertoMt4Execution } from "@workspace/api-client-react";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const translate = (key: string) => key;
const base: BertoMt4Execution = {
  status: "READY", reason: "VERIFIED", observedAt: new Date(NOW).toISOString(),
  currency: "EUR", openPositions: 2, closedTrades: 4, netProfit: 10, trades: [],
  historyComplete: true,
  monthly: { complete: true, closedTrades: 2, netProfit: 5 },
  yearly: { complete: true, closedTrades: 4, netProfit: 10 },
};

test("fresh MT4 data is independently verified and remains read-only", () => {
  const state = getBertoMt4ConnectionViewState(base, NOW, false, false, translate);
  assert.equal(state.verified, true);
  assert.equal(state.tone, "positive");
  assert.equal(state.stateLabel, "mt4conn.connected");
  assert.equal(state.showReport, true);
  assert.equal(state.reasonText, "lab.mt4.VERIFIED");
});

test("unavailable, stale, and failed MT4 checks never present trades as verified", () => {
  const unavailable = getBertoMt4ConnectionViewState({
    ...base, status: "UNAVAILABLE", reason: "BRIDGE_UNAVAILABLE", observedAt: null,
    openPositions: null, closedTrades: null, netProfit: null,
  }, NOW, false, false, translate);
  assert.equal(unavailable.verified, false);
  assert.equal(unavailable.showReport, false);
  assert.equal(unavailable.stateLabel, "mt4conn.unverified");
  assert.equal(unavailable.reasonText, "lab.mt4.BRIDGE_UNAVAILABLE");

  const stale = getBertoMt4ConnectionViewState(base, NOW + 31_000, false, false, translate);
  assert.equal(stale.stale, true);
  assert.equal(stale.showReport, false);
  assert.equal(stale.reasonText, "lab.mt4.STALE");

  const failed = getBertoMt4ConnectionViewState(base, NOW, false, true, translate);
  assert.equal(failed.tone, "negative");
  assert.equal(failed.stateLabel, "mt4conn.error");
  assert.equal(failed.showReport, false);
});

test("missing MT4 costs do not imply that the independent bridge is offline", () => {
  const state = getBertoMt4ConnectionViewState({ ...base, reason: "COSTS_MISSING", netProfit: null },
    NOW, false, false, translate);
  assert.equal(state.verified, true);
  assert.equal(state.stateLabel, "mt4conn.connected");
  assert.equal(state.reasonText, "lab.mt4.COSTS_MISSING");
});

test("the current MT4 failure stage is visible without opening technical details", () => {
  (globalThis as { React?: typeof React }).React = React;
  const html = renderToStaticMarkup(React.createElement(BertoMt4ConnectionStatus, {
    report: {
      ...base, status: "UNAVAILABLE", reason: "BRIDGE_UNAVAILABLE",
      diagnostics: {
        checkedAt: new Date(NOW).toISOString(), mapping: "LINKED", bridge: "CONNECTED",
        heartbeatAt: new Date(NOW).toISOString(), account: "VERIFIED",
        accountObservedAt: new Date(NOW).toISOString(), market: "UNAVAILABLE",
        quoteAt: null, latestCandleAt: new Date(NOW - 60_000).toISOString(),
        brokerSymbol: "US500", source: "mt4-terminal", failureCode: "QUOTE_READ_FAILED",
      },
    },
    now: NOW, loading: false, checking: false, onCheck: () => {},
    t: translate, formatDate: value => value ?? "—", formatMoney: () => "—",
    nativeOnly: true, compact: true,
  }));
  const visibleFailure = html.indexOf("mt4Failure.QUOTE_READ_FAILED");
  assert.ok(visibleFailure >= 0 && visibleFailure < html.indexOf("<details"));
  assert.match(html, /data-testid="button-mt4-connection-check"/);
});
