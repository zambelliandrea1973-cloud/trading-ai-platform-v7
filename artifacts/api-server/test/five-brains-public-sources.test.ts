import assert from "node:assert/strict";
import test from "node:test";
import {
  BEA_RELEASE_CALENDAR_URL, BLS_CPI_SCHEDULE_URL, BLS_EMPLOYMENT_SCHEDULE_URL,
  fetchBeaReleaseCalendar, fetchOfficialMacroCalendar, parseBeaReleaseCalendar, parseBlsScheduleHtml,
  macroCoverageAt,
} from "../src/lib/fiveBrainsPublicSources";
import {
  BLS_RELEASE_CALENDAR_ICS_URL, FEDERAL_RESERVE_CALENDAR_URL,
  parseBlsReleaseCalendar, zonedEasternToUtc,
} from "../src/lib/fiveBrainsFeedProviders";
import { collectFiveBrainsFeeds, getFiveBrainsFeedReadiness } from "../src/lib/fiveBrainsFeeds";
import { evaluateVerifiedFiveBrainsDemo } from "../src/lib/strategyDemo";

const now = Date.parse("2026-10-05T12:00:00Z");
const modified = "Mon, 05 Oct 2026 11:00:00 GMT";
const event = (title: string, stamp: string) => `BEGIN:VEVENT\r\nSUMMARY:${title}\r\nDTSTART${stamp}\r\nEND:VEVENT`;
const bea = `BEGIN:VCALENDAR\r\n${event("GDP (Advance Estimate)\\, 3rd Quarter 2026", ":20261029T123000Z")}\r\n${event("GDP (Second Estimate)\\, 3rd Quarter 2026", ";VALUE=DATE-TIME:20261125T133000Z")}\r\nEND:VCALENDAR`;
const bls = `BEGIN:VCALENDAR\r\n${event("Consumer Price Index", ";TZID=US-Eastern:20261014T083000")}\r\n${event("Employment Situation", ";TZID=America/New_York:20261106T083000")}\r\nEND:VCALENDAR`;
function table(category: "CPI" | "EMPLOYMENT", rows = [
  ["September 2026", "Oct. 14, 2026", "08:30 AM"],
  ["October 2026", "Nov. 10, 2026", "08:30 AM"],
]) {
  return `<h1>Schedule of Releases for the ${category === "CPI" ? "Consumer Price Index" : "Employment Situation"}</h1>
    <table><tr><th>Reference Month</th><th>Release Date</th><th>Release Time</th></tr>
    ${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
}
function publicResponse(url: string) {
  if (url === FEDERAL_RESERVE_CALENDAR_URL) return new Response(JSON.stringify({
    events: [{ month: "2026-10", days: "7", time: "2:00 p.m.", title: "FOMC Minutes" }],
  }), { headers: { "last-modified": modified } });
  return new Response(url === BLS_RELEASE_CALENDAR_ICS_URL ? bls : url === BEA_RELEASE_CALENDAR_URL ? bea
    : table(url === BLS_CPI_SCHEDULE_URL ? "CPI" : "EMPLOYMENT"), { headers: { "last-modified": modified } });
}

test("BLS HTML release dates, reference periods and explicit clocks are parsed without inventing events", () => {
  const events = parseBlsScheduleHtml(table("CPI"), "CPI");
  assert.deepEqual(events.map((item) => item.at), ["2026-10-14T12:30:00.000Z", "2026-11-10T13:30:00.000Z"]);
  assert.equal(events[0]?.sourceUrl, BLS_CPI_SCHEDULE_URL);
  assert.match(events[0]!.title, /September 2026/);
  assert.equal(events[0]?.category, "CPI");
  assert.equal(events[0]?.timezone, "America/New_York");
  assert.equal(parseBlsScheduleHtml(table("CPI"), "EMPLOYMENT").length, 0);
  for (const [date, time] of [["Feb. 30, 2026", "08:30 AM"], ["Oct. 14, 2026", ""],
    ["Oct. 14, 2026", "25:30 AM"], ["Oct. 14, 2026", "08:99 AM"]]) {
    assert.equal(parseBlsScheduleHtml(table("CPI", [["September 2026", date!, time!]]), "CPI").length, 0);
  }
});

test("BEA accepts national GDP estimate publications and UTC, not state GDP, untimed or malformed dates", () => {
  const events = parseBeaReleaseCalendar(bea);
  assert.deepEqual(events.map((item) => item.at), ["2026-10-29T12:30:00.000Z", "2026-11-25T13:30:00.000Z"]);
  assert.ok(events.every((item) => item.category === "GDP" && item.sourceUrl === BEA_RELEASE_CALENDAR_URL
    && item.timezone === "UTC" && !("impact" in item)));
  for (const block of [
    event("GDP by County, 2025", ":20261202T133000Z"),
    event("Personal Income and Outlays", ":20261029T123000Z"),
    event("GDP (Advance Estimate)", ";VALUE=DATE:20261029"),
    event("GDP (Advance Estimate)", ":20260230T123000Z"),
    event("GDP (Advance Estimate)", ";TZID=Europe/Rome:20261029T083000"),
  ]) assert.deepEqual(parseBeaReleaseCalendar(block), []);
  assert.equal(parseBeaReleaseCalendar(event("Gross Domestic Product\\, 4th Quarter (Advance Estima\r\n te)", ":20260129T133000Z")).length, 1);
});

test("Eastern conversion handles both DST changes, US/Europe mismatch weeks, gaps and repeated hours", () => {
  for (const [month, day, expected] of [
    [2, 6, "2026-03-06T13:30:00.000Z"], [2, 8, "2026-03-08T12:30:00.000Z"],
    [2, 11, "2026-03-11T12:30:00.000Z"], [9, 29, "2026-10-29T12:30:00.000Z"],
    [10, 1, "2026-11-01T13:30:00.000Z"], [10, 6, "2026-11-06T13:30:00.000Z"],
  ] as const) assert.equal(zonedEasternToUtc(2026, month, day, 8, 30), expected);
  assert.equal(zonedEasternToUtc(2026, 2, 8, 2, 30), null);
  assert.equal(zonedEasternToUtc(2026, 10, 1, 1, 30), null);
  assert.equal(parseBlsReleaseCalendar(bls).length, 2);
});

test("complete official coverage retains category citations, individual publisher timestamps and source clocks", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(init?.redirect, "error");
    return publicResponse(String(input));
  };
  try {
    const result = await fetchOfficialMacroCalendar(now);
    assert.equal(result.health, "OK");
    assert.deepEqual(result.coverage.map((item) => item.category), ["FED", "CPI", "EMPLOYMENT", "GDP"]);
    assert.ok(result.coverage.every((item) => item.health === "OK" && item.checkedAt === new Date(now).toISOString()
      && item.observedAt === "2026-10-05T11:00:00.000Z" && item.nextEventAt));
    assert.equal(result.events.length, 5);
    assert.ok(result.events.every((item) => item.sourceUrl && item.category && !("impact" in item)));
    assert.ok(macroCoverageAt(result.coverage, now + 25 * 60 * 60_000).every((item) => item.health === "STALE"));
    assert.equal(macroCoverageAt([{ ...result.coverage[0]!, nextEventAt: new Date(now - 1).toISOString() }], now)[0]?.health, "INVALID");
  } finally { globalThis.fetch = original; }
});

test("BLS ICS HTTP 403 uses only fixed official release tables, preserving partial results when one fails", async () => {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input); requests.push(url);
    if (url === BLS_RELEASE_CALENDAR_ICS_URL || url === BLS_EMPLOYMENT_SCHEDULE_URL) return new Response("", { status: 403 });
    return publicResponse(url);
  };
  try {
    const result = await fetchOfficialMacroCalendar(now);
    assert.equal(result.health, "DEGRADED");
    assert.equal(result.coverage.find((item) => item.category === "CPI")?.health, "OK");
    assert.equal(result.coverage.find((item) => item.category === "CPI")?.sourceUrl, BLS_CPI_SCHEDULE_URL);
    assert.equal(result.coverage.find((item) => item.category === "EMPLOYMENT")?.health, "UNAVAILABLE");
    assert.ok(!result.events.some((item) => item.category === "EMPLOYMENT"));
    assert.match(result.detail, /Partial coverage · WAIT/);
    assert.ok(requests.includes(BLS_CPI_SCHEDULE_URL) && requests.includes(BLS_EMPLOYMENT_SCHEDULE_URL));
  } finally { globalThis.fetch = original; }
});

test("BEA publisher freshness fails closed for absent, future, stale metadata and an exhausted schedule", async () => {
  const original = globalThis.fetch;
  try {
    for (const stamp of [null, "invalid", "Tue, 06 Oct 2026 12:00:00 GMT"]) {
      globalThis.fetch = async () => new Response(bea, { headers: stamp ? { "last-modified": stamp } : {} });
      await assert.rejects(fetchBeaReleaseCalendar(now), /publisher Last-Modified/);
    }
    globalThis.fetch = async (input) => String(input) === BEA_RELEASE_CALENDAR_URL
      ? new Response(bea, { headers: { "last-modified": "Mon, 13 Jul 2026 12:09:32 GMT" } }) : publicResponse(String(input));
    const stale = await fetchOfficialMacroCalendar(now);
    assert.equal(stale.health, "DEGRADED");
    assert.equal(stale.coverage[3]?.health, "STALE");
    assert.equal(stale.coverage[3]?.observedAt, "2026-07-13T12:09:32.000Z");
    assert.equal(stale.events.filter((item) => item.category === "GDP").length, 2);
    globalThis.fetch = async (input) => String(input) === BEA_RELEASE_CALENDAR_URL
      ? new Response(event("GDP (Advance Estimate)", ":20250130T133000Z"), { headers: { "last-modified": modified } })
      : publicResponse(String(input));
    assert.equal((await fetchOfficialMacroCalendar(now)).coverage[3]?.health, "INVALID");
  } finally { globalThis.fetch = original; }
});

test("unreachable official sources remain unavailable, and Fed-only selection is never complete", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error("offline"); };
    const offline = await fetchOfficialMacroCalendar(now);
    assert.equal(offline.health, "UNAVAILABLE");
    assert.equal(offline.events.length, 0);
    assert.equal(offline.observedAt, null);
    assert.ok(offline.coverage.every((item) => item.health === "UNAVAILABLE" && item.observedAt === null));
    globalThis.fetch = async (input) => publicResponse(String(input));
    const fed = await fetchOfficialMacroCalendar(now, "fed");
    assert.equal(fed.health, "DEGRADED");
    assert.equal(fed.coverage.filter((item) => item.health === "OK").length, 1);
  } finally { globalThis.fetch = original; }
});

test("real feed collection and provider readiness expose partial coverage and produce WAIT without safety claims", async () => {
  const original = globalThis.fetch;
  const oldSelection = process.env.FIVE_BRAINS_MACRO_PROVIDER;
  const oldUrl = process.env.FIVE_BRAINS_MACRO_FEED_URL;
  delete process.env.FIVE_BRAINS_MACRO_PROVIDER;
  delete process.env.FIVE_BRAINS_MACRO_FEED_URL;
  globalThis.fetch = async (input) => String(input).includes("bls.gov") ? new Response("", { status: 403 }) : publicResponse(String(input));
  const reject = async () => { throw new Error("broker not used"); };
  const broker = { getM1Candles: reject, getQuotes: reject, getAccountSnapshot: reject, getPositions: reject,
    getHistory: reject, getStatus: reject } as unknown as Parameters<typeof collectFiveBrainsFeeds>[1];
  try {
    const snapshot = await collectFiveBrainsFeeds({ accountId: "test", symbol: "QQQM", comparisonSymbol: "SPY",
      horizon: "intraday" }, broker, now, async () => ({ items: [] }) as never);
    assert.equal(snapshot.evidence.macroCalendar.health, "DEGRADED");
    assert.equal(snapshot.evidence.macroCalendar.coverage?.length, 4);
    assert.equal(snapshot.ready, false);
    assert.equal(snapshot.input.safety?.minutesToHighImpactEvent, undefined);
    assert.equal(evaluateVerifiedFiveBrainsDemo(snapshot).state, "WAIT");
    const readiness = getFiveBrainsFeedReadiness("QQQM", now).providers.macroCalendar;
    assert.equal(readiness.health, "DEGRADED");
    assert.match(readiness.detail, /Partial coverage · WAIT/);
    assert.equal(readiness.coverage?.[3]?.sourceUrl, BEA_RELEASE_CALENDAR_URL);
  } finally {
    globalThis.fetch = original;
    if (oldSelection === undefined) delete process.env.FIVE_BRAINS_MACRO_PROVIDER; else process.env.FIVE_BRAINS_MACRO_PROVIDER = oldSelection;
    if (oldUrl === undefined) delete process.env.FIVE_BRAINS_MACRO_FEED_URL; else process.env.FIVE_BRAINS_MACRO_FEED_URL = oldUrl;
  }
});
