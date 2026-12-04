import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { I18nProvider } from "@/lib/i18n";
import { BertoMt4Report } from "./berto-mt4-report";
(globalThis as { React?: typeof React }).React = React;
const g = globalThis as unknown as { window?: unknown };
g.window ??= { localStorage: { getItem: () => null, setItem: () => undefined } };
const renderToStaticMarkup = (node: React.ReactElement) => renderRaw(<I18nProvider>{node}</I18nProvider>);
import type { BertoMt4Execution } from "@workspace/api-client-react";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const report: BertoMt4Execution = {
  status: "READY", reason: "VERIFIED", observedAt: new Date(NOW).toISOString(),
  currency: "EUR", netProfit: 987.65, openPositions: 1, closedTrades: 1,
  historyComplete: true,
  monthly: { complete: true, closedTrades: 1, netProfit: 987.65 },
  yearly: { complete: true, closedTrades: 1, netProfit: 987.65 },
  trades: [{ ticket: "known-ticket", symbol: "US500", side: "buy", volume: 1,
    openPrice: 7400, closePrice: 7410, openedAt: new Date(NOW - 60000).toISOString(),
    closedAt: new Date(NOW).toISOString(), netProfit: 987.65 }],
};
const props = {
  tx: (key: string) => key === "cmp.native" ? "NATIVE DEMO" : key,
  f: { money: (value: number | null) => value === null ? "UNAVAILABLE" : String(value),
    num: (value: number | null) => String(value), date: (value: string | null) => value ?? "—" },
};
test("MT4 panel shows separate DEMO evidence and hides stale or failed reads", () => {
  const html = (now: number, readFailed = false, input = report) => renderToStaticMarkup(
    <BertoMt4Report {...props} report={input} now={now} readFailed={readFailed} />,
  );
  assert.match(html(NOW), /Axi DEMO · MT4/);
  assert.match(html(NOW), /NATIVE DEMO/);
  assert.match(html(NOW), /known-ticket/);
  for (const output of [html(NOW + 31000), html(NOW, true)]) {
    assert.doesNotMatch(output, /known-ticket|987\.65/);
    assert.match(output, /lab.mt4.STALE/);
  }
  const missing = html(NOW, false, { ...report, status: "UNAVAILABLE", reason: "ATTRIBUTION_MISSING" });
  assert.match(missing, /lab.mt4.ATTRIBUTION_MISSING/);
  assert.doesNotMatch(missing, /known-ticket|987\.65/);
});

test("MT4 retains standard comparison fields when disconnected, without inventing account metrics", () => {
  for (const input of [undefined, { ...report, status: "UNAVAILABLE" as const, reason: "ACCOUNT_NOT_LINKED" as const }]) {
    const output = renderToStaticMarkup(
      <BertoMt4Report {...props} report={input} now={NOW} readFailed={false} />,
    );
    for (const field of ["pnl", "pct", "open-pnl", "equity", "capital", "trades", "open-positions", "margin"]) {
      assert.match(output, new RegExp(`data-testid="text-compare-mt4-${field}"`));
    }
    assert.match(output, /lab.mt4.limited/);
    assert.match(output, /button-info-berto-10-mt4/);
    assert.doesNotMatch(output, /known-ticket|987\.65/);
  }
});

test("MT4 returned net profit is separate from unavailable lifetime P&L", () => {
  const output = renderToStaticMarkup(<BertoMt4Report {...props} report={report} now={NOW} readFailed={false} />);
  assert.match(output, /data-testid="text-compare-mt4-pnl"[^>]*>UNAVAILABLE/);
  assert.match(output, /data-testid="text-compare-mt4-returned-net"[^>]*>987\.65/);
  assert.match(output, /data-testid="text-compare-mt4-open-positions"[^>]*>1/);
});

test("MT4 card follows the standard comparison section order and offers no commands", () => {
  const output = renderToStaticMarkup(<BertoMt4Report {...props} report={report} now={NOW} readFailed={false} />);
  const order = ["comparison-card-head", "comparison-card-state", "comparison-card-rules",
    "comparison-card-markets", "comparison-card-body", "comparison-card-actions"].map(c => output.indexOf(c));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), String(order));
  assert.doesNotMatch(output, /<button[^>]*>(bsp\.start|bsp\.pause)/);
});
