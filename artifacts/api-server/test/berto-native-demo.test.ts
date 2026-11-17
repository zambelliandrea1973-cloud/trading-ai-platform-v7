import assert from "node:assert/strict";
import test from "node:test";
import { encodeBertoCommand, isBertoCommandPath } from "../src/lib/broker/berto-command";
import { isWhitelistedReadPath } from "../src/lib/broker/outbound-contract";
import { bertoVolume, sessionExitUtc, validateNativeBertoState } from "../src/lib/berto-demo-runtime";
import { projectNativeFill, nativeNetProfit, hasCompleteClosureEvidence } from "../src/lib/berto-demo-report";
import { GetBertoDemoExecutionResponse } from "@workspace/api-zod";
import { BERTO_DAX_DEMO_ID } from "../src/lib/berto-profiles";
import { daxEntryBlock } from "../src/lib/berto-dax-demo-runtime";

test("execution intents are not ordinary read commands", () => {
  const encoded = encodeBertoCommand({ action: "place", requestId: "a".repeat(64), accountId: "12345",
    brokerSymbol: "US500.cash", settingsHash: "b".repeat(64), expiresAt: "2026-10-07T18:00:00Z" });
  assert.equal(isBertoCommandPath(encoded), true);
  assert.equal(isWhitelistedReadPath(encoded), false);
  assert.equal(isBertoCommandPath("berto/execute?intent=e30"), false);
  assert.throws(() => encodeBertoCommand({ action: "place", requestId: "a".repeat(64), accountId: "LIVE",
    brokerSymbol: "US500", settingsHash: "b".repeat(64), expiresAt: "2026-10-07T18:00:00Z" }));
});

test("risk sizing rounds down, respects actual monetary contract and refuses below-minimum risk", () => {
  const contract = { minimumLot: .01, maximumLot: 50, lotStep: .01, pointValuePerLot: 10 };
  assert.equal(bertoVolume(10000, 13, .1, 1, 50, contract), .07);
  assert.equal(bertoVolume(10000, 13, 0, .12, .1, contract), .1);
  assert.throws(() => bertoVolume(1, 13, .1, 1, 50, contract));
  assert.throws(() => bertoVolume(10000, 13, .1, 1, 50, { ...contract, pointValuePerLot: 0 }));
});

test("native state refuses stale, wrong account, disabled execution or missing order history", () => {
  const now = new Date("2026-10-07T18:00:00Z");
  const state = { accountId: "12345", environment: "DEMO", executionAvailable: true,
    observedAt: now.toISOString(), brokerSymbol: "US500.cash", balance: 1000,
    quote: { bid: 6000, ask: 6000.5 }, orders: [], positions: [], deals: [], historyOrders: [] };
  assert.equal(validateNativeBertoState(state, "12345", now), state);
  for (const changed of [{ accountId: "777" }, { environment: "LIVE" }, { executionAvailable: false },
    { observedAt: "2026-10-07T17:59:00Z" }, { historyOrders: undefined }]) {
    assert.throws(() => validateNativeBertoState({ ...state, ...changed }, "12345", now));
  }
});

test("BERTO 3 native readiness requires its own DAX mapping, free occupancy and verified contract", () => {
  const now = new Date("2026-10-07T18:00:00Z");
  const state = { accountId: "12345", environment: "DEMO", executionAvailable: true,
    strategyId: BERTO_DAX_DEMO_ID, normalizedSymbol: "DAX", brokerSymbol: "GER40.cash",
    observedAt: now.toISOString(), balance: 1000, equity: 1000,
    quote: { bid: 6000, ask: 6000.5 }, marketOccupancy: { orders: 0, positions: 0 },
    contract: { minimumLot: .1, maximumLot: 10, lotStep: .1, pointValuePerLot: 1, tickSize: .5, digits: 1 },
    orders: [], positions: [], deals: [], historyOrders: [] };
  assert.equal(validateNativeBertoState(state, "12345", now, BERTO_DAX_DEMO_ID), state);
  for (const changed of [
    { normalizedSymbol: "US500" },
    { brokerSymbol: "" },
    { marketOccupancy: { orders: -1, positions: 0 } },
    { marketOccupancy: { orders: 0, positions: Number.NaN } },
    { contract: { ...state.contract, tickSize: 0 } },
    { equity: 0 },
  ]) {
    assert.throws(() => validateNativeBertoState({ ...state, ...changed }, "12345", now, BERTO_DAX_DEMO_ID));
  }
});

test("BERTO 3 sends no order beyond its spread and 0.5R chase limits", () => {
  const buy = { side: "buy" as const, entry: 100, stop: 90 };
  assert.equal(daxEntryBlock(buy, { bid: 96, ask: 100 }), null);
  assert.equal(daxEntryBlock(buy, { bid: 101, ask: 105 }), null);
  assert.equal(daxEntryBlock(buy, { bid: 101.01, ask: 105.01 }), "chase");
  assert.equal(daxEntryBlock(buy, { bid: 99, ask: 99.99 }), "chase");
  assert.equal(daxEntryBlock(buy, { bid: 100, ask: 104.01 }), "spread");

  const sell = { side: "sell" as const, entry: 100, stop: 110 };
  assert.equal(daxEntryBlock(sell, { bid: 100, ask: 104 }), null);
  assert.equal(daxEntryBlock(sell, { bid: 95, ask: 99 }), null);
  assert.equal(daxEntryBlock(sell, { bid: 94.99, ask: 98.99 }), "chase");
  assert.equal(daxEntryBlock(sell, { bid: 100.01, ask: 101 }), "chase");
});

test("forced exit respects Rome and earlier NYSE half-day exit independently", () => {
  assert.equal(sessionExitUtc("2026-10-28T19:55:00Z", new Date("2026-10-28T16:00:00Z")), "2026-10-28T19:55:00.000Z");
  assert.equal(sessionExitUtc("2026-11-27T17:55:00Z", new Date("2026-11-27T16:00:00Z")), "2026-11-27T17:55:00.000Z");
});

test("report contract preserves real deals and all broker costs; bad evidence is rejected", () => {
  const fill = projectNativeFill({ ticket: 1, order: 2, position_id: 3, entry: 1, price: 6012,
    volume: .1, profit: 12, commission: -1, swap: -.2, fee: -.3,
    time: Date.parse("2026-10-07T21:00:00Z") / 1000 });
  assert.equal(fill.at, "2026-10-07T18:00:00.000Z");
  assert.equal(nativeNetProfit([fill]), 10.5);
  assert.equal(hasCompleteClosureEvidence([fill]), false);
  assert.equal(hasCompleteClosureEvidence([{ ...fill, entry: 0 }, fill]), true);
  assert.equal(hasCompleteClosureEvidence([{ ...fill, entry: 0, volume: .2 }, fill]), false);
  const parsed = GetBertoDemoExecutionResponse.parse({
    enabled: false, liveEnabled: false, phase: "PAUSED", message: "Broker confirmed", error: null,
    activatedAt: null, lastCycleAt: null, currency: "USD", closedTrades: 1, netProfit: 10.5,
    orders: [{ id: "proof", status: "CLOSED", level: "6000", brokerOrderId: "2", positionId: "3",
      createdAt: "2026-10-07T18:00:00Z", updatedAt: "2026-10-07T18:00:00Z", error: null, fills: [fill], netProfit: 10.5 }],
  });
  assert.equal(parsed.orders[0]!.fills[0]!.fee, -.3);
  assert.throws(() => projectNativeFill({ ticket: 1 }));
});
