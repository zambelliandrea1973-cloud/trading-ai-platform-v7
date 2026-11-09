import assert from "node:assert/strict";
import { test } from "node:test";
import { getBertoMarketSessions } from "../src/lib/berto-market-hours";
import { getAxiTradingStatus } from "../src/lib/axi-trading-hours";
import { GetBertoSimulationsResponse } from "@workspace/api-zod";

function status(number: number, at: string) {
  return getBertoMarketSessions(new Date(at)).find((item) => item.number === number)?.status;
}

test("all numbered BERTO methods receive the market they reference, including BERTO 10", () => {
  const sessions = getBertoMarketSessions(new Date("2026-10-26T13:30:00Z"));
  assert.deepEqual(sessions.map(({ number, marketId }) => [number, marketId]), [
    [1, "US500"], [2, "US500"], [3, "DAX_XETRA"], [4, "QQQ"],
    [5, "GBPUSD_FX"], [6, "NASDAQ"], [7, "QQQ"], [8, "USDJPY_FX"], [10, "US500"],
  ]);
  assert.equal(sessions.length, 9);
  assert.ok(sessions.every((item) => item.checkedAt === "2026-10-26T13:30:00.000Z"));
});

test("BERTO 10 uses US500 Axi hours, independently of US cash opening and feed readiness", () => {
  const morning = new Date("2026-11-09T10:54:00Z");
  const session = getBertoMarketSessions(morning).find(item => item.number === 10);
  assert.equal(session?.marketId, "US500");
  assert.equal(session?.status, "OPEN");
  assert.equal(status(1, morning.toISOString()), "CLOSED");
  for (const at of ["2026-11-07T10:00:00Z", "2026-11-09T22:15:00Z", "2026-11-09T23:05:00Z"]) {
    assert.equal(status(10, at), getAxiTradingStatus("US500", new Date(at)));
  }
  assert.equal(status(10, "2026-11-07T10:00:00Z"), "CLOSED");
});

test("the published comparison response contract preserves BERTO 10 market identity", () => {
  const sessions = getBertoMarketSessions(new Date("2026-11-09T10:54:00Z"));
  const parsed = GetBertoSimulationsResponse.shape.marketSessions.parse(sessions);
  assert.equal(parsed.find(item => item.number === 10)?.marketId, "US500");
  assert.equal(parsed.find(item => item.number === 10)?.status, "OPEN");
});

test("US cash sessions observe opening, closing, holidays, and supported calendar years", () => {
  assert.equal(status(1, "2026-10-26T13:29:00Z"), "CLOSED");
  assert.equal(status(1, "2026-10-26T13:30:00Z"), "OPEN");
  assert.equal(status(2, "2026-10-26T19:59:00Z"), "OPEN");
  assert.equal(status(2, "2026-10-26T20:00:00Z"), "CLOSED");
  assert.equal(status(4, "2026-11-26T15:00:00Z"), "CLOSED");
  assert.equal(status(4, "2026-11-27T17:59:00Z"), "OPEN");
  assert.equal(status(4, "2026-11-27T18:00:00Z"), "CLOSED");
  assert.equal(status(7, "2028-01-03T15:00:00Z"), "UNKNOWN");
});

test("DAX uses Xetra's cash session, holidays, and local daylight-saving clock", () => {
  assert.equal(status(3, "2026-10-26T07:59:00Z"), "CLOSED");
  assert.equal(status(3, "2026-10-26T08:00:00Z"), "OPEN");
  assert.equal(status(3, "2026-10-26T16:30:00Z"), "CLOSED");
  assert.equal(status(3, "2026-05-01T10:00:00Z"), "CLOSED");
  assert.equal(status(3, "2026-04-03T10:00:00Z"), "CLOSED");
  // Deutsche Börse lists Ascension Day as a trading day in 2026.
  assert.equal(status(3, "2026-05-14T07:00:00Z"), "OPEN");
  assert.equal(status(3, "2026-12-30T10:00:00Z"), "UNKNOWN");
  assert.equal(status(3, "2033-01-03T10:00:00Z"), "UNKNOWN");
});

test("FX sessions open Sunday at 17:00 and close Friday at 17:00 New York time", () => {
  assert.equal(status(8, "2026-10-25T20:59:00Z"), "CLOSED");
  assert.equal(status(8, "2026-10-25T21:00:00Z"), "OPEN");
  assert.equal(status(8, "2026-10-30T20:59:00Z"), "OPEN");
  assert.equal(status(8, "2026-10-30T21:00:00Z"), "CLOSED");
});

test("BERTO 5 and 6 display Axi contract hours, including mornings and broker breaks", () => {
  assert.equal(status(6, "2026-11-04T08:00:00Z"), "OPEN");
  assert.equal(status(5, "2026-11-04T08:00:00Z"), "OPEN");
  assert.equal(status(1, "2026-11-04T08:00:00Z"), "CLOSED");
  assert.equal(status(6, "2026-10-26T20:00:00Z"), "OPEN");
  assert.equal(status(6, "2026-11-04T21:15:00Z"), "CLOSED");
  assert.equal(status(6, "2026-11-04T21:30:00Z"), "OPEN");
  assert.equal(status(6, "2026-11-04T21:59:00Z"), "CLOSED");
  assert.equal(status(5, "2026-11-04T21:57:00Z"), "OPEN");
  assert.equal(status(5, "2026-11-04T21:58:00Z"), "OPEN");
  assert.equal(status(5, "2026-11-04T21:59:00Z"), "CLOSED");
  assert.equal(status(5, "2026-11-04T22:01:00Z"), "OPEN");
  assert.equal(status(5, "2026-11-07T10:00:00Z"), "CLOSED");
  assert.equal(status(6, "2026-11-07T10:00:00Z"), "CLOSED");
});

test("market calendar rejects invalid timestamps instead of guessing", () => {
  assert.throws(() => getBertoMarketSessions(new Date("invalid")), /Invalid timestamp/);
});
