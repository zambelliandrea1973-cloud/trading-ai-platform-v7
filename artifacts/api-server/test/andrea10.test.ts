import test from "node:test";
import assert from "node:assert/strict";
import { scan, size, exit, approveRisk, financingCost, HOUR, type Bar, type Position } from "../src/lib/andrea10/engine";
import { backtest, type Dataset } from "../src/lib/andrea10/backtest";
import { reconcileIntent, type NativeState } from "../src/lib/andrea10/reconciliation";
import { isAndrea10CommandPath, encodeIntent } from "../src/lib/andrea10/native-command";
import { isBertoCommandPath } from "../src/lib/broker/berto-command";
import { market } from "../src/lib/andrea10/market";
import { auditEvent } from "../src/lib/andrea10/audit";

test("audit scopes and deduplicates identical evidence without merging modes or outcomes", () => {
  const scope = { userId: "fixture", accountId: "test", mode: "DEMO", privateField: "never-copy" };
  const signal = auditEvent(scope, "SIGNAL", { side: "BUY" }, "signal", "same-signal");
  assert.equal("privateField" in signal, false);
  assert.equal(signal.id, auditEvent(scope, "SIGNAL", { side: "BUY" }, "signal", "same-signal").id);
  assert.notEqual(signal.id, auditEvent({ ...scope, mode: "SIMULATION" }, "SIGNAL", {}, "signal", "same-signal").id);
  assert.notEqual(signal.id, auditEvent(scope, "ORDER_RECEIPT", {}, "signal", "same-signal").id);
  assert.notEqual(auditEvent(scope, "ANOMALY", {}).id, auditEvent(scope, "ANOMALY", {}).id);
  assert.ok(signal.observedAt instanceof Date);
});

const base = Date.UTC(2026, 10, 9);
const makeBars = (side = "BUY"): Bar[] => Array.from({ length: 21 }, (_, i) => ({
  at: base + i * HOUR, open: 100, high: i === 20 && side === "BUY" ? 103 : 101,
  low: i === 20 && side === "SELL" ? 97 : 99, close: i === 20 ? side === "BUY" ? 102 : 98 : 100,
}));
const now = base + 21 * HOUR + 1000;
const contract = { pointValue: 1, minimumLot: .01, maximumLot: 10, lotStep: .01 };
const costs = { commissionPerLot: 1, slippagePoints: .1 };
const controls = { maxRiskPerTradePct: .5, maxDailyLossPct: 2, maxOpenExposurePct: 5, maxConcurrentPositions: 3 };
const proof = { equity: 5000, riskAmount: 12, margin: 100, freeMargin: 4900, nativeRisk: 0,
  dailyLossPct: 0, openPositionCount: 0, nativeProtected: true, exposureSymbols: [] as string[], brokerSymbol: "US500" };
const q = { bid: 102, ask: 102.2, at: now };

test("only completed H1 breakout; exact equality is not a breakout", () => {
  assert.equal(scan("US500", makeBars(), now, now).signal?.side, "BUY");
  assert.equal(scan("NASDAQ", makeBars("SELL"), now, now).signal?.side, "SELL");
  const bars = makeBars(); bars[20]!.close = 101;
  assert.equal(scan("US500", bars, now, now).reason, "NO_BREAKOUT");
  assert.equal(scan("US500", makeBars(), now, now - 2000).reason, "H1_NOT_CLOSED");
});
test("gaps, duplicates, future, invalid prices and stale signal fail closed", () => {
  const gap = makeBars(); gap[10]!.at += HOUR;
  assert.equal(scan("US500", gap, now, now).reason, "H1_MISSING_OPEN_OR_UNVERIFIED_EXCEPTION");
  const invalid = makeBars(); invalid[5]!.close = NaN;
  assert.equal(scan("US500", invalid, now, now).reason, "INVALID_H1");
  assert.equal(scan("US500", makeBars(), now + 90001, now + 90001).reason, "SIGNAL_EXPIRED");
  assert.equal(scan("US500", makeBars().slice(1), now, now).reason, "INSUFFICIENT_CLOSED_H1");
});
test("bid/ask sizing includes commission/slippage and floors native lots to <=0.25%", () => {
  const s = scan("US500", makeBars(), now, now).signal!;
  const p = size(s, q, contract, costs, 5000, now);
  assert.equal(p.entry, 102.3);
  assert.equal(p.stop, 99);
  assert.ok(Math.abs(p.target - p.entry - (p.entry - p.stop)) < 1e-10);
  assert.ok(p.riskAmount <= 12.5);
  assert.ok(Math.abs(p.volume / .01 - Math.round(p.volume / .01)) < 1e-8);
  assert.throws(() => size(s, { ...q, at: now - 10001 }, contract, costs, 5000, now), /FRESH/);
  assert.throws(() => size(s, q, { ...contract, minimumLot: 100 }, costs, 5000, now), /CONTRACT|LOT/);
});
test("retracted breakout, wrong symbol and expired signal cannot open", () => {
  const s = scan("US500", makeBars(), now, now).signal!;
  assert.throws(() => size(s, { bid: 100, ask: 100.1, at: now }, contract, costs, 5000, now), /RETRACTED/);
  assert.equal(scan("DAX", makeBars(), now, now).reason, "SYMBOL_NOT_APPROVED");
});
test("Risk Brain requires all measures and enforces account and symbol limits", () => {
  assert.equal(approveRisk(controls, proof).allowed, true);
  for (const change of [{ nativeProtected: false }, { margin: 6000 }, { dailyLossPct: 2 },
    { openPositionCount: 3 }, { nativeRisk: 300 }, { riskAmount: 13 },
    { exposureSymbols: ["US500"] }, { nativeRisk: NaN }]) {
    assert.equal(approveRisk(controls, { ...proof, ...change }).allowed, false);
  }
});
const position: Position = { id: "x", symbol: "US500", brokerSymbol: "US500", side: "BUY",
  entry: 102, stop: 99, target: 105, volume: 1, value: 1, ...costs, riskAmount: 5,
  openedAt: new Date(now).toISOString(), signalKey: "s", lastQuoteAt: now };
test("exit uses subsequent executable bid/ask including stop gaps, never an invented stop fill", () => {
  assert.equal(exit(position, { bid: 98, ask: 98.2, at: now + 1 }, now + 1)?.price, 97.9);
  assert.equal(exit(position, { bid: 106, ask: 106.2, at: now }, now), null);
  assert.equal(exit(position, { bid: 106, ask: 106.2, at: now - 20000 }, now), null);
});
test("PAPER financing uses NY rollover and native triple day; missing swap cannot become zero", () => {
  const p = { ...position, openedAt: "2026-11-11T21:00:00.000Z", swapPerLotPerDay: 2, swapTripleDay: 3 };
  assert.equal(financingCost(p, Date.parse("2026-11-11T21:59:59Z")), 0);
  assert.equal(financingCost(p, Date.parse("2026-11-11T22:00:00Z")), 6);
  assert.throws(() => financingCost({ ...p, swapPerLotPerDay: undefined }, Date.parse("2026-11-11T22:00:00Z")), /SWAP/);
});
const id = "a".repeat(64), tag = `A10_${id.slice(0, 20)}`;
const native: NativeState = { accountId: "1", environment: "DEMO", observedAt: new Date(now).toISOString(),
  positions: [], orders: [], deals: [] };
test("uncertain send never inferred closed from empty positions", () => {
  assert.equal(reconcileIntent(id, "US500", 1, native).status, "UNCERTAIN");
});
test("reconcile actual closure from exact native volumes and all deal costs", () => {
  const entry = { ticket: 1, position_id: 7, entry: 0, volume: 1, profit: 0, commission: -1,
    swap: 0, fee: 0, time: now / 1000, comment: tag };
  const close = { ...entry, ticket: 2, entry: 1, profit: 8, swap: -1, time: now / 1000 + 50, comment: "[tp]" };
  const complete = { ...native, deals: [entry, close] };
  const result = reconcileIntent(id, "US500", 1, complete);
  assert.equal(result.status, "CLOSED");
  if (result.status === "CLOSED") assert.equal(result.netProfit, 5);
  assert.equal(reconcileIntent(id, "US500", 2, complete).status, "UNCERTAIN");
  assert.equal(reconcileIntent(id, "US500", 1, { ...complete, deals: [entry, close, close] }).status, "UNCERTAIN");
});
test("ANDREA10 family cannot be passed as BERTO command; wrong contract rejected", () => {
  const intent = { action: "place" as const, requestId: id, accountId: "1", brokerSymbol: "US500",
    expiresAt: new Date(now).toISOString(), side: "BUY" as const, entry: 102, stop: 99, target: 105,
    volume: 1, ...costs };
  const path = `andrea10/execute?intent=${encodeIntent(intent)}`;
  assert.equal(isAndrea10CommandPath(path), true);
  assert.equal(isBertoCommandPath(path), false);
  assert.equal(isAndrea10CommandPath(path.replace("andrea10", "berto")), false);
  assert.equal(isAndrea10CommandPath(`andrea10/execute?intent=${encodeIntent({ ...intent, brokerSymbol: "US100-F" })}`), false);
});
test("shared market decoder rejects another account and missing provenance", () => {
  assert.throws(() => market({}, "1", "US500", now));
});
test("chronological bid/ask replay splits out of sample and never uses future H1", () => {
  const data: Dataset = { source: "AXI_MT5_EXECUTABLE_HISTORY", symbol: "US500", brokerSymbol: "US500",
    currency: "EUR", provenance: { historyId: "SYNTHETIC_TEST_ONLY", costEvidenceId: "TEST_MODEL", timestampBasis: "UTC" },
    bars: makeBars(), costs, quotes: [
      { ...q, contract }, { bid: 110, ask: 110.2, at: now + 1000, contract },
      { ...q, at: now + 2000, contract }, { bid: 95, ask: 95.2, at: now + 3000, contract },
    ] };
  const replay = backtest(data, now + 1500);
  assert.equal(replay.inSample.closedTrades, 1);
  assert.equal(replay.outOfSample.closedTrades, 1);
  assert.equal(replay.monteCarloUsed, false);
  const future = backtest({ ...data, bars: data.bars.map(b => ({ ...b, at: b.at + 24 * HOUR })) }, now + 1500);
  assert.equal(future.inSample.closedTrades, 0);
  assert.throws(() => backtest({ ...data, quotes: [...data.quotes].reverse() }, now + 1500), /CHRONOLOGICAL/);
});
