import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { advancePaper, initialPaperBook, paperStatistics, PAPER_IDS, type PaperMarket, type PaperPosition } from "../src/lib/berto-paper-engine";
import { evaluateGuide, localUtc, businessExit, type GuideInput } from "../src/lib/guide-strategies";
import { DEFAULT_BERTO_SETTINGS } from "../src/lib/bertoGoldenSetup";
import { GUIDE_METHODS } from "../src/lib/berto-profiles";
const now = new Date("2026-10-20T10:01:03Z");
test("Breakout distinguishes US opening, first M1 and actual missing data without trades or capital changes", () => {
  const check = (at: string, qqqCandle?: PaperMarket["qqqCandle"]) => advancePaper({
    id: "BERTO_VARIANT_2", owner: "fixture", enabled: true, book: initialPaperBook(5000),
    market: market({ now: new Date(at), qqqCandle }), commission: 0, slippage: 0,
  });
  const qqq = { open: 102, high: 102.37, low: 101.87, close: 101.9 };
  const before = check("2026-10-23T08:20:00Z");
  assert.equal(before.waitPhase, "WAIT_SESSION");
  assert.match(before.message, /apertura/);
  const firstMinute = check("2026-10-23T13:30:30Z", qqq);
  assert.equal(firstMinute.waitPhase, "WAIT_FIRST_CANDLE");
  const missing = check("2026-10-23T13:32:00Z", qqq);
  assert.equal(missing.waitPhase, undefined);
  assert.equal(missing.ready, false);
  assert.match(missing.message, /Candela M1.*mancante/);
  const missingQqq = check("2026-10-23T13:32:00Z");
  assert.equal(missingQqq.waitPhase, undefined);
  assert.match(missingQqq.message, /QQQ/);
  const weekend = check("2026-10-24T13:32:00Z");
  assert.equal(weekend.waitPhase, "WAIT_SESSION");
  for (const result of [before, firstMinute, missing, missingQqq, weekend]) {
    assert.equal(result.book.cash, 5000);
    assert.deepEqual(result.trades, []);
    assert.deepEqual(result.book.positions, []);
  }
});
test("BERTO 1 PAPER is a distinct, fail-closed channel that requires its settings snapshot", () => {
  assert.equal(PAPER_IDS.length, 10);
  assert.ok(PAPER_IDS.includes("BERTO_GOLDEN_SETUP_PAPER"));
  const emptyBook = initialPaperBook(5000);
  const noSettings = advancePaper({ id: "BERTO_GOLDEN_SETUP_PAPER", owner: "fixture", enabled: false,
    book: emptyBook, market: market(), commission: 0, slippage: 0 });
  assert.equal(noSettings.ready, false);
  assert.match(noSettings.message, /Configurazione BERTO 1 PAPER/);
  assert.equal(noSettings.book.cash, 5000);
  assert.deepEqual(noSettings.book.positions, []);
  assert.deepEqual(noSettings.trades, []);

  const configuredBook = initialPaperBook(5000);
  configuredBook.bertoSettings = { ...DEFAULT_BERTO_SETTINGS };
  const configured = advancePaper({ id: "BERTO_GOLDEN_SETUP_PAPER", owner: "fixture", enabled: false,
    book: configuredBook,
    market: market({ now: new Date("2026-10-23T13:30:30Z"),
      qqqCandle: { open: 102, high: 102.37, low: 101.87, close: 101.9 } }),
    commission: 0, slippage: 0 });
  assert.equal(configured.waitPhase, "WAIT_FIRST_CANDLE");
  assert.equal(configured.book.cash, 5000);
  assert.deepEqual(configured.book.positions, []);
  assert.deepEqual(configured.trades, []);
});

test("European and FX methods report their own session wait without a US-session dependency", () => {
  for (const id of ["BERTO_GBPUSD_ASIA", "BERTO_NASDAQ_ASIA", "BERTO_USDJPY_ASIA"] as const) {
    const result = advancePaper({ id, owner: "fixture", enabled: true, book: initialPaperBook(5000),
      market: market({ now: new Date("2026-10-23T05:59:00Z") }), commission: 0, slippage: 0 });
    assert.equal(result.waitPhase, "WAIT_SESSION");
    assert.match(result.message, id === "BERTO_GBPUSD_ASIA" ? /08:00/ : /09:00/);
    assert.equal(result.book.cash, 5000);
    assert.deepEqual(result.book.positions, []);
  }
});
test("FX first-M1 wait preserves the failed-validation checkpoint; later absence is missing data", () => {
  const m1 = Array.from({ length: 480 }, (_, i) => ({
    timestamp: new Date(Date.parse("2026-10-19T22:00:00Z") + i * 60000).toISOString(),
    open: 100, high: 101, low: 99, close: 100,
  }));
  for (const [at, expected] of [["2026-10-20T06:00:30Z", "WAIT_FIRST_CANDLE"],
    ["2026-10-20T06:01:30Z", undefined]] as const) {
    const result = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: true,
      book: initialPaperBook(5000), market: market({ now: new Date(at), m1 }), commission: 0, slippage: 0 });
    assert.equal(result.waitPhase, expected);
    assert.equal(result.ready, false);
    assert.equal(result.book.previousBid, undefined);
    assert.equal(result.book.cash, 5000);
    assert.deepEqual(result.book.positions, []);
  }
});
function market(extra: Partial<PaperMarket> = {}): PaperMarket {
  return { now, activatedAt: new Date("2026-10-20T06:00:00Z"), bid: 100, ask: 101, pip: .0001,
    m1: [], m5: [], m15: [], d1: [], pointValue: 1, minimumLot: .01, maximumLot: 50, lotStep: .01, ...extra };
}
function position(extra: Partial<PaperPosition> = {}): PaperPosition {
  return { id: "paper", group: "g", side: "buy", entry: 100, stop: 95, takeProfit: 105, volume: 1,
    status: "OPEN", openedAt: "2026-10-20T09:00:00Z", createdAt: "2026-10-20T09:00:00Z", exitAt: "2026-10-20T19:55:00Z",
    kind: "market", riskAmount: 5, value: 1, spread: 1, extreme: 100, initialRisk: 5, ...extra };
}
function advance(m: Partial<PaperMarket>, ps: PaperPosition[], enabled = false) {
  const book = initialPaperBook(10000); book.positions = ps; book.lastBar = "2026-10-20T09:59:00Z";
  return advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled, book, market: market(m), commission: 0, slippage: 0 });
}
test("numbered methods retain distinct guide risks and stop rules", () => {
  assert.equal(PAPER_IDS.length, 10);
  assert.ok(PAPER_IDS.includes("BERTO_VARIANT_10"));
  assert.deepEqual(Object.values(GUIDE_METHODS).map(m => m.risk), [.5, 3, .5, .04, .21, .15]);
  assert.equal(GUIDE_METHODS.BERTO_USDJPY_ASIA.number, 8);
});
test("stop-first ambiguity cannot create a winning candle or resurrect its position", () => {
  const result = advance({ m1: [{ timestamp: "2026-10-20T10:00:00Z", open: 100, high: 110, low: 90, close: 100 }] }, [position()]);
  assert.equal(result.book.positions.length, 0); assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0]!.netProfit, -5); assert.equal(result.trades[0]!.reason, "AMBIGUOUS_BAR_STOP_FIRST");
  assert.equal(result.book.cash, 9995);
  assert.equal(result.book.maxDrawdown, .05);
});
test("short stops use ask, not bid, and gaps are priced adversely", () => {
  const result = advance({ bid: 110, ask: 111, m1: [] }, [position({ side: "sell", stop: 105, takeProfit: 95 })]);
  assert.equal(result.trades[0]!.exit, 111); assert.equal(result.book.cash, 9989);
});
test("pause still manages existing positions and prevents new fills from signals", () => {
  const result = advance({ bid: 106, ask: 107 }, [position()]);
  assert.equal(result.trades[0]!.reason, "TAKE_PROFIT"); assert.equal(result.book.positions.length, 0);
});
test("commission and slippage are charged explicitly in simulated results", () => {
  const book = initialPaperBook(10000); book.positions = [position()];
  const result = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book,
    market: market({ bid: 94, ask: 95 }), commission: 2, slippage: .5 });
  assert.equal(result.trades[0]!.exit, 93.5); assert.equal(result.trades[0]!.costs, 4);
  assert.equal(result.book.cash, 9989.5);
});
test("manual PAPER close records the verified bid, costs the exit and pauses without broker execution", () => {
  const book = initialPaperBook(10000);
  book.positions = [position()];
  book.manualCloseRequestedAt = "2026-10-20T10:00:00.000Z";
  const result = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book,
    market: market({ now: new Date("2026-10-20T10:01:03Z"), bid: 104, ask: 105,
      quoteAt: "2026-10-20T10:01:00.000Z" }), commission: 2, slippage: .5, manualClose: true });
  assert.equal(result.book.positions.length, 0);
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0]!.reason, "MANUAL_CLOSE");
  assert.equal(result.trades[0]!.exit, 103.5);
  assert.equal(result.trades[0]!.costs, 4);
  assert.equal(result.book.cash, 9999.5);
  assert.equal(result.book.manualCloseRequestedAt, undefined);
  assert.match(result.message, /bot sospeso/);
});
test("manual PAPER close refuses stale quotes and can cancel a pending internal entry without a quote", () => {
  const book = initialPaperBook(10000);
  book.positions = [position()];
  assert.throws(() => advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book,
    market: market({ now: new Date("2026-10-20T10:01:03Z"), quoteAt: "2026-10-20T10:00:00Z" }),
    commission: 0, slippage: 0, manualClose: true }), /WAIT_QUOTE/);
  const pendingBook = initialPaperBook(10000);
  pendingBook.positions = [position({ status: "PENDING" })];
  const canceled = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book: pendingBook,
    market: market({ quoteAt: undefined }), commission: 0, slippage: 0, manualClose: true });
  assert.deepEqual(canceled.book.positions, []);
  assert.deepEqual(canceled.trades, []);
});
test("open-trade P&L starts at entry, records minute marks, and preserves the close in its history", () => {
  const firstBook = initialPaperBook(10000);
  firstBook.positions = [position({ pnlHistory: [{ at: "2026-10-20T09:00:00Z", netProfit: 0 }] })];
  firstBook.lastBar = "2026-10-20T09:59:00Z";
  const first = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book: firstBook,
    market: market({ m1: [{ timestamp: "2026-10-20T10:00:00Z", open: 100, high: 104, low: 99, close: 103 }] }),
    commission: 0, slippage: 0 });
  assert.deepEqual(first.book.positions[0]!.pnlHistory, [
    { at: "2026-10-20T09:00:00Z", netProfit: 0 },
    { at: "2026-10-20T10:01:00.000Z", netProfit: 3 },
  ]);
  const nextMinute = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book: first.book,
    market: market({ now: new Date("2026-10-20T10:02:03Z"),
      m1: [{ timestamp: "2026-10-20T10:00:00Z", open: 100, high: 104, low: 99, close: 103 },
        { timestamp: "2026-10-20T10:01:00Z", open: 103, high: 104, low: 102, close: 104 }] }),
    commission: 0, slippage: 0 });
  assert.deepEqual(nextMinute.book.positions[0]!.pnlHistory?.map(point => point.netProfit), [0, 3, 4],
    "minute snapshots survive another worker cycle and advance exactly once per completed M1");
  const closed = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book: nextMinute.book,
    market: market({ now: new Date("2026-10-20T10:03:03Z"),
      m1: [{ timestamp: "2026-10-20T10:02:00Z", open: 100, high: 102, low: 90, close: 95 }] }),
    commission: 0, slippage: 0 });
  assert.equal(closed.trades[0]!.netProfit, -5);
  assert.equal(closed.trades[0]!.pnlHistory?.[0]?.netProfit, 0);
  assert.equal(closed.trades[0]!.pnlHistory?.at(-1)?.netProfit, -5);
});
test("pending orders cannot fill from candles preceding their creation", () => {
  const result = advance({ bid: 100, ask: 101, m1: [{ timestamp: "2026-10-20T10:00:00Z", open: 95, high: 110, low: 94, close: 100 }] },
    [position({ status: "PENDING", openedAt: null, createdAt: "2026-10-20T10:00:30Z", entry: 105, stop: 90, kind: "stop" })]);
  assert.equal(result.book.positions[0]!.status, "PENDING"); assert.equal(result.trades.length, 0);
});
test("simulated OCO cancels both sides if M1 ordering cannot be proved", () => {
  const ps = [position({ id: "buy", status: "PENDING", openedAt: null, entry: 104, stop: 96, kind: "stop", oco: true }),
    position({ id: "sell", side: "sell", status: "PENDING", openedAt: null, entry: 96, stop: 104, kind: "stop", oco: true })];
  const result = advance({ m1: [{ timestamp: "2026-10-20T10:00:00Z", open: 100, high: 106, low: 94, close: 100 }] }, ps);
  assert.equal(result.book.positions.length, 0); assert.equal(result.trades.length, 0);
});
test("simulated OCO fills one side and cannot resurrect its sibling", () => {
  const ps = [position({ id: "buy", status: "PENDING", openedAt: null, entry: 104, stop: 96, takeProfit: null, kind: "stop", oco: true }),
    position({ id: "sell", side: "sell", status: "PENDING", openedAt: null, entry: 96, stop: 104, kind: "stop", oco: true })];
  const result = advance({ bid: 105, ask: 106 }, ps);
  assert.equal(result.book.positions.length, 1); assert.equal(result.book.positions[0]!.id, "buy");
  assert.equal(result.book.positions[0]!.entry, 106);
});
test("expired pending orders never fill; existing positions exit before post-session OHLC", () => {
  const end = "2026-10-20T10:00:00Z";
  const result = advance({ m1: [{ timestamp: end, open: 101, high: 110, low: 90, close: 100 }] },
    [position({ exitAt: end }), position({ id: "pending", exitAt: end, status: "PENDING", openedAt: null, kind: "stop" })]);
  assert.equal(result.trades.length, 1); assert.equal(result.trades[0]!.reason, "SESSION_EXIT");
  assert.equal(result.trades[0]!.exit, 101); assert.equal(result.book.positions.length, 0);
});
test("closed ledger and candle cursor are deterministic after serialization/restart", () => {
  const result = advance({ bid: 94, ask: 95 }, [position()]);
  const next = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false,
    book: JSON.parse(JSON.stringify(result.book)), market: market({ bid: 94, ask: 95 }), commission: 0, slippage: 0 });
  assert.equal(next.trades.length, 0); assert.equal(next.book.cash, 9994);
  assert.equal(next.book.positions.length, 0);
});
test("Fade counts three legs as one group and R uses the full group budget", () => {
  const base = { id: "1", group: "g", side: "buy" as const, entry: 100, exit: 106, volume: 1, netProfit: 6,
    costs: 0, riskAmount: 37.5, openedAt: now.toISOString(), closedAt: now.toISOString(), reason: "TP" };
  const s = paperStatistics([base, { ...base, id: "2", netProfit: 5 }, { ...base, id: "3", netProfit: 10 }]);
  assert.equal(s.closedTrades, 1); assert.equal(s.winRate, 100); assert.equal(s.averageR, 21 / 37.5);
});
test("USDJPY expiry survives the weekend and Rome DST change", () => {
  assert.equal(businessExit("2026-10-23"), "2026-10-27T20:55:00.000Z");
  assert.equal(localUtc("2026-10-20", "09:00"), "2026-10-20T07:00:00.000Z");
});
test("unknown market-contract values fail instead of inventing lot size", () => {
  assert.throws(() => advance({ pointValue: NaN }, []), /Contratto/);
});
test("paper engine and scheduler have no broker execution capability or shared intent ledger", () => {
  for (const path of ["src/lib/berto-paper-engine.ts", "src/lib/berto-simulation-service.ts", "src/routes/berto-simulations.ts"]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /encodeBertoCommand|berto\/execute|bertoDemoOrdersTable|sendBertoIntent|order_send/);
  }
});

const bar = (at: string, price: number, lo = price - 1, hi = price + 1) => ({
  timestamp: new Date(at).toISOString(), open: price, high: hi, low: lo, close: price,
});
function days(price: number, green = false) {
  return Array.from({ length: 60 }, (_, i) => ({
    ...bar(new Date(Date.parse("2026-10-19T00:00:00Z") - (59 - i) * 86400000).toISOString(), price,
      price - 5, price + 5), ...(green && i === 59 ? { open: price - 1, close: price + 1 } : {}),
  }));
}
function asia(hi: number, lo: number) {
  return Array.from({ length: 540 }, (_, i) => bar(new Date(Date.parse("2026-10-19T22:00:00Z") + i * 60000).toISOString(),
    (hi + lo) / 2, lo, hi));
}
function guide(id: GuideInput["id"], extra: Partial<GuideInput> = {}): GuideInput {
  return { ...market(), id, balance: 10000, equity: 10000, hasExposure: false, book: {}, ...extra };
}
test("GBPUSD obeys D1 colour/SMA20, 3 pip buffer, midday deadline and opposing first break cancellation", () => {
  const m1 = asia(1.12, 1.10);
  m1.push({ ...bar("2026-10-20T07:00:00Z", 1.11, 1.11, 1.1205), close: 1.1204 });
  const d1 = days(1.10).map(b => ({ ...b, low: 1.09, high: 1.13 }));
  d1[d1.length - 1] = { ...d1.at(-1)!, open: 1.11, close: 1.12 };
  const x = guide("BERTO_GBPUSD_ASIA", { now: new Date("2026-10-20T07:01:03Z"), bid: 1.1204, ask: 1.1205, m1, d1 });
  const r = evaluateGuide(x); assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0]!.side, "buy"); assert.equal(r.signals[0]!.entry, 1.1203);
  assert.equal(r.signals[0]!.stop, 1.11);
  const paper = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: true,
    book: initialPaperBook(10000), market: market({ now: x.now, activatedAt: x.activatedAt, bid: x.bid, ask: x.ask,
      pip: x.pip, m1: x.m1, m5: x.m5, m15: x.m15, d1: x.d1 }), commission: 0, slippage: 0 });
  assert.equal(paper.book.positions[0]!.breakEvenAfterProfit, true, "Only newly created GBPUSD trades opt in to the stop");
  assert.equal(evaluateGuide({ ...x, now: new Date("2026-10-20T10:01:00Z") }).signals.length, 0);
  assert.equal(evaluateGuide({ ...x, m1: [...m1.slice(0, -1), { ...m1.at(-1)!, high: 1.111, low: 1.099, close: 1.10 }] }).signals.length, 0);
});
test("new GBPUSD trades arm break-even after profit and close on entry return; legacy trades stay unchanged", () => {
  const entry = 1.1205, spread = 0.0002;
  const protectedShort = position({ side: "sell", entry, stop: entry + 0.01, takeProfit: null,
    spread, extreme: entry, breakEvenAfterProfit: true, initialRisk: 0.01, value: 100000 });
  const favorable = advance({ bid: entry - 0.0005, ask: entry - 0.0003,
    m1: [bar("2026-10-20T10:00:00Z", entry - 0.0004, entry - 0.0005, entry - 0.0003)] }, [protectedShort]);
  assert.equal(favorable.book.positions[0]!.stop, entry);
  assert.equal(favorable.book.positions[0]!.breakEvenAfterProfit, true);
  const returned = advancePaper({ id: "BERTO_GBPUSD_ASIA", owner: "fixture", enabled: false, book: favorable.book,
    market: market({ now: new Date("2026-10-20T10:02:03Z"), bid: entry - spread, ask: entry,
      m1: [bar("2026-10-20T10:01:00Z", entry - spread, entry - spread, entry - spread)] }),
    commission: 0, slippage: 0 });
  assert.equal(returned.trades[0]!.reason, "BREAKEVEN_STOP");
  assert.equal(returned.trades[0]!.exit, entry);
  assert.equal(returned.trades[0]!.netProfit, 0);

  const legacy = advance({ bid: entry - 0.0005, ask: entry - 0.0003,
    m1: [bar("2026-10-20T10:00:00Z", entry - 0.0004, entry - 0.0005, entry - 0.0003)] },
    [position({ entry, stop: entry - 0.01, takeProfit: null, spread, extreme: entry })]);
  assert.equal(legacy.book.positions[0]!.stop, entry - 0.01);
  assert.equal(legacy.book.positions[0]!.breakEvenAfterProfit, undefined);
});
test("NASDAQ uses its own 0.04% risk, midpoint minimum and 2R trailing", () => {
  const m1 = asia(1010, 1000);
  m1.push({ ...bar("2026-10-20T07:00:00Z", 1005, 1005, 1011), close: 1010.1 });
  const d1 = days(1000); d1[d1.length - 1] = bar(d1.at(-1)!.timestamp, 1011, 1010, 1012);
  const r = evaluateGuide(guide("BERTO_NASDAQ_ASIA", { now: new Date("2026-10-20T07:01:03Z"), bid: 1010.1, ask: 1010.2, m1, d1 }));
  assert.equal(r.signals.length, 1); assert.equal(r.signals[0]!.riskPercent, .04);
  assert.equal(r.signals[0]!.stop, 1005); assert.equal(r.trailingDistance, 10);
});
test("USDJPY has no trend filter, minimum 2.4pip and separate multi-day expiry", () => {
  const m1 = asia(146, 145.9);
  m1.push({ ...bar("2026-10-20T07:00:00Z", 145.95, 145.95, 146.02), close: 146.01 });
  const r = evaluateGuide(guide("BERTO_USDJPY_ASIA", { now: new Date("2026-10-20T07:01:03Z"),
    bid: 146.01, ask: 146.02, pip: .01, m1 }));
  assert.equal(r.signals.length, 1); assert.equal(r.signals[0]!.riskPercent, .15);
  assert.equal(r.signals[0]!.exitAt, "2026-10-22T19:55:00.000Z");
  assert.ok(Math.abs(r.trailingDistance! - .15) < 1e-8);
});
test("DAX qualifies historic 09-10 ranges and ATR-based protection without using FX rules", () => {
  const m1 = Array.from({ length: 60 }, (_, i) => bar(new Date(Date.parse("2026-10-20T07:00:00Z") + i * 60000).toISOString(), 100, 99, 101));
  m1.push({ ...bar("2026-10-20T08:00:00Z", 100, 100, 102), close: 101.1 });
  const m15 = Array.from({ length: 10 }, (_, d) => Array.from({ length: 4 }, (_, i) =>
    bar(new Date(Date.parse("2026-10-19T07:00:00Z") - (9 - d) * 86400000 + i * 900000).toISOString(), 100, 98, 102))).flat();
  const r = evaluateGuide(guide("BERTO_DAX_0910", { now: new Date("2026-10-20T08:01:03Z"), bid: 101.1, ask: 101.2, m1, m15, d1: days(100) }));
  assert.equal(r.signals.length, 1); assert.equal(r.signals[0]!.riskPercent, .5);
  assert.equal(r.signals[0]!.stop, 99); assert.equal(r.trailingDistance, 3);
  assert.equal(r.trailingActivation, 3);
});
function qqqSession() {
  return [bar("2026-10-20T13:30:00Z", 6970),
    ...Array.from({ length: 15 }, (_, i) => {
      const p = 6990 + i * 29 / 14;
      return bar(new Date(Date.parse("2026-10-20T13:31:00Z") + i * 60000).toISOString(), p, p - .2, p + .2);
    }),
    bar("2026-10-20T13:46:00Z", 7020)];
}
test("Fade uses one three-leg 3% group, daily equity stop and high-water risk reduction", () => {
  const x = guide("BERTO_FADE_QQQ", { now: new Date("2026-10-20T13:47:03Z"), bid: 7020, ask: 7020.5,
    m1: qqqSession(), qqq: { high: 520.2, low: 500.5 }, usa: {
      openAt: "2026-10-20T13:30:00.000Z", exitAt: "2026-10-20T19:55:00.000Z", halfDay: false } });
  const r = evaluateGuide(x); assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0]!.groupLegs, 3); assert.equal(r.signals[0]!.riskPercent, 3);
  assert.equal(r.signals[0]!.side, "sell"); assert.equal(r.signals[0]!.stop, 7037.5);
  const day = "2026-10-20";
  assert.equal(evaluateGuide({ ...x, equity: 9550, book: { date: day, dayEquity: 10000 } }).signals.length, 0);
  assert.equal(evaluateGuide({ ...x, balance: 8900, book: { date: day, highWater: 10000 } }).signals[0]!.riskPercent, 1.5);
});
test("Straddle emits simulated OCO with 8pt stop and ATR14 M5, not native orders", () => {
  const r = evaluateGuide(guide("BERTO_STRADDLE_QQQ", { now: new Date("2026-10-20T13:47:03Z"),
    bid: 7020, ask: 7020.5, m1: qqqSession(), d1: days(7000),
    m5: Array.from({ length: 15 }, (_, i) => bar(new Date(Date.parse("2026-10-20T12:30:00Z") + i * 300000).toISOString(), 7000)),
    qqq: { high: 520.2, low: 500.5 }, usa: { openAt: "2026-10-20T13:30:00.000Z", exitAt: "2026-10-20T19:55:00.000Z", halfDay: false } }));
  assert.equal(r.signals.length, 2); assert.ok(r.signals.every(s => s.oco && Math.abs(s.entry - s.stop) === 8 && s.riskPercent === .21));
  assert.equal(r.trailingDistance, 16);
});
