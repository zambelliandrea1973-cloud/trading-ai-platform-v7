import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_ANDREA9 } from "../src/lib/andrea9-engine";
import { simulateAndrea9Position } from "../src/lib/andrea9-position-forecast";

const start = Date.parse("2025-01-01T00:00:00.000Z");

function historicalSeries() {
  const h1: { timestamp: string; open: number; high: number; low: number; close: number }[] = [];
  let previous = 100;
  for (let i = 0; i < 600; i++) {
    const phase = i % 60;
    const close = phase === 25 ? 95 : phase === 26 ? 96 : phase === 27 ? 97
      : 100 + Math.sin(i / 7) * 0.08;
    const open = previous;
    h1.push({ timestamp: new Date(start + i * 3_600_000).toISOString(), open,
      high: Math.max(open, close) + 0.08, low: Math.min(open, close) - 0.08, close });
    previous = close;
  }
  const h4 = Array.from({ length: 150 }, (_, i) => {
    const close = 100 + Math.sin(i / 9) * 0.05;
    const open = 100 + Math.sin((i - 1) / 9) * 0.05;
    return { timestamp: new Date(start + i * 14_400_000).toISOString(), open,
      high: Math.max(open, close) + 0.08, low: Math.min(open, close) - 0.08, close };
  });
  return { h1, h4, now: new Date(start + 600 * 3_600_000).toISOString() };
}

test("open-position historical scenarios require enough native candle analogs", () => {
  const result = simulateAndrea9Position({
    position: { id: "p", symbol: "US500", brokerSymbol: "US500", side: "buy",
      openedAt: "2025-01-01T00:00:00.000Z", signalAt: "2025-01-01T00:00:00.000Z",
      entry: 100, stop: 99, takeProfit: 101, volume: 1, riskAmount: 2, value: 1,
      spread: 0.1, slippage: 0.01, commission: 0.1, swapPerDay: 0, heldBars: 0, openPnl: 0 },
    h1: [], h4: [], params: DEFAULT_ANDREA9, now: new Date(start).toISOString(),
    bid: 100, ask: 100.1, pointValue: 1,
  });
  assert.equal(result.status, "INSUFFICIENT_HISTORY");
  assert.equal(result.meanNetProfit, null);
  assert.equal(result.targetPct, null);
});

test("historical analog replay reports bounded scenarios without changing the open position", () => {
  const series = historicalSeries();
  const params = { ...DEFAULT_ANDREA9, emaPeriod: 20, zPeriod: 20, atrPeriod: 5,
    zThreshold: 1.5, maxH4SlopeAtr: 2, maxVolatilityRatio: 4 };
  const position = { id: "p", symbol: "US500", brokerSymbol: "US500", side: "buy" as const,
    openedAt: new Date(start + 590 * 3_600_000).toISOString(),
    signalAt: new Date(start + 589 * 3_600_000).toISOString(), entry: 100, stop: 99,
    takeProfit: 101, volume: 1, riskAmount: 2, value: 1, spread: 0.1, slippage: 0.01,
    commission: 0.1, swapPerDay: 0, heldBars: 0, openPnl: 0 };
  const before = structuredClone(position);
  const result = simulateAndrea9Position({ position, ...series, params, bid: 100, ask: 100.1, pointValue: 1 });
  assert.equal(result.status, "READY", result.reason ?? "expected sufficient historical analogs");
  assert.ok(result.analogCount >= 8);
  assert.ok(Math.abs((result.stopPct ?? 0) + (result.targetPct ?? 0) + (result.horizonPct ?? 0) - 100) < 1e-6);
  assert.ok(result.p10NetProfit! <= result.medianNetProfit!);
  assert.ok(result.medianNetProfit! <= result.p90NetProfit!);
  assert.deepEqual(position, before, "scenario analysis must not mutate the position or its stop/target");
});
