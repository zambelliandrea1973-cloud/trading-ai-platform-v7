import assert from "node:assert/strict";
import test from "node:test";
import { bertoPositionMetrics, createBertoAccountReader, projectBertoPositionEvidence,
  projectBertoPositionsRead } from "../src/lib/berto-native-account";
import { cycleStatePatch } from "../src/lib/berto-demo-review";
import { bertoReadFailureEndpoint } from "../src/lib/berto-transport-recovery";
import { OutboundReadTimeoutError, OutboundRequestError } from "../src/lib/broker/outbound-store";
import type { AccountSnapshot } from "../src/lib/broker/contract";

const at = Date.parse("2026-10-29T15:22:00Z");
const account = (): AccountSnapshot => ({
  externalAccountId: "123", balance: 5000, equity: 5200, margin: 100, freeMargin: 5100,
  currency: "EUR", accountEnvironment: "DEMO", terminalType: "MT5",
  accountIdentityVerified: true, observedAt: new Date(at).toISOString(),
});
const input = { userId: "owner", deviceId: "pc", accountId: "123", online: true };
const evidence = (profit = 7) => projectBertoPositionEvidence({
  accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(), positions: [{ profit }],
});

test("native position report distinguishes verified empty, stale and absent snapshots", () => {
  const metrics = (value: unknown, time = at) => bertoPositionMetrics(
    { nativePositionMetrics: value }, "123", "BERTO_GOLDEN_SETUP", "EUR", time);
  assert.equal(metrics(undefined).status, "UNAVAILABLE");
  assert.equal(metrics(undefined).openPnl, null);
  const empty = projectBertoPositionEvidence({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(), positions: [],
  });
  assert.equal(metrics(empty).openPositions, 0);
  assert.equal(metrics(empty).openPnl, 0);
  assert.equal(metrics(evidence(-8)).openPnl, -8);
  const stale = metrics(evidence(), at + 30_001);
  assert.equal(stale.status, "STALE");
  assert.equal(stale.openPnl, null);
  assert.equal(stale.openPositions, null);
  assert.equal(stale.observedAt, new Date(at).toISOString());
  assert.equal(stale.expiresAt, new Date(at + 30_000).toISOString());
  assert.equal(metrics(evidence(), at + 30_000).status, "READY");
  for (const patch of [
    { strategyId: "BERTO_VARIANT_2" }, { accountId: "other" }, { currency: "USD" },
    { observedAt: new Date(at + 1001).toISOString() }, { observedAt: "invalid" },
    { openPnl: NaN }, { openPositions: undefined }, { openPositions: -1 }, { openPositions: 0 },
    { strategyId: undefined }, // Legacy aggregates lack the new completeness proof.
  ]) {
    assert.equal(metrics({ ...evidence(), ...patch }).status, "UNAVAILABLE");
    assert.equal(metrics({ ...evidence(), ...patch }).openPnl, null);
  }
});

test("Axi read-only account metrics stay separate from BERTO-only open P&L and survive API validation", async () => {
  const read = createBertoAccountReader(async () => account(), () => at);
  const result = await read({ ...input, state: { nativePositionMetrics: evidence() } });
  const { GetBertoSimulationsResponse } = await import("@workspace/api-zod");
  const schema = GetBertoSimulationsResponse.shape.nativeAccount;
  assert.deepEqual(schema.parse(result), result);
  assert.equal(result.status, "READY");
  assert.equal(result.balance, 5000);
  assert.equal(result.equity, 5200);
  assert.equal(result.strategyOpenPnl, 7); // Never equity minus balance (=200).
  assert.equal(result.freeMargin, 5100);
});

test("account reads coalesce, isolate owners, cache failure briefly and recover", async () => {
  let calls = 0, clock = at, fail = true;
  const read = createBertoAccountReader(async () => {
    calls++;
    if (fail) throw new Error("private backend details");
    return { ...account(), observedAt: new Date(clock).toISOString() };
  }, () => clock);
  const first = await Promise.all([read(input), read(input)]);
  assert.equal(calls, 1);
  assert.equal(first[0].balance, null);
  assert.doesNotMatch(first[0].reason!, /private/);
  await read({ ...input, userId: "different-owner" });
  assert.equal(calls, 2);
  fail = false;
  clock += 21_000;
  assert.equal((await read(input)).status, "READY");
  assert.equal(calls, 3);
});

test("offline, wrong account, REAL, old and unverified snapshots never populate account metrics", async () => {
  let calls = 0;
  const offline = createBertoAccountReader(async () => { calls++; return account(); }, () => at);
  assert.equal((await offline({ ...input, online: false })).balance, null);
  assert.equal(calls, 0);
  for (const patch of [
    { externalAccountId: "other" }, { accountEnvironment: "REAL" as const },
    { accountIdentityVerified: false }, { terminalType: "MT4" as const },
    { observedAt: new Date(at - 31_000).toISOString() },
    { observedAt: new Date(at + 2000).toISOString() }, { equity: NaN },
  ]) {
    const read = createBertoAccountReader(async () => ({ ...account(), ...patch }), () => at);
    const result = await read(input);
    assert.equal(result.status, "UNAVAILABLE");
    assert.equal(result.equity, null);
  }
});

test("strategy P&L requires complete, fresh, same-account and same-currency evidence", async () => {
  assert.equal(projectBertoPositionEvidence({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(), positions: [],
  })?.openPnl, 0);
  assert.equal(projectBertoPositionEvidence({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(), positions: [{ profit: null }],
  }), null);
  for (const patch of [
    { accountId: "other" }, { currency: "USD" }, { observedAt: new Date(at - 31_000).toISOString() },
  ]) {
    const read = createBertoAccountReader(async () => account(), () => at);
    assert.equal((await read({ ...input, state: { nativePositionMetrics: { ...evidence(), ...patch } } })).strategyOpenPnl, null);
  }
  assert.equal("nativePositionMetrics" in cycleStatePatch({ nativePositionMetrics: evidence(), phase: "WAIT_DATA" }), false);
});

test("direct MT5 positions produce BERTO-only metrics only with complete broker comments", () => {
  const position = (externalId: string, comment: string, profit: number) => ({
    externalId, symbol: "US500", side: "buy" as const, volume: 0.1, openPrice: 5000,
    openedAt: new Date(at - 1000).toISOString(), comment, profit,
  });
  const result = projectBertoPositionsRead({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(),
    accountObservedAt: new Date(at).toISOString(), now: at,
    commentPrefix: "BERTO_", strategyId: "BERTO_GOLDEN_SETUP",
    positions: [
      position("10", "BERTO_abc", 4.5),
      position("11", "BERTOV2_def", -2),
    ],
  });
  assert.equal(result?.metrics.status, "READY");
  assert.equal(result?.metrics.openPositions, 1);
  assert.equal(result?.metrics.openPnl, 4.5);
  assert.deepEqual(result?.positions.map(item => item.externalId), ["10"]);

  const verifiedFlat = projectBertoPositionsRead({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(),
    accountObservedAt: new Date(at).toISOString(), now: at,
    commentPrefix: "BERTO_", positions: [position("11", "BERTOV2_def", -2)],
  });
  assert.equal(verifiedFlat?.metrics.openPositions, 0);
  assert.equal(verifiedFlat?.metrics.openPnl, 0);
  assert.equal(projectBertoPositionsRead({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(),
    accountObservedAt: new Date(at).toISOString(), now: at,
    commentPrefix: "BERTO_", positions: [position("12", "", 1)],
  }), null);
  assert.equal(projectBertoPositionsRead({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(),
    accountObservedAt: new Date(at).toISOString(), now: at,
    commentPrefix: "BERTO_", positions: [position("12", "BERTO_x", Number.NaN)],
  }), null);
  assert.equal(projectBertoPositionsRead({
    accountId: "123", currency: "EUR", observedAt: new Date(at).toISOString(),
    accountObservedAt: new Date(at - 30_001).toISOString(), now: at,
    commentPrefix: "BERTO_", positions: [position("13", "BERTO_x", 1)],
  }), null);
  assert.equal(projectBertoPositionsRead({
    accountId: "123", currency: "EUR", observedAt: new Date(at - 30_001).toISOString(),
    accountObservedAt: new Date(at).toISOString(), now: at,
    commentPrefix: "BERTO_", positions: [position("14", "BERTO_x", 1)],
  }), null);
});

test("only positively typed read timeouts are labelled read errors; order timeouts remain uncertain", () => {
  assert.equal(bertoReadFailureEndpoint(new OutboundReadTimeoutError("berto/state")), "berto/state");
  assert.equal(bertoReadFailureEndpoint(new OutboundRequestError("Outbound bridge response timed out.", 503)), undefined);
});

test("rejected broker receipts expose the stored cause without claiming a fill", async () => {
  const { projectNativeOrder } = await import("../src/lib/berto-demo-report");
  const order = projectNativeOrder({
    id: "test", accountId: "123", status: "REJECTED", level: "100", brokerOrderId: null,
    positionId: null, createdAt: new Date(at), updatedAt: new Date(at), error: null,
    fills: [], receipt: { reason: "Terminal/account automated trading permission is disabled.", retcode: 10017 },
  } as unknown as Parameters<typeof projectNativeOrder>[0]);
  assert.match(order.error!, /automated trading permission is disabled/);
  assert.match(order.error!, /10017/);
  assert.equal(order.netProfit, null);
  assert.deepEqual(order.fills, []);
});
