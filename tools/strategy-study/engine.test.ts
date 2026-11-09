import test from "node:test";
import assert from "node:assert/strict";
import { simulate, signal, statistics } from "./engine";
import type { Bar } from "../../artifacts/api-server/src/lib/andrea9-engine";
import { reentry } from "../../artifacts/api-server/test/andrea9-fixtures";
const bars = (reverse = false): Bar[] => Array.from({ length: 240 }, (_, i) => {
  const close = reverse ? 500 - i : 100 + i;
  return { timestamp: new Date(Date.parse("2026-01-01T00:00:00Z") + i * 3600000).toISOString(),
    open: close - (reverse ? -1 : 1), high: close + .2, low: close - 1.2, close };
});
const costs = { spread: .1, pointValue: 1, commission: .05, slippageAtr: .02 };
test("trend enters both directions, never before its signal and never overnight", () => {
  for (const reverse of [false, true]) {
    const data = bars(reverse), result = simulate("TREND", data, [], costs);
    assert.ok(result.trades.length > 0);
    assert.ok(result.trades.every(t => t.side === (reverse ? "sell" : "buy")));
    assert.ok(result.trades.every(t => Date.parse(t.closedAt) > Date.parse(t.openedAt) &&
      Date.parse(t.closedAt) - Date.parse(t.openedAt) <= 7 * 3600000));
    assert.ok(result.trades.every(t => t.netR <= t.grossR));
  }
});
test("signal ignores future bars, spread sensitivity charges more rather than assuming a free execution", () => {
  const data = bars();
  const a = signal("TREND", data.slice(0, 120), [], Date.parse(data[120].timestamp));
  data[230].close = -100000;
  assert.deepEqual(signal("TREND", data.slice(0, 120), [], Date.parse(data[120].timestamp)), a);
  const baseline = statistics(simulate("TREND", bars(), [], costs).trades);
  const expensive = statistics(simulate("TREND", bars(), [], { ...costs, commission: 1 }).trades);
  assert.ok(expensive.netR < baseline.netR);
});
test("missing execution paths are disclosed, not manufactured profitable exits", () => {
  const data = bars();
  const first = simulate("TREND", data, [], costs).trades[0];
  const index = data.findIndex(b => b.timestamp === first.openedAt);
  const gapped = [...data.slice(0, index + 1), ...data.slice(index + 2)];
  const result = simulate("TREND", gapped, [], costs);
  assert.ok(result.excludedPaths > 0);
});
test("re-entry needs enough reward after costs and never reads an unclosed H4", () => {
  const { h1, h4 } = reentry();
  const last = Date.parse(h1.at(-1)!.timestamp);
  const data = [...h1, { timestamp: new Date(last + 3600000).toISOString(), open: 98, close: 99, low: 97.9, high: 100 }];
  assert.equal(simulate("REENTRY", data, h4, { ...costs, commission: 100 }).trades.length, 0);
  assert.ok(simulate("REENTRY", data, h4, costs).trades.length > 0);
  const at = last + 3600000;
  const future = { timestamp: new Date(at).toISOString(), open: 999, close: 999, low: 999, high: 999 };
  assert.deepEqual(signal("REENTRY", h1, [...h4, future], at), signal("REENTRY", h1, h4, at));
});
