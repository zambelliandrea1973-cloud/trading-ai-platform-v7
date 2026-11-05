import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateGuide, GuideExpectedWait, localUtc, type GuideInput } from "../src/lib/guide-strategies";
import { getAxiTradingStatus } from "../src/lib/axi-trading-hours";
import { getBertoMarketSessions } from "../src/lib/berto-market-hours";

type Method = "BERTO_GBPUSD_ASIA" | "BERTO_NASDAQ_ASIA";
const cases = [
  ["BERTO_GBPUSD_ASIA", "GBPUSD", 5, "08:00", "13:00"],
  ["BERTO_NASDAQ_ASIA", "USTECH", 6, "09:00", "15:29"],
] as const;

function offsetTime(time: string, minutes: number): string {
  const [hour, minute] = time.split(":").map(Number);
  const total = (hour! * 60 + minute! + minutes + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function input(id: Method, date: string, time: string, halfDay = false): GuideInput {
  const start = Date.parse(localUtc(date, "00:00"));
  const now = new Date(localUtc(date, time));
  return {
    id, now, activatedAt: new Date(start), bid: 101, ask: 101.01, pip: 0.01,
    balance: 5000, equity: 5000, hasExposure: false, book: {},
    m1: Array.from({ length: Math.min(1100, Math.floor((now.getTime() - start) / 60000)) }, (_, i) => ({
      timestamp: new Date(start + i * 60000).toISOString(), open: 101, high: 102, low: 100, close: 101,
    })),
    m5: [], m15: [],
    d1: Array.from({ length: 20 }, (_, i) => ({
      timestamp: new Date(start - (20 - i) * 86400000).toISOString(),
      open: 99, high: 103, low: 98, close: 100 + i / 20,
    })),
    usa: halfDay ? { halfDay: true, openAt: localUtc(date, "15:30"), exitAt: localUtc(date, "18:45") } : undefined,
  };
}

test("actual strategy entry boundaries overlap Axi sessions in winter, summer and US/Europe DST gaps", () => {
  for (const date of ["2026-01-14", "2026-03-09", "2026-03-30", "2026-07-15", "2026-10-26", "2026-11-04",
    "2027-03-15", "2027-11-01"]) {
    for (const [id, symbol, number, start, end] of cases) {
      const beforeTime = offsetTime(start, -1);
      const before = evaluateGuide(input(id, date, beforeTime));
      assert.equal(before.waitPhase, "WAIT_SESSION");
      assert.match(before.message, new RegExp(start));
      assert.throws(() => evaluateGuide(input(id, date, start)),
        error => error instanceof GuideExpectedWait && error.waitPhase === "WAIT_FIRST_CANDLE");
      const lastMinute = offsetTime(end, -1);
      const firstEntry = offsetTime(start, 1);
      for (const time of [firstEntry, lastMinute]) {
        const decision = evaluateGuide(input(id, date, time));
        assert.equal(decision.waitPhase, undefined, `${id} ${date} ${time}: entry window must be active`);
        const at = new Date(localUtc(date, time));
        assert.equal(getAxiTradingStatus(symbol, at), "OPEN");
        assert.equal(getBertoMarketSessions(at).find(s => s.number === number)?.status, "OPEN");
      }
      assert.equal(evaluateGuide(input(id, date, end)).waitPhase, "WAIT_SESSION");
      const exit = evaluateGuide(input(id, date, beforeTime)).exitAt;
      assert.equal(exit, localUtc(date, "21:55"));
      assert.equal(getAxiTradingStatus(symbol, new Date(exit)), "OPEN", `${id} ${date}: scheduled exit`);
    }
  }
});

test("every entry minute overlaps regular Axi trading, without confusing the US cash open", () => {
  for (const date of ["2026-03-09", "2026-07-15", "2026-10-26", "2026-11-04"]) {
    for (const [, symbol, , end] of cases) {
      const start = Date.parse(localUtc(date, "09:00")), stop = Date.parse(localUtc(date, end));
      for (let at = start; at < stop; at += 60000) {
        assert.equal(getAxiTradingStatus(symbol, new Date(at)), "OPEN", `${symbol}: ${new Date(at).toISOString()}`);
      }
    }
  }
});

test("existing holiday exit conventions also precede regular Axi breaks", () => {
  for (const date of ["2026-12-24", "2026-12-31"]) {
    const exit = evaluateGuide(input("BERTO_GBPUSD_ASIA", date, "08:59")).exitAt;
    assert.equal(exit, localUtc(date, "17:55"));
    assert.equal(getAxiTradingStatus("GBPUSD", new Date(exit)), "OPEN");
  }
  const exit = evaluateGuide(input("BERTO_NASDAQ_ASIA", "2026-11-27", "08:59", true)).exitAt;
  assert.equal(exit, localUtc("2026-11-27", "18:45"));
  assert.equal(getAxiTradingStatus("USTECH", new Date(exit)), "OPEN");
});
