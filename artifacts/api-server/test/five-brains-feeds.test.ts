import assert from "node:assert/strict";
import test from "node:test";
import { collectFiveBrainsFeeds, getFiveBrainsFeedReadiness } from "../src/lib/fiveBrainsFeeds";
import { evaluateVerifiedFiveBrainsDemo } from "../src/lib/strategyDemo";
import { fetchNewsSource, snapshotFrom } from "../src/routes/trading";
import type { NormalizedM1Candle } from "../src/lib/broker/contract";
import {
  fetchJsonGateway,
  parseBlsReleaseCalendar,
  parseFederalReserveCalendarEvents,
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

test("publisher RSS explicitly identifies QQQ/SPY without treating generic index headlines as ETF news", async () => {
  const result = await fetchNewsSource(source, "en", async () => new Response(rss));
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items[0]?.symbols.filter((symbol) => symbol === "QQQ"), ["QQQ"]);
  assert.deepEqual(result.items[1]?.symbols.filter((symbol) => symbol === "SPY"), ["SPY"]);
  assert.equal(result.items[2]?.symbols.includes("QQQ"), false);
  assert.ok(result.items.every((item) => item.canonicalUrl.startsWith("https://www.cnbc.com/")));
});

test("official Federal Reserve calendar parser preserves Eastern event times without inventing severity", () => {
  const events = parseFederalReserveCalendarEvents(
    "October2026 Thu 10/1 10:00 a.m. Speech - Governor X Wed 10/7 2:00 p.m. FOMC Minutes View Calendar by Month",
  );
  assert.deepEqual(events.map((event) => event.at), ["2026-10-01T14:00:00.000Z", "2026-10-07T18:00:00.000Z"]);
  assert.equal(events[1]?.title, "FOMC Minutes");
  assert.equal("impact" in events[1]!, false);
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
  const noFundamentals = selectFiveBrainsProvider("fundamentals", {});
  assert.equal(publicProviders.providerId, "federal-reserve-calendar");
  assert.equal(publicProviders.configured, true);
  assert.equal(noFundamentals.configured, false);
  assert.match(noFundamentals.detail, /QQQ|index\/CFD/);
  assert.equal(selectFiveBrainsProvider("fundamentals", {
    FIVE_BRAINS_FUNDAMENTALS_PROVIDER: "future-paid-adapter",
  }).configured, false);
  assert.equal(selectFiveBrainsProvider("macroCalendar", { FIVE_BRAINS_MACRO_PROVIDER: "bls-public" }).providerId,
    "bls-release-calendar");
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
      getM1Candles: async (request: { symbol: string }) => candles(request.symbol),
      getQuotes: async (symbols: string[]) => [{ symbol: symbols[0]!, bid: 103.4, ask: 103.5, timestamp: new Date(now - 10_000).toISOString() }],
      getAccountSnapshot: async () => ({ externalAccountId: "axi-123", balance: 10_000, equity: 10_000, margin: 100, currency: "USD" }),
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
    const companyNewsReader = async () => snapshotFrom([companyArticle], [news.source], "en");
    const snapshot = await collectFiveBrainsFeeds(request, broker, now, companyNewsReader);
    assert.equal(snapshot.ready, true, JSON.stringify(snapshot.evidence));
    assert.ok(Object.values(snapshot.evidence).every((item) => item.health === "OK" && item.observedAt));
    assert.equal(snapshot.evidence.news.sourceUrl, "https://www.cnbc.com/2026/09/29/aapl-gains.html");
    assert.equal(snapshot.input.statistical?.correlation !== undefined, true);
    assert.equal(evaluateVerifiedFiveBrainsDemo(snapshot).state, "EVALUATED");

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