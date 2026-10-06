import assert from "node:assert/strict";
import test from "node:test";
import { fetchOfficialMacroCalendar, macroCoverageAt, BEA_RELEASE_CALENDAR_URL } from "../src/lib/fiveBrainsPublicSources";
import { nyFedMonthUrl, parseNyFedCalendar } from "../src/lib/fiveBrainsNyFedCalendar";
import { FEDERAL_RESERVE_CALENDAR_URL } from "../src/lib/fiveBrainsFeedProviders";
import { collectFiveBrainsFeeds, getFiveBrainsFeedReadiness, verifiedCurrentNews } from "../src/lib/fiveBrainsFeeds";
import { createFiveBrainsCycleProvider } from "../src/lib/fiveBrainsCycleProvider";
import { compareNewsPriority, newsEdition } from "../src/lib/newsPriority";
import type { NewsItem } from "../src/routes/trading";

const now = Date.parse("2026-10-06T12:00:00Z");
function page(month: string, day: number, release: "cpi" | "empsit", clock = "08:30") {
  return `<title>Economic Indicators Calendar</title><p>all Eastern Time</p><th>${month} 2026</th>
    <td class="somatdR dirColL"><div>${day}<br/><span><a href="https://www.bls.gov/news.release/${release}.toc.htm">${release === "cpi" ? "Consumer Price Index" : "Employment Situation"}</a><br/>(${clock})<br/></span></div></td>`;
}
function officialResponse(url: string) {
  if (url.includes("bls.gov")) return new Response("", { status: 403 });
  if (url === FEDERAL_RESERVE_CALENDAR_URL) return Response.json({
    events: [{ month: "2026-10", days: "7", time: "2:00 p.m.", title: "FOMC Minutes" }],
  }, { headers: { "last-modified": "Fri, 02 Oct 2026 18:30:12 GMT" } });
  if (url === BEA_RELEASE_CALENDAR_URL) return new Response(
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:GDP (Advance Estimate)\r\nDTSTART:20261029T123000Z\r\nEND:VEVENT\r\nEND:VCALENDAR",
    { headers: { "last-modified": "Mon, 13 Jul 2026 12:09:32 GMT" } });
  if (url === nyFedMonthUrl(2026, 9)) return new Response(page("October", 14, "cpi") + page("October", 2, "empsit"));
  if (url === nyFedMonthUrl(2026, 10)) return new Response(page("November", 6, "empsit"));
  return new Response("", { status: 404 });
}
function report(id: string, title: string, ageMinutes = 5): NewsItem {
  return { id, title, sourceId: id, source: id, canonicalUrl: `https://${id}.example/article`,
    publishedAt: new Date(now - ageMinutes * 60_000).toISOString(), symbols: ["US500"],
    summary: "", analysis: "", theme: "growth", horizon: "short", sentiment: "supportive", relevance: 80,
    verification: { status: "confirmed", sourceCount: 2, relatedItemIds: [`${id}-peer`] } };
}
function pair(item: NewsItem): NewsItem[] {
  return [item, { ...item, id: `${item.id}-peer`, sourceId: `${item.id}-peer`,
    canonicalUrl: `https://${item.id}-peer.example/article`,
    verification: { ...item.verification, relatedItemIds: [item.id] } }];
}

test("NY Fed exact cited month, explicit BLS title and clock preserve DST and reject unsafe substitutes", () => {
  const october = parseNyFedCalendar(page("October", 14, "cpi"), 2026, 9);
  assert.equal(october[0]?.at, "2026-10-14T12:30:00.000Z");
  assert.equal(october[0]?.sourceUrl, nyFedMonthUrl(2026, 9));
  assert.equal(parseNyFedCalendar(page("November", 6, "empsit"), 2026, 10)[0]?.at, "2026-11-06T13:30:00.000Z");
  for (const html of [page("October", 32, "cpi"), page("October", 14, "cpi", "25:30"),
    page("October", 14, "cpi").replace("all Eastern Time", ""),
    page("November", 6, "empsit").replace("Employment Situation", "Initial Claims"),
    page("October", 14, "cpi").replace("(08:30)", ""),
    page("October", 14, "cpi").replace("https://www.bls.gov", "https://impostor.example")]) {
    assert.deepEqual(parseNyFedCalendar(html, 2026, 9), []);
  }
});

test("approved schedule checks use NY Fed after BLS 403 without inventing publisher times; strict policy remains strict", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => officialResponse(String(input));
  try {
    const result = await fetchOfficialMacroCalendar(now, "all", "OFFICIAL_SCHEDULE_RECHECK");
    assert.equal(result.health, "OK");
    assert.equal(result.coverage[1]?.nextEventAt, "2026-10-14T12:30:00.000Z");
    assert.equal(result.coverage[2]?.nextEventAt, "2026-11-06T13:30:00.000Z");
    assert.equal(result.coverage[1]?.observedAt, null);
    assert.equal(result.coverage[2]?.sourceUrl, nyFedMonthUrl(2026, 10));
    assert.equal(result.coverage[3]?.observedAt, "2026-07-13T12:09:32.000Z");
    assert.ok(result.coverage.every(item => item.validationBasis === "OFFICIAL_SCHEDULE_RECHECK"));
    assert.ok(result.events.every(item => !("impact" in item) && !("actual" in item)));
    assert.ok(macroCoverageAt(result.coverage, now + 60_000).every(item => item.health === "STALE"));
    const strict = await fetchOfficialMacroCalendar(now);
    assert.equal(strict.health, "DEGRADED");
    assert.equal(strict.coverage[1]?.health, "UNAVAILABLE");
    assert.equal(strict.coverage[3]?.health, "STALE");
    globalThis.fetch = async input => String(input).includes("newyorkfed.org")
      ? new Response(page("October", 14, "cpi"), { headers: { "last-modified": "Wed, 07 Oct 2026 12:00:00 GMT" } })
      : officialResponse(String(input));
    const invalid = await fetchOfficialMacroCalendar(now, "all", "OFFICIAL_SCHEDULE_RECHECK");
    assert.notEqual(invalid.coverage[1]?.health, "OK");
  } finally { globalThis.fetch = original; }
});

test("actual collector and readiness qualify checked schedules but keep WAIT when news or broker evidence is missing", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => officialResponse(String(input));
  const reject = async () => { throw new Error("no broker"); };
  const broker = { getM1Candles: reject, getQuotes: reject, getAccountSnapshot: reject, getPositions: reject,
    getHistory: reject, getStatus: reject } as unknown as Parameters<typeof collectFiveBrainsFeeds>[1];
  try {
    const snapshot = await collectFiveBrainsFeeds({ accountId: "test", symbol: "CALENDAR-TEST",
      comparisonSymbol: "NAS100", horizon: "intraday" }, broker, now, async () => ({ items: [] }) as never);
    assert.equal(snapshot.evidence.macroCalendar.health, "OK");
    assert.equal(snapshot.evidence.macroCalendar.coverage?.[1]?.observedAt, null);
    assert.equal(snapshot.ready, false);
    assert.equal(snapshot.evidence.news.health, "UNAVAILABLE");
    assert.deepEqual(snapshot.input.macroNews, {});
    assert.equal(getFiveBrainsFeedReadiness("CALENDAR-TEST", now).providers.macroCalendar.health, "OK");
    assert.equal(getFiveBrainsFeedReadiness("CALENDAR-TEST", now + 60_000).providers.macroCalendar.health, "DEGRADED");
  } finally { globalThis.fetch = original; }
});

test("current corroborated flash/preview reports get priority; expired, future, standalone and mismatched previews do not score", () => {
  const flash = report("flash", "Breaking: US500 grows", 10);
  const preview = report("preview", "CPI preview ahead of release", 15);
  const recent = report("recent", "US500 rises", 1);
  const oldFlash = report("oldflash", "Flash US500 rises", 120);
  const accepted = verifiedCurrentNews([...pair(recent), ...pair(oldFlash), ...pair(preview), ...pair(flash)], "US500", now);
  assert.deepEqual(accepted.map(item => item.id), ["flash", "preview", "recent", "oldflash"]);
  assert.ok(compareNewsPriority(flash, recent, now) < 0);
  assert.equal(newsEdition(report("x", "Breaking CPI preview")), "PREVIEW");
  for (const item of [report("expired", "Breaking US500", 361), report("future", "Breaking US500", -1),
    { ...flash, verification: { ...flash.verification, status: "standalone" as const } },
    { ...flash, verification: { ...flash.verification, status: "contradicted" as const } }]) {
    assert.equal(verifiedCurrentNews(pair(item), "US500", now).length, 0);
  }
  const unmatched = pair(preview); unmatched[1]!.title = "CPI result released";
  assert.equal(verifiedCurrentNews(unmatched, "US500", now).length, 0);
  const delayed = pair(flash); delayed[1]!.publishedAt = new Date(now - 180 * 60_000).toISOString();
  assert.equal(verifiedCurrentNews(delayed, "US500", now).length, 0);
  assert.equal(verifiedCurrentNews(pair(flash), "OTHER", now).length, 0);
});

test("cycle macro quality uses schedule verification plus real news publication, keeping unknown calendar publication in evidence", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => officialResponse(String(input));
  try {
    const calendar = await fetchOfficialMacroCalendar(now, "all", "OFFICIAL_SCHEDULE_RECHECK");
    const publication = new Date(now - 5 * 60_000).toISOString();
    const collect = (async () => ({
      ready: true, market: null, input: { horizon: "intraday", macroNews: { score: 70, confidence: 60 } },
      evidence: { macroCalendar: { source: "official-us-macro-calendar", observedAt: calendar.observedAt,
        checkedAt: new Date(now).toISOString(), health: "OK", coverage: calendar.coverage },
        news: { source: "PUBLISHER_RSS", observedAt: publication, checkedAt: publication, health: "OK" },
        technical: { health: "UNAVAILABLE" }, fundamentals: { health: "UNAVAILABLE" },
        statistical: { health: "UNAVAILABLE" }, account: { health: "UNAVAILABLE" } },
    })) as unknown as typeof collectFiveBrainsFeeds;
    const result = await createFiveBrainsCycleProvider(undefined, collect)({
      accountId: "test", symbol: "US500", cycleAt: new Date(now).toISOString(), candles: [],
    } as never);
    assert.ok(result);
    assert.equal(result.qualityInputs?.macroNews?.observedAt, publication);
    assert.equal(result.qualityInputs?.macroNews?.provenance?.publishedAt, publication);
    assert.match(result.qualityInputs?.macroNews?.provenance?.evidence ?? "", /"observedAt":null/);
  } finally { globalThis.fetch = original; }
});
