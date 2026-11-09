import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveFiveBrainsSpreadRiskCheck,
  FIVE_BRAINS_SPREAD_SOURCE,
  type SpreadQuoteObservation,
} from "../src/lib/fiveBrainsSpreadHistory";

const now = Date.parse("2026-11-06T12:00:00.000Z");
const accountId = "test-account";
const symbol = "US500";
const currentQuote = {
  symbol, bid: 100, ask: 100.2,
  timestamp: new Date(now - 10_000).toISOString(),
};

function history(count = 20, latestAgeMs = 90_000): SpreadQuoteObservation[] {
  return Array.from({ length: count }, (_, index) => ({
    accountId,
    symbol,
    bid: 100,
    ask: 100.1,
    spread: 0.1,
    source: "AXI_MT5_VERIFIED_QUOTE",
    observedAt: new Date(now - latestAgeMs - (count - index - 1) * 30_000).toISOString(),
  }));
}

function derive(overrides: Partial<Parameters<typeof deriveFiveBrainsSpreadRiskCheck>[0]> = {}) {
  return deriveFiveBrainsSpreadRiskCheck({
    now, accountId, symbol, accountVerified: true, currentQuote,
    observations: history(), ...overrides,
  });
}

test("spread anomaly uses the median of 20 prior verified quotes in the same account and symbol", () => {
  const result = derive();
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.value, 2);
  assert.equal(result.source, FIVE_BRAINS_SPREAD_SOURCE);
  assert.equal(result.observedAt, currentQuote.timestamp);
  assert.equal(result.reason, "VERIFIED_FRESH_SOURCE");
});

test("spread stays unavailable until the complete baseline sample exists", () => {
  const result = derive({ observations: history(19) });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.value, null);
  assert.equal(result.reason, "SPREAD_HISTORY_INSUFFICIENT");
});

test("spread stays unavailable when its latest prior MT5 observation is stale", () => {
  const result = derive({ observations: history(20, 3 * 60_000) });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.reason, "SPREAD_HISTORY_STALE");
});

test("spread stays unavailable when the account, symbol, or quote freshness does not match", () => {
  assert.equal(derive({ accountVerified: false }).reason, "SPREAD_ACCOUNT_UNVERIFIED");
  assert.equal(derive({ observations: history().map((item, index) =>
    index === 0 ? { ...item, symbol: "NAS100" } : item) }).reason, "SPREAD_HISTORY_SCOPE_OR_SAMPLE_INVALID");
  assert.equal(derive({ currentQuote: { ...currentQuote, timestamp: new Date(now - 61_000).toISOString() } }).reason,
    "SPREAD_CURRENT_QUOTE_UNAVAILABLE");
});
