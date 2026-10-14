import assert from "node:assert/strict";
import test from "node:test";
import { assessOutboundTerminal } from "../src/lib/broker/outbound-diagnostics";

const now = Date.parse("2026-10-14T12:00:00Z");
const date = (offset = 0) => new Date(now + offset);
const report = (extra = {}) => ({
  deviceId: "diagnostic-device", checkedAt: date().toISOString(), reason: "verified",
  accountVerified: true, candlesVerified: true, candleCount: 10,
  latestCandleAt: date(-60_000).toISOString(), latestClose: 6000,
  clockAligned: true, latestCandleAxiAt: null, latestCandleRomeAt: null,
  readOnly: true, liveEnabled: false, ...extra,
});

test("terminal diagnostics distinguish MT5 failures, DEMO qualification and reads", () => {
  assert.equal(assessOutboundTerminal(undefined, null, now).status, "UNKNOWN");
  for (const [statusCode, expected] of [[503, "UNREACHABLE"], [403, "DEMO_UNVERIFIED"], [200, "DEMO_VERIFIED"]] as const) {
    assert.equal(assessOutboundTerminal({ statusCode, completedAt: date() }, null, now).status, expected);
  }
  const health = { statusCode: 503, completedAt: date(-1), body: { terminalState: "DEMO_UNVERIFIED", token: "private" } };
  assert.equal(assessOutboundTerminal(health, null, now).status, "DEMO_UNVERIFIED");
  assert.equal(assessOutboundTerminal(health, report({
    accountVerified: false, candlesVerified: false, reason: "health_unavailable",
  }), now).status, "DEMO_UNVERIFIED");
  assert.equal(assessOutboundTerminal(undefined, report(), now).status, "READS_AVAILABLE");
  assert.equal(assessOutboundTerminal(undefined, report({ clockAligned: false }), now).status, "DEMO_VERIFIED");
  assert.equal(assessOutboundTerminal(undefined, report({
    accountVerified: false, candlesVerified: false, reason: "account_not_demo",
  }), now).status, "DEMO_UNVERIFIED");
  assert.ok(!JSON.stringify(assessOutboundTerminal(health, null, now)).includes("private"));
});

test("identity or fresh device contact cannot renew read proof; newer failure overrides success", () => {
  for (const offset of [-90_001, 1]) {
    assert.equal(assessOutboundTerminal(undefined, report({ checkedAt: date(offset).toISOString() }), now).status, "UNKNOWN");
    assert.equal(assessOutboundTerminal({ statusCode: 200, completedAt: date(offset) }, null, now).status, "UNKNOWN");
  }
  assert.equal(assessOutboundTerminal({ statusCode: 503, completedAt: date() },
    report({ checkedAt: date(-1).toISOString() }), now).status, "UNREACHABLE");
});
