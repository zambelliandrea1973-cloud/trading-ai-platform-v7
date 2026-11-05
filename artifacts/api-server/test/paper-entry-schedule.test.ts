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
