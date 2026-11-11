import assert from "node:assert/strict";
import test from "node:test";
import { clock, localUtc } from "../src/lib/guide-strategies";
import { getPaperReadDeferral } from "../src/lib/paper-entry-schedule";

const rome = (date: string, time: string) => new Date(localUtc(date, time, "Europe/Rome"));
const newYork = (date: string, time: string) => new Date(localUtc(date, time, "America/New_York"));

test("BERTO entry reads sleep until the next strategy window, then run normally", () => {
  const before = getPaperReadDeferral("BERTO_GBPUSD_ASIA", "GBPUSD", false,
    rome("2026-06-10", "07:15"));
  assert.ok(before);
  assert.equal(clock(before.wakeAt, "Europe/Rome").time, "08:00");
  assert.equal(getPaperReadDeferral("BERTO_GBPUSD_ASIA", "GBPUSD", false,
    rome("2026-06-10", "08:15")), undefined);

  const after = getPaperReadDeferral("BERTO_GBPUSD_ASIA", "GBPUSD", false,
    rome("2026-06-10", "13:01"));
  assert.ok(after);
  assert.equal(clock(after.wakeAt, "Europe/Rome").date, "2026-06-11");
  assert.equal(clock(after.wakeAt, "Europe/Rome").time, "08:00");
});

test("NYSE strategy starts are scheduled in New York time, including daylight saving", () => {
  const before = getPaperReadDeferral("BERTO_VARIANT_2", "US500", false,
    newYork("2026-06-10", "09:29"));
  assert.ok(before);
  assert.equal(clock(before.wakeAt, "America/New_York").time, "09:30");
  assert.equal(getPaperReadDeferral("BERTO_VARIANT_2", "US500", false,
    newYork("2026-06-10", "10:00")), undefined);
});

test("BERTO 10 uses 08:00 Rome and skips holidays, half days and the following US weekday", () => {
  const before = getPaperReadDeferral("BERTO_VARIANT_10", "US500", false, rome("2026-10-20", "07:59"));
  assert.ok(before);
  assert.equal(clock(before.wakeAt).time, "08:00");
  assert.equal(getPaperReadDeferral("BERTO_VARIANT_10", "US500", false, rome("2026-10-20", "08:00")), undefined);
  for (const date of ["2026-11-26", "2026-11-27", "2026-11-30"]) {
    const waiting = getPaperReadDeferral("BERTO_VARIANT_10", "US500", false, rome(date, "10:00"));
    assert.ok(waiting);
    assert.equal(clock(waiting.wakeAt).date, "2026-12-01");
  }
  assert.equal(getPaperReadDeferral("BERTO_VARIANT_10", "US500", true,
    rome("2026-11-26", "10:00")), undefined, "existing exposure must still be managed");
});

test("fade keeps the existing gap between its Europe and US entry windows", () => {
  const waiting = getPaperReadDeferral("BERTO_FADE_QQQ", "US500", false,
    rome("2026-06-10", "14:31"));
  assert.ok(waiting);
  assert.equal(clock(waiting.wakeAt, "Europe/Rome").time, "15:30");
});

test("DAX waits through weekends and the existing Christmas exclusions", () => {
  const waiting = getPaperReadDeferral("BERTO_DAX_0910", "GER40", false,
    rome("2026-12-24", "09:00"));
  assert.ok(waiting);
  assert.equal(clock(waiting.wakeAt, "Europe/Rome").date, "2026-12-28");
  assert.equal(clock(waiting.wakeAt, "Europe/Rome").time, "10:00");
});

test("Five Brains waits for the known Axi reopening; open positions keep reading", () => {
  const closed = getPaperReadDeferral("FIVE_BRAINS_PAPER", "US500", false,
    newYork("2026-06-14", "17:00"));
  assert.ok(closed);
  assert.equal(clock(closed.wakeAt, "America/New_York").time, "18:00");

  assert.equal(getPaperReadDeferral("FIVE_BRAINS_PAPER", "US500", true,
    newYork("2026-06-14", "17:00")), undefined);
});

test("unknown Axi instruments remain readable instead of being throttled", () => {
  assert.equal(getPaperReadDeferral("BERTO_VARIANT_2", "UNKNOWN_SYMBOL", false,
    newYork("2026-06-10", "09:00")), undefined);
});

test("every configured Rome entry window parks before and after its boundaries", () => {
  for (const [id, symbol, before, open, inside, closed] of [
    ["BERTO_DAX_0910", "DAX", "09:59", "10:00", "14:59", "15:00"],
    ["BERTO_GBPUSD_ASIA", "GBPUSD", "07:59", "08:00", "12:59", "13:00"],
    ["BERTO_NASDAQ_ASIA", "NASDAQ", "08:59", "09:00", "15:28", "15:29"],
    ["BERTO_USDJPY_ASIA", "USDJPY", "08:59", "09:00", "20:59", "21:00"],
  ]) {
    const date = "2026-11-05";
    assert.ok(getPaperReadDeferral(id!, symbol!, false, rome(date, before!)), id);
    assert.equal(getPaperReadDeferral(id!, symbol!, false, rome(date, open!)), undefined, id);
    assert.equal(getPaperReadDeferral(id!, symbol!, false, rome(date, inside!)), undefined, id);
    const next = getPaperReadDeferral(id!, symbol!, false, rome(date, closed!));
    assert.ok(next, id);
    assert.equal(clock(next.wakeAt, "Europe/Rome").date, "2026-11-06", id);
    assert.equal(clock(next.wakeAt, "Europe/Rome").time, open, id);
    assert.equal(getPaperReadDeferral(id!, symbol!, true, rome(date, closed!)), undefined, id);
  }
});

test("native BERTO preserves its 21:55 Rome exit and earlier half-day closure", () => {
  assert.equal(
    getPaperReadDeferral("BERTO_GOLDEN_SETUP_PAPER", "US500", false, rome("2026-11-05", "21:55"))?.wakeAt.getTime(),
    getPaperReadDeferral("BERTO_GOLDEN_SETUP", "US500", false, rome("2026-11-05", "21:55"))?.wakeAt.getTime(),
    "BERTO 1 PAPER uses the same entry-window boundary as its DEMO strategy",
  );
  assert.equal(getPaperReadDeferral("BERTO_GOLDEN_SETUP", "US500", false,
    rome("2026-11-05", "21:54")), undefined);
  const closed = getPaperReadDeferral("BERTO_GOLDEN_SETUP", "US500", false,
    rome("2026-11-05", "21:55"));
  assert.ok(closed);
  assert.equal(closed.wakeAt.toISOString(), rome("2026-11-06", "15:30").toISOString());
  const halfDay = getPaperReadDeferral("BERTO_GOLDEN_SETUP", "US500", false,
    rome("2026-11-27", "19:01"));
  assert.ok(halfDay);
  assert.equal(clock(halfDay.wakeAt, "America/New_York").date, "2026-11-30");
  assert.equal(clock(halfDay.wakeAt, "America/New_York").time, "09:30");
});
