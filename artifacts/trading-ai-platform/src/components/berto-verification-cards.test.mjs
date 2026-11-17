import assert from "node:assert/strict";
import test from "node:test";
import { getBertoMt4ConnectionViewState } from "./berto-mt4-connection-panel.tsx";
import { getBertoSessionReviewViewState } from "./berto-session-review-panel.tsx";

const t = (key) => key;
const now = Date.parse("2026-11-17T18:00:00.000Z");

test("MT4 check reports only a recent verified MT4 account", () => {
  const state = getBertoMt4ConnectionViewState({
    status: "READY",
    observedAt: new Date(now - 5_000).toISOString(),
    reason: "VERIFIED",
  }, now, false, false, t);

  assert.equal(state.verified, true);
  assert.equal(state.showReport, true);
  assert.equal(state.tone, "positive");
});

test("stale MT4 evidence is not presented as current", () => {
  const state = getBertoMt4ConnectionViewState({
    status: "READY",
    observedAt: new Date(now - 31_000).toISOString(),
    reason: "VERIFIED",
  }, now, false, false, t);

  assert.equal(state.stale, true);
  assert.equal(state.showReport, false);
  assert.equal(state.stateLabel, "lab.mt4.STALE");
});

test("MT4 read failure stays separate and cannot appear verified", () => {
  const state = getBertoMt4ConnectionViewState({
    status: "READY",
    observedAt: new Date(now - 5_000).toISOString(),
    reason: "VERIFIED",
  }, now, false, true, t);

  assert.equal(state.tone, "negative");
  assert.equal(state.showReport, false);
});

test("MT5 history review has its own loading and completion states", () => {
  const loading = getBertoSessionReviewViewState({
    signedIn: true,
    loading: true,
    queryError: false,
    running: true,
    waiting: false,
    feedbackError: false,
    t,
  });
  const complete = getBertoSessionReviewViewState({
    review: { complete: true, parameterCompatible: true },
    signedIn: true,
    loading: false,
    queryError: false,
    running: false,
    waiting: false,
    feedbackError: false,
    t,
  });

  assert.equal(loading.status, "bsr.running");
  assert.equal(loading.tone, "amber");
  assert.equal(complete.status, "bsr.summaryReady");
  assert.equal(complete.tone, "positive");
});

test("an incomplete MT5 review is not shown as a successful connection check", () => {
  const state = getBertoSessionReviewViewState({
    review: { complete: false, parameterCompatible: true },
    signedIn: true,
    loading: false,
    queryError: false,
    running: false,
    waiting: false,
    feedbackError: false,
    t,
  });

  assert.equal(state.valid, false);
  assert.equal(state.status, "bsr.incomplete");
  assert.equal(state.tone, "amber");
});
