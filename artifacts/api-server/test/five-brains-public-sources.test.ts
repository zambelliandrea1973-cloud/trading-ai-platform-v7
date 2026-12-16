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
import { collectFiveBrainsFeeds, getFiveBrainsFeedReadiness, refreshActiveFiveBrainsFeeds } from "../src/lib/fiveBrainsFeeds";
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
    assert.equal(new Headers(init?.headers).get("user-agent"), "TradingAI-PublicResearch/1.0");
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

async function withMacroSource(
  fetcher: typeof fetch, run: () => Promise<void>, gateway = false,
) {
  const original = globalThis.fetch;
  const provider = process.env.FIVE_BRAINS_MACRO_PROVIDER;
  const url = process.env.FIVE_BRAINS_MACRO_FEED_URL;
  process.env.FIVE_BRAINS_MACRO_PROVIDER = gateway ? "gateway" : "official-us-public";
  if (gateway) process.env.FIVE_BRAINS_MACRO_FEED_URL = "https://calendar.example/events";
  else delete process.env.FIVE_BRAINS_MACRO_FEED_URL;
  globalThis.fetch = fetcher;
  try { await run(); } finally {
    globalThis.fetch = original;
    if (provider === undefined) delete process.env.FIVE_BRAINS_MACRO_PROVIDER; else process.env.FIVE_BRAINS_MACRO_PROVIDER = provider;
    if (url === undefined) delete process.env.FIVE_BRAINS_MACRO_FEED_URL; else process.env.FIVE_BRAINS_MACRO_FEED_URL = url;
  }
}

function isolatedCollection(symbol: string, at: number, bid: number, onAccountRead = () => {}) {
  const accountId = `account-${symbol}-${bid}`;
  const reject = async () => { throw new Error("history intentionally absent"); };
  const broker = {
    getM1Candles: reject,
    getQuotes: async () => [{ symbol, bid, ask: bid + 1, timestamp: new Date(at).toISOString() }],
    getAccountSnapshot: async () => {
      onAccountRead();
      return {
        externalAccountId: accountId, balance: 1000, equity: 1000, margin: bid, currency: "EUR",
        observedAt: new Date(at).toISOString(), accountEnvironment: "DEMO" as const,
        terminalType: "MT5" as const, accountIdentityVerified: true,
      };
    },
    getPositions: async () => [], getHistory: async () => [], getStatus: async () => ({ connected: true }),
  } as unknown as Parameters<typeof collectFiveBrainsFeeds>[1];
  return collectFiveBrainsFeeds({ accountId, symbol, comparisonSymbol: "SPY", horizon: "intraday" },
    broker, at, async () => ({ items: [] }) as never);
}

const nativeSymbols = ["QQQ", "SPY", "QQQM", "NAS100"];
const officialUrls = [FEDERAL_RESERVE_CALENDAR_URL, BLS_RELEASE_CALENDAR_ICS_URL, BEA_RELEASE_CALENDAR_URL];

test("concurrent assets and periodic refresh share one public calendar while broker context and real source clocks stay isolated", async () => {
  const at = now + 3_600_000;
  const requests = new Map<string, number>();
  let accountReads = 0;
  await withMacroSource(async input => {
    const url = String(input);
    requests.set(url, (requests.get(url) ?? 0) + 1);
    await new Promise<void>(resolve => setImmediate(resolve));
    return publicResponse(url);
  }, async () => {
    const first = await Promise.all(nativeSymbols.map((symbol, i) =>
      isolatedCollection(symbol, at, 100 + i, () => { accountReads++; })));
    assert.deepEqual(officialUrls.map(url => requests.get(url)), [1, 1, 1]);
    assert.equal(accountReads, 4);
    first.forEach((snapshot, i) => {
      assert.equal(snapshot.market?.symbol, nativeSymbols[i]);
      assert.equal(snapshot.market?.bid, 100 + i);
      assert.ok(Math.abs(snapshot.input.safety!.riskScore! - (100 + i) / 10) < 1e-9);
      assert.equal(snapshot.evidence.account.health, "OK");
      assert.equal(snapshot.evidence.macroCalendar.health, "OK");
      assert.equal(snapshot.evidence.macroCalendar.observedAt, "2026-10-05T11:00:00.000Z");
      assert.equal(snapshot.evidence.macroCalendar.checkedAt, new Date(at).toISOString());
    });
    first[0]!.evidence.macroCalendar.coverage![0]!.health = "INVALID";
    const cached = await isolatedCollection("NAS100", at + 5000, 999, () => { accountReads++; });
    assert.equal(cached.market?.bid, 999);
    assert.equal(cached.evidence.macroCalendar.health, "OK");
    assert.equal(cached.evidence.macroCalendar.checkedAt, new Date(at).toISOString());
    assert.ok(cached.evidence.macroCalendar.coverage!.every(item => item.checkedAt === new Date(at).toISOString()));
    await Promise.all([refreshActiveFiveBrainsFeeds(at + 5000), refreshActiveFiveBrainsFeeds(at + 5000)]);
    assert.deepEqual(officialUrls.map(url => requests.get(url)), [1, 1, 1]);
    assert.equal(accountReads, 5); // refresh never reads an account
    const stale = getFiveBrainsFeedReadiness("QQQ", at + 60_001).providers.macroCalendar;
    assert.notEqual(stale.health, "OK");
    assert.ok(stale.coverage!.every(item => item.health === "STALE"));
    await Promise.all(nativeSymbols.map(symbol => isolatedCollection(symbol, at + 60_001, 100)));
    assert.deepEqual(officialUrls.map(url => requests.get(url)), [2, 2, 2]);
    assert.equal(getFiveBrainsFeedReadiness("SPY", at + 60_001).providers.macroCalendar.checkedAt,
      new Date(at + 60_001).toISOString());
  });
});

test("unreachable calendars cache failures briefly, deduplicate retries, recover and never invent publisher observations", async () => {
  const at = now + 2 * 3_600_000;
  const requests = new Map<string, number>();
  let offline = true;
  await withMacroSource(async input => {
    const url = String(input); requests.set(url, (requests.get(url) ?? 0) + 1);
    if (offline) throw new Error("unreachable");
    return publicResponse(url);
  }, async () => {
    const first = await Promise.all(nativeSymbols.map(symbol => isolatedCollection(symbol, at, 100)));
    assert.ok(first.every(snapshot => !snapshot.ready && snapshot.evidence.macroCalendar.health === "UNAVAILABLE"
      && snapshot.evidence.macroCalendar.observedAt === null
      && evaluateVerifiedFiveBrainsDemo(snapshot).state === "WAIT"));
    assert.ok([...requests.values()].every(count => count === 1));
    const count = [...requests.values()].reduce((sum, n) => sum + n, 0);
    const cached = await isolatedCollection("QQQ", at + 9999, 100);
    assert.equal(cached.evidence.macroCalendar.checkedAt, new Date(at).toISOString());
    assert.equal([...requests.values()].reduce((sum, n) => sum + n, 0), count);
    await Promise.all(nativeSymbols.map(symbol => isolatedCollection(symbol, at + 10_000, 100)));
    assert.ok([...requests.values()].every(count => count === 2));
    offline = false;
    const recovered = await Promise.all(nativeSymbols.map(symbol => isolatedCollection(symbol, at + 20_000, 100)));
    assert.ok(recovered.every(snapshot => snapshot.evidence.macroCalendar.health === "OK"
      && snapshot.evidence.macroCalendar.observedAt === "2026-10-05T11:00:00.000Z"));
    assert.deepEqual(officialUrls.map(url => requests.get(url)), [3, 3, 3]);
  });
});

test("a shared partial calendar preserves per-category citations and WAIT across symbols", async () => {
  const at = now + 3 * 3_600_000;
  const requests = new Map<string, number>();
  await withMacroSource(async input => {
    const url = String(input); requests.set(url, (requests.get(url) ?? 0) + 1);
    return url === BEA_RELEASE_CALENDAR_URL ? new Response("", { status: 503 }) : publicResponse(url);
  }, async () => {
    const results = await Promise.all(nativeSymbols.map(symbol => isolatedCollection(symbol, at, 100)));
    assert.deepEqual(officialUrls.map(url => requests.get(url)), [1, 1, 1]);
    results.forEach(snapshot => {
      assert.equal(snapshot.evidence.macroCalendar.health, "DEGRADED");
      assert.equal(snapshot.evidence.macroCalendar.coverage!.find(item => item.category === "GDP")!.health, "UNAVAILABLE");
      assert.equal(snapshot.evidence.macroCalendar.coverage![3]!.sourceUrl, BEA_RELEASE_CALENDAR_URL);
      assert.equal(snapshot.ready, false);
      assert.equal(evaluateVerifiedFiveBrainsDemo(snapshot).state, "WAIT");
    });
  });
});

test("gateway requests coalesce only for the same symbol and never reuse another symbol's events", async () => {
  const at = now + 4 * 3_600_000;
  const requests = new Map<string, number>();
  await withMacroSource(async input => {
    const url = new URL(String(input));
    if (url.hostname !== "calendar.example") return new Response("", { status: 503 });
    const symbol = url.searchParams.get("symbol")!;
    requests.set(symbol, (requests.get(symbol) ?? 0) + 1);
    await new Promise<void>(resolve => setImmediate(resolve));
    return Response.json({ symbol, sourceUrl: url.href, observedAt: new Date(at).toISOString(),
      events: [{ at: new Date(at + (symbol === "QQQ" ? 60 : 120) * 60_000).toISOString(), impact: "HIGH" }] });
  }, async () => {
    const results = await Promise.all(["QQQ", "QQQ", "SPY", "SPY"].map(symbol => isolatedCollection(symbol, at, 100)));
    assert.deepEqual([...requests.entries()].sort(), [["QQQ", 1], ["SPY", 1]]);
    assert.deepEqual(results.map(snapshot => snapshot.input.safety?.minutesToHighImpactEvent), [60, 60, 120, 120]);
  }, true);
});
