import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchPublicIndexFundamentals, parseIndexReport, supportsPublicIndexFundamentals } from "../src/lib/fiveBrainsIndexFundamentals";
import { evaluateFundamentals } from "../src/lib/fundamentalBrain";
import { createFiveBrainsCycleProvider } from "../src/lib/fiveBrainsCycleProvider";
import { deriveFiveBrainsRiskChecks, type collectFiveBrainsFeeds, type FeedSnapshot } from "../src/lib/fiveBrainsFeeds";
import type { mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";
import { collectFiveBrainsFeeds as collectRealFeeds } from "../src/lib/fiveBrainsFeeds";

const now = Date.parse("2026-10-06T15:00:00.000Z");
const publication = "2026-10-02T17:33:50.000Z";
const url = "https://insight.factset.com/sp-500-earnings-season-preview-q3-2026";
const report = `<p>The forward 12-month P/E ratio is 19.0 (based on Wednesday's closing price and forward EPS),
which is below the 5-year average (19.8).</p>
<p>For CY 2026, analysts are predicting (year-over-year) earnings growth of 32.4%.</p>
<p>The S&P 500 is expected to report (year-over-year) revenue growth of 12.3%.</p>`;

test("earnings-season update reads current blended revenue without substituting comparison or conditional figures", () => {
  const currentReport = `<p>S&P 500 companies are reporting results.</p>
    <p>As a result, the blended revenue growth rate for the third quarter is 13.4% today,
    compared to a revenue growth rate of 12.7% last week and 12.2% at quarter end.
    If 13.4% is the actual revenue growth rate for the quarter, it will mark another increase.</p>
    <p>For CY 2026, analysts are predicting (year-over-year) earnings growth of 32.9%.</p>
    <p>The forward 12-month P/E ratio is 18.7, below the 5-year average (19.8).</p>`;
  const parsed = parseIndexReport(currentReport, publication, url, now);
  assert.equal(parsed.metrics.revenueGrowthPct, 13.4);
  assert.equal(parsed.metrics.expectedEpsGrowthPct, 32.9);
  assert.equal(parsed.metrics.indexContext?.reportedForwardPe, 18.7);
  assert.match(parsed.detail, /third-quarter.*blended revenue.*not a final result/);
  assert.equal(parsed.observedAt, publication);
  assert.throws(() => parseIndexReport(currentReport.replace(
    "the blended revenue growth rate for the third quarter is 13.4% today", "revenue growth increased"),
    publication, url, now), /unambiguous/);
});

test("index reports preserve publication, forecasts and ratio basis without generating EPS or company margins", () => {
  const parsed = parseIndexReport(report, publication, url, now);
  assert.equal(parsed.observedAt, publication);
  assert.equal(parsed.metrics.indexContext?.reportedForwardPe, 19);
  assert.equal(parsed.metrics.expectedEpsGrowthPct, 32.4);
  assert.equal(parsed.metrics.epsTtm, undefined);
  assert.equal(parsed.metrics.epsForward, undefined);
  assert.equal(parsed.metrics.operatingMarginPct, undefined);
  const result = evaluateFundamentals({ price: 7843, ...parsed.metrics });
  assert.equal(result.metrics.forwardPe.value, 19);
  assert.equal(result.metrics.pe.value, null);
  assert.equal(result.metrics.peg.value, null);
  assert.equal(result.metrics.operatingMargin.value, null);
  assert.ok(result.warnings.some(warning => warning.includes("aggregate forecasts")));
  assert.equal(evaluateFundamentals({ price: 500, ...parsed.metrics }).metrics.forwardPe.value, 19,
    "A CFD/ETF quote must not silently change the publisher's index P/E basis.");
});

test("current FactSet CY report is parsed without inventing a missing P/E or quarterly revenue forecast", () => {
  const currentNow = Date.parse("2026-12-16T20:00:00.000Z");
  const currentPublication = "2026-12-14T17:00:00.000Z";
  const currentUrl = "https://insight.factset.com/sp-500-cy-2026-earnings-preview-analysts-expect-earnings-growth-of-34.4";
  const currentReport = `<p>S&amp;P 500 Earnings Insight.</p>
    <p>The estimated (year-over-year) earnings growth rate for CY 2026 is 34.4%.</p>
    <p>In terms of revenues, the estimated (year-over-year) revenue growth rate for CY 2026 is 13.7%.</p>`;
  const parsed = parseIndexReport(currentReport, currentPublication, currentUrl, currentNow);
  assert.equal(parsed.metrics.expectedEpsGrowthPct, 34.4);
  assert.equal(parsed.metrics.revenueGrowthPct, 13.7);
  assert.equal(parsed.metrics.indexContext?.forecastYear, 2026);
  assert.equal(parsed.metrics.indexContext?.revenueForecastPeriod, "ANNUAL");
  assert.equal(parsed.metrics.indexContext?.reportedForwardPe, undefined);
  const result = evaluateFundamentals({ price: 7000, ...parsed.metrics });
  assert.equal(result.score, 83.2);
  assert.equal(result.metrics.forwardPe.value, null);
  assert.equal(result.metrics.pe.value, null);
  assert.ok(result.warnings.some(warning => /Forward P\/E was not reported/.test(warning)));
});

test("stale, future, incomplete, ambiguous-period and invalid numerical reports fail closed", () => {
  for (const timestamp of ["invalid", "2026-09-20T00:00:00Z", "2026-10-07T00:00:00Z"]) {
    assert.throws(() => parseIndexReport(report, timestamp, url, now));
  }
  for (const text of [
    report.replace("32.4%", "unknown"),
    report.replace("CY 2026", "CY 2024"),
    report.replace("19.0", "999.0"),
    report.replace("S&P 500", "NASDAQ 100"),
    report.replace("12.3%", "1234%"),
  ]) assert.throws(() => parseIndexReport(text, publication, url, now));
  assert.equal(supportsPublicIndexFundamentals("US500"), true);
  assert.equal(supportsPublicIndexFundamentals("SPY"), true);
  assert.equal(supportsPublicIndexFundamentals("NAS100"), false);
  assert.equal(supportsPublicIndexFundamentals("AAPL"), false);
});


function snapshot(ready: boolean): FeedSnapshot {
  const parsed = parseIndexReport(report, publication, url, now);
  const current = new Date(now - 60_000).toISOString();
  const common = { source: "MT5_NATIVE_M1", observedAt: current, checkedAt: new Date(now).toISOString(), health: "OK" as const };
  return {
    ready, market: { symbol: "US500", observedAt: current, bid: 7843, ask: 7844 },
    riskChecks: deriveFiveBrainsRiskChecks({ now, candles: [], technicalHistoryValid: false }),
    input: { horizon: "intraday", technical: { score: 60, confidence: 65 },
      macroNews: { score: 50, confidence: 50 }, fundamentals: { price: 7843.5, ...parsed.metrics },
      statistical: { correlation: 0.5, directionalBias: "NEUTRAL" },
      safety: { brokerConnected: true, dataHealth: ready ? "OK" : "DEGRADED", dailyLossPct: 0, drawdownPct: 0 } },
    evidence: {
      technical: common, statistical: common, account: common,
      fundamentals: { ...common, source: "factset-public-sp500-report", observedAt: publication, sourceUrl: url },
      news: { ...common, source: "PUBLISHER_RSS", sourceUrl: "https://publisher.example/us500" },
      macroCalendar: { ...common, source: "official-calendar", health: ready ? "OK" : "UNAVAILABLE" },
    },
  };
}

test("cycle adapter reuses bound market data and preserves every verified brain value and publisher evidence", async () => {
  const marketQuote = { symbol: "US500", bid: 7843, ask: 7844, timestamp: new Date(now).toISOString() };
  const account = { externalAccountId: "test-demo", balance: 5000, equity: 5000, currency: "EUR" };
  const candles = [{ symbol: "US500", timestamp: new Date(now - 60_000).toISOString(),
    open: 7840, high: 7845, low: 7839, close: 7843, volume: 10 }];
  const broker = {
    getM1Candles: () => assert.fail("Shared primary candles must not be reread"),
    getQuotes: () => assert.fail("Shared primary quote must not be reread"),
    getAccountSnapshot: () => assert.fail("Shared bound account must not be reread"),
  } as unknown as typeof mt5BridgeAdapter;
  const data = snapshot(true);
  const collect = (async (request, reader) => {
    assert.equal(request.comparisonSymbol, "NAS100");
    assert.deepEqual(await reader!.getM1Candles({ accountId: "test-demo", symbol: "US500",
      from: new Date(now - 120_000).toISOString(), to: new Date(now).toISOString(), limit: 2 }), candles);
    assert.deepEqual(await reader!.getQuotes(["US500"]), [marketQuote]);
    assert.deepEqual(await reader!.getAccountSnapshot(), account);
    return data;
  }) as typeof collectFiveBrainsFeeds;
  const result = await createFiveBrainsCycleProvider(broker, collect)({
    accountId: "test-demo", symbol: "US500", cycleAt: new Date(now).toISOString(),
    quote: marketQuote, account, candles: candles as never,
  });
  assert.ok(result);
  for (const key of ["technical", "macroNews", "fundamentals", "statistical", "safety"] as const) {
    assert.deepEqual(result.qualityInputs[key]?.value, data.input[key]);
    assert.equal(result.qualityInputs[key]?.provenance.verified, true);
  }
  assert.equal(result.qualityInputs.fundamentals?.observedAt, publication);
  assert.equal(result.ready, true);
  assert.deepEqual(result.evidence, data.evidence);
});

test("a missing macro source cannot turn the parallel adapter into qualified signals or execution", async () => {
  const result = await createFiveBrainsCycleProvider({} as typeof mt5BridgeAdapter,
    (async () => snapshot(false)) as typeof collectFiveBrainsFeeds)({
    accountId: "test-demo", symbol: "US500", cycleAt: new Date(now).toISOString(), candles: [],
  });
  assert.ok(result);
  assert.equal(result.ready, false);
  assert.equal(result.qualityInputs.macroNews, undefined);
  assert.ok(Object.values(result.qualityInputs).every(input => input?.provenance.verified === false));
  assert.equal((result as Record<string, unknown>).ordersCreated, undefined);
});

test("the real collector accepts the public index report rather than rejecting it as company EPS", async () => {
  const keys = ["FIVE_BRAINS_MACRO_PROVIDER", "FIVE_BRAINS_MACRO_FEED_URL",
    "FIVE_BRAINS_FUNDAMENTALS_PROVIDER", "FIVE_BRAINS_FUNDAMENTALS_FEED_URL"] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  process.env.FIVE_BRAINS_MACRO_PROVIDER = "gateway";
  process.env.FIVE_BRAINS_MACRO_FEED_URL = "https://calendar.example/events";
  process.env.FIVE_BRAINS_FUNDAMENTALS_PROVIDER = "sec-edgar-public";
  delete process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
  globalThis.fetch = async input => {
    const endpoint = new URL(String(input));
    if (endpoint.host === "calendar.example") return Response.json({
      symbol: "US500", sourceUrl: "https://calendar.example/events", observedAt: new Date(now - 60_000).toISOString(),
      events: [{ at: new Date(now + 3_600_000).toISOString(), impact: "HIGH" }],
    });
    if (endpoint.pathname === "/rss.xml") return new Response(
      `<rss><channel><item><link>${url}</link><pubDate>${new Date(publication).toUTCString()}</pubDate></item></channel></rss>`);
    assert.equal(String(input), url);
    return new Response(report);
  };
  try {
    const broker = {
      getM1Candles: async ({ symbol }: { symbol: string }) => Array.from({ length: 35 }, (_, i) => ({
        symbol, timestamp: new Date(now - (35 - i) * 60_000).toISOString(),
        open: 7800 + i * i / 100, high: 7900, low: 7700, close: 7801 + i * i / 100, volume: 1,
      })),
      getQuotes: async () => [{ symbol: "US500", bid: 7843, ask: 7844, timestamp: new Date(now - 1000).toISOString() }],
      getAccountSnapshot: async () => ({
        externalAccountId: "test-demo", balance: 5000, equity: 5000, margin: 10, currency: "EUR",
        observedAt: new Date(now).toISOString(), accountEnvironment: "DEMO" as const,
        terminalType: "MT5" as const, accountIdentityVerified: true,
      }),
      getPositions: async () => [], getHistory: async () => [], getStatus: async () => ({ connected: true }),
    } as unknown as Parameters<typeof collectRealFeeds>[1];
    const newsReader = (async () => ({
      items: [{ id: "story", title: "US500 gains", sourceId: "publisher", symbols: ["US500"], canonicalUrl: "https://publisher.example/sp500",
        verification: { status: "confirmed", sourceCount: 2, relatedItemIds: ["peer"] },
        publishedAt: new Date(now - 60_000).toISOString(), sentiment: "supportive" },
        { id: "peer", title: "US500 gains", sourceId: "peer", symbols: ["US500"], canonicalUrl: "https://peer.example/sp500",
        verification: { status: "confirmed", sourceCount: 2, relatedItemIds: ["story"] },
        publishedAt: new Date(now - 60_000).toISOString(), sentiment: "supportive" }],
    })) as unknown as Parameters<typeof collectRealFeeds>[3];
    const collected = await collectRealFeeds({ accountId: "test-demo", symbol: "US500",
      comparisonSymbol: "NAS100", horizon: "intraday" }, broker, now, newsReader);
    assert.equal(collected.evidence.fundamentals.health, "OK", JSON.stringify(collected.evidence.fundamentals));
    assert.equal(collected.input.fundamentals?.indexContext?.reportedForwardPe, 19);
    assert.equal(collected.input.fundamentals?.epsTtm, undefined);
    assert.equal(collected.input.fundamentals?.price, 7843.5);
    assert.equal(collected.ready, true, JSON.stringify(collected.evidence));
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
});

test("FactSet's current CY permalink and no-P/E annual forecast are accepted from its public RSS", async () => {
  const currentNow = Date.parse("2026-12-16T20:00:00.000Z");
  const currentUrl = "https://insight.factset.com/sp-500-cy-2026-earnings-preview-analysts-expect-earnings-growth-of-34.4";
  const currentReport = `<p>S&amp;P 500 Earnings Insight.</p>
    <p>The estimated (year-over-year) earnings growth rate for CY 2026 is 34.4%.</p>
    <p>In terms of revenues, the estimated (year-over-year) revenue growth rate for CY 2026 is 13.7%.</p>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => String(input) === "https://insight.factset.com/rss.xml"
    ? new Response(`<rss><channel><item><link>${currentUrl}</link><pubDate>Mon, 14 Dec 2026 17:00:00 GMT</pubDate></item></channel></rss>`)
    : String(input) === currentUrl ? new Response(currentReport)
    : new Response("", { status: 404 });
  try {
    const parsed = await fetchPublicIndexFundamentals("US500", currentNow);
    assert.equal(parsed.observedAt, "2026-12-14T17:00:00.000Z");
    assert.equal(parsed.metrics.expectedEpsGrowthPct, 34.4);
    assert.equal(parsed.metrics.revenueGrowthPct, 13.7);
    assert.equal(parsed.metrics.indexContext?.reportedForwardPe, undefined);
    assert.equal(parsed.metrics.indexContext?.revenueForecastPeriod, "ANNUAL");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
