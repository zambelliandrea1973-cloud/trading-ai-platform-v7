import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateDemoInputQuality,
  type DemoQualityInput,
} from "../src/lib/demoInputQuality";
import { createQqqPreviousDailySource } from "../src/lib/qqqPreviousDailySource";

const now = "2025-07-02T14:00:00.000Z";
const provenance = {
  source: "MT5_NATIVE_M1",
  provider: "Axi MT5",
  sourceId: "account-1:US500:M1",
  verified: true,
  evidence: "Native historical candle response",
  timeframe: "1m",
} as const;

function input(overrides: Partial<DemoQualityInput> = {}): DemoQualityInput {
  return {
    value: [],
    source: "mt5",
    symbol: "US500",
    observedAt: "2025-07-02T13:59:00.000Z",
    provenance,
    ...overrides,
  };
}

test("quality gate reports missing required data and preserves optional omissions", () => {
  const result = evaluateDemoInputQuality({
    inputs: {},
    requirements: {
      nativeM1: { required: true },
      fundamentals: { required: false },
    },
    now,
  });

  assert.equal(result.state, "WAIT_DATA");
  assert.deepEqual(result.issues.map(({ code }) => code), ["MISSING"]);
  assert.deepEqual(result.missingOptional, ["fundamentals"]);
});

test("quality gate rejects stale, future, unverified, and wrong-symbol input", () => {
  const result = evaluateDemoInputQuality({
    inputs: {
      stale: input({ observedAt: "2025-07-02T13:00:00.000Z" }),
      future: input({ source: "future", observedAt: "2025-07-02T14:01:00.000Z" }),
      wrongSymbol: input({ source: "wrong-symbol", symbol: "QQQ" }),
      unverified: input({
        source: "unverified",
        provenance: { ...provenance, verified: false },
      }),
    },
    requirements: {
      stale: { required: true, maxAgeMs: 30_000 },
      future: { required: true },
      wrongSymbol: { required: true, expectedSymbol: "US500" },
      unverified: { required: true },
    },
    now,
  });

  assert.equal(result.ready, false);
  assert.deepEqual(new Set(result.issues.map(({ code }) => code)), new Set([
    "STALE",
    "FUTURE",
    "SYMBOL_MISMATCH",
    "UNVERIFIED_PROVENANCE",
  ]));
  assert.equal(result.latestUpdatesBySource.mt5?.latestUpdateAt, "2025-07-02T13:00:00.000Z");
});

test("quality gate checks duplicate and missing intervals, timeframe, and closed market", () => {
  const result = evaluateDemoInputQuality({
    inputs: {
      candles: input({
        observations: [
          { timestamp: "2025-07-02T13:30:00.000Z", symbol: "US500" },
          { timestamp: "2025-07-02T13:30:00.000Z", symbol: "US500" },
          { timestamp: "2025-07-02T13:32:00.000Z", symbol: "QQQ" },
        ],
      }),
    },
    requirements: {
      candles: {
        required: true,
        expectedSymbol: "US500",
        expectedIntervalMs: 60_000,
        expectedTimeframe: "1m",
        requiresOpenMarket: true,
      },
    },
    marketOpen: false,
    now,
  });

  assert.equal(result.ready, false);
  assert.deepEqual(new Set(result.issues.map(({ code }) => code)), new Set([
    "DUPLICATE",
    "GAP",
    "SYMBOL_MISMATCH",
    "CLOSED_MARKET",
  ]));
});

const feedConfiguration = {
  endpoint: "https://licensed.example.test/market/qqq/daily",
  source: "INVESTING_COM" as const,
  licensed: true as const,
  verified: true as const,
  verificationEvidence: "Deployment-approved licensed feed contract",
  cacheTtlMs: 60_000,
};
const feedPayload = {
  symbol: "QQQ",
  sessionDate: "2025-07-01",
  publicationTime: "2025-07-01T20:05:00.000Z",
  candle: { open: 500, high: 505, low: 498, close: 503 },
  provenance: {
    source: "INVESTING_COM",
    provider: "Licensed market-data vendor",
    sourceId: "vendor-qqq-daily",
    verified: true,
    evidence: "Investing.com licensed daily-data mapping",
    publishedAt: "2025-07-01T20:05:00.000Z",
    sessionDate: "2025-07-01",
  },
};

test("QQQ adapter fails closed when unconfigured and never guesses an endpoint", async () => {
  let fetches = 0;
  const adapter = createQqqPreviousDailySource(undefined, async () => {
    fetches += 1;
    return feedPayload;
  });
  const result = await adapter.getPreviousDaily({
    sessionDate: "2025-07-02",
    previousSessionDate: "2025-07-01",
    now,
  });

  assert.equal(result.state, "WAIT_DATA");
  if (result.state !== "WAIT_DATA") assert.fail("Expected WAIT_DATA.");
  assert.match(result.reason, /not configured/i);
  assert.equal(fetches, 0);
});

test("QQQ adapter requires exact session/provenance and returns licensed verified daily data", async () => {
  let fetches = 0;
  const adapter = createQqqPreviousDailySource(feedConfiguration, async (endpoint) => {
    fetches += 1;
    assert.equal(endpoint, feedConfiguration.endpoint);
    return feedPayload;
  });
  const request = {
    sessionDate: "2025-07-02",
    previousSessionDate: "2025-07-01",
    now,
  };
  const result = await adapter.getPreviousDaily(request);

  assert.equal(result.state, "READY");
  if (result.state !== "READY") assert.fail("Expected a verified daily candle.");
  assert.equal(result.data.symbol, "QQQ");
  assert.equal(result.data.sessionDate, "2025-07-01");
  assert.equal(result.data.provenance.source, "INVESTING_COM");
  assert.equal(result.qualityInput.provenance.publishedAt, feedPayload.publicationTime);
  assert.equal(result.qualityInput.provenance.timeframe, "1d");
  assert.equal(result.cached, false);

  const cached = await adapter.getPreviousDaily(request);
  assert.equal(cached.state, "READY");
  if (cached.state !== "READY") assert.fail("Expected cached verified data.");
  assert.equal(cached.cached, true);
  assert.equal(fetches, 1);
});

test("QQQ adapter rejects unverifiable, mismatched, and future-published feed records", async () => {
  const invalidRecords = [
    { ...feedPayload, sessionDate: "2025-06-30" },
    { ...feedPayload, symbol: "QQQ.US" },
    { ...feedPayload, provenance: { ...feedPayload.provenance, verified: false } },
    {
      ...feedPayload,
      publicationTime: "2025-07-02T14:01:00.000Z",
      provenance: {
        ...feedPayload.provenance,
        publishedAt: "2025-07-02T14:01:00.000Z",
      },
    },
  ];

  for (const payload of invalidRecords) {
    const adapter = createQqqPreviousDailySource(feedConfiguration, async () => payload);
    const result = await adapter.getPreviousDaily({
      sessionDate: "2025-07-02",
      previousSessionDate: "2025-07-01",
      now,
    });
    assert.equal(result.state, "WAIT_DATA");
  }
});

test("QQQ adapter rejects insecure or unlicensed endpoint configuration", async () => {
  const adapter = createQqqPreviousDailySource({
    ...feedConfiguration,
    endpoint: "http://feed.example.test/qqq",
  }, async () => feedPayload);
  const result = await adapter.getPreviousDaily({
    sessionDate: "2025-07-02",
    previousSessionDate: "2025-07-01",
    now,
  });

  assert.equal(result.state, "WAIT_DATA");
  if (result.state !== "WAIT_DATA") assert.fail("Expected WAIT_DATA.");
  assert.match(result.reason, /HTTPS/i);
});