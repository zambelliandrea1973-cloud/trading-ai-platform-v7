import test from "node:test";
import assert from "node:assert/strict";
import {
  advancePaper, initialPaperBook, type PaperMarket,
} from "../src/lib/berto-paper-engine";
import { clock, localUtc, type GuideBar } from "../src/lib/guide-strategies";

const DATE = "2026-10-20";
// Cents become integer US500 suffixes: .00 -> 4000, .50 -> 4050.
const QQQ = { high: 100, low: 99 } as NonNullable<PaperMarket["qqqCandle"]>;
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
    const base = { open: 3992, high: 3993, low: 3991, close: 3992 };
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
  enabled = true, overrides: Partial<PaperMarket> = {}, commission = 0, slippage = 0.1) {
  return advancePaper({
    id: "BERTO_VARIANT_10", owner: "fixture", enabled, book,
    market: market(time, patches, overrides), commission, slippage,
  });
}

const firstRespTouch: Record<string, BarPatch> = {
  "08:00": { open: 3999.2, high: 3999.4, low: 3998.9, close: 3999.2 },
  "08:01": { open: 3999.2, high: 4001, low: 3999, close: 4000.8 },
};

test("BERTO 10 Respinta opens the two-level group in PAPER within its 1% risk budget", () => {
  const result = run(initialPaperBook(10_000), "08:02", firstRespTouch);
  assert.equal(result.ready, true);
  assert.equal(result.trades.length, 0);
  assert.equal(result.book.positions.length, 2);
  assert.deepEqual(result.book.positions.map(position => position.status), ["OPEN", "PENDING"]);
  assert.ok(result.book.positions.every(position => position.berto10?.method === "RESPINTA"));
  assert.ok(result.book.positions.every(position => position.stop === 4020));
  assert.ok(result.book.positions.reduce((sum, position) => sum + position.riskAmount, 0) <= 100);
});

test("BERTO 10 group target closes both Respinta legs at the shared target", () => {
  const opened = run(initialPaperBook(10_000), "08:02", firstRespTouch);
  const closed = run(opened.book, "08:04", {
    ...firstRespTouch,
    "08:02": { open: 4001, high: 4010, low: 4001, close: 4008 },
    "08:03": { open: 4000, high: 4002, low: 3996.5, close: 3999 },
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
    "08:01": { open: 3999.2, high: 4025, low: 3999, close: 4021 },
  });
  assert.equal(stopped.trades.length, 2);
  const state = stopped.book.berto10 as { respStopped: boolean; reversedGroups: string[] };
  assert.equal(state.respStopped, true);
  assert.equal(state.reversedGroups.length, 1);
  assert.equal(stopped.book.positions.length, 1);
  assert.equal(stopped.book.positions[0]?.berto10?.method, "REVERSAL");
  assert.equal(stopped.book.positions[0]?.status, "OPEN");
});

test("a profitable Respinta group does not stop on commission-only net loss", () => {
  const opened = run(initialPaperBook(10_000), "08:02", firstRespTouch, true, {}, 100);
  const closed = run(opened.book, "08:04", {
    ...firstRespTouch,
    "08:02": { open: 4001, high: 4010, low: 4001, close: 4008 },
    "08:03": { open: 4000, high: 4002, low: 3996.5, close: 3999 },
  }, true, {}, 100);
  const state = closed.book.berto10 as { respPoints: number; respStopped: boolean };
  assert.ok(state.respPoints > 0);
  assert.equal(state.respStopped, false);
  assert.equal(closed.trades.length, 2);
  assert.ok(closed.trades.reduce((sum, trade) => sum + trade.netProfit, 0) < 0);
});

test("BERTO 10 PAPER starts with the MQ4 default of four full rotation days", () => {
  const result = run(initialPaperBook(10_000), "07:00", {}, false);
  const state = result.book.berto10 as { fullDaysLeft: number };
  assert.equal(state.fullDaysLeft, 4);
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

test("QQQ cents become whole index suffixes, not fractions of an index point", () => {
  const result = run(initialPaperBook(10_000), "07:00", {}, false, {
    qqqCandle: { high: 688.69, low: 683.18 } as NonNullable<PaperMarket["qqqCandle"]>,
  });
  const state = result.book.berto10 as { levels: number[] };
  assert.ok(state.levels.includes(3969));
  assert.ok(state.levels.includes(4018));
  assert.equal(state.levels.some(level => level % 1 !== 0), false);
});

test("a touch on the first Respinta M1 consumes the level without entry", () => {
  const result = run(initialPaperBook(10_000), "08:02", {
    "08:00": { open: 3999.2, high: 4001, low: 3999, close: 4000.8 },
    "08:01": { open: 3999.2, high: 4001, low: 3999, close: 4000.8 },
  });
  assert.deepEqual(result.book.positions, []);
});

test("stale quotes, excess spread, pause and pre-activation candles cannot open Respinta", () => {
  for (const overrides of [
    { quoteAt: stamp("08:01") },
    { ask: 4004 },
    { activatedAt: new Date(stamp("08:03")) },
  ]) {
    const result = run(initialPaperBook(10_000), "08:02", firstRespTouch, true, overrides);
    assert.deepEqual(result.book.positions, []);
  }
  assert.deepEqual(run(initialPaperBook(10_000), "08:02", firstRespTouch, false).book.positions, []);
});

test("a reversal uses a stop fill and 5-point protection, never a retracement limit", () => {
  const result = run(initialPaperBook(10_000), "08:02", {
    ...firstRespTouch, "08:01": { open: 3999.2, high: 4025, low: 3999, close: 4021 },
  });
  const reverse = result.book.positions[0]!;
  assert.equal(reverse.kind, "market");
  assert.equal(reverse.status, "OPEN");
  assert.equal(reverse.side, "buy");
  assert.ok(reverse.entry >= 4020);
  assert.equal(Number((reverse.entry - reverse.stop).toFixed(8)), 5);
  assert.equal(reverse.takeProfit, null);
  assert.equal(clock(reverse.exitAt).time, "22:00");
});

test("Respinta closes at 17:00 and cannot fill its second pending leg after 16:00", () => {
  const opened = run(initialPaperBook(10_000), "08:02", firstRespTouch);
  // Keep the first leg between stop and target all day.
  const patches = { ...firstRespTouch };
  for (let minute = 8 * 60 + 2; minute <= 17 * 60; minute++) {
    const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    patches[time] = { open: 4001, high: 4002, low: 4000.5, close: 4001 };
  }
  patches["16:01"] = { open: 4001, high: 4010, low: 4001, close: 4009 };
  const result = run(opened.book, "17:01", patches);
  assert.deepEqual(result.book.positions, []);
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0]?.reason, "BERTO10_SESSION_CLOSE");
});

test("manual close cancels the second leg, realizes only the verified PAPER exit and persists after restart", () => {
  const opened = run(initialPaperBook(10_000), "08:02", firstRespTouch);
  const input = { id: "BERTO_VARIANT_10" as const, owner: "fixture", enabled: false,
    book: JSON.parse(JSON.stringify(opened.book)), market: market("08:03"),
    commission: 0, slippage: 0.1, manualClose: true };
  const closed = advancePaper(input);
  assert.equal(closed.book.positions.length, 0);
  assert.equal(closed.trades.length, 1);
  assert.equal(closed.trades[0]?.reason, "MANUAL_CLOSE");
  const resumed = run(JSON.parse(JSON.stringify(closed.book)), "08:04", firstRespTouch, false);
  assert.deepEqual(resumed.trades, []);
  assert.deepEqual(resumed.book.positions, []);
  assert.equal(resumed.book.cash, closed.book.cash);
});

test("rotation simulates the full Respinta day independently of actual portfolio trades", () => {
  const morning = run(initialPaperBook(10_000), "08:02", firstRespTouch, false);
  const evening = run(morning.book, "17:01", {
    ...firstRespTouch, "08:01": { open: 3999.2, high: 4025, low: 3999, close: 4021 },
  }, false);
  const state = evening.book.berto10 as { rotationPoints?: number; rotationReady?: boolean; respPoints: number };
  assert.equal(state.rotationReady, true);
  assert.ok(state.rotationPoints! < 0);
  assert.equal(state.respPoints, 0);
  assert.deepEqual(evening.trades, []);
  assert.equal(evening.book.cash, 10_000);
});

test("rotation replay applies the MQ4 half-point cost per closed contract", () => {
  const morning = run(initialPaperBook(10_000), "08:02", firstRespTouch, false, {}, 0, 0);
  const evening = run(morning.book, "17:01", {
    ...firstRespTouch,
    "08:02": { open: 4001, high: 4010, low: 4001, close: 4008 },
    "08:03": { open: 4000, high: 4002, low: 3996.5, close: 3999 },
  }, false, {}, 0, 0);
  const state = evening.book.berto10 as { rotationPoints?: number };
  assert.equal(state.rotationPoints, 13);
});

test("Rottura rejects chase and excessive directional EMA distance", () => {
  const patches = { "09:05": { open: 3999.2, high: 4002, low: 3999, close: 4001 } };
  const waiting = run(initialPaperBook(10_000), "09:06", patches, false);
  for (const overrides of [
    { bid: 4018.01, ask: 4018.21 },
    { bid: 4015, ask: 4015.2, h1: h1History(new Date(stamp("09:07"))).map(bar => ({ ...bar, close: 3900 })) },
    { bid: 4015, ask: 4018.1 },
    { bid: 4015, ask: 4015.2, h1: [] },
  ]) {
    const result = run(waiting.book, "09:07", patches, true, overrides);
    assert.deepEqual(result.book.positions, []);
  }
});

test("Rottura EMA distance uses the theoretical trigger, not quote overshoot", () => {
  const patches = { "09:05": { open: 3999.2, high: 4002, low: 3999, close: 4001 } };
  const waiting = run(initialPaperBook(10_000), "09:06", patches, false);
  const h1 = h1History(new Date(stamp("09:07"))).map(bar => ({ ...bar, close: 3946.1 }));
  const triggered = run(waiting.book, "09:07", patches, true,
    { bid: 4017.5, ask: 4017.7, h1 });
  assert.equal(triggered.book.positions.length, 1);
  assert.equal(triggered.book.positions[0]?.berto10?.method, "ROTTURA15");
});
