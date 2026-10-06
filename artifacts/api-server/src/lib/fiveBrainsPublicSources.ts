import {
  FEDERAL_RESERVE_CALENDAR_URL,
  ProviderFetchError,
  fetchBlsReleaseCalendar,
  fetchFederalReserveCalendar,
  fetchFixedPublicDocument,
  htmlToText,
  parseBlsReleaseCalendar,
  zonedEasternToUtc,
  type PublicMacroCalendar,
  type PublicMacroEvent,
} from "./fiveBrainsFeedProviders";
import { fetchNyFedCalendars } from "./fiveBrainsNyFedCalendar";

export type CalendarValidation = "PUBLISHER_TIMESTAMP" | "OFFICIAL_SCHEDULE_RECHECK";
export const SCHEDULE_RECHECK_MAX_AGE_MS = 60_000;

export const BEA_RELEASE_CALENDAR_URL = "https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics";
export const BLS_CPI_SCHEDULE_URL = "https://www.bls.gov/schedule/news_release/cpi.htm";
export const BLS_EMPLOYMENT_SCHEDULE_URL = "https://www.bls.gov/schedule/news_release/empsit.htm";
export const MACRO_CATEGORIES = ["FED", "CPI", "EMPLOYMENT", "GDP"] as const;
type Category = typeof MACRO_CATEGORIES[number];
export type MacroCoverage = {
  category: Category;
  health: "OK" | "STALE" | "INVALID" | "UNAVAILABLE";
  sourceUrl: string;
  observedAt: string | null;
  checkedAt: string;
  eventCount: number;
  nextEventAt: string | null;
  detail: string;
  validationBasis?: CalendarValidation;
};
export type OfficialMacroCalendar = {
  sourceUrl: string;
  observedAt: string | null;
  events: PublicMacroEvent[];
  coverage: MacroCoverage[];
  health: "OK" | "DEGRADED" | "UNAVAILABLE";
  detail: string;
};

export function macroCoverageAt(coverage: MacroCoverage[], now: number): MacroCoverage[] {
  return coverage.map((item) => {
    if (item.health !== "OK") return item;
    const checkTime = Date.parse(item.checkedAt);
    if (item.validationBasis === "OFFICIAL_SCHEDULE_RECHECK") {
      if (!Number.isFinite(checkTime) || checkTime > now + 60_000 || now - checkTime >= SCHEDULE_RECHECK_MAX_AGE_MS) {
        return { ...item, health: "STALE", detail: "Official schedule must be fetched and verified again; last check is expired." };
      }
    } else if (!item.observedAt || !Number.isFinite(Date.parse(item.observedAt))
      || Date.parse(item.observedAt) > now + 60_000 || now - Date.parse(item.observedAt) > 24 * 60 * 60_000) {
      return { ...item, health: "STALE", detail: "Publisher timestamp exceeds the 24-hour freshness policy." };
    }
    if (!item.nextEventAt || !Number.isFinite(Date.parse(item.nextEventAt)) || Date.parse(item.nextEventAt) < now
      || Date.parse(item.nextEventAt) > now + 120 * 24 * 60 * 60_000) {
      return { ...item, health: "INVALID", detail: "Upcoming publication must be rechecked after the last cached event." };
    }
    return item;
  });
}

export function describeMacroCoverage(coverage: MacroCoverage[]): string {
  return `${coverage.every((item) => item.health === "OK") ? "Complete coverage" : "Partial coverage · WAIT"} — ${coverage.map((item) =>
    `${item.category}: ${item.health}; validation ${item.validationBasis ?? "PUBLISHER_TIMESTAMP"}; publisher ${item.observedAt ?? "unknown"}; checked ${item.checkedAt}; next ${item.nextEventAt ?? "missing"} (UTC); ${item.sourceUrl}; ${item.detail}`).join(" | ")}. Event timezone: America/New_York or explicit UTC. Scheduled releases are not published results or verified market-moving news.`;
}

// Schedule timestamps are publisher metadata, never the HTTP Date or retrieval time.
function publisherTime(value: string | null, now: number, revalidateSchedule = false): string | null {
  if (!value && revalidateSchedule) return null;
  const timestamp = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp) || timestamp > now + 60_000) {
    throw new ProviderFetchError("Calendar has no valid non-future publisher Last-Modified timestamp.", "INVALID");
  }
  return new Date(timestamp).toISOString();
}

export function parseBeaReleaseCalendar(body: string): PublicMacroEvent[] {
  // BEA publishes DTSTART in UTC. Ignore state/county/industry GDP: these are
  // not substitutes for the national quarterly advance/second/third estimates.
  return parseBlsReleaseCalendar(body).filter((event) =>
    /^(?:GDP|Gross Domestic Product)\s*(?:\(|,)/i.test(event.title)
    && /\b(?:Advance|Second|Third)\s+Estimate\b/i.test(event.title)
    && !/\b(?:by County|by State)\b/i.test(event.title))
    .map((event) => ({ ...event, category: "GDP", sourceUrl: BEA_RELEASE_CALENDAR_URL }));
}

export async function fetchBeaReleaseCalendar(now = Date.now(), revalidateSchedule = false): Promise<PublicMacroCalendar> {
  const url = new URL(BEA_RELEASE_CALENDAR_URL);
  const document = await fetchFixedPublicDocument(url.href, url.hostname, url.pathname, "text/calendar");
  const observedAt = publisherTime(document.lastModified, now, revalidateSchedule);
  const events = parseBeaReleaseCalendar(document.body);
  if (!events.length) throw new ProviderFetchError("BEA calendar contains no timed national GDP estimates.", "INVALID");
  return { provider: "bea-release-calendar", sourceUrl: url.href, observedAt, events };
}

// Fixed official BLS release tables use reference month / release date / release
// time. BLS schedules use Eastern Time, converted with the IANA database.
export function parseBlsScheduleHtml(body: string, category: "CPI" | "EMPLOYMENT"): PublicMacroEvent[] {
  const expectedTitle = category === "CPI" ? "Consumer Price Index" : "Employment Situation";
  const sourceUrl = category === "CPI" ? BLS_CPI_SCHEDULE_URL : BLS_EMPLOYMENT_SCHEDULE_URL;
  if (!htmlToText(body).includes(`Schedule of Releases for the ${expectedTitle}`)) return [];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const events: PublicMacroEvent[] = [];
  for (const table of body.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) ?? []) {
    if (!/Reference Month[\s\S]*Release Date[\s\S]*Release Time/i.test(htmlToText(table))) continue;
    for (const row of table.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) ?? []) {
      const cells = (row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) ?? []).map(htmlToText);
      if (cells.length !== 3) continue;
      const date = cells[1]!.match(/^([A-Za-z]{3})\.?\s+(\d{1,2}),\s*(20\d{2})$/);
      const time = cells[2]!.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
      if (!date || !time || Number(time[1]) < 1 || Number(time[1]) > 12) continue;
      const month = months.indexOf(date[1]!);
      if (month < 0) continue;
      const at = zonedEasternToUtc(Number(date[3]), month, Number(date[2]),
        Number(time[1]) % 12 + (time[3]!.toUpperCase() === "PM" ? 12 : 0), Number(time[2]));
      if (at) events.push({ at, title: `${expectedTitle} · ${cells[0]}`, timezone: "America/New_York", category, sourceUrl });
    }
  }
  return [...new Map(events.map((event) => [`${event.at}:${event.title}`, event])).values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

async function fetchBlsSchedule(category: "CPI" | "EMPLOYMENT", now: number, revalidateSchedule = false): Promise<PublicMacroCalendar> {
  const url = new URL(category === "CPI" ? BLS_CPI_SCHEDULE_URL : BLS_EMPLOYMENT_SCHEDULE_URL);
  const document = await fetchFixedPublicDocument(url.href, url.hostname, url.pathname);
  const observedAt = publisherTime(document.lastModified, now, revalidateSchedule);
  const events = parseBlsScheduleHtml(document.body, category);
  if (!events.length) throw new ProviderFetchError("BLS release table contains no safely parsed timed events.", "INVALID");
  return { provider: "bls-release-calendar", sourceUrl: url.href, observedAt, events };
}

async function blsCalendars(now: number, revalidateSchedule: boolean) {
  let results: PromiseSettledResult<PublicMacroCalendar>[];
  try {
    const calendar = await fetchBlsReleaseCalendar(now, revalidateSchedule);
    // A reachable but incomplete ICS must not hide a valid official table.
    results = await Promise.all((["CPI", "EMPLOYMENT"] as const).map(async (category) => {
      const events = calendar.events.filter((event) => category === "CPI"
        ? /^Consumer Price Index\b/i.test(event.title) : /^Employment Situation\b/i.test(event.title));
      if (!events.some((event) => Date.parse(event.at) >= now && Date.parse(event.at) <= now + 120 * 24 * 60 * 60_000)) {
        return Promise.allSettled([fetchBlsSchedule(category, now, revalidateSchedule)]).then(([result]) => result!);
      }
      return { status: "fulfilled" as const, value: { ...calendar,
        events: events.map((event) => ({ ...event, category, sourceUrl: calendar.sourceUrl })) } };
    }));
  } catch {
    // Explicit official HTML fallback only; never a scrape/search cache or proxy.
    results = await Promise.allSettled([fetchBlsSchedule("CPI", now, revalidateSchedule), fetchBlsSchedule("EMPLOYMENT", now, revalidateSchedule)]);
  }
  if (revalidateSchedule && results.some(result => result.status === "rejected"
    || !result.value.events.some(event => Date.parse(event.at) >= now && Date.parse(event.at) <= now + 120 * 24 * 60 * 60_000))) {
    const alternative = await fetchNyFedCalendars(now);
    results = results.map((result, index) => result.status === "fulfilled"
      && result.value.events.some(event => Date.parse(event.at) >= now && Date.parse(event.at) <= now + 120 * 24 * 60 * 60_000)
      ? result : alternative[index]!);
  }
  return results;
}

export async function fetchOfficialMacroCalendar(
  now = Date.now(),
  selection: "all" | "fed" | "bls" = "all",
  validation: CalendarValidation = "PUBLISHER_TIMESTAMP",
): Promise<OfficialMacroCalendar> {
  const revalidateSchedule = validation === "OFFICIAL_SCHEDULE_RECHECK";
  const missing = (source: string) => Promise.reject(new ProviderFetchError(`${source} not selected; coverage is incomplete.`));
  const [fed, bls, bea] = await Promise.all([
    Promise.allSettled([selection !== "bls" ? fetchFederalReserveCalendar(now, revalidateSchedule) : missing("Fed")]),
    selection !== "fed" ? blsCalendars(now, revalidateSchedule) : Promise.allSettled([missing("CPI"), missing("Employment")]),
    Promise.allSettled([selection === "all" ? fetchBeaReleaseCalendar(now, revalidateSchedule) : missing("GDP")]),
  ]);
  const results = [fed[0]!, bls[0]!, bls[1]!, bea[0]!];
  const defaultUrls = [FEDERAL_RESERVE_CALENDAR_URL, BLS_CPI_SCHEDULE_URL, BLS_EMPLOYMENT_SCHEDULE_URL, BEA_RELEASE_CALENDAR_URL];
  const events: PublicMacroEvent[] = [];
  const coverage = MACRO_CATEGORIES.map((category, index): MacroCoverage => {
    const result = results[index]!;
    const checkedAt = new Date(now).toISOString();
    if (result.status === "rejected") {
      const error = result.reason;
      return { category, health: error instanceof ProviderFetchError ? error.health : "UNAVAILABLE",
        sourceUrl: defaultUrls[index]!, observedAt: null, checkedAt, eventCount: 0, nextEventAt: null,
        validationBasis: validation,
        detail: error instanceof ProviderFetchError ? error.message : "Official source could not be reached." };
    }
    const calendar = result.value as PublicMacroCalendar;
    const cited = calendar.events.map((event) => ({ ...event, category, sourceUrl: event.sourceUrl ?? calendar.sourceUrl }));
    events.push(...cited);
    const upcoming = cited.filter((event) => Date.parse(event.at) >= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const nextEventAt = upcoming[0]?.at ?? null;
    const health = !revalidateSchedule && (!calendar.observedAt || now - Date.parse(calendar.observedAt) > 24 * 60 * 60_000) ? "STALE"
      : !nextEventAt || Date.parse(nextEventAt) > now + 120 * 24 * 60 * 60_000 ? "INVALID" : "OK";
    return { category, health, sourceUrl: calendar.sourceUrl, observedAt: calendar.observedAt,
       checkedAt, eventCount: cited.length, nextEventAt, validationBasis: validation,
      detail: health === "STALE" ? "Publisher timestamp exceeds the 24-hour freshness policy."
        : health === "INVALID" ? "No upcoming timed publication within the 120-day coverage window."
         : `${revalidateSchedule ? "Owner-authorized official schedule verified on retrieval; publisher update remains separate and may be unknown. " : ""}Timed official events verified; no forecast, actual result or impact rating is inferred.` };
  });
  const availableTimes = coverage.flatMap((item) => item.observedAt ? [Date.parse(item.observedAt)] : []);
  const complete = coverage.every((item) => item.health === "OK");
  return {
    sourceUrl: FEDERAL_RESERVE_CALENDAR_URL,
    observedAt: availableTimes.length ? new Date(Math.min(...availableTimes)).toISOString() : null,
    events: events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    coverage,
    health: complete ? "OK" : events.length ? "DEGRADED" : "UNAVAILABLE",
    detail: describeMacroCoverage(coverage),
  };
}
