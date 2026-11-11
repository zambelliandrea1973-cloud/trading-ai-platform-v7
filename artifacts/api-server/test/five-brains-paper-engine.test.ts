import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceFiveBrainsPaper,
  atr14M5,
  initialFiveBrainsPaperBook,
  type FiveBrainsPaperMarket,
  type FiveBrainsPaperSignal,
} from "../src/lib/fiveBrains-paper-engine";

function recentM5Bars(now: number) {
  const last = Math.floor((now - 6 * 60_000) / 300_000) * 300;
  return Array.from({ length: 16 }, (_, index) => ({
    time: last - (15 - index) * 300,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
  }));
}

function market(now: number, bid = 100, ask = 100.2): FiveBrainsPaperMarket {
  const timestamp = new Date(now - 250).toISOString();
  return {
    observedAt: timestamp,
    quoteAt: timestamp,
    bid,
    ask,
    pointValuePerLot: 1,
    minimumLot: 0.01,
    maximumLot: 100,
    lotStep: 0.01,
    m1: [],
    m5: recentM5Bars(now),
  };
}

function signal(decision: FiveBrainsPaperSignal["decision"], overrides: Partial<FiveBrainsPaperSignal> = {}): FiveBrainsPaperSignal {
  return { ready: true, decision, hardVeto: false, sizeMultiplier: 1, ...overrides };
}

test("latest-available PAPER policy preserves the original news publication in closed history", () => {
  const now = Date.now(), publication = new Date(now - 10 * 86400000).toISOString();
  const first = advanceFiveBrainsPaper({ book: initialFiveBrainsPaperBook(), market: market(now - 1000),
    signal: signal("BUY", { newsPolicy: "PAPER_LATEST_AVAILABLE", newsPublishedAt: publication }),
    cycleAt: new Date(now - 1000).toISOString() });
  assert.equal(first.book.position?.entryNewsPublishedAt, publication);
  assert.ok(first.book.position!.riskAmount <= 100);
  const closed = advanceFiveBrainsPaper({ book: first.book, market: market(now, 101, 101.2),
    signal: signal("SELL"), cycleAt: new Date(now).toISOString() });
  assert.equal(closed.trades.length, 1);
  assert.ok(closed.trades[0]!.reason.includes(publication));
  assert.match(closed.trades[0]!.reason, /non implica notizia fresca/);
});

test("one portfolio cannot manage a position using another market quote, and USTECH trades retain identity", () => {
  const now = Date.now();
  const us500 = { ...market(now), symbol: "US500" };
  const opened = advanceFiveBrainsPaper({ book: initialFiveBrainsPaperBook(), market: us500,
    signal: signal("BUY"), cycleAt: us500.quoteAt });
  const before = structuredClone(opened.book);
  assert.throws(() => advanceFiveBrainsPaper({ book: opened.book,
    market: { ...market(now + 1000), symbol: "NASDAQ" }, signal: signal("SELL"),
    cycleAt: new Date(now + 1000).toISOString() }), /non corrisponde alla posizione/);
  assert.deepEqual(opened.book, before);

  const nasdaq = { ...market(now + 500), symbol: "NASDAQ" };
  const second = advanceFiveBrainsPaper({ book: initialFiveBrainsPaperBook(), market: nasdaq,
    signal: signal("BUY"), cycleAt: nasdaq.quoteAt });
  assert.equal(second.book.position?.symbol, "NASDAQ");
  assert.match(second.book.position!.id, /five-brains-NASDAQ-/);
  const closed = advanceFiveBrainsPaper({ book: second.book, market: { ...nasdaq,
    observedAt: new Date(now + 750).toISOString(), quoteAt: new Date(now + 750).toISOString() },
    signal: signal("SELL"), cycleAt: new Date(now + 750).toISOString() });
  assert.equal(closed.trades[0]?.symbol, "NASDAQ");
});

test("Five Brains accepts a ten-second quote but rejects 10001ms without changing its book", t => {
  const now = Date.parse("2026-11-03T16:43:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const book = initialFiveBrainsPaperBook();
  const original = structuredClone(book);
  const input = {
    book, signal: signal("WAIT"), cycleAt: new Date(now).toISOString(),
    market: { ...market(now), quoteAt: new Date(now - 10000).toISOString() },
  };
  assert.doesNotThrow(() => advanceFiveBrainsPaper(input));
  assert.throws(() => advanceFiveBrainsPaper({
    ...input, market: { ...input.market, quoteAt: new Date(now - 10001).toISOString() },
  }), /WAIT_DATA/);
  assert.deepEqual(book, original);
});

test("Five Brains PAPER opens only inside the 2% risk budget with an ATR14 M5 stop", () => {
  const now = Date.now();
  const current = market(now);
  assert.equal(atr14M5(current.m5, new Date(Date.parse(current.quoteAt))), 2);
  const result = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: current,
    signal: signal("BUY"),
    cycleAt: current.quoteAt,
  });
  assert.equal(result.phase, "POSITION_OPEN");
  assert.ok(result.book.position);
  assert.equal(result.book.position.side, "buy");
  assert.equal(result.book.position.stop, 98.2);
  assert.ok(result.book.position.riskAmount <= 100);
  assert.ok(result.book.position.riskAmount > 99);
});

test("Five Brains PAPER closes on an opposite verified signal and records virtual P&L", () => {
  const start = Date.now();
  const firstMarket = market(start);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: firstMarket,
    signal: signal("BUY"),
    cycleAt: firstMarket.quoteAt,
  });
  const later = Date.now() + 1000;
  const nextMarket = market(later, 100.5, 100.7);
  const closed = advanceFiveBrainsPaper({
    book: opened.book,
    market: nextMarket,
    signal: signal("SELL"),
    cycleAt: new Date(Date.parse(nextMarket.quoteAt) + 100).toISOString(),
  });
  assert.equal(closed.book.position, null);
  assert.equal(closed.book.closedTrades, 1);
  assert.equal(closed.trades[0]?.reason, "OPPOSITE_SIGNAL");
  assert.ok((closed.trades[0]?.netProfit ?? 0) > 0);
});

test("manual Five Brains close records a later verified price and leaves the bot paused", () => {
  const start = Date.now();
  const openedMarket = market(start);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: openedMarket,
    signal: signal("BUY"),
    cycleAt: openedMarket.quoteAt,
  });
  opened.book.manualCloseRequestedAt = new Date(start).toISOString();
  const later = Date.now() + 1000;
  const exitMarket = market(later, 100.5, 100.7);
  const closed = advanceFiveBrainsPaper({
    book: opened.book,
    market: exitMarket,
    signal: { ready: false },
    cycleAt: new Date(later + 100).toISOString(),
    manualClose: true,
  });
  assert.equal(closed.phase, "PAUSED");
  assert.equal(closed.book.position, null);
  assert.equal(closed.book.manualCloseRequestedAt, undefined);
  assert.equal(closed.trades[0]?.reason, "MANUAL_CLOSE");
  assert.ok((closed.trades[0]?.netProfit ?? 0) > 0);
});

test("Five Brains PAPER requires a quote strictly later than entry before closing", () => {
  const start = Date.now();
  const entryMarket = market(start);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: entryMarket,
    signal: signal("BUY"),
    cycleAt: entryMarket.quoteAt,
  });
  const sameQuote = advanceFiveBrainsPaper({
    book: opened.book,
    market: { ...entryMarket, bid: 98, ask: 98.2 },
    signal: signal("SELL"),
    cycleAt: new Date(start + 1000).toISOString(),
  });
  assert.ok(sameQuote.book.position);
  assert.equal(sameQuote.trades.length, 0);

  const laterMarket = market(start + 1000, 100.5, 100.7);
  const closed = advanceFiveBrainsPaper({
    book: sameQuote.book,
    market: laterMarket,
    signal: signal("SELL"),
    cycleAt: new Date(start + 1100).toISOString(),
  });
  assert.equal(closed.book.position, null);
  assert.equal(closed.trades[0]?.reason, "OPPOSITE_SIGNAL");
});

test("Five Brains PAPER does not treat a ready proposal without a decision as HOLD", () => {
  const start = Date.now();
  const entryMarket = market(start);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: entryMarket,
    signal: signal("BUY"),
    cycleAt: entryMarket.quoteAt,
  });
  const laterMarket = market(start + 1000, 100.5, 100.7);
  const incomplete = advanceFiveBrainsPaper({
    book: opened.book,
    market: laterMarket,
    signal: { ready: true, sizeMultiplier: 1 },
    cycleAt: new Date(start + 1100).toISOString(),
  });
  assert.ok(incomplete.book.position);
  assert.equal(incomplete.trades.length, 0);
});

test("single-source PAPER entries retain their policy in closed history without changing the 2% risk limit", () => {
  const now = Date.now();
  const first = market(now);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(), market: first,
    signal: signal("BUY", { newsPolicy: "PAPER_SINGLE_SOURCE" }), cycleAt: first.quoteAt,
  });
  assert.equal(opened.book.position?.entryNewsPolicy, "PAPER_SINGLE_SOURCE");
  assert.ok(opened.book.position!.riskAmount <= 100);
  const next = market(now + 1000, 100.5, 100.7);
  const closed = advanceFiveBrainsPaper({
    book: JSON.parse(JSON.stringify(opened.book)), market: next,
    signal: signal("SELL"), cycleAt: new Date(now + 1000).toISOString(),
  });
  assert.equal(closed.trades.length, 1);
  assert.match(closed.trades[0]!.reason, /OPPOSITE_SIGNAL.*soglia notizie minima di 1 fonte/);
  assert.equal(closed.book.closedTrades, 1);
});

test("Five Brains PAPER treats a verified WAIT as HOLD and closes an open position", () => {
  const start = Date.now();
  const firstMarket = market(start);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: firstMarket,
    signal: signal("BUY"),
    cycleAt: firstMarket.quoteAt,
  });
  const later = Date.now() + 1000;
  const nextMarket = market(later);
  const closed = advanceFiveBrainsPaper({
    book: opened.book,
    market: nextMarket,
    signal: signal("WAIT"),
    cycleAt: new Date(Date.parse(nextMarket.quoteAt) + 100).toISOString(),
  });
  assert.equal(closed.book.position, null);
  assert.equal(closed.trades[0]?.reason, "SIGNAL_HOLD");
  assert.equal(closed.book.closedTrades, 1);
});

test("Five Brains PAPER closes at the ATR stop from a later closed native M1 candle", () => {
  const start = Date.now();
  const firstMarket = market(start);
  const opened = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: firstMarket,
    signal: signal("BUY"),
    cycleAt: firstMarket.quoteAt,
  });
  const later = Date.now();
  const position = opened.book.position!;
  const openedAt = later - 180_000;
  const nextMinute = Math.floor((later - 90_000) / 60_000) * 60;
  position.openedAt = new Date(openedAt).toISOString();
  position.lastProcessedM1 = nextMinute - 60;
  const nextMarket = {
    ...market(later, 98, 98.2),
    m1: [{
      time: nextMinute,
      open: 99,
      high: 100,
      low: 97.5,
      close: 98,
    }],
  };
  const stopped = advanceFiveBrainsPaper({
    book: opened.book,
    market: nextMarket,
    signal: signal("BUY"),
    cycleAt: new Date(Date.parse(nextMarket.quoteAt) + 100).toISOString(),
  });
  assert.equal(stopped.book.position, null);
  assert.equal(stopped.book.closedTrades, 1);
  assert.equal(stopped.trades[0]?.reason, "ATR14_M5_STOP");
  assert.equal(stopped.trades[0]?.exit, position.stop);
});

test("Five Brains PAPER does not open on a hard risk veto or unverified signal", () => {
  const now = Date.now();
  const current = market(now);
  const vetoed = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: current,
    signal: signal("BUY", { hardVeto: true, sizeMultiplier: 0 }),
    cycleAt: current.quoteAt,
  });
  assert.equal(vetoed.book.position, null);
  assert.equal(vetoed.phase, "WAIT_RISK");

  const unverified = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: current,
    signal: { ready: false, decision: "BUY", sizeMultiplier: 1 },
    cycleAt: new Date(Date.parse(current.quoteAt) + 100).toISOString(),
  });
  assert.equal(unverified.book.position, null);
  assert.equal(unverified.phase, "WAIT_DATA");
  assert.match(unverified.reason, /in attesa.*incompleti/);
  assert.doesNotMatch(unverified.reason, /Dati verificati/);
  const refreshing = advanceFiveBrainsPaper({
    book: initialFiveBrainsPaperBook(),
    market: current,
    signal: { ready: false, refreshPending: true, decision: "BUY", sizeMultiplier: 1 },
    cycleAt: new Date(Date.parse(current.quoteAt) + 100).toISOString(),
  });
  assert.equal(refreshing.phase, "WAIT_REFRESH");
  assert.equal(refreshing.book.position, null, "An expired assessment cannot authorize a new entry");
  assert.match(refreshing.reason, /prossimo controllo completo/);
});
