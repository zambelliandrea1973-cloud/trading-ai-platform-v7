import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateDemoInputQuality,
  type DemoQualityInput,
} from "../src/lib/demoInputQuality";
import {
  createQqqPreviousDailySource,
  QQQ_DAILY_RETRY_MS,
} from "../src/lib/qqqPreviousDailySource";
import {
  getNyseSession,
  NYSE_CALENDAR_SUPPORTED_YEARS,
  resolveNyseSessions,
} from "../src/lib/nyseCalendar";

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
  assert.match(result.reason, /no supported QQQ source is configured/i);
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

test("NYSE calendar resolves observed holidays, exceptional closures, half-days and DST through 2027", () => {
  assert.deepEqual(NYSE_CALENDAR_SUPPORTED_YEARS, { first: 2000, last: 2027 });
  assert.equal(getNyseSession("2026-12-25").state, "READY");
  const christmas = getNyseSession("2026-12-25");
  assert.equal(christmas.state === "READY" ? christmas.session.kind : "WAIT_DATA", "CLOSED");
  const observedNewYear = getNyseSession("2027-01-01");
  assert.equal(observedNewYear.state === "READY" ? observedNewYear.session.kind : "WAIT_DATA", "CLOSED");
  const closure = getNyseSession("2012-10-29");
  assert.equal(closure.state === "READY" ? closure.session.reason : undefined, "NYSE exceptional closure.");
  const carterMourning = getNyseSession("2025-01-09");
  assert.equal(carterMourning.state === "READY" ? carterMourning.session.kind : "WAIT_DATA", "CLOSED");
  const afterCarterMourning = resolveNyseSessions("2025-01-10");
  assert.equal(afterCarterMourning.state === "READY" ? afterCarterMourning.previous.date : undefined, "2025-01-08");

  const independenceEve2025 = getNyseSession("2025-07-03");
  assert.equal(independenceEve2025.state === "READY" ? independenceEve2025.session.kind : "WAIT_DATA", "HALF_DAY");
  const afterIndependence2025 = resolveNyseSessions("2025-07-07");
  assert.equal(afterIndependence2025.state === "READY" ? afterIndependence2025.previous.date : undefined, "2025-07-03");
  assert.equal(afterIndependence2025.state === "READY" ? afterIndependence2025.previous.kind : undefined, "HALF_DAY");

  const julySecond2026 = getNyseSession("2026-07-02");
  const julyThird2026 = getNyseSession("2026-07-03");
  assert.equal(julySecond2026.state === "READY" ? julySecond2026.session.kind : "WAIT_DATA", "REGULAR");
  assert.equal(julyThird2026.state === "READY" ? julyThird2026.session.kind : "WAIT_DATA", "CLOSED");
  const sessionBeforeIndependence2026 = resolveNyseSessions("2026-07-02");
  assert.equal(sessionBeforeIndependence2026.state === "READY" ? sessionBeforeIndependence2026.current.kind : "WAIT_DATA", "REGULAR");
  assert.equal(sessionBeforeIndependence2026.state === "READY" ? sessionBeforeIndependence2026.previous.date : undefined, "2026-07-01");
  const afterIndependence2026 = resolveNyseSessions("2026-07-06");
  assert.equal(afterIndependence2026.state === "READY" ? afterIndependence2026.previous.date : undefined, "2026-07-02");

  const julySecond2027 = getNyseSession("2027-07-02");
  const julyFifth2027 = getNyseSession("2027-07-05");
  assert.equal(julySecond2027.state === "READY" ? julySecond2027.session.kind : "WAIT_DATA", "REGULAR");
  assert.equal(julyFifth2027.state === "READY" ? julyFifth2027.session.kind : "WAIT_DATA", "CLOSED");
  const sessionBeforeIndependence2027 = resolveNyseSessions("2027-07-02");
  assert.equal(sessionBeforeIndependence2027.state === "READY" ? sessionBeforeIndependence2027.current.kind : "WAIT_DATA", "REGULAR");
  assert.equal(sessionBeforeIndependence2027.state === "READY" ? sessionBeforeIndependence2027.previous.date : undefined, "2027-07-01");
  const afterIndependence2027 = resolveNyseSessions("2027-07-06");
  assert.equal(afterIndependence2027.state === "READY" ? afterIndependence2027.previous.date : undefined, "2027-07-02");

  assert.equal(getNyseSession("2028-01-03").state, "WAIT_DATA");

  const daylightSaving = getNyseSession("2025-03-10");
  const standardTime = getNyseSession("2025-03-07");
  assert.equal(daylightSaving.state === "READY" ? daylightSaving.session.openAt : undefined, "2025-03-10T13:30:00.000Z");
  assert.equal(standardTime.state === "READY" ? standardTime.session.openAt : undefined, "2025-03-07T14:30:00.000Z");

  const afterThanksgiving = resolveNyseSessions("2026-11-30");
  assert.equal(afterThanksgiving.state === "READY" ? afterThanksgiving.previous.date : undefined, "2026-11-27");
  assert.equal(afterThanksgiving.state === "READY" ? afterThanksgiving.previous.kind : undefined, "HALF_DAY");
});

test("guide QQQ providers validate exact session and expose verified source and retrieval timestamps", async () => {
  const request = {
    sessionDate: "2025-07-02",
    previousSessionDate: "2025-07-01",
    now: "2025-07-02T14:00:00.000Z",
  };
  const yahooTimestamp = Math.floor(Date.parse("2025-07-01T13:30:00.000Z") / 1_000);
  const cases = [
    {
      provider: "YAHOO_FINANCE" as const,
      payload: {
        chart: {
          result: [{
            meta: { symbol: "QQQ", exchangeTimezoneName: "America/New_York" },
            timestamp: [yahooTimestamp],
            indicators: { quote: [{ open: [500], high: [505], low: [498], close: [503] }] },
          }],
        },
      },
    },
    {
      provider: "STOOQ" as const,
      payload: "Date,Open,High,Low,Close,Volume\n2025-07-01,500,505,498,503,1000\n",
    },
    {
      provider: "ALPHA_VANTAGE" as const,
      payload: "timestamp,open,high,low,close,volume\n2025-07-01,500,505,498,503,1000\n",
    },
  ];
  for (const { provider, payload } of cases) {
    const adapter = createQqqPreviousDailySource({ provider, apiKey: "test-key", cacheTtlMs: 60_000 },
      async () => payload);
    const result = await adapter.getPreviousDaily(request);
    assert.equal(result.state, "READY", provider);
    if (result.state !== "READY") continue;
    assert.equal(result.data.sessionDate, "2025-07-01");
    assert.equal(result.data.provenance.source, provider);
    assert.equal(result.data.provenance.verified, true);
    assert.ok("sourceTimestamp" in result.data && "retrievedAt" in result.data);
    assert.equal(result.data.sourceTimestamp.length > 0, true);
    assert.equal(result.data.retrievedAt, request.now);
    assert.equal(result.qualityInput.observedAt, request.now);
  }
});

test("QQQ adapter derives prior session, rejects caller mismatch, and throttles failed provider retries", async () => {
  let calls = 0;
  const adapter = createQqqPreviousDailySource({
    provider: "STOOQ",
    cacheTtlMs: 60_000,
  }, async () => {
    calls += 1;
    return "Date,Open,High,Low,Close\n";
  });
  const mismatched = await adapter.getPreviousDaily({
    sessionDate: "2025-07-07",
    previousSessionDate: "2025-07-04",
    now: "2025-07-07T13:00:00.000Z",
  });
  assert.equal(mismatched.state, "WAIT_DATA");
  if (mismatched.state === "WAIT_DATA") assert.match(mismatched.reason, /2025-07-03/);
  assert.equal(calls, 0);

  const first = await adapter.getPreviousDaily({
    sessionDate: "2025-07-07",
    previousSessionDate: "2025-07-03",
    now: "2025-07-07T13:00:00.000Z",
  });
  assert.equal(first.state, "WAIT_DATA");
  if (first.state !== "WAIT_DATA") assert.fail("Expected a provider data wait.");
  assert.equal(Date.parse(first.nextRetryAt!) - Date.parse("2025-07-07T13:00:00.000Z"), QQQ_DAILY_RETRY_MS);
  await adapter.getPreviousDaily({
    sessionDate: "2025-07-07",
    previousSessionDate: "2025-07-03",
    now: "2025-07-07T13:14:59.999Z",
  });
  assert.equal(calls, 1);
  await adapter.getPreviousDaily({
    sessionDate: "2025-07-07",
    previousSessionDate: "2025-07-03",
    now: "2025-07-07T13:15:00.000Z",
  });
  assert.equal(calls, 2);
});