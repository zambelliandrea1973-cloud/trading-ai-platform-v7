import assert from "node:assert/strict";
import { test } from "node:test";
import { newBerto2ProfitProtection, protectBerto2Profit } from "../src/lib/berto2-profit-protection";
import { advancePaper, initialPaperBook, type PaperMarket, type PaperPosition } from "../src/lib/berto-paper-engine";

function position(side: "buy" | "sell" = "buy", extra: Partial<PaperPosition> = {}): PaperPosition {
  return {
    id: "profit-lock-fixture", group: "g", side, entry: 100, stop: side === "buy" ? 87 : 113,
    takeProfit: null, volume: 10, value: 1, riskAmount: 100, initialRisk: 13, spread: 1,
    extreme: 100, kind: "market", status: "OPEN", openedAt: "2026-11-04T14:35:00.000Z",
    createdAt: "2026-11-04T14:35:00.000Z", exitAt: "2026-11-04T20:55:00.000Z",
    profitProtection: newBerto2ProfitProtection(), ...extra,
  };
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test("LONG and SHORT activate at exactly one initial risk, locking 50% rather than a fixed TP", () => {
  for (const side of ["buy", "sell"] as const) {
    const p = position(side), sign = side === "buy" ? 1 : -1, originalStop = p.stop;
    protectBerto2Profit(p, 100 + sign * 9.999, 0, 0);
    assert.equal(p.profitProtection!.activated, false);
    assert.equal(p.stop, originalStop);
    protectBerto2Profit(p, 100 + sign * 10, 0, 0);
    assert.equal(p.profitProtection!.activated, true);
    assert.equal(p.profitProtection!.protectedNetProfit, 50);
    assert.equal(p.stop, 100 + sign * 5);
    protectBerto2Profit(p, 100 + sign * 20, 0, 0);
    assert.equal(p.profitProtection!.peakNetProfit, 200);
    assert.equal(p.profitProtection!.protectedNetProfit, 100);
    assert.equal(p.stop, 100 + sign * 10);
    protectBerto2Profit(p, 100 + sign * 40, 0, 0);
    assert.equal(p.profitProtection!.protectedNetProfit, 200);
    assert.equal(p.takeProfit, null);
  }
});

test("net activation and protected stop include entry price, both commissions and exit slippage", () => {
  for (const side of ["buy", "sell"] as const) {
    const p = position(side, { entry: 7680.1, stop: side === "buy" ? 7667.1 : 7693.1,
      volume: 8.2, value: .89, riskAmount: 97.0634 });
    const sign = side === "buy" ? 1 : -1, commission = .7, slip = .2, units = p.volume * p.value;
    const costs = p.volume * commission * 2;
    const priceAtNet = (profit: number) => p.entry + sign * ((profit + costs) / units + slip);
    protectBerto2Profit(p, priceAtNet(97.0633), commission, slip);
    assert.equal(p.profitProtection!.activated, false);
    protectBerto2Profit(p, priceAtNet(97.0634), commission, slip);
    assert.equal(p.profitProtection!.activated, true);
    protectBerto2Profit(p, priceAtNet(200), commission, slip);
    const netAtStop = ((p.stop - p.entry) * sign - slip) * units - costs;
    near(netAtStop, 100);
  }
});

test("a stronger existing trailing stop wins; peaks and activation survive serialization without retreat", () => {
  for (const side of ["buy", "sell"] as const) {
    const sign = side === "buy" ? 1 : -1;
    let p = position(side, { stop: 100 + sign * 15 });
    protectBerto2Profit(p, 100 + sign * 20, 0, 0);
    assert.equal(p.stop, 100 + sign * 15);
    assert.equal(p.profitProtection!.stopPrice, undefined);
    p = JSON.parse(JSON.stringify(p));
    protectBerto2Profit(p, 100 + sign * 18, 0, 0);
    assert.equal(p.stop, 100 + sign * 15);
    assert.equal(p.profitProtection!.peakNetProfit, 200);
    protectBerto2Profit(p, 100 + sign * 40, 0, 0);
    assert.equal(p.stop, 100 + sign * 20);
    const lockedStop = p.stop;
    p.value = .8;
    protectBerto2Profit(p, 100 + sign * 30, 0, 0);
    assert.ok((p.stop - lockedStop) * sign >= 0);
    assert.equal(p.profitProtection!.protectedNetProfit, 200);
  }
});

function market(price: number, minute = 40, extra: Partial<PaperMarket> = {}): PaperMarket {
  return { now: new Date(`2026-11-04T14:${minute}:03.000Z`), activatedAt: new Date("2026-11-04T08:00:00Z"),
    bid: price, ask: price + 1, pip: .01, m1: [], m5: [], m15: [], d1: [],
    pointValue: 1, minimumLot: .01, maximumLot: 50, lotStep: .01, ...extra };
}
function advance(p: PaperPosition, m: PaperMarket) {
  const book = initialPaperBook(5000); book.positions = [p];
  return advancePaper({ id: "BERTO_VARIANT_2", owner: "fixture", enabled: false, book, market: m, commission: 0, slippage: 0 });
}

test("engine protects actual tick peaks in either direction and exits on the executable side", () => {
  for (const side of ["buy", "sell"] as const) {
    const sign = side === "buy" ? 1 : -1;
    const favorable = 100 + sign * 20;
    const first = advance(position(side), market(side === "buy" ? favorable : favorable - 1));
    const p = first.book.positions[0]!;
    assert.equal(p.stop, 100 + sign * 10);
    assert.equal(first.trades.length, 0);
    const back = p.stop;
    const second = advance(p, market(side === "buy" ? back : back - 1, 41));
    assert.equal(second.trades[0]!.reason, "PROFIT_PROTECTION_STOP");
    assert.equal(second.trades[0]!.netProfit, 100);
    assert.equal(second.trades[0]!.profitProtection!.version, 1);
    assert.equal(second.trades[0]!.profitProtection!.peakNetProfit, 200);
    assert.equal(second.book.cash, 5100);
  }
});

test("real new BERTO 2 entries capture the protection version, with no retroactive ledger changes", () => {
  for (const side of ["buy", "sell"] as const) {
    const book = initialPaperBook(5000);
    book.breakoutDate = "2026-11-04";
    book.breakout = [{ price: side === "buy" ? 110 : 90, state: "ARMED" }];
    const priorStart = Date.parse("2026-11-03T14:30:00.000Z");
    const m1 = Array.from({ length: 390 }, (_, i) => ({
      timestamp: new Date(priorStart + i * 60000).toISOString(),
      open: 100, high: 100.5, low: 99.5, close: 100,
    }));
    m1.push({ timestamp: "2026-11-04T14:30:00.000Z", open: 100, high: 100.1, low: 99.9, close: 100 });
    m1.push({ timestamp: "2026-11-04T14:31:00.000Z", open: 100,
      high: side === "buy" ? 110 : 100, low: side === "buy" ? 100 : 90,
      close: side === "buy" ? 109 : 91 });
    const result = advancePaper({ id: "BERTO_VARIANT_2", owner: "fixture", enabled: true, book,
      market: market(side === "buy" ? 118 : 82, 32, { m1,
        qqqCandle: { open: side === "buy" ? 100 : 101, close: side === "buy" ? 101 : 100,
          high: 102.37, low: 99.87 } }),
      commission: 0, slippage: 0 });
    assert.equal(result.book.positions.length, 1, result.message);
    assert.equal(result.book.positions[0]!.side, side);
    assert.equal(result.book.positions[0]!.status, "OPEN");
    assert.deepEqual(result.book.positions[0]!.profitProtection, newBerto2ProfitProtection());
    assert.equal(result.book.positions[0]!.takeProfit, null);
    assert.ok(result.book.positions[0]!.riskAmount <= 100 + 1e-8);
    assert.equal(result.trades.length, 0);
    assert.equal(result.book.cash, 5000);
    assert.equal(book.positions.length, 0);
  }
});

test("legacy open and pending positions remain unmarked; paused new positions remain protected", () => {
  const legacy = position("buy", { profitProtection: undefined });
  const result = advance(legacy, market(120));
  assert.equal(result.book.positions[0]!.stop, 87);
  assert.equal(result.book.positions[0]!.profitProtection, undefined);
  const pending = position("buy", { profitProtection: undefined, status: "PENDING", openedAt: null, kind: "stop", entry: 120 });
  const filled = advance(pending, market(120));
  assert.equal(filled.book.positions[0]!.status, "OPEN");
  assert.equal(filled.book.positions[0]!.profitProtection, undefined);
  const protectedResult = advance(position(), market(120));
  assert.equal(protectedResult.book.positions[0]!.profitProtection!.activated, true);
});

test("old stops take precedence over same-candle favorable extremes and gaps are not guaranteed fills", () => {
  const first = advance(position(), market(120));
  const p = first.book.positions[0]!;
  const stopped = advance(p, market(108, 41, { m1: [{
    timestamp: "2026-11-04T14:40:00.000Z", open: 108, low: 107, high: 150, close: 108,
  }] }));
  assert.equal(stopped.trades[0]!.exit, 108);
  assert.equal(stopped.trades[0]!.netProfit, 80);
  assert.equal(stopped.book.positions.length, 0);
  const ambiguous = advance(position(), market(100, 41, { m1: [{
    timestamp: "2026-11-04T14:40:00.000Z", open: 100, low: 80, high: 150, close: 100,
  }] }));
  assert.equal(ambiguous.trades[0]!.reason, "STOP");
  assert.equal(ambiguous.trades[0]!.netProfit, -130);
});
