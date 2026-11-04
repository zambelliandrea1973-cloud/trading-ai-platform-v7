import assert from "node:assert/strict";
import test from "node:test";
import { fiveBrainsSignalFreshness } from "../src/lib/fiveBrainsSignalFreshness";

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
