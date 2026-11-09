import test from "node:test";
import assert from "node:assert/strict";
import {
  advancePaper, initialPaperBook, type PaperMarket,
} from "../src/lib/berto-paper-engine";
import { clock, localUtc, type GuideBar } from "../src/lib/guide-strategies";

const DATE = "2026-10-20";
const QQQ = { high: 100.5, low: 99.5 } as NonNullable<PaperMarket["qqqCandle"]>;
const stamp = (time: string) => localUtc(DATE, time);
type BarPatch = Partial<Pick<GuideBar, "open" | "high" | "low" | "close">>;

function m1Through(time: string, patches: Record<string, BarPatch> = {}) {
  const start = Date.parse(stamp("00:00"));
  const end = Date.parse(stamp(time));
  const rows: GuideBar[] = [];
  for (let at = start; at <= end; at += 60_000) {
    const timestamp = new Date(at).toISOString();
    const localTime = clock(timestamp).time;
    const patch = patches[localTime] ?? {};
    const base = { open: 4002, high: 4003, low: 4001, close: 4002 };
    rows.push({ timestamp, ...base, ...patch });
  }
  return rows;
}

function h1History(now: Date): GuideBar[] {
  const lastClosed = Math.floor(now.getTime() / 3_600_000) * 3_600_000 - 3_600_000;
  return Array.from({ length: 60 }, (_, index) => {
    const timestamp = new Date(lastClosed - (59 - index) * 3_600_000).toISOString();
    return { timestamp, open: 4000, high: 4001, low: 3999, close: 4000 };
  });
}

function market(time: string, patches: Record<string, BarPatch> = {}, overrides: Partial<PaperMarket> = {}): PaperMarket {
  const now = new Date(stamp(time));
  return {
    now, activatedAt: new Date(stamp("00:00")), bid: 4000.8, ask: 4001, pip: 0.1,
    m1: m1Through(time, patches), m5: [], m15: [], d1: [],
    pointValue: 1, minimumLot: 0.01, maximumLot: 50, lotStep: 0.01,
    qqqCandle: QQQ, quoteAt: now.toISOString(), h1: h1History(now),
    ...overrides,
  };
}

function run(book: ReturnType<typeof initialPaperBook>, time: string, patches: Record<string, BarPatch>,
  enabled = true, overrides: Partial<PaperMarket> = {}) {
  return advancePaper({
    id: "BERTO_VARIANT_10", owner: "fixture", enabled, book,
    market: market(time, patches, overrides), commission: 0, slippage: 0.1,
  });
}

const firstRespTouch: Record<string, BarPatch> = {
  "07:59": { open: 4000.2, high: 4000.4, low: 3999.9, close: 4000.2 },
  "08:00": { open: 4000.2, high: 4001, low: 4000, close: 4000.8 },
};

test("BERTO 10 Respinta opens the two-level group in PAPER within its 1% risk budget", () => {
  const result = run(initialPaperBook(10_000), "08:02", firstRespTouch);
  assert.equal(result.ready, true);
  assert.equal(result.trades.length, 0);
  assert.equal(result.book.positions.length, 2);
  assert.deepEqual(result.book.positions.map(position => position.status), ["OPEN", "PENDING"]);
  assert.ok(result.book.positions.every(position => position.berto10?.method === "RESPINTA"));
  assert.ok(result.book.positions.every(position => position.stop === 4020.5));
  assert.ok(result.book.positions.reduce((sum, position) => sum + position.riskAmount, 0) <= 100);
});

test("BERTO 10 group target closes both Respinta legs at the shared target", () => {
  const opened = run(initialPaperBook(10_000), "08:02", firstRespTouch);
  const closed = run(opened.book, "08:04", {
    ...firstRespTouch,
    "08:02": { open: 4001, high: 4010, low: 4001, close: 4008 },
    "08:03": { open: 4000, high: 4002, low: 3997, close: 3999 },
  });
  assert.equal(closed.book.positions.length, 0);
  assert.equal(closed.trades.length, 2);
  assert.ok(closed.trades.every(trade => trade.reason === "BERTO10_RESPINTA_GROUP_TARGET"));
  const state = closed.book.berto10 as { respPoints: number; respStopped: boolean };
  assert.ok(state.respPoints > 0);
  assert.equal(state.respStopped, false);
});

test("a losing Respinta group stops further daily Respinta entries and creates one reversal", () => {
  const stopped = run(initialPaperBook(10_000), "08:02", {
    ...firstRespTouch,
    "08:00": { open: 4000.2, high: 4025, low: 4000, close: 4021 },
  });
  assert.equal(stopped.trades.length, 2);
  const state = stopped.book.berto10 as { respStopped: boolean; reversedGroups: string[] };
  assert.equal(state.respStopped, true);
  assert.equal(state.reversedGroups.length, 1);
  assert.equal(stopped.book.positions.length, 1);
  assert.equal(stopped.book.positions[0]?.berto10?.method, "REVERSAL");
  assert.equal(stopped.book.positions[0]?.status, "PENDING");
});

test("a missing expected open-session M1 candle blocks entries before processing touches", () => {
  const shortHistory = m1Through("08:01", {
    "08:00": { open: 4000.2, high: 4001, low: 4000, close: 4000.8 },
  }).filter(bar => clock(bar.timestamp).time >= "08:00");
  const result = run(initialPaperBook(10_000), "08:02", {}, true, { m1: shortHistory });
  assert.equal(result.ready, false);
  assert.match(result.message, /WAIT_DATA/);
  assert.deepEqual(result.book.positions, []);
  assert.deepEqual(result.trades, []);
});

test("Rottura 15 fills only after a first touch and confirmed 15-point break", () => {
  const waiting = run(initialPaperBook(10_000), "09:06", {
    "09:05": { open: 4000.2, high: 4002, low: 4000, close: 4001 },
  }, false);
  assert.deepEqual(waiting.book.positions, []);
  const triggered = run(waiting.book, "09:07", {
    "09:05": { open: 4000.2, high: 4002, low: 4000, close: 4001 },
  }, true, { bid: 4015.5, ask: 4015.7 });
  assert.equal(triggered.book.positions.length, 1);
  assert.equal(triggered.book.positions[0]?.berto10?.method, "ROTTURA15");
  assert.equal(triggered.book.positions[0]?.side, "buy");
  assert.ok(triggered.book.positions[0]!.riskAmount <= 25);
});

test("a level touched before 09:00 is excluded from the first Rottura session", () => {
  const touchedEarly = run(initialPaperBook(10_000), "09:06", {
    "08:59": { open: 4000.2, high: 4001, low: 4000, close: 4000.8 },
    "09:05": { open: 4000.2, high: 4018, low: 4000, close: 4015 },
  }, false);
  const afterTrigger = run(touchedEarly.book, "09:07", {
    "08:59": { open: 4000.2, high: 4001, low: 4000, close: 4000.8 },
    "09:05": { open: 4000.2, high: 4018, low: 4000, close: 4015 },
  }, true, { bid: 4015.5, ask: 4015.7 });
  assert.deepEqual(afterTrigger.book.positions, []);
});
