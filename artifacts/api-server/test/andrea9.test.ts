import assert from "node:assert/strict";
import test from "node:test";
import { assessAndrea9, DEFAULT_ANDREA9, initialAndrea9, Andrea9Parameters, correlation, manageAndrea9,
  type Position } from "../src/lib/andrea9-engine";
import { validateAndrea9Snapshot, exposureVeto, Andrea9Control } from "../src/lib/andrea9-service";
import { GetAndrea9Response } from "@workspace/api-zod";
import { axiServerTimestampToUtc } from "../src/lib/broker/axi-time";
import { at, reentry, bars, nativeSnapshot } from "./andrea9-fixtures";

test("Andrea9 waits for re-entry, produces symmetric BUY/SELL and uses closed H1/H4 only", () => {
  const { h1, h4 } = reentry();
  const answer = assessAndrea9(h1, h4, DEFAULT_ANDREA9, at);
  assert.equal(answer.candidate?.side, "buy");
  assert.ok(answer.candidate!.previousZ <= -2 && answer.candidate!.z > answer.candidate!.previousZ);
  const reverse = h1.map(b => ({ ...b, open: 200 - b.open, close: 200 - b.close, high: 200 - b.low, low: 200 - b.high }));
  assert.equal(assessAndrea9(reverse, h4, DEFAULT_ANDREA9, at).candidate?.side, "sell");
  const thresholdOnly = h1.slice(0, -1);
  assert.equal(assessAndrea9(thresholdOnly, h4, DEFAULT_ANDREA9, at - 3600000).candidate, undefined);
  assert.throws(() => assessAndrea9([...h1, { ...h1.at(-1)!, timestamp: new Date(at).toISOString() }], h4, DEFAULT_ANDREA9, at));
  assert.equal(assessAndrea9(h1, h4, DEFAULT_ANDREA9, at + 300000).candidate, undefined, "Never fill a historical signal late");
});

test("H4 context has no look-ahead and trend/volatility vetoes are parametrized", () => {
  const { h1, h4 } = reentry();
  const extreme = h4.map((b, i) => ({ ...b, close: b.close + i, open: b.open + i, high: b.high + i, low: b.low + i }));
  assert.match(assessAndrea9(h1, extreme, { ...DEFAULT_ANDREA9, maxH4SlopeAtr: .0001 }, at).reason, /REJECT_TREND/);
  const truncated = h4.slice(0, -1);
  assert.equal(assessAndrea9(h1, truncated, DEFAULT_ANDREA9, at).candidate?.side, "buy");
  assert.match(assessAndrea9(h1, h4, { ...DEFAULT_ANDREA9, maxVolatilityRatio: 1 }, at).reason, /REJECT_VOLATILITY/);
});

test("Andrea9 limits reject LIVE fields, excess risk, invalid periods, and unsafe duration", () => {
  for (const params of [{ riskPercent: .51 }, { emaPeriod: 2 }, { zThreshold: 0 }, { maxHoldingBars: 49 }, { commissionPerLot: -1 }]) {
    assert.equal(Andrea9Parameters.safeParse({ ...DEFAULT_ANDREA9, ...params }).success, false);
  }
  assert.equal(Andrea9Control.safeParse({ action: "start", liveEnabled: true }).success, false);
  assert.equal(Andrea9Control.safeParse({ action: "start", params: { riskPercent: .5 } }).success, false);
});

test("Native statistical reads reject wrong contracts, missing history, LIVE and stale quotes", () => {
  const scope = { accountId: "test-account", brokerSymbol: "US500" }, raw = nativeSnapshot();
  assert.equal(validateAndrea9Snapshot(raw, scope, at).h1.length, 500);
  // Advance receipt time, not the tick: moving it backwards can legitimately
  // make the fixture's last native candle still forming on the terminal.
  const boundary = Date.parse(axiServerTimestampToUtc(new Date(raw.quoteTime * 1000).toISOString())) + 10000;
  assert.doesNotThrow(() => validateAndrea9Snapshot(raw, scope, boundary));
  assert.throws(() => validateAndrea9Snapshot(raw, scope, boundary + 1), /10 secondi/);
  for (const patch of [{ accountId: "other" }, { brokerSymbol: "NAS100.fs" }, { environment: "LIVE" }, { readOnly: false },
    { observedAt: "not-a-clock" }, { quoteTime: raw.quoteTime - 11 }, { quoteTime: raw.quoteTime + 3 },
    { bars: { ...raw.bars, h4: [] } }]) {
    assert.throws(() => validateAndrea9Snapshot({ ...raw, ...patch }, scope, at));
  }
});

test("Risk vetoes stop overlap, unknown protection, aggregate loss and correlated exposure", () => {
  const m = validateAndrea9Snapshot(nativeSnapshot(), { accountId: "test-account", brokerSymbol: "US500" }, at);
  const book = initialAndrea9(new Date(at).toISOString());
  const input = { market: m, book, symbol: "US500", paperRisk: 0, paperSymbols: [], risk: 25 };
  assert.equal(exposureVeto(input), null);
  assert.match(exposureVeto({ ...input, market: { ...m, nativeProtected: false } })!, /PROTECTION/);
  assert.match(exposureVeto({ ...input, paperRisk: 250 })!, /AGGREGATE/);
  assert.match(exposureVeto({ ...input, paperSymbols: ["US500"] })!, /OVERLAP/);
  assert.match(exposureVeto({ ...input, market: { ...m, accountEquity: 4800 } })!, /DAILY_LOSS/);
  assert.match(exposureVeto({ ...input, paperSymbols: ["USTECH"] })!, /CORRELATION_UNKNOWN/);
  assert.ok(correlation(m.h1, m.h1)! > .99999);
  const other = { ...m, brokerSymbol: "USTECH" };
  assert.match(exposureVeto({ ...input, paperSymbols: ["USTECH"], other })!, /CORRELATION/);
});

function position(): Position {
  return { id: "one", symbol: "US500", brokerSymbol: "US500", side: "buy", openedAt: new Date(at - 120000).toISOString(),
    signalAt: new Date(at - 180000).toISOString(), entry: 100, stop: 99, takeProfit: 101, volume: 1,
    riskAmount: 2, value: 1, spread: .1, slippage: .05, commission: .1, swapPerDay: 0, heldBars: 0, openPnl: -.3 };
}

test("Paper stop takes priority in an ambiguous minute; gaps and costs reduce equity without top-ups", () => {
  const book = initialAndrea9(new Date(at - 3600000).toISOString()); book.position = position();
  const bar = { timestamp: new Date(at - 60000).toISOString(), open: 98, high: 102, low: 97, close: 100 };
  const closed = manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1, value: 1,
    m1: [bar], h1: bars(4, 3600000) });
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.detail.reason, "AMBIGUOUS_M1_STOP_FIRST");
  assert.equal(closed[0]?.detail.exit, 97.95);
  assert.equal(book.position, null);
  assert.ok(book.cash < 5000);
  assert.equal(book.cash, book.equity);
  assert.deepEqual(manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1,
    value: 1, m1: [bar], h1: bars(4, 3600000) }), [], "A closed position cannot close twice");
});

test("Andrea9 manual close uses a later fresh quote, records modeled costs and clears the pending request", () => {
  const book = initialAndrea9(new Date(at - 3600000).toISOString());
  book.position = position();
  Object.assign(book, { manualCloseRequestedAt: new Date(at - 5000).toISOString() });
  const quoteAt = new Date(at - 1000).toISOString();
  const events = manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500",
    bid: 100.5, ask: 100.6, value: 1, m1: [], h1: [], forceClose: true, quoteAt });
  assert.equal(events[0]?.type, "CLOSE");
  assert.equal(events[0]?.detail.reason, "MANUAL_CLOSE");
  assert.equal(events[0]?.detail.exit, 100.45);
  assert.equal(book.position, null);
  assert.equal(book.cash, 5000.25);
  assert.equal(book.equity, book.cash);
  assert.equal((book as typeof book & { manualCloseRequestedAt?: string }).manualCloseRequestedAt, undefined);

  const stale = initialAndrea9(new Date(at - 3600000).toISOString());
  stale.position = position();
  assert.throws(() => manageAndrea9(stale, { now: new Date(at).toISOString(), symbol: "US500",
    bid: 100.5, ask: 100.6, value: 1, m1: [], h1: [], forceClose: true,
    quoteAt: new Date(at - 11000).toISOString() }), /WAIT_QUOTE/);
  assert.ok(stale.position, "an unverified exit cannot erase the PAPER exposure");
});

test("Time exit is based on actual closed H1 counts and missing M1 coverage preserves the book", () => {
  const book = initialAndrea9(new Date(at - 7200000).toISOString()); book.position = position();
  book.position.heldBars = 47;
  book.position.openedAt = new Date(at - 3600000 + 1000).toISOString();
  book.position.lastBar = new Date(at - 120000).toISOString();
  const b = { timestamp: new Date(at - 60000).toISOString(), open: 100, high: 100.2, low: 99.8, close: 100 };
  const events = manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1,
    value: 1, m1: [b], h1: bars(4, 3600000) });
  assert.equal(events[0]?.detail.reason, "TIME_EXIT_H1");
  const gap = initialAndrea9(new Date(at - 1e8).toISOString()); gap.position = position();
  gap.position.openedAt = new Date(at - 1e8).toISOString();
  assert.throws(() => manageAndrea9(gap, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1,
    value: 1, m1: [b], h1: bars(4, 3600000) }), /WAIT_RECONCILIATION/);
  assert.ok(gap.position, "A missing history cannot silently erase exposure");
});

test("HTTP report schema preserves position, proof diagnostics and parameter maps", () => {
  const parsed = GetAndrea9Response.parse({ strategyId: "STATISTICAL_MEAN_REVERSION_V1", label: "Andrea9",
    executionMode: "INTERNAL_SIMULATION", liveEnabled: false, enabled: false, phase: "PAUSED", reason: null,
    initialCapital: 5000, currency: "EUR", balance: 4990, equity: 4990, netProfit: -10, openPnl: null,
    maxDrawdownPct: .2, lastCycleAt: null, lastMarkedAt: null, position: null, params: DEFAULT_ANDREA9,
    diagnostics: { US500: { reason: "WAIT_CAPABILITY" } }, brokerSymbols: { NASDAQ: "USTECH" },
    closedTrades: 1, winRate: 0, profitFactor: 0, expectancy: -10, validation: "NOT_OUT_OF_SAMPLE_VALIDATED",
    warnings: ["PAPER_NOT_BROKER_FILLS"], events: [] });
  assert.equal(parsed.params.riskPercent, .5);
  assert.equal(parsed.brokerSymbols.NASDAQ, "USTECH");
  assert.equal((parsed.diagnostics.US500 as { reason: string }).reason, "WAIT_CAPABILITY");
});
