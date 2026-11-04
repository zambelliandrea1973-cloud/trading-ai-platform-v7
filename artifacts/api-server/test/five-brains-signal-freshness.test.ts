import assert from "node:assert/strict";
import test from "node:test";
import { fiveBrainsSignalFreshness, shouldRefreshFiveBrains } from "../src/lib/fiveBrainsSignalFreshness";

test("ready Five Brains signal becomes refresh-pending after five seconds, never trade-ready", () => {
  const now = Date.parse("2026-11-04T10:00:00.000Z");
  const runtime = { evaluatedAt: new Date(now).toISOString(), ready: true };
  assert.deepEqual(fiveBrainsSignalFreshness(runtime, true, now + 5_000), { ready: true, refreshPending: false });
  assert.deepEqual(fiveBrainsSignalFreshness(runtime, true, now + 5_001), { ready: false, refreshPending: true });
  assert.deepEqual(fiveBrainsSignalFreshness(runtime, true, now + 60_000), { ready: false, refreshPending: true });
});

test("missing, future-dated, or disabled assessments are never promoted to ready", () => {
  const now = Date.parse("2026-11-04T10:00:00.000Z");
  assert.deepEqual(fiveBrainsSignalFreshness({ ready: true }, true, now), { ready: false, refreshPending: false });
  assert.deepEqual(fiveBrainsSignalFreshness({
    evaluatedAt: new Date(now + 1).toISOString(), ready: true,
  }, true, now), { ready: false, refreshPending: false });
  assert.deepEqual(fiveBrainsSignalFreshness({
    evaluatedAt: new Date(now).toISOString(), ready: false,
  }, true, now), { ready: false, refreshPending: false });
  assert.deepEqual(fiveBrainsSignalFreshness({
    evaluatedAt: new Date(now).toISOString(), ready: true,
  }, false, now), { ready: false, refreshPending: false });
});

test("a successful assessment refreshes on expiry instead of waiting sixty seconds", () => {
  const now = Date.parse("2026-11-04T10:00:00.000Z");
  const runtime = { attemptedAt: new Date(now).toISOString(), evaluatedAt: new Date(now).toISOString(), ready: true };
  assert.equal(shouldRefreshFiveBrains(runtime, now + 5_000), false);
  assert.equal(shouldRefreshFiveBrains(runtime, now + 5_001), true);
  assert.equal(shouldRefreshFiveBrains({ ...runtime, ready: false }, now + 5_001), false);
  assert.equal(shouldRefreshFiveBrains({ ...runtime, ready: false }, now + 59_999), false);
  assert.equal(shouldRefreshFiveBrains({ ...runtime, ready: false }, now + 60_000), true);
  assert.equal(shouldRefreshFiveBrains({ ...runtime, evaluatedAt: "invalid" }, now), true);
});
