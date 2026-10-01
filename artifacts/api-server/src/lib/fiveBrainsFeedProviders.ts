export type FiveBrainsFeedKind = "macroCalendar" | "fundamentals";
export type ProviderFailureHealth = "INVALID" | "UNAVAILABLE";

export class ProviderFetchError extends Error {
  constructor(message: string, readonly health: ProviderFailureHealth = "UNAVAILABLE") {
    super(message);
    this.name = "ProviderFetchError";
  }
}

export type PublicMacroEvent = {
  at: string;
  title: string;
  timezone: "America/New_York" | "UTC";
};

export type PublicMacroCalendar = {
  provider: "federal-reserve-calendar" | "bls-release-calendar";
  sourceUrl: string;
  observedAt: string;
  events: PublicMacroEvent[];
};

export type ProviderSelection = {
  providerId: string;
  displayName: string;
  kind: FiveBrainsFeedKind;
  mode: "public" | "gateway" | "disabled";
  configured: boolean;
  authenticationConfigured: boolean;
  sourceUrl: string | null;
  detail: string;
};

export const FEDERAL_RESERVE_CALENDAR_URL = "https://www.federalreserve.gov/newsevents/calendar.htm";
export const BLS_RELEASE_CALENDAR_ICS_URL = "https://www.bls.gov/schedule/news_release/bls.ics";

const FED_HOST = "www.federalreserve.gov";
const FED_PATH = "/newsevents/calendar.htm";
const PUBLIC_REQUEST_TIMEOUT_MS = 5_000;
const PUBLIC_MAX_BODY_BYTES = 256_000;
const GATEWAY_MAX_BODY_BYTES = 100_000;

function configuredUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderFetchError("Configured provider URL is invalid.", "INVALID");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash
    || [...url.searchParams.keys()].some((key) => /token|secret|api.?key|auth/i.test(key))) {
    throw new ProviderFetchError("Configured provider URL must be HTTPS and contain no credentials or secret query parameters.", "INVALID");
  }
  return url;
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<string> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    throw new ProviderFetchError("Provider response exceeds the configured body limit.", "INVALID");
  }
  if (!response.body) throw new ProviderFetchError("Provider returned an empty response body.", "INVALID");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new ProviderFetchError("Provider response exceeds the configured body limit.", "INVALID");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(merged);
}

async function fetchFixedPublicDocument(
  urlText: string,
  expectedHost: string,
  expectedPath: string,
  accept = "text/html,application/xhtml+xml",
): Promise<{
  body: string;
  lastModified: string | null;
}> {
  const url = configuredUrl(urlText);
  if (url.hostname !== expectedHost || url.pathname !== expectedPath || url.search) {
    throw new ProviderFetchError("Public provider URL is outside its official fixed endpoint.", "INVALID");
  }
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(PUBLIC_REQUEST_TIMEOUT_MS),
      redirect: "error",
      headers: { accept },
    });
  } catch {
    throw new ProviderFetchError("Official public calendar could not be fetched over HTTPS.");
  }
  if (response.url && (new URL(response.url).origin !== url.origin
    || new URL(response.url).pathname !== url.pathname || new URL(response.url).search !== url.search)) {
    throw new ProviderFetchError("Public calendar redirected away from its official origin.", "INVALID");
  }
  if (!response.ok) throw new ProviderFetchError(`Official public calendar returned HTTP ${response.status}.`);
  const body = await readLimitedBody(response, PUBLIC_MAX_BODY_BYTES);
  return { body, lastModified: response.headers.get("last-modified") };
}

export async function fetchFederalReserveCalendar(
  now = Date.now(),
): Promise<PublicMacroCalendar> {
  const { body } = await fetchFixedPublicDocument(FEDERAL_RESERVE_CALENDAR_URL, FED_HOST, FED_PATH);
  const normalized = htmlToText(body);
  const updatedDate = normalized.match(/\bLast\s+Update\s*:\s*([A-Za-z]+\s+\d{1,2},\s*20\d{2})\b/i)?.[1];
  if (!updatedDate) {
    throw new ProviderFetchError("Federal Reserve calendar has no parseable publisher update date.", "INVALID");
  }
  const parsedDate = new Date(updatedDate);
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.getTime() > now + 60_000) {
    throw new ProviderFetchError("Federal Reserve calendar publisher update date is invalid or in the future.", "INVALID");
  }
  const events = parseFederalReserveCalendarEvents(normalized);
  if (!events.length) throw new ProviderFetchError("Federal Reserve calendar contained no safely parsed scheduled events.", "INVALID");
  return {
    provider: "federal-reserve-calendar",
    sourceUrl: FEDERAL_RESERVE_CALENDAR_URL,
    observedAt: updatedDate,
    events,
  };
}

export async function fetchBlsReleaseCalendar(now = Date.now()): Promise<PublicMacroCalendar> {
  const { body, lastModified } = await fetchFixedPublicDocument(
    BLS_RELEASE_CALENDAR_ICS_URL,
    "www.bls.gov",
    "/schedule/news_release/bls.ics",
    "text/calendar",
  );
  if (!lastModified || !Number.isFinite(Date.parse(lastModified))) {
    throw new ProviderFetchError("BLS calendar response has no valid HTTP Last-Modified timestamp; freshness cannot be established.", "INVALID");
  }
  const observedAt = new Date(lastModified).toISOString();
  if (Date.parse(observedAt) > now + 60_000) {
    throw new ProviderFetchError("BLS calendar HTTP Last-Modified timestamp is in the future.", "INVALID");
  }
  const events = parseBlsReleaseCalendar(body);
  if (!events.length) throw new ProviderFetchError("BLS release calendar contained no safely parsed timed events.", "INVALID");
  return {
    provider: "bls-release-calendar",
    sourceUrl: BLS_RELEASE_CALENDAR_ICS_URL,
    observedAt,
    events,
  };
}

export function parseBlsReleaseCalendar(source: string): PublicMacroEvent[] {
  const unfolded = source.replace(/\r?\n[ \t]/g, "");
  const blocks = unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? [];
  const events: PublicMacroEvent[] = [];
  for (const block of blocks) {
    const startLine = block.split(/\r?\n/).find((line) => /^DTSTART(?:;|:)/i.test(line));
    const summaryLine = block.split(/\r?\n/).find((line) => /^SUMMARY:/i.test(line));
    if (!startLine || !summaryLine) continue;
    const start = startLine.match(/^DTSTART(?:;TZID=([^:;]+))?(?:;[^:]*)?:(.+)$/i);
    if (!start) continue;
    const [_, timezone, stamp] = start;
    let at: string | null = null;
    if (timezone === "US-Eastern" && /^\d{8}T\d{6}$/.test(stamp!)) {
      const year = Number(stamp!.slice(0, 4));
      const month = Number(stamp!.slice(4, 6)) - 1;
      const day = Number(stamp!.slice(6, 8));
      const hour = Number(stamp!.slice(9, 11));
      const minute = Number(stamp!.slice(11, 13));
      if (Number(stamp!.slice(13, 15)) === 0) at = zonedEasternToUtc(year, month, day, hour, minute);
    } else if (!timezone && /^\d{8}T\d{6}Z$/.test(stamp!)) {
      const parsed = Date.parse(`${stamp!.slice(0, 4)}-${stamp!.slice(4, 6)}-${stamp!.slice(6, 8)}T${stamp!.slice(9, 11)}:${stamp!.slice(11, 13)}:${stamp!.slice(13, 15)}Z`);
      if (Number.isFinite(parsed)) at = new Date(parsed).toISOString();
    }
    const title = summaryLine.slice("SUMMARY:".length)
      .replace(/\\([,;\\])/g, "$1")
      .replace(/\\n/gi, " ")
      .trim();
    if (at && title) {
      events.push({
        at,
        title: title.slice(0, 240),
        timezone: timezone === "US-Eastern" ? "America/New_York" : "UTC",
      });
    }
  }
  return [...new Map(events.map((event) => [`${event.at}:${event.title}`, event])).values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function parseFederalReserveCalendarEvents(text: string): PublicMacroEvent[] {
  const monthNames = "January February March April May June July August September October November December".split(" ");
  const monthRegex = new RegExp(`\\b(${monthNames.join("|")})\\s*(20\\d{2})\\b`, "g");
  const viewByMonth = text.indexOf("View Calendar by Month");
  const currentCalendar = viewByMonth < 0 ? text : text.slice(0, viewByMonth);
  const monthMatches = [...currentCalendar.matchAll(monthRegex)];
  const activeMonth = monthMatches.at(-1);
  if (!activeMonth) return [];
  const monthIndex = monthNames.indexOf(activeMonth[1]!);
  const year = Number(activeMonth[2]);
  const sectionStart = activeMonth.index! + activeMonth[0].length;
  const section = currentCalendar.slice(sectionStart);
  const dateMatches = [...section.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)];
  const timeRegex = /\b(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/gi;
  const events: PublicMacroEvent[] = [];
  for (const match of section.matchAll(timeRegex)) {
    const date = dateMatches.filter((item) => item.index! < match.index!).at(-1);
    if (!date) continue;
    const month = Number(date[1]) - 1;
    const day = Number(date[2]);
    const hour12 = Number(match[1]);
    const minute = Number(match[2]);
    if (month !== monthIndex || hour12 < 1 || hour12 > 12 || minute > 59) continue;
    const suffix = match[3]!.toLowerCase().replaceAll(".", "");
    const hour = hour12 % 12 + (suffix === "pm" ? 12 : 0);
    const at = zonedEasternToUtc(year, month, day, hour, minute);
    if (!at) continue;
    const after = section.slice(match.index! + match[0].length);
    const end = after.search(/\b\d{1,2}:\d{2}\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])|\b\d{1,2}\/\d{1,2}\b/i);
    const title = (end < 0 ? after : after.slice(0, end)).replace(/\s+/g, " ").trim()
      .replace(/^(?:Watch Live|Watch|Listen Live)\s*/i, "")
      .slice(0, 240);
    if (!title || /^\W*$/.test(title)) continue;
    events.push({ at, title, timezone: "America/New_York" });
  }
  return [...new Map(events.map((event) => [`${event.at}:${event.title}`, event])).values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

function zonedEasternToUtc(year: number, month: number, day: number, hour: number, minute: number): string | null {
  const wallTime = Date.UTC(year, month, day, hour, minute);
  const date = new Date(wallTime);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "short",
    hour: "numeric",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const zone = parts.find((part) => part.type === "timeZoneName")?.value;
  const offsetMinutes = zone === "EDT" ? -4 * 60 : zone === "EST" ? -5 * 60 : null;
  if (offsetMinutes === null) return null;
  return new Date(wallTime - offsetMinutes * 60_000).toISOString();
}

function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th|\/ul|\/ol|\/section|\/article)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

export function selectFiveBrainsProvider(
  kind: FiveBrainsFeedKind,
  env: NodeJS.ProcessEnv = process.env,
): ProviderSelection {
  const prefix = kind === "macroCalendar" ? "FIVE_BRAINS_MACRO" : "FIVE_BRAINS_FUNDAMENTALS";
  const urlValue = env[`${prefix}_FEED_URL`]?.trim();
  const requested = env[`${prefix}_PROVIDER`]?.trim().toLowerCase();
  const authorization = env[`${prefix}_AUTHORIZATION`]?.trim();
  if (requested === "gateway" || (requested === undefined && urlValue)) {
    if (!urlValue) {
      return {
        providerId: "https-json-gateway",
        displayName: "Configured HTTPS JSON gateway",
        kind,
        mode: "gateway",
        configured: false,
        authenticationConfigured: !!authorization,
        sourceUrl: null,
        detail: "Gateway selected but its server-side HTTPS endpoint is not configured.",
      };
    }
    try {
      const url = configuredUrl(urlValue);
      return {
        providerId: "https-json-gateway",
        displayName: "Configured HTTPS JSON gateway",
        kind,
        mode: "gateway",
        configured: true,
        authenticationConfigured: !!authorization,
        sourceUrl: `${url.origin}${url.pathname}`,
        detail: "A deployment-selected JSON provider is configured; values remain subject to schema, symbol, provenance and freshness validation.",
      };
    } catch (error) {
      return {
        providerId: "https-json-gateway",
        displayName: "Configured HTTPS JSON gateway",
        kind,
        mode: "gateway",
        configured: false,
        authenticationConfigured: !!authorization,
        sourceUrl: null,
        detail: error instanceof Error ? error.message : "Gateway endpoint configuration is invalid.",
      };
    }
  }
  if (kind === "macroCalendar" && (requested === undefined || requested === "federal-reserve-public")) {
    return {
      providerId: "federal-reserve-calendar",
      displayName: "Federal Reserve public events calendar",
      kind,
      mode: "public",
      configured: true,
      authenticationConfigured: false,
      sourceUrl: FEDERAL_RESERVE_CALENDAR_URL,
      detail: "Official US calendar, fetched request-scoped with publisher update-date and event-time validation.",
    };
  }
  if (kind === "macroCalendar" && requested === "bls-public") {
    return {
      providerId: "bls-release-calendar",
      displayName: "Bureau of Labor Statistics public release calendar",
      kind,
      mode: "public",
      configured: true,
      authenticationConfigured: false,
      sourceUrl: BLS_RELEASE_CALENDAR_ICS_URL,
      detail: "Official BLS iCalendar endpoint; event timezone and HTTP publisher Last-Modified are required.",
    };
  }
  if (requested && requested !== "disabled") {
    return {
      providerId: requested,
      displayName: "Unsupported provider selection",
      kind,
      mode: "disabled",
      configured: false,
      authenticationConfigured: false,
      sourceUrl: null,
      detail: "Unknown provider selection; no fallback to another provider is performed.",
    };
  }
  return {
    providerId: "none",
    displayName: kind === "fundamentals" ? "No compatible free public ETF/index fundamentals source" : "No macro calendar provider",
    kind,
    mode: "disabled",
    configured: false,
    authenticationConfigured: false,
    sourceUrl: null,
    detail: kind === "fundamentals"
      ? "No official free public source supplies company-style EPS and fundamentals for QQQ or a US500 index/CFD. No ETF/index metrics are synthesized."
      : "No macro-calendar provider is selected.",
  };
}

export async function fetchJsonGateway(
  kind: FiveBrainsFeedKind,
  symbol: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ payload: unknown; endpoint: URL }> {
  const provider = selectFiveBrainsProvider(kind, env);
  if (provider.mode !== "gateway" || !provider.configured || !provider.sourceUrl) {
    throw new ProviderFetchError(provider.detail, "INVALID");
  }
  const prefix = kind === "macroCalendar" ? "FIVE_BRAINS_MACRO" : "FIVE_BRAINS_FUNDAMENTALS";
  const endpoint = configuredUrl(env[`${prefix}_FEED_URL`]!);
  endpoint.searchParams.set("symbol", symbol);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      signal: AbortSignal.timeout(PUBLIC_REQUEST_TIMEOUT_MS),
      redirect: "error",
      headers: {
        accept: "application/json",
        ...(env[`${prefix}_AUTHORIZATION`]?.trim()
          ? { authorization: env[`${prefix}_AUTHORIZATION`]!.trim() }
          : {}),
      },
    });
  } catch {
    throw new ProviderFetchError("Configured JSON provider could not be reached over HTTPS.");
  }
  if (response.url && (new URL(response.url).origin !== endpoint.origin
    || new URL(response.url).pathname !== endpoint.pathname || new URL(response.url).search !== endpoint.search)) {
    throw new ProviderFetchError("Configured JSON provider redirected away from its configured origin.", "INVALID");
  }
  if (!response.ok) throw new ProviderFetchError(`Configured JSON provider returned HTTP ${response.status}.`);
  const text = await readLimitedBody(response, GATEWAY_MAX_BODY_BYTES);
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    throw new ProviderFetchError("Configured JSON provider returned malformed JSON.", "INVALID");
  }
  return { payload, endpoint };
}