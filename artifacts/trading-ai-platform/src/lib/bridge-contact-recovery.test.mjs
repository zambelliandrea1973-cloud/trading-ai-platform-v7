import assert from "node:assert/strict";
import test from "node:test";
import { bridgeContactState, BRIDGE_CONTACT_TTL_MS, BRIDGE_RECOVERY_GRACE_MS } from "./bridge-contact-recovery.ts";

const now = Date.parse("2026-12-18T18:00:00.000Z");
const seen = (age) => new Date(now - age).toISOString();

test("fresh PC contact is distinct from a market quote", () => {
  assert.deepEqual(bridgeContactState(seen(BRIDGE_CONTACT_TTL_MS), now),
    { state: "CONNECTED", recoveryElapsedMs: 0 });
});

test("a lost contact remains in recovery for ten full minutes after detection", () => {
  const justDetected = bridgeContactState(seen(BRIDGE_CONTACT_TTL_MS + 1), now);
  assert.equal(justDetected.state, "RECOVERING");
  assert.equal(justDetected.recoveryElapsedMs, 1);
  const lastGraceMillisecond = bridgeContactState(seen(BRIDGE_CONTACT_TTL_MS + BRIDGE_RECOVERY_GRACE_MS - 1), now);
  assert.equal(lastGraceMillisecond.state, "RECOVERING");
  assert.equal(lastGraceMillisecond.recoveryElapsedMs, BRIDGE_RECOVERY_GRACE_MS - 1);
  assert.equal(bridgeContactState(seen(BRIDGE_CONTACT_TTL_MS + BRIDGE_RECOVERY_GRACE_MS), now).state, "OFFLINE");
});

test("missing, invalid, or implausibly future contact is never reported connected", () => {
  assert.equal(bridgeContactState(null, now).state, "UNKNOWN");
  assert.equal(bridgeContactState("not-a-date", now).state, "UNKNOWN");
  assert.equal(bridgeContactState(new Date(now + 6000).toISOString(), now).state, "UNKNOWN");
});
