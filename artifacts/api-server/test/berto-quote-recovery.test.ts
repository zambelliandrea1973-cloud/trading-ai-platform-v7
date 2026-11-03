import assert from "node:assert/strict";
import test from "node:test";
import { axiOffsetMs } from "../src/lib/broker/axi-time";
import { BERTO_MAX_QUOTE_AGE_MS, BERTO_QUOTE_RETRY_SECONDS, BertoStaleQuoteError,
  bertoQuoteAgeMs, bertoLastClosedCandleAt, createBertoQuoteRecovery, hasBertoExecutionExposure } from "../src/lib/berto-quote-recovery";

const start = Date.parse("2026-10-13T16:00:00.730Z");
function snapshot(now: number, age: number, milliseconds = true) {
  const utc = now - age;
  const wall = utc + axiOffsetMs(utc);
  return { quote: {
    bid: 7797.41, ask: 7797.7, time: Math.floor(wall / 1000),
    ...(milliseconds ? { time_msc: wall } : {}),
  } };
}

test("owner-approved ten-second limit remains exact: 10000ms passes; 10001ms never passes", async () => {
  assert.equal(BERTO_MAX_QUOTE_AGE_MS, 10000);
  let reads = 0;
  const gate = createBertoQuoteRecovery({
    now: () => start, sleep: async () => {}, read: async () => { reads++; return snapshot(start, 10001); },
  });
  const exact = snapshot(start, 10000);
  assert.equal(await gate(exact), exact);
  await assert.rejects(gate(snapshot(start, 10001)), BertoStaleQuoteError);
  assert.equal(reads, 2);
});

test("millisecond tick precision prevents false rejection without extending the limit", () => {
  const native = snapshot(start, 9900);
  assert.equal(bertoQuoteAgeMs(native.quote, start), 9900);
  assert.ok(bertoQuoteAgeMs(snapshot(start, 9900, false).quote, start) > 10000);
  assert.equal(bertoQuoteAgeMs(snapshot(start, 10001).quote, start), 10001);
});

test("legacy ticks remain supported with conservative second precision in both Axi offsets", () => {
  for (const now of [Date.parse("2026-10-13T16:00:00Z"), Date.parse("2026-01-13T16:00:00Z")]) {
    assert.equal(bertoQuoteAgeMs(snapshot(now, 4000, false).quote, now), 4000);
  }
});

test("minute rollover waits for a verified tick to close the MT5 forming candle", () => {
  const now = Date.parse("2026-10-13T16:54:01.382Z");
  const native = { bid: 7797.41, ask: 7797.7, time: 1791921238, time_msc: 1791921238686 };
  assert.equal(bertoQuoteAgeMs(native, now), 2696);
  assert.equal(bertoLastClosedCandleAt(native, now), "2026-10-13T16:52:00.000Z");
  // After the new minute has a fresh tick, the previously forming bar is read,
  // not skipped permanently or substituted with an invented candle.
  assert.equal(bertoLastClosedCandleAt(snapshot(now, 0).quote, now), "2026-10-13T16:53:00.000Z");
});

test("closed-candle clock still refuses stale ticks and cannot advance on future-clock tolerance", () => {
  assert.throws(() => bertoLastClosedCandleAt(snapshot(start, 10001).quote, start), BertoStaleQuoteError);
  const now = Date.parse("2026-10-13T16:59:59.500Z");
  assert.equal(bertoLastClosedCandleAt(snapshot(now, -900).quote, now), "2026-10-13T16:58:00.000Z");
});

test("fresh quotes require no extra reads, sleeps or changes to their recorded clock", async () => {
  const native = snapshot(start, 1000);
  const gate = createBertoQuoteRecovery<ReturnType<typeof snapshot>>({
    now: () => start, read: async () => { assert.fail("No refresh needed"); },
    sleep: async () => { assert.fail("No delay needed"); },
  });
  assert.equal(await gate(native), native);
});

test("one bounded refresh recovers an old tick using a genuinely new quote", async () => {
  let now = start, reads = 0;
  const gate = createBertoQuoteRecovery({
    now: () => now, sleep: async ms => { assert.equal(ms, 500); now += ms; },
    read: async () => { reads++; return snapshot(now, 250); },
  });
  const fresh = await gate(snapshot(start, 12000));
  assert.equal(reads, 1);
  assert.equal(bertoQuoteAgeMs(fresh.quote, now), 250);
});

test("repeated old ticks exhaust two reads without relabelling the old tick as fresh", async () => {
  let now = start, reads = 0;
  const old = { ...snapshot(start, 12000), observedAt: new Date(start).toISOString() };
  const gate = createBertoQuoteRecovery({
    now: () => now, sleep: async ms => { now += ms; },
    read: async () => { reads++; return { ...old, observedAt: new Date(now).toISOString() }; },
  });
  await assert.rejects(gate(old), (error: unknown) => {
    assert.ok(error instanceof BertoStaleQuoteError);
    assert.equal(error.refreshReads, 2);
    assert.equal(error.ageMs, 13000);
    return true;
  });
  await assert.rejects(gate(old), BertoStaleQuoteError);
  assert.equal(reads, 2);
  assert.equal(BERTO_QUOTE_RETRY_SECONDS, 15);
});

test("final pre-entry refresh shares the same budget as initial recovery", async () => {
  let now = start, reads = 0;
  const gate = createBertoQuoteRecovery({
    now: () => now, sleep: async ms => { now += ms; },
    read: async () => { reads++; return snapshot(now, 500); },
  });
  const initial = await gate(snapshot(start, 12000));
  now += 12000; // History/QQQ processing has aged the first refreshed quote.
  const final = await gate(initial);
  assert.equal(reads, 2);
  assert.equal(bertoQuoteAgeMs(final.quote, now), 500);
  now += 12000;
  await assert.rejects(gate(final), BertoStaleQuoteError);
  assert.equal(reads, 2);
});

test("wrong-account, disconnection and protocol failures do not become price retries", async () => {
  let reads = 0;
  const failure = new Error("Wrong account / native bridge unavailable");
  const gate = createBertoQuoteRecovery<ReturnType<typeof snapshot>>({
    now: () => start, sleep: async () => {},
    read: async () => { reads++; throw failure; },
  });
  await assert.rejects(gate(snapshot(start, 12000)), error => error === failure);
  assert.equal(reads, 1);
});

test("invalid prices, inconsistent clocks and future ticks cannot be recovered by ignoring evidence", async () => {
  const badPrice = snapshot(start, 8000);
  badPrice.quote.ask = 1;
  const badClock = snapshot(start, 8000);
  badClock.quote.time_msc! += 2000;
  for (const bad of [badPrice, badClock, snapshot(start, -1001)]) {
    const gate = createBertoQuoteRecovery<ReturnType<typeof snapshot>>({
      now: () => start, read: async () => { assert.fail("Invalid evidence must not be retried"); },
      sleep: async () => { assert.fail("Invalid evidence must not be delayed"); },
    });
    await assert.rejects(gate(bad));
  }
});

test("refreshed positions, pending or uncertain submissions block another entry", () => {
  assert.equal(hasBertoExecutionExposure({ orders: [], positions: [] }, []), false);
  assert.equal(hasBertoExecutionExposure({ orders: [{}], positions: [] }, []), true);
  assert.equal(hasBertoExecutionExposure({ orders: [], positions: [{}] }, []), true);
  for (const status of ["SUBMITTING", "UNCERTAIN", "OPEN", "PENDING"]) {
    assert.equal(hasBertoExecutionExposure({ orders: [], positions: [] }, [{ status }]), true);
  }
  assert.equal(hasBertoExecutionExposure({ orders: [], positions: [] }, [{ status: "CLOSED" }]), false);
});
