import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { completedM1Window } from "../src/lib/broker/completed-m1-window";
import { collectFiveBrainsFeeds, deriveFiveBrainsRiskChecks, getFiveBrainsFeedReadiness } from "../src/lib/fiveBrainsFeeds";
import { evaluateVerifiedFiveBrainsDemo } from "../src/lib/strategyDemo";
import { evaluateMasterDecision } from "../src/lib/masterDecisionEngine";
import { fetchNewsSource, snapshotFrom } from "../src/routes/trading";
import type { NormalizedM1Candle } from "../src/lib/broker/contract";

test("current native M1 window matches the Windows bridge fixture at and between minute boundaries", () => {
  const fixtures = JSON.parse(readFileSync(
    new URL("../../../tools/mt5-readonly-bridge/test-fixtures/current-window.json", import.meta.url), "utf8",
  )) as { now: string; from: string; to: string }[];
  for (const fixture of fixtures) {
    const window = completedM1Window(Date.parse(fixture.now));
    assert.deepEqual(window, { from: fixture.from, to: fixture.to });
    assert.equal((Date.parse(window.to) - Date.parse(window.from)) / 60_000 + 1, 1440);
    assert.ok(Date.parse(window.to) + 60_000 <= Date.parse(fixture.now));
  }
});
import {
  FEDERAL_RESERVE_CALENDAR_URL,
  fetchFederalReserveCalendar,
  fetchJsonGateway,
  fetchSecPublicFundamentals,
  parseBlsReleaseCalendar,
  parseFederalReserveCalendarJson,
  selectFiveBrainsProvider,
} from "../src/lib/fiveBrainsFeedProviders";

const now = Date.parse("2026-09-29T12:30:00Z");
const rss = `<rss><channel>
<item><title>QQQ gains after Fed decision</title><link>https://www.cnbc.com/2026/09/29/qqq-gains.html</link><pubDate>Tue, 29 Sep 2026 12:25:00 GMT</pubDate><description>QQQ rises</description></item>
<item><title>SPY ETF gains with broad market</title><link>https://www.cnbc.com/2026/09/29/spy-gains.html</link><pubDate>Tue, 29 Sep 2026 12:25:00 GMT</pubDate><description>SPY rises</description></item>
<item><title>Nasdaq shares gain broadly</title><link>https://www.cnbc.com/2026/09/29/nasdaq.html</link><pubDate>Tue, 29 Sep 2026 12:25:00 GMT</pubDate><description>Tech rises</description></item>
<item><title>QQQ gains at unknown publisher</title><link>https://untrusted.example/article</link><pubDate>Tue, 29 Sep 2026 12:25:00 GMT</pubDate></item>
</channel></rss>`;
const source = {
  id: "cnbc-markets", label: "CNBC Markets", homepageUrl: "https://www.cnbc.com/markets/",
  url: "https://www.cnbc.com/rss", citationHosts: ["cnbc.com"],
};
function candles(symbol: string): NormalizedM1Candle[] {
  return Array.from({ length: 36 }, (_, i) => {
    const close = (symbol === "QQQ" ? 100 : 200) + i * (symbol === "QQQ" ? 0.1 : 0.04)
      + Math.sin(i / 3) * (symbol === "QQQ" ? 0.03 : 0.02);
    return { symbol, brokerSymbol: symbol, timestamp: new Date(now - (36 - i) * 60_000).toISOString(),
      open: close, close, high: close + 0.1, low: close - 0.1 };
  });
}

test("Five Brains risk checks use fresh PAPER records and continuous native M1, never synthetic zeroes", () => {
  const paperRisk = {
    observedAt: new Date(now).toISOString(),
    lastCycleAt: new Date(now - 5_000).toISOString(),
    maxDrawdownPct: 7.5,
    closedTrades: [
      { closedAt: new Date(now - 2_000).toISOString(), netProfit: -20 },
      { closedAt: new Date(now - 4_000).toISOString(), netProfit: -10 },
      { closedAt: new Date(now - 6_000).toISOString(), netProfit: 25 },
    ],
    historyValid: true,
  };
  const history = candles("US500").slice(-30).map((candle, index, all) => index >= all.length - 5
    ? { ...candle, high: candle.close + 1, low: candle.close - 1 }
    : candle);
  const checks = deriveFiveBrainsRiskChecks({
    now, candles: history, technicalHistoryValid: true, paperRisk,
  });
  assert.equal(checks.drawdownPct.status, "AVAILABLE");
  assert.equal(checks.drawdownPct.value, 7.5);
  assert.equal(checks.consecutiveLosses.value, 2);
  assert.ok((checks.volatilityShockMultiple.value ?? 0) > 2);
  assert.equal(checks.spreadMultiple.status, "UNAVAILABLE");
  assert.equal(checks.spreadMultiple.value, null);
  assert.equal(checks.slippageMultiple.status, "UNAVAILABLE");
  assert.equal(checks.slippageMultiple.value, null);
  assert.equal(checks.portfolioCorrelation.status, "NOT_APPLICABLE");

  const stale = deriveFiveBrainsRiskChecks({
    now, candles: history, technicalHistoryValid: true,
    paperRisk: { ...paperRisk, lastCycleAt: new Date(now - 61_000).toISOString() },
  });
  assert.equal(stale.drawdownPct.status, "UNAVAILABLE");
  assert.equal(stale.drawdownPct.value, null);

  const absent = deriveFiveBrainsRiskChecks({ now, candles: history, technicalHistoryValid: true });
  assert.equal(absent.drawdownPct.status, "UNAVAILABLE");
  assert.equal(absent.drawdownPct.value, null);
  assert.equal(absent.consecutiveLosses.status, "UNAVAILABLE");
  assert.equal(absent.consecutiveLosses.value, null);
  assert.equal(absent.volatilityShockMultiple.status, "AVAILABLE");
});

test("publisher RSS explicitly identifies QQQ/SPY without treating generic index headlines as ETF news", async () => {
  const result = await fetchNewsSource(source, "en", async () => new Response(rss));
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items[0]?.symbols.filter((symbol) => symbol === "QQQ"), ["QQQ"]);
  assert.deepEqual(result.items[1]?.symbols.filter((symbol) => symbol === "SPY"), ["SPY"]);
  assert.equal(result.items[2]?.symbols.includes("QQQ"), false);
  assert.ok(result.items.every((item) => item.canonicalUrl.startsWith("https://www.cnbc.com/")));
});

test("official Federal Reserve JSON feed uses publisher update time and safely parses timed Eastern events", async () => {
  const payload = {
    events: [
      { month: "2026-10", days: "7, 8", time: "2:00 p.m.", title: "FOMC Minutes &amp; Statement" },
      { month: "2026-10", days: "9", time: "", title: "Untimed item" },
      { month: "2026-02", days: "30", time: "9:00 a.m.", title: "Invalid date" },
    ],
  };
  const events = parseFederalReserveCalendarJson(payload);
  assert.equal(events.length, 2);
  assert.deepEqual(events.map((event) => event.at), [
    "2026-10-07T18:00:00.000Z",
    "2026-10-08T18:00:00.000Z",
  ]);
  assert.equal(events[0]?.title, "FOMC Minutes & Statement");
  assert.equal(events[0]?.timezone, "America/New_York");
  assert.equal("impact" in events[0]!, false);
  assert.deepEqual(parseFederalReserveCalendarJson({ events: "not-an-array" }), []);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), FEDERAL_RESERVE_CALENDAR_URL);
    assert.equal(init?.redirect, "error");
    return new Response(JSON.stringify(payload), {
      headers: { "last-modified": "Thu, 01 Oct 2026 21:01:03 GMT" },
    });
  };
  try {
    const calendar = await fetchFederalReserveCalendar(Date.parse("2026-10-02T06:17:08Z"));
    assert.equal(calendar.sourceUrl, FEDERAL_RESERVE_CALENDAR_URL);
    assert.equal(calendar.observedAt, "2026-10-01T21:01:03.000Z");
    assert.equal(calendar.events.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("official BLS iCalendar parser accepts only timed publisher events and preserves source timezone", () => {
  const events = parseBlsReleaseCalendar([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART;TZID=US-Eastern:20261002T083000",
    "SUMMARY:Employment Situation",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20261003",
    "SUMMARY:Untimed all-day item",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n"));
  assert.equal(events.length, 1);
  assert.equal(events[0]?.at, "2026-10-02T12:30:00.000Z");
  assert.equal(events[0]?.timezone, "America/New_York");
  assert.equal("impact" in events[0]!, false);
});

test("provider selection defaults to the official free macro source and does not invent free QQQ fundamentals", () => {
  const publicProviders = selectFiveBrainsProvider("macroCalendar", {});
  const secFundamentals = selectFiveBrainsProvider("fundamentals", {});
  assert.equal(publicProviders.providerId, "official-us-macro-calendar");
  assert.equal(publicProviders.configured, true);
  assert.equal(publicProviders.sourceUrl, FEDERAL_RESERVE_CALENDAR_URL);
  assert.equal(secFundamentals.providerId, "sec-edgar-companyfacts");
  assert.equal(secFundamentals.configured, true);
  assert.equal(secFundamentals.authenticationConfigured, false);
  assert.match(secFundamentals.sourceUrl ?? "", /data\.sec\.gov\/api\/xbrl\/companyfacts/);
  assert.equal(selectFiveBrainsProvider("fundamentals", {
    FIVE_BRAINS_FUNDAMENTALS_PROVIDER: "future-paid-adapter",
  }).configured, false);
  assert.equal(selectFiveBrainsProvider("macroCalendar", { FIVE_BRAINS_MACRO_PROVIDER: "bls-public" }).providerId,
    "bls-release-calendar");
  const readiness = getFiveBrainsFeedReadiness("UNSEEN-TEST-SYMBOL", now).providers.macroCalendar;
  assert.equal(readiness.health, "NOT_CHECKED");
  assert.match(readiness.detail, /no source fetch has completed yet/i);
});

test("SEC Company Facts validates ticker, CIK and issuer identity and derives only filed financial metrics", async () => {
  const originalFetch = globalThis.fetch;
  const oldMacroProvider = process.env.FIVE_BRAINS_MACRO_PROVIDER;
  const oldMacroUrl = process.env.FIVE_BRAINS_MACRO_FEED_URL;
  const oldFundamentalsProvider = process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER;
  const oldFundamentalsUrl = process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
  const oldSecIssuerMap = process.env.FIVE_BRAINS_SEC_ISSUER_MAP;
  const submissionsUrl = "https://data.sec.gov/submissions/CIK0000320193.json";
  const factsUrl = "https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json";
  const submission = {
    cik: 320193,
    name: "Apple Inc.",
    tickers: ["AAPL"],
    filings: { recent: {
      accessionNumber: ["0000320193-26-000001", "0000320193-25-000001"],
      form: ["10-K", "10-K"],
      filingDate: ["2026-09-01", "2025-09-01"],
      reportDate: ["2026-06-30", "2025-06-30"],
      acceptanceDateTime: ["2026-09-01T20:00:00.000Z", "2025-09-01T20:00:00.000Z"],
    } },
  };
  const fact = (value: number, fy: number, end: string, accession: string, start = `${fy - 1}-07-01`) => ({
    val: value,
    start,
    end,
    fy,
    fp: "FY",
    form: "10-K",
    filed: `${fy}-09-01`,
    accn: accession,
  });
  const companyFacts = {
    cik: 320193,
    entityName: "APPLE INCORPORATED",
    facts: { "us-gaap": {
      RevenueFromContractWithCustomerExcludingAssessedTax: {
        units: { USD: [fact(110, 2026, "2026-06-30", "0000320193-26-000001"),
          fact(100, 2025, "2025-06-30", "0000320193-25-000001"),
          fact(90, 2025, "2024-06-30", "0000320193-25-000001", "2023-07-01")] },
      },
      OperatingIncomeLoss: {
        units: { USD: [fact(33, 2026, "2026-06-30", "0000320193-26-000001"),
          fact(25, 2025, "2025-06-30", "0000320193-25-000001"),
          fact(20, 2025, "2024-06-30", "0000320193-25-000001", "2023-07-01")] },
      },
    } },
  };
  let requests = 0;
  globalThis.fetch = async (input, init) => {
    requests += 1;
    const url = String(input);
    if (url.startsWith("https://data.sec.gov/")) {
      assert.equal(new Headers(init?.headers).get("user-agent"), "Trading AI Platform public SEC EDGAR facts reader");
    }
    if (url === submissionsUrl) return Response.json(submission);
    if (url === factsUrl) return Response.json(companyFacts);
    const macroUrl = new URL(url);
    assert.equal(macroUrl.origin, "https://provider.example");
    return Response.json({
      symbol: macroUrl.searchParams.get("symbol"),
      observedAt: new Date(now - 60_000).toISOString(),
      sourceUrl: "https://provider.example/calendar/aapl",
      events: [{ at: new Date(now + 60 * 60_000).toISOString(), title: "Scheduled event" }],
    });
  };
  try {
    delete process.env.FIVE_BRAINS_MACRO_PROVIDER;
    process.env.FIVE_BRAINS_MACRO_PROVIDER = "gateway";
    process.env.FIVE_BRAINS_MACRO_FEED_URL = "https://provider.example/calendar";
    delete process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER;
    delete process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
    delete process.env.FIVE_BRAINS_SEC_ISSUER_MAP;
    const result = await fetchSecPublicFundamentals("AAPL", Date.parse("2026-09-02T00:00:00Z"));
    assert.equal(requests, 2);
    assert.equal(result.symbol, "AAPL");
    assert.equal(result.cik, "0000320193");
    assert.equal(result.sourceUrl, factsUrl);
    assert.equal(result.identitySourceUrl, submissionsUrl);
    assert.equal(result.observedAt, "2026-09-01T20:00:00.000Z");
    assert.equal(result.filedAt, "2026-09-01");
    assert.equal(result.periodEnd, "2026-06-30");
    assert.equal(result.metrics.revenueGrowthPct, 10);
    assert.equal(result.metrics.operatingMarginPct, 30);
    assert.equal("epsTtm" in result.metrics, false);

    const broker = {
      getM1Candles: async (request: { symbol: string; from: string; to: string }) => {
        assert.deepEqual({ from: request.from, to: request.to }, completedM1Window(now));
        return candles(request.symbol);
      },
      getQuotes: async (symbols: string[]) => [{ symbol: symbols[0]!, bid: 103.4, ask: 103.5,
        timestamp: new Date(now - 10_000).toISOString() }],
      getAccountSnapshot: async () => ({ externalAccountId: "axi-123", balance: 10_000, equity: 10_000,
        margin: 100, currency: "USD", observedAt: new Date(now).toISOString(),
        accountEnvironment: "DEMO" as const, terminalType: "MT5" as const, accountIdentityVerified: true }),
      getPositions: async () => [],
      getHistory: async () => [],
      getStatus: async () => ({ connected: true }),
    } as unknown as Parameters<typeof collectFiveBrainsFeeds>[1];
    const snapshot = await collectFiveBrainsFeeds(
      { accountId: "axi-123", symbol: "AAPL", comparisonSymbol: "SPY", horizon: "intraday" },
      broker,
      now,
      async () => snapshotFrom([], [], "en"),
    );
    assert.equal(snapshot.evidence.fundamentals.health, "OK");
    assert.equal(snapshot.evidence.fundamentals.sourceUrl, factsUrl);
    assert.equal(snapshot.evidence.fundamentals.observedAt, "2026-09-01T20:00:00.000Z");
    assert.ok(snapshot.evidence.fundamentals.detail?.includes(submissionsUrl));
    const readiness = getFiveBrainsFeedReadiness("AAPL", now).providers.fundamentals;
    assert.equal(readiness.health, "OK");
    assert.equal(readiness.sourceUrl, factsUrl);
    const staleReadiness = getFiveBrainsFeedReadiness("AAPL", now + 130 * 24 * 60 * 60_000).providers.fundamentals;
    assert.equal(staleReadiness.health, "STALE");
    assert.ok(staleReadiness.detail.includes("2026-09-01"));

    requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      return Response.json({ ...submission, tickers: ["MSFT"] });
    };
    await assert.rejects(fetchSecPublicFundamentals("AAPL", Date.parse("2026-09-02T00:00:00Z")),
      /did not verify exact ticker/);
    assert.equal(requests, 1, "Company Facts must not be fetched until SEC verifies the exact ticker");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldMacroProvider === undefined) delete process.env.FIVE_BRAINS_MACRO_PROVIDER;
    else process.env.FIVE_BRAINS_MACRO_PROVIDER = oldMacroProvider;
    if (oldMacroUrl === undefined) delete process.env.FIVE_BRAINS_MACRO_FEED_URL;
    else process.env.FIVE_BRAINS_MACRO_FEED_URL = oldMacroUrl;
    if (oldFundamentalsProvider === undefined) delete process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER;
    else process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER = oldFundamentalsProvider;
    if (oldFundamentalsUrl === undefined) delete process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
    else process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL = oldFundamentalsUrl;
    if (oldSecIssuerMap === undefined) delete process.env.FIVE_BRAINS_SEC_ISSUER_MAP;
    else process.env.FIVE_BRAINS_SEC_ISSUER_MAP = oldSecIssuerMap;
  }
});

test("gateway auth is sent only as a header and secret query parameters fail closed", async () => {
  const originalFetch = globalThis.fetch;
  let capturedAuthorization = "";
  globalThis.fetch = async (_input, init) => {
    capturedAuthorization = new Headers(init?.headers).get("authorization") ?? "";
    return Response.json({ ok: true });
  };
  try {
    await fetchJsonGateway("fundamentals", "AAPL", {
      FIVE_BRAINS_FUNDAMENTALS_PROVIDER: "gateway",
      FIVE_BRAINS_FUNDAMENTALS_FEED_URL: "https://provider.example/facts",
      FIVE_BRAINS_FUNDAMENTALS_AUTHORIZATION: "Bearer test-token",
    });
    assert.equal(capturedAuthorization, "Bearer test-token");
    assert.equal(selectFiveBrainsProvider("fundamentals", {
      FIVE_BRAINS_FUNDAMENTALS_PROVIDER: "gateway",
      FIVE_BRAINS_FUNDAMENTALS_FEED_URL: "https://provider.example/facts?api_key=secret",
    }).configured, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gateway HTTP requests reject redirects and oversized bodies", async () => {
  const originalFetch = globalThis.fetch;
  const env = {
    FIVE_BRAINS_FUNDAMENTALS_PROVIDER: "gateway",
    FIVE_BRAINS_FUNDAMENTALS_FEED_URL: "https://provider.example/facts",
  };
  let response = Response.json({ ok: true });
  globalThis.fetch = async (_input, init) => {
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    return response;
  };
  try {
    response = Response.json({ ok: true });
    Object.defineProperty(response, "url", { value: "https://provider.example/redirected?symbol=AAPL" });
    await assert.rejects(fetchJsonGateway("fundamentals", "AAPL", env), /redirected/);

    response = new Response("too large", { headers: { "content-length": "100001" } });
    await assert.rejects(fetchJsonGateway("fundamentals", "AAPL", env), /body limit/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("collector validates company-gateway values but leaves QQQ fundamentals explicitly unavailable", async () => {
  const oldMacro = process.env.FIVE_BRAINS_MACRO_FEED_URL;
  const oldFundamentals = process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
  const oldMacroProvider = process.env.FIVE_BRAINS_MACRO_PROVIDER;
  const oldFundamentalsProvider = process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER;
  const oldAuthorization = process.env.FIVE_BRAINS_FUNDAMENTALS_AUTHORIZATION;
  const originalFetch = globalThis.fetch;
  process.env.FIVE_BRAINS_MACRO_PROVIDER = "gateway";
  process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER = "gateway";
  process.env.FIVE_BRAINS_MACRO_FEED_URL = "https://provider.example/calendar";
  process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL = "https://provider.example/fundamentals";
  process.env.FIVE_BRAINS_FUNDAMENTALS_AUTHORIZATION = "Bearer test-only-token";
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    return Response.json(url.pathname === "/calendar"
      ? { symbol: url.searchParams.get("symbol"), observedAt: new Date(now - 60_000).toISOString(),
        sourceUrl: "https://provider.example/calendar/qqq",
        events: [{ at: new Date(now + 2 * 60 * 60_000).toISOString(), impact: "HIGH" }] }
      : { symbol: url.searchParams.get("symbol"), observedAt: new Date(now - 60_000).toISOString(),
        sourceUrl: "https://provider.example/fundamentals/qqq",
        metrics: { epsTtm: 5, revenueGrowthPct: 12, operatingMarginPct: 24 } });
  };
  try {
    const news = await fetchNewsSource(source, "en", async () => new Response(rss));
    const broker = {
      getM1Candles: async (request: { symbol: string; from: string; to: string }) => {
        assert.deepEqual({ from: request.from, to: request.to }, completedM1Window(now));
        return candles(request.symbol);
      },
      getQuotes: async (symbols: string[]) => [{ symbol: symbols[0]!, bid: 103.4, ask: 103.5, timestamp: new Date(now - 10_000).toISOString() }],
      getAccountSnapshot: async () => ({ externalAccountId: "axi-123", balance: 10_000, equity: 10_000,
        margin: 100, currency: "USD", observedAt: new Date(now).toISOString(),
        accountEnvironment: "DEMO" as const, terminalType: "MT5" as const, accountIdentityVerified: true }),
      getPositions: async () => [],
      getHistory: async () => [],
      getStatus: async () => ({ connected: true }),
    } as unknown as Parameters<typeof collectFiveBrainsFeeds>[1];
    const request = { accountId: "axi-123", symbol: "AAPL", comparisonSymbol: "SPY", horizon: "intraday" as const };
    const newsReader = async () => snapshotFrom(news.items, [news.source], "en");
    const companyArticle = {
      ...news.items[0]!,
      id: "test-aapl",
      title: "AAPL gains after Fed decision",
      symbols: ["AAPL"],
      canonicalUrl: "https://www.cnbc.com/2026/09/29/aapl-gains.html",
    };
    const companyNewsReader = async () => snapshotFrom([companyArticle, {
      ...companyArticle, id: "company-peer", sourceId: "wsj", source: "WSJ",
      canonicalUrl: "https://www.wsj.com/articles/aapl-gains",
    }], [news.source], "en");
    const snapshot = await collectFiveBrainsFeeds(request, broker, now, companyNewsReader);
    assert.equal(snapshot.ready, true, JSON.stringify(snapshot.evidence));
    assert.ok(Object.values(snapshot.evidence).every((item) => item.health === "OK" && item.observedAt));
    assert.equal(snapshot.evidence.news.sourceUrl, "https://www.cnbc.com/2026/09/29/aapl-gains.html");
    assert.equal(snapshot.input.statistical?.correlation !== undefined, true);
    assert.equal(evaluateVerifiedFiveBrainsDemo(snapshot).state, "EVALUATED");

    const singleReader = async () => snapshotFrom([companyArticle], [news.source], "en");
    const strictSingle = await collectFiveBrainsFeeds(request, broker, now, singleReader);
    assert.equal(strictSingle.ready, false);
    const paperSingle = await collectFiveBrainsFeeds({ ...request, newsPolicy: "PAPER_SINGLE_SOURCE" },
      broker, now, singleReader);
    assert.equal(paperSingle.ready, true, JSON.stringify(paperSingle.evidence));
    assert.equal(paperSingle.evidence.news.newsPolicy, "PAPER_SINGLE_SOURCE");
    assert.equal(paperSingle.evidence.news.singleSourceAcceptedCount, 1);
    assert.match(paperSingle.evidence.news.detail ?? "", /senza conferma indipendente/);
    assert.equal(evaluateVerifiedFiveBrainsDemo(paperSingle).state, "WAIT");
    assert.deepEqual(paperSingle.evidence.technical, strictSingle.evidence.technical);
    assert.deepEqual(paperSingle.evidence.fundamentals, strictSingle.evidence.fundamentals);
    let requestedRange: string | undefined;
    const oldArticle = { ...companyArticle, publishedAt: new Date(now - 10 * 86400000).toISOString() };
    const latestAvailable = await collectFiveBrainsFeeds({ ...request, newsPolicy: "PAPER_LATEST_AVAILABLE" },
      broker, now, async (_locale, range) => {
        requestedRange = range;
        return snapshotFrom([oldArticle], [news.source], "en");
      });
    assert.equal(requestedRange, "LATEST_AVAILABLE", "The upstream reader must not discard older reports first");
    assert.equal(latestAvailable.ready, true, JSON.stringify(latestAvailable.evidence));
    assert.equal(latestAvailable.evidence.news.observedAt, oldArticle.publishedAt);
    assert.match(latestAvailable.evidence.news.detail ?? "", /240.0 ore/);
    assert.match(latestAvailable.evidence.news.detail ?? "", /non una notizia fresca/);
    assert.equal(evaluateVerifiedFiveBrainsDemo(latestAvailable).state, "WAIT",
      "Broader news range is never permitted on the verified DEMO path");
    let irrelevantReads = 0;
    const independentPaper = await collectFiveBrainsFeeds({
      ...request, newsPolicy: "PAPER_SINGLE_SOURCE",
      paperRisk: { observedAt: new Date(now).toISOString(), lastCycleAt: new Date(now).toISOString(),
        balance: 4750, equity: 4750, maxDrawdownPct: 5, historyValid: true,
        closedTrades: [{ closedAt: new Date(now - 1000).toISOString(), netProfit: -250 }] },
    }, { ...broker!, getPositions: async () => { irrelevantReads++; throw new Error("unrelated"); },
      getHistory: async () => { irrelevantReads++; throw new Error("unrelated"); },
      getStatus: async () => { irrelevantReads++; throw new Error("unrelated"); },
    }, now, singleReader);
    assert.equal(irrelevantReads, 0, "PAPER uses its own ledger and verified connected account identity");
    assert.equal(independentPaper.evidence.account.health, "OK");
    assert.equal(independentPaper.input.safety?.dailyLossPct, 5);
    assert.equal(evaluateMasterDecision(independentPaper.input).hardVeto, true,
      "Own PAPER losses still trigger the hard daily capital limit");

    const etfRequest = { ...request, symbol: "QQQ" };
    const etfSnapshot = await collectFiveBrainsFeeds(etfRequest, broker, now, newsReader);
    assert.equal(etfSnapshot.evidence.fundamentals.health, "UNAVAILABLE");
    assert.match(etfSnapshot.evidence.fundamentals.detail ?? "", /ETF or index\/CFD/);
    assert.equal(etfSnapshot.ready, false);
    assert.equal(evaluateVerifiedFiveBrainsDemo(etfSnapshot).state, "WAIT");
    const etfReadiness = getFiveBrainsFeedReadiness("QQQ", now);
    assert.equal(etfReadiness.complete, false);
    assert.equal(etfReadiness.providers.fundamentals.applicable, false);
    assert.equal(etfReadiness.providers.fundamentals.health, "UNAVAILABLE");

    const wrongAccount = await collectFiveBrainsFeeds({ ...request, accountId: "other" }, broker, now, companyNewsReader);
    assert.equal(wrongAccount.ready, false);
    assert.equal(wrongAccount.evidence.account.health, "UNAVAILABLE");
    assert.equal(evaluateVerifiedFiveBrainsDemo(wrongAccount).state, "WAIT");
    assert.equal(getFiveBrainsFeedReadiness("AAPL", now).providers.fundamentals.authenticationConfigured, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (oldMacro === undefined) delete process.env.FIVE_BRAINS_MACRO_FEED_URL;
    else process.env.FIVE_BRAINS_MACRO_FEED_URL = oldMacro;
    if (oldFundamentals === undefined) delete process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
    else process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL = oldFundamentals;
    if (oldMacroProvider === undefined) delete process.env.FIVE_BRAINS_MACRO_PROVIDER;
    else process.env.FIVE_BRAINS_MACRO_PROVIDER = oldMacroProvider;
    if (oldFundamentalsProvider === undefined) delete process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER;
    else process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER = oldFundamentalsProvider;
    if (oldAuthorization === undefined) delete process.env.FIVE_BRAINS_FUNDAMENTALS_AUTHORIZATION;
    else process.env.FIVE_BRAINS_FUNDAMENTALS_AUTHORIZATION = oldAuthorization;
  }
});