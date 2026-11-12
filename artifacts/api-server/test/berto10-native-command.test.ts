import test from "node:test";
import assert from "node:assert/strict";
import { createBerto10NativeEntry, qualifyBerto10NativeEntry,
  type Berto10NativeProof } from "../src/lib/broker/berto10-command";

const now = Date.parse("2026-11-12T10:00:00Z");
const input = () => ({
  ownerId: "test-owner", activationId: "test-activation", accountId: "123456",
  signalId: "signal", groupId: "group", method: "RESPINTA" as const, leg: 1 as const,
  symbol: "US500" as const, side: "buy" as const, kind: "limit" as const,
  volume: .1, price: 7600, stopLoss: 7580, takeProfit: 7606,
  quoteAt: new Date(now).toISOString(), signalAt: new Date(now).toISOString(),
  exitAt: "2026-11-12T16:00:00Z",
});
const proof = (): Berto10NativeProof => ({
  accountId: "123456", environment: "DEMO", hedging: true, observedAt: new Date(now).toISOString(),
  localConsent: true, enabled: true, brokerSymbol: "US500", bid: 7601, ask: 7602,
  minimumLot: .1, maximumLot: 50, lotStep: .1, minimumOrderDistance: 0,
  proposedLoss: 20, proposedMargin: 100,
  freeMargin: 4000, equity: 5000, balance: 5000, otherGroupRisk: 12, reservedReversalRisk: 10,
  remainingAccountRisk: 50, riskApproved: true, foreignSymbolExposure: false,
  unresolvedSend: false, parentGroup: null,
});

test("BERTO10 has dedicated stable identity; quote refresh cannot create a second order", () => {
  const a = createBerto10NativeEntry(input(), now);
  const b = createBerto10NativeEntry({ ...input(), quoteAt: new Date(now + 1000).toISOString() }, now + 1000);
  assert.equal(a.requestId, b.requestId);
  assert.equal(a.strategyId, "BERTO10_DEMO");
  assert.notEqual(a.requestId, createBerto10NativeEntry({ ...input(), leg: 2 }, now).requestId);
  assert.notEqual(a.requestId, createBerto10NativeEntry({ ...input(), accountId: "98765" }, now).requestId);
  assert.equal(qualifyBerto10NativeEntry(a, proof(), now).allowed, true);
});

test("stale or future evidence cannot become a native historical fill", () => {
  assert.throws(() => createBerto10NativeEntry({ ...input(), signalAt: new Date(now - 120001).toISOString() }, now));
  assert.throws(() => createBerto10NativeEntry({ ...input(), quoteAt: new Date(now + 1).toISOString() }, now));
  const e = createBerto10NativeEntry(input(), now);
  assert.equal(qualifyBerto10NativeEntry(e, proof(), now + 10000).allowed, false);
});

test("all group legs and reversal reservation share the one-percent budget", () => {
  const e = createBerto10NativeEntry(input(), now);
  assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), otherGroupRisk: 21 }, now).allowed, false);
  assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), freeMargin: 99 }, now).allowed, false);
  assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), remainingAccountRisk: 29 }, now).allowed, false);
});

test("DEMO consent cannot come from other bots, and unknown sends require reconciliation", () => {
  const e = createBerto10NativeEntry(input(), now);
  for (const patch of [{ localConsent: false }, { enabled: false }, { accountId: "999" },
    { hedging: false }, { foreignSymbolExposure: true }, { unresolvedSend: true },
    { riskApproved: false }, { proposedLoss: NaN }]) {
    assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), ...patch }, now).allowed, false);
  }
  assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), environment: "LIVE" } as unknown as Berto10NativeProof, now).allowed, false);
});

test("reversal is pre-armed as STOP against a verified open native Respinta group", () => {
  const e = createBerto10NativeEntry({ ...input(), method: "REVERSAL", kind: "stop",
    price: 7620, stopLoss: 7615, takeProfit: null }, now);
  const parentGroup: NonNullable<Berto10NativeProof["parentGroup"]> = {
    accountId: "123456", groupId: "group", observedAt: new Date(now).toISOString(),
    side: "sell", stopLoss: 7620, openPositionIds: ["native-ticket-1"],
  };
  assert.equal(qualifyBerto10NativeEntry(e, proof(), now).allowed, false);
  assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), parentGroup }, now).allowed, true);
  for (const patch of [{ accountId: "999" }, { groupId: "another-group" },
    { openPositionIds: [] }, { stopLoss: 7621 }, { side: "buy" as const },
    { observedAt: new Date(now - 10001).toISOString() }]) {
    assert.equal(qualifyBerto10NativeEntry(e,
      { ...proof(), parentGroup: { ...parentGroup, ...patch } }, now).allowed, false);
  }
  assert.equal(qualifyBerto10NativeEntry(e,
    { ...proof(), parentGroup, bid: 7619, ask: 7620 }, now).allowed, false);
  assert.equal(qualifyBerto10NativeEntry(e,
    { ...proof(), parentGroup, minimumOrderDistance: 18 }, now).allowed, false);
});

test("original method-to-order mapping cannot silently convert pending orders to market", () => {
  for (const method of ["RESPINTA", "REVERSAL", "ROTTURA15"] as const) {
    for (const kind of ["limit", "stop", "market"] as const) {
      const expected = { RESPINTA: "limit", REVERSAL: "stop", ROTTURA15: "market" }[method];
      if (kind !== expected) {
        assert.throws(() => createBerto10NativeEntry({ ...input(), method, kind }, now),
          /BERTO10_INVALID_ORDER_KIND/);
      }
    }
  }
});

test("sell reversal STOP uses bid and broker distance, without waiting for group closure", () => {
  const e = createBerto10NativeEntry({ ...input(), method: "REVERSAL", kind: "stop",
    side: "sell", price: 7580, stopLoss: 7585, takeProfit: null }, now);
  const p = { ...proof(), parentGroup: {
    accountId: "123456", groupId: "group", observedAt: new Date(now).toISOString(),
    side: "buy" as const, stopLoss: 7580, openPositionIds: ["native-ticket-2"],
  }};
  assert.equal(qualifyBerto10NativeEntry(e, p, now).allowed, true);
  assert.equal(qualifyBerto10NativeEntry(e, { ...p, bid: 7580, ask: 7581 }, now).allowed, false);
  assert.equal(qualifyBerto10NativeEntry(e, { ...p, minimumOrderDistance: NaN }, now).allowed, false);
});

test("Rottura15 is capped at 0.25 percent and limits never silently become market orders", () => {
  const e = createBerto10NativeEntry({ ...input(), method: "ROTTURA15", kind: "market", price: 7602 }, now);
  assert.equal(qualifyBerto10NativeEntry(e, proof(), now).allowed, false);
  assert.equal(qualifyBerto10NativeEntry(e, { ...proof(), proposedLoss: 12.5,
    otherGroupRisk: 0, reservedReversalRisk: 0 }, now).allowed, true);
  const limit = createBerto10NativeEntry(input(), now);
  assert.equal(qualifyBerto10NativeEntry(limit, { ...proof(), bid: 7599, ask: 7600 }, now).allowed, false);
});
