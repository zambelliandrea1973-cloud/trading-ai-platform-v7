import { fetchFixedPublicDocument, htmlToText, ProviderFetchError, zonedEasternToUtc,
  type PublicMacroCalendar, type PublicMacroEvent } from "./fiveBrainsFeedProviders";

const HOST = "www.newyorkfed.org";
const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const SLUGS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
type Category = "CPI" | "EMPLOYMENT";

export function nyFedMonthUrl(year: number, month: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2099 || !Number.isInteger(month) || month < 0 || month > 11) {
    throw new ProviderFetchError("New York Fed month is outside the supported calendar range.", "INVALID");
  }
  return `https://${HOST}/research/calendars/i-${SLUGS[month]}${String(year).slice(-2)}.html`;
}

/** Parse only the cited month's real calendar cells, with explicit BLS links and clocks. */
export function parseNyFedCalendar(body: string, year: number, month: number): PublicMacroEvent[] {
  const text = htmlToText(body);
  if (!/Economic Indicators Calendar/i.test(text) || !text.includes(`${MONTHS[month]} ${year}`)
    || !/\ball Eastern Time\b/i.test(text)) return [];
  const events: PublicMacroEvent[] = [];
  for (const cell of body.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) ?? []) {
    if (!/\bclass=["'][^"']*\bsomatdR\b/i.test(cell)) continue;
    const day = htmlToText(cell).match(/^(\d{1,2})\b/);
    if (!day) continue;
    for (const link of cell.matchAll(/<a\b[^>]*href=["']https:\/\/www\.bls\.gov\/news\.release\/(cpi|empsit)\.toc\.htm["'][^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b|<\/span>|<\/div>|$)/gi)) {
      const category: Category = link[1]!.toLowerCase() === "cpi" ? "CPI" : "EMPLOYMENT";
      const title = htmlToText(link[2]!);
      if (title !== (category === "CPI" ? "Consumer Price Index" : "Employment Situation")) continue;
      const clock = htmlToText(link[3]!).match(/^\((\d{2}):(\d{2})\)/);
      if (!clock) continue;
      const at = zonedEasternToUtc(year, month, Number(day[1]), Number(clock[1]), Number(clock[2]));
      if (at) events.push({ at, title, category, timezone: "America/New_York", sourceUrl: nyFedMonthUrl(year, month) });
    }
  }
  return [...new Map(events.map(event => [`${event.category}:${event.at}`, event])).values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Current and next month cover monthly releases; no guessed clocks or claims-as-NFP substitutions. */
export async function fetchNyFedCalendars(now: number): Promise<PromiseSettledResult<PublicMacroCalendar>[]> {
  const date = new Date(now);
  const pages = await Promise.allSettled([0, 1].map(async offset => {
    const monthDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
    const year = monthDate.getUTCFullYear(), month = monthDate.getUTCMonth();
    const url = new URL(nyFedMonthUrl(year, month));
    const document = await fetchFixedPublicDocument(url.href, HOST, url.pathname);
    const stamp = document.lastModified ? Date.parse(document.lastModified) : NaN;
    if (document.lastModified && (!Number.isFinite(stamp) || stamp > now + 60_000)) {
      throw new ProviderFetchError("New York Fed publisher metadata is invalid or future-dated.", "INVALID");
    }
    const events = parseNyFedCalendar(document.body, year, month);
    if (!events.length) throw new ProviderFetchError("New York Fed page has no safely parsed CPI or Employment Situation events.", "INVALID");
    return { provider: "new-york-fed-calendar" as const, sourceUrl: url.href,
      observedAt: Number.isFinite(stamp) ? new Date(stamp).toISOString() : null, events };
  }));
  return (["CPI", "EMPLOYMENT"] as const).map(category => {
    const candidates = pages.flatMap(page => page.status === "fulfilled" ? [page.value] : [])
      .map(page => ({ ...page, events: page.events.filter(event => event.category === category && Date.parse(event.at) >= now) }))
      .filter(page => page.events.length)
      .sort((a, b) => Date.parse(a.events[0]!.at) - Date.parse(b.events[0]!.at));
    if (candidates[0]) return { status: "fulfilled" as const, value: candidates[0] };
    const failure = pages.find(page => page.status === "rejected") as PromiseRejectedResult | undefined;
    return { status: "rejected" as const, reason: failure?.reason
      ?? new ProviderFetchError(`New York Fed has no upcoming timed ${category} publication in the checked months.`, "INVALID") };
  });
}
