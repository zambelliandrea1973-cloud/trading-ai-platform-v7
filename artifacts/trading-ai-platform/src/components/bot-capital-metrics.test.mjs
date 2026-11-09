import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotCapitalMetrics, usableCapitalMargin, positionMarginValue, capitalMarginText } from "./bot-capital-metrics.tsx";
import { I18nProvider } from "../lib/i18n.tsx";
globalThis.React = React;
globalThis.window ??= { localStorage: { getItem: () => "it", setItem: () => {} } };
const render = props => renderToStaticMarkup(React.createElement(I18nProvider, null,
  React.createElement(BotCapitalMetrics, props)));
const now = Date.now();
const report = { strategyId: "BERTO_VARIANT_10", mode: "PAPER", openPositions: 1, margin: 250,
  capital: 5000, currency: "EUR", observedAt: new Date(now).toISOString(),
  reason: "MT5_ORDER_CALC_MARGIN", positions: [{ id: "one", margin: 250 }] };
const tx = (key) => key;
const f = { money: (v, c) => `${v} ${c}`, num: (v, s = "") => `${v}${s}`, date: v => v };

test("margin shows euro amount and percent of assigned capital, never initial risk", () => {
  assert.equal(capitalMarginText(250, 5000, "EUR", f, tx), "250 EUR · 5%");
  const html = render({
    report, openPositions: 1, mode: "PAPER", tx, f, testId: "capital",
  });
  assert.match(html, /data-testid="capital-count">1/);
  assert.match(html, /capital.paper/);
  assert.match(html, /250 EUR · 5%/);
  assert.match(html, /data-testid="capital-info"/);
});

test("unknown and expired margins stay unavailable; a verified flat book shows zero", () => {
  assert.equal(usableCapitalMargin(report, now), 250);
  assert.equal(usableCapitalMargin(report, now + 31_000), null);
  assert.equal(usableCapitalMargin({ ...report, margin: null }, now), null);
  assert.equal(usableCapitalMargin({ ...report, openPositions: 0, positions: [], margin: 0, reason: "FLAT" }, now), 0);
  assert.equal(usableCapitalMargin({ ...report, openPositions: 0, positions: [], margin: 0, reason: "FLAT" }, now + 31_000), null);
  assert.equal(positionMarginValue(report, "other-position", now), null);
  assert.equal(positionMarginValue(report, "one", now), 250);
  assert.equal(positionMarginValue(report, "one", now + 31_000), null);
});

test("DEMO is not labelled as simulated and a count mismatch suppresses the margin", () => {
  const html = render({
    report: { ...report, mode: "DEMO" }, openPositions: 2, mode: "DEMO", tx, f, testId: "capital",
  });
  assert.match(html, /capital.demo/);
  assert.match(html, /capital.unavailable/);
  assert.doesNotMatch(html, /250 EUR/);
});
