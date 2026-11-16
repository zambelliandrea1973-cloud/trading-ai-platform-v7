import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BertoMt4Report } from "./berto-mt4-report";
import type { BertoMt4Execution } from "@workspace/api-client-react";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const report: BertoMt4Execution = {
  status: "READY", reason: "VERIFIED", observedAt: new Date(NOW).toISOString(),
  currency: "EUR", netProfit: 987.65, openPositions: 1, closedTrades: 1,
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
  assert.match(html(NOW), /NATIVE DEMO Axi · MT4/);
  assert.match(html(NOW), /known-ticket/);
  for (const output of [html(NOW + 31000), html(NOW, true)]) {
    assert.doesNotMatch(output, /known-ticket|987\.65/);
    assert.match(output, /lab.mt4.STALE/);
  }
  const missing = html(NOW, false, { ...report, status: "UNAVAILABLE", reason: "ATTRIBUTION_MISSING" });
  assert.match(missing, /lab.mt4.ATTRIBUTION_MISSING/);
  assert.doesNotMatch(missing, /known-ticket|987\.65/);
});
