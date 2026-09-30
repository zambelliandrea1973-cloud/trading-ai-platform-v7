import assert from "node:assert/strict";
import test from "node:test";
import { collectFiveBrainsFeeds } from "../src/lib/fiveBrainsFeeds";
import { evaluateVerifiedFiveBrainsDemo } from "../src/lib/strategyDemo";
import { fetchNewsSource, snapshotFrom } from "../src/routes/trading";
import type { NormalizedM1Candle } from "../src/lib/broker/contract";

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

test("collector connects native MT5, cited QQQ news, configured macro/fundamentals and bound account", async () => {
  const oldMacro = process.env.FIVE_BRAINS_MACRO_FEED_URL;
  const oldFundamentals = process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
  const originalFetch = globalThis.fetch;
  process.env.FIVE_BRAINS_MACRO_FEED_URL = "https://provider.example/calendar";
  process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL = "https://provider.example/fundamentals";
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    return Response.json(url.pathname === "/calendar"
      ? { symbol: "QQQ", observedAt: new Date(now - 60_000).toISOString(),
        sourceUrl: "https://provider.example/calendar/qqq",
        events: [{ at: new Date(now + 2 * 60 * 60_000).toISOString(), impact: "HIGH" }] }
      : { symbol: "QQQ", observedAt: new Date(now - 60_000).toISOString(),
        sourceUrl: "https://provider.example/fundamentals/qqq",
        metrics: { epsTtm: 5, revenueGrowthPct: 12, operatingMarginPct: 24 } });
  };
  try {
    const news = await fetchNewsSource(source, "en", async () => new Response(rss));
    const broker = {
      getM1Candles: async (request: { symbol: string }) => candles(request.symbol),
      getQuotes: async () => [{ symbol: "QQQ", bid: 103.4, ask: 103.5, timestamp: new Date(now - 10_000).toISOString() }],
      getAccountSnapshot: async () => ({ externalAccountId: "axi-123", balance: 10_000, equity: 10_000, margin: 100, currency: "USD" }),
      getPositions: async () => [],
      getHistory: async () => [],
      getStatus: async () => ({ connected: true }),
    } as unknown as Parameters<typeof collectFiveBrainsFeeds>[1];
    const request = { accountId: "axi-123", symbol: "QQQ", comparisonSymbol: "SPY", horizon: "intraday" as const };
    const newsReader = async () => snapshotFrom(news.items, [news.source], "en");
    const snapshot = await collectFiveBrainsFeeds(request, broker, now, newsReader);
    assert.equal(snapshot.ready, true, JSON.stringify(snapshot.evidence));
    assert.ok(Object.values(snapshot.evidence).every((item) => item.health === "OK" && item.observedAt));
    assert.equal(snapshot.evidence.news.sourceUrl, "https://www.cnbc.com/2026/09/29/qqq-gains.html");
    assert.equal(snapshot.input.statistical?.correlation !== undefined, true);
    assert.equal(evaluateVerifiedFiveBrainsDemo(snapshot).state, "EVALUATED");

    const wrongAccount = await collectFiveBrainsFeeds({ ...request, accountId: "other" }, broker, now, newsReader);
    assert.equal(wrongAccount.ready, false);
    assert.equal(wrongAccount.evidence.account.health, "UNAVAILABLE");
    assert.equal(evaluateVerifiedFiveBrainsDemo(wrongAccount).state, "WAIT");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldMacro === undefined) delete process.env.FIVE_BRAINS_MACRO_FEED_URL;
    else process.env.FIVE_BRAINS_MACRO_FEED_URL = oldMacro;
    if (oldFundamentals === undefined) delete process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL;
    else process.env.FIVE_BRAINS_FUNDAMENTALS_FEED_URL = oldFundamentals;
  }
});