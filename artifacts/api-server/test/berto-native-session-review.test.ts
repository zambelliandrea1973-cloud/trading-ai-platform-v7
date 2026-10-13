import assert from "node:assert/strict";
import test from "node:test";
import { ReviewBertoDemoSessionResponse, GetBertoDemoExecutionResponse } from "@workspace/api-zod";
import { BertoExpectedWait, buildBertoSessionReview, cycleStatePatch, type SessionReviewInput } from "../src/lib/berto-demo-review";
import { createBertoDailyPlan } from "../src/lib/bertoGoldenSetup";

const fixture = (): SessionReviewInput => {
  const plan = createBertoDailyPlan({ open: 102, high: 102.37, low: 101.87, close: 101.90 }, 7814.36, {
    previousSession: { high: 7835, low: 7800, close: 7814, complete: true },
  });
  assert.equal(plan.active, true);
  assert.equal(plan.direction, "SHORT");
  return {
    plan, runtimeLevels: plan.levels.map(level => ({ price: level.price, state: "ARMED" })),
    sessionDate: "2026-10-12", openAt: "2026-10-12T13:30:00Z",
    through: "2026-10-12T13:31:00Z", exitAt: "2026-10-12T19:55:00Z",
    activatedAt: "2026-10-09T19:30:00Z", reviewedAt: "2026-10-12T13:33:00Z",
    candles: [
      { timestamp: "2026-10-12T13:30:00Z", open: 7814, high: 7816, low: 7812, close: 7814 },
      { timestamp: "2026-10-12T13:31:00Z", open: 7814, high: 7815, low: 7786, close: 7790 },
    ],
  };
};

test("native history identifies a qualified first touch absent from runtime without inventing an order", () => {
  const result = ReviewBertoDemoSessionResponse.parse(buildBertoSessionReview(fixture()));
  assert.equal(result.complete, true);
  assert.equal(result.parameterCompatible, true);
  assert.equal(result.nativeLow, 7786);
  const level = result.levels.find(level => level.price === 7787)!;
  assert.equal(level.detectedSignal, true);
  assert.equal(level.discrepancy, true);
  assert.equal(level.firstTouchAt, "2026-10-12T13:31:00Z");
  assert.equal("orders" in result, false);
  assert.equal("profit" in result, false);
});

test("recorded first touch is consistent, while an untouched level is not a manufactured trade", () => {
  const input = fixture();
  input.runtimeLevels[0]!.state = "PENDING_BREAKOUT";
  const result = buildBertoSessionReview(input);
  assert.equal(result.levels[0]!.discrepancy, false);
  assert.equal(result.levels[1]!.detectedSignal, false);
});

test("missing, duplicate, invalid and future candles are unverified, never no-signal proof", () => {
  for (const mutate of [
    (input: SessionReviewInput) => { input.candles.pop(); },
    (input: SessionReviewInput) => { input.candles[1]!.timestamp = input.candles[0]!.timestamp; },
    (input: SessionReviewInput) => { input.candles[1]!.high = 0; },
    (input: SessionReviewInput) => { input.reviewedAt = input.through; },
  ]) {
    const input = fixture(); mutate(input);
    const result = buildBertoSessionReview(input);
    assert.equal(result.complete, false);
    assert.equal(result.nativeLow, null);
    assert.equal(result.levels[0]!.detectedSignal, null);
    assert.equal(result.levels[0]!.discrepancy, null);
    assert.equal(result.levels[0]!.replayState, "UNVERIFIED");
  }
});

test("incompatible saved parameters cannot certify signals", () => {
  const input = fixture();
  input.plan.settings.riskPercent = 3;
  const result = buildBertoSessionReview(input);
  assert.equal(result.parameterCompatible, false);
  assert.ok(result.parameterErrors.length);
  assert.equal(result.levels[0]!.detectedSignal, null);
});

test("opening-minute touches and historical touches before activation never authorize a replayed entry", () => {
  const opening = fixture();
  opening.candles[0]!.low = 7786;
  assert.equal(buildBertoSessionReview(opening).levels[0]!.replayState, "DISCARDED_OPENING_MINUTE_TOUCH");
  const before = fixture();
  before.activatedAt = "2026-10-12T13:32:00Z";
  assert.equal(buildBertoSessionReview(before).levels[0]!.replayState, "EXPIRED");
  assert.equal(buildBertoSessionReview(before).levels[0]!.detectedSignal, false);
});

test("a touch whose candle closes at forced exit cannot count as an entry signal", () => {
  const input = fixture();
  input.exitAt = "2026-10-12T13:32:00Z";
  assert.equal(buildBertoSessionReview(input).levels[0]!.detectedSignal, false);
});

test("cycle patches preserve independent review and report contract publishes it", () => {
  const review = buildBertoSessionReview(fixture());
  assert.deepEqual(cycleStatePatch({ phase: "MONITORING", sessionReview: review }), { phase: "MONITORING" });
  const parsed = GetBertoDemoExecutionResponse.parse({
    enabled: true, liveEnabled: false, phase: "WAIT_SESSION", message: "Waiting", error: null,
    activatedAt: null, lastCycleAt: null, currency: null, closedTrades: 0, netProfit: null, orders: [],
    sessionReview: review,
  });
  assert.deepEqual(parsed.sessionReview, review);
  assert.equal(new BertoExpectedWait("WAIT_SESSION", "Market not open").phase, "WAIT_SESSION");
});
