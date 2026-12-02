import test from "node:test";
import assert from "node:assert/strict";
import { advancePaper, initialPaperBook, type PaperMarket } from "../src/lib/berto-paper-engine";
import { clock, localUtc, type GuideBar } from "../src/lib/guide-strategies";

const DATE = "2026-10-20";
const QQQ = { high: 100, low: 99 } as NonNullable<PaperMarket["qqqCandle"]>;
const source = { accountFingerprint: "0123456789abcdef", brokerSymbol: "US500.cash",
  qqqProvider: "YAHOO_FINANCE", qqqSessionDate: "2026-10-19" };
const stamp = (date: string, time: string) => localUtc(date, time);

function bars(date: string, time: string, patches: Record<string, Partial<GuideBar>> = {}): GuideBar[] {
  const start = Date.parse(stamp(date, "00:00")), end = Date.parse(stamp(date, time));
  const result: GuideBar[] = [];
  for (let at = start; at <= end; at += 60_000) {
    const timestamp = new Date(at).toISOString();
    result.push({ timestamp, open: 3992, high: 3993, low: 3991, close: 3992,
      ...patches[clock(timestamp).time] });
  }
  return result;
}

function h1History(now: Date): GuideBar[] {
  const lastClosed = Math.floor(now.getTime() / 3_600_000) * 3_600_000 - 3_600_000;
  return Array.from({ length: 60 }, (_, index) => ({
    timestamp: new Date(lastClosed - (59 - index) * 3_600_000).toISOString(),
    open: 4000, high: 4001, low: 3999, close: 4000,
  }));
}

function market(date: string, time: string, patches: Record<string, Partial<GuideBar>> = {},
  overrides: Partial<PaperMarket> = {}): PaperMarket {
  const now = new Date(stamp(date, time));
  return {
    now, activatedAt: new Date(stamp(date, "00:00")), bid: 4000.8, ask: 4001, pip: 1,
    m1: bars(date, time, patches), m5: [], m15: [], d1: [], h1: [],
    pointValue: 1, minimumLot: 0.01, maximumLot: 50, lotStep: 0.01,
    qqqCandle: QQQ, quoteAt: now.toISOString(), berto11Source: source,
    ...overrides,
  };
}

function run(book: ReturnType<typeof initialPaperBook>, date: string, time: string,
  patches: Record<string, Partial<GuideBar>> = {}, enabled = true,
  overrides: Partial<PaperMarket> = {}, manualClose = false) {
  return advancePaper({ id: "BERTO_VARIANT_11", owner: "fixture", enabled, book,
    market: market(date, time, patches, overrides), commission: 0, slippage: 0.1, manualClose });
}

const firstTouch = {
  "08:00": { open: 3999.2, high: 3999.4, low: 3998.9, close: 3999.2 },
  "08:01": { open: 3999.2, high: 4001, low: 3999, close: 4000.8 },
};

test("BERTO11 is an isolated v1.24 PAPER ledger with the approved 0.9% Respinta risk", () => {
  const result = run(initialPaperBook(10_000), DATE, "08:02", firstTouch);
  assert.equal(result.ready, true);
  assert.equal(result.book.positions.length, 2);
  assert.equal(result.book.berto10, undefined);
  assert.ok(result.book.positions.every(position => position.group.startsWith("B11:")));
  assert.ok(result.book.positions.every(position => position.berto11?.method === "RESPINTA"));
  assert.ok(result.book.positions.reduce((sum, position) => sum + position.riskAmount, 0) <= 90);
});

test("BERTO11 blocks entries on FOMC days and saves v1.24 source proof on closed trades", () => {
  const blocked = run(initialPaperBook(10_000), "2026-10-28", "08:02", firstTouch);
  assert.equal(blocked.book.positions.length, 0);
  assert.match(blocked.message, /FOMC/);

  const opened = run(initialPaperBook(10_000), DATE, "08:02", firstTouch);
  const closed = run(opened.book, DATE, "08:03", firstTouch, false, {}, true);
  assert.equal(closed.trades.length, 1);
  assert.equal(closed.trades[0]?.strategyVersion, "1.24");
  assert.equal(closed.trades[0]?.strategyRule, "RESPINTA");
  assert.equal(closed.trades[0]?.sourceEvidence?.terminal, "MT4");
  assert.equal(closed.trades[0]?.sourceEvidence?.environment, "DEMO");
  assert.equal(closed.trades[0]?.sourceEvidence?.brokerSymbol, "US500.cash");
  assert.equal(closed.trades[0]?.sourceEvidence?.qqqProvider, "YAHOO_FINANCE");
});

test("BERTO11 Rottura 15 stays within its lower 0.225% risk budget without Russell data", () => {
  const patch = { "09:05": { open: 4000.2, high: 4002, low: 4000, close: 4001 } };
  const firstTouch = run(initialPaperBook(10_000), DATE, "09:06", patch, false, {
    h1: h1History(new Date(stamp(DATE, "09:06"))),
  });
  const filled = run(firstTouch.book, DATE, "09:07", patch, true, {
    bid: 4015.5, ask: 4015.7, h1: h1History(new Date(stamp(DATE, "09:07"))),
  });
  assert.equal(filled.book.positions.length, 1);
  assert.equal(filled.book.positions[0]?.berto11?.method, "ROTTURA15");
  assert.ok(filled.book.positions[0]!.riskAmount <= 22.5);
});
