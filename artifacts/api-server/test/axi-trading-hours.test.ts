import assert from "node:assert/strict";
import { test } from "node:test";
import { axiClosedSessionReason, getAxiTradingStatus, shouldDeferAxiEntryReads } from "../src/lib/axi-trading-hours";

test("Axi US index CFD hours extend beyond the NYSE cash session and respect daily breaks", () => {
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-02T17:30:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-02T21:14:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-02T21:15:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-02T21:30:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("USTECH", new Date("2026-11-02T22:00:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-06T21:58:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-06T21:59:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-08T22:59:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-11-08T23:00:00Z")), "OPEN");
});

test("Axi GER40 includes its extra daily break and applies New York daylight-saving time", () => {
  assert.equal(getAxiTradingStatus("DAX", new Date("2026-11-03T00:00:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("GER40", new Date("2026-11-03T00:15:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-03-09T20:15:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("US500", new Date("2026-03-09T20:30:00Z")), "OPEN");
});

test("Axi major-FX hours use the changing MT server offset", () => {
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-11-01T22:00:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-11-01T22:01:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("USDJPY", new Date("2026-11-06T21:57:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("USDJPY", new Date("2026-11-06T21:58:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-03-08T21:01:00Z")), "OPEN");
  // The 23:58 MT close is Friday only; other weekdays break at 23:59.
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-11-04T21:58:00Z")), "OPEN");
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-11-04T21:59:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-11-04T22:00:00Z")), "CLOSED");
  assert.equal(getAxiTradingStatus("GBPUSD", new Date("2026-11-04T22:01:00Z")), "OPEN");
});

test("read throttling is limited to closed, recognized symbols with no open position", () => {
  const closed = new Date("2026-11-02T22:00:00Z");
  assert.equal(shouldDeferAxiEntryReads("USTECH", false, closed), true);
  assert.equal(shouldDeferAxiEntryReads("USTECH", true, closed), false);
  assert.equal(shouldDeferAxiEntryReads("unmapped.contract", false, closed), false);
  assert.equal(shouldDeferAxiEntryReads("US500", false, new Date("invalid")), false);
  assert.match(axiClosedSessionReason("US500"), /^WAIT_SESSION:/);
});
