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
  sourceUrl?: string;
  category?: "FED" | "CPI" | "EMPLOYMENT" | "GDP";
};

export type PublicMacroCalendar = {
  provider: "federal-reserve-calendar" | "bls-release-calendar" | "bea-release-calendar" | "new-york-fed-calendar";
  sourceUrl: string;
  observedAt: string | null;
  events: PublicMacroEvent[];
};

export type SecCompanyFundamentals = {
  provider: "sec-edgar-companyfacts";
  symbol: string;
  cik: string;
  companyName: string;
  sourceUrl: string;
  identitySourceUrl: string;
  observedAt: string;
  filedAt: string;
  periodEnd: string;
  metrics: {
    revenueGrowthPct?: number;
    operatingMarginPct?: number;
  };
  detail: string;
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

export const FEDERAL_RESERVE_CALENDAR_URL = "https://www.federalreserve.gov/json/calendar.json";
export const BLS_RELEASE_CALENDAR_ICS_URL = "https://www.bls.gov/schedule/news_release/bls.ics";
export const SEC_SUBMISSIONS_BASE_URL = "https://data.sec.gov/submissions/";
export const SEC_COMPANY_FACTS_BASE_URL = "https://data.sec.gov/api/xbrl/companyfacts/";

const FED_HOST = "www.federalreserve.gov";
const FED_PATH = "/json/calendar.json";
const PUBLIC_REQUEST_TIMEOUT_MS = 5_000;
const PUBLIC_MAX_BODY_BYTES = 1_000_000;
const SEC_MAX_BODY_BYTES = 12_000_000;
const SEC_REQUEST_TIMEOUT_MS = 10_000;
const GATEWAY_MAX_BODY_BYTES = 100_000;
const DEFAULT_SEC_ISSUER_CIKS: Record<string, string> = {
  AAPL: "0000320193",
  MSFT: "0000789019",
};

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

export async function fetchFixedPublicDocument(
  urlText: string,
  expectedHost: string,
  expectedPath: string,
  accept = "text/html,application/xhtml+xml",
  maxBytes = PUBLIC_MAX_BODY_BYTES,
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
      headers: { accept, "user-agent": "TradingAI-PublicResearch/1.0" },
    });
  } catch {
    throw new ProviderFetchError("Official public calendar could not be fetched over HTTPS.");
  }
  if (response.url && (new URL(response.url).origin !== url.origin
    || new URL(response.url).pathname !== url.pathname || new URL(response.url).search !== url.search)) {
    throw new ProviderFetchError("Public calendar redirected away from its official origin.", "INVALID");
  }
  if (!response.ok) throw new ProviderFetchError(`Official public calendar returned HTTP ${response.status}.`);
  const body = await readLimitedBody(response, maxBytes);
  return { body, lastModified: response.headers.get("last-modified") };
}

async function fetchSecJson(path: string, maxBytes: number): Promise<unknown> {
  if (!path.startsWith("/") || path.includes("..") || path.includes("?") || path.includes("#")) {
    throw new ProviderFetchError("SEC request path is invalid.", "INVALID");
  }
  const url = new URL(path, "https://data.sec.gov");
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(SEC_REQUEST_TIMEOUT_MS),
      redirect: "error",
      headers: {
        accept: "application/json",
        "user-agent": "Trading AI Platform public SEC EDGAR facts reader",
      },
    });
  } catch {
    throw new ProviderFetchError("SEC EDGAR public data endpoint could not be reached over HTTPS.");
  }
  if (response.url && (new URL(response.url).origin !== url.origin
    || new URL(response.url).pathname !== url.pathname || new URL(response.url).search)) {
    throw new ProviderFetchError("SEC EDGAR response redirected away from its fixed public endpoint.", "INVALID");
  }
  if (!response.ok) throw new ProviderFetchError(`SEC EDGAR returned HTTP ${response.status}.`);
  const text = await readLimitedBody(response, maxBytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderFetchError("SEC EDGAR returned malformed JSON.", "INVALID");
  }
}

export async function fetchFederalReserveCalendar(
  now = Date.now(),
  revalidateSchedule = false,
): Promise<PublicMacroCalendar> {
  const { body, lastModified } = await fetchFixedPublicDocument(
    FEDERAL_RESERVE_CALENDAR_URL,
    FED_HOST,
    FED_PATH,
    "application/json",
  );
  if (!revalidateSchedule && (!lastModified || !Number.isFinite(Date.parse(lastModified)))) {
    throw new ProviderFetchError("Federal Reserve calendar response has no valid HTTP Last-Modified timestamp; freshness cannot be established.", "INVALID");
  }
  const observedAt = lastModified && Number.isFinite(Date.parse(lastModified)) ? new Date(lastModified).toISOString() : null;
  if (lastModified && (!observedAt || Date.parse(observedAt) > now + 60_000)) {
    throw new ProviderFetchError("Federal Reserve calendar HTTP Last-Modified timestamp is in the future.", "INVALID");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch {
    throw new ProviderFetchError("Federal Reserve calendar returned malformed JSON.", "INVALID");
  }
  const events = parseFederalReserveCalendarJson(payload);
  if (!events.length) throw new ProviderFetchError("Federal Reserve calendar contained no safely parsed scheduled events.", "INVALID");
  return {
    provider: "federal-reserve-calendar",
    sourceUrl: FEDERAL_RESERVE_CALENDAR_URL,
    observedAt,
    events,
  };
}

export function parseFederalReserveCalendarJson(payload: unknown): PublicMacroEvent[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  const parsed: PublicMacroEvent[] = [];
  for (const entry of events) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.month !== "string" || typeof item.days !== "string"
      || typeof item.time !== "string" || typeof item.title !== "string") continue;
    const monthParts = item.month.match(/^(20\d{2})-(0[1-9]|1[0-2])$/);
    const timeParts = item.time.trim().match(/^(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)$/i);
    if (!monthParts || !timeParts) continue;
    const year = Number(monthParts[1]);
    const month = Number(monthParts[2]) - 1;
    const hour12 = Number(timeParts[1]);
    const minute = Number(timeParts[2]);
    if (hour12 < 1 || hour12 > 12 || minute > 59) continue;
    const suffix = timeParts[3]!.toLowerCase().replaceAll(".", "");
    const hour = hour12 % 12 + (suffix === "pm" ? 12 : 0);
    const title = htmlToText(item.title);
    if (!title) continue;
    for (const dayText of item.days.split(",")) {
      if (!/^\s*\d{1,2}\s*$/.test(dayText)) continue;
      const day = Number(dayText.trim());
      const at = zonedEasternToUtc(year, month, day, hour, minute);
      if (at) parsed.push({ at, title: title.slice(0, 240), timezone: "America/New_York" });
    }
  }
  return [...new Map(parsed.map((event) => [`${event.at}:${event.title}`, event])).values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export async function fetchBlsReleaseCalendar(now = Date.now(), revalidateSchedule = false): Promise<PublicMacroCalendar> {
  const { body, lastModified } = await fetchFixedPublicDocument(
    BLS_RELEASE_CALENDAR_ICS_URL,
    "www.bls.gov",
    "/schedule/news_release/bls.ics",
    "text/calendar",
  );
  if (!revalidateSchedule && (!lastModified || !Number.isFinite(Date.parse(lastModified)))) {
    throw new ProviderFetchError("BLS calendar response has no valid HTTP Last-Modified timestamp; freshness cannot be established.", "INVALID");
  }
  const observedAt = lastModified && Number.isFinite(Date.parse(lastModified)) ? new Date(lastModified).toISOString() : null;
  if (lastModified && (!observedAt || Date.parse(observedAt) > now + 60_000)) {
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
    const separator = startLine.indexOf(":");
    if (separator < 0) continue;
    const parameters = startLine.slice(0, separator).split(";").slice(1);
    if (parameters.some((value) => !/^(?:TZID=(?:US-Eastern|America\/New_York)|VALUE=DATE-TIME)$/i.test(value))) continue;
    const timezone = parameters.find((value) => /^TZID=/i.test(value))?.slice(5);
    const stamp = startLine.slice(separator + 1);
    let at: string | null = null;
    if ((timezone === "US-Eastern" || timezone === "America/New_York") && /^\d{8}T\d{6}$/.test(stamp!)) {
      const year = Number(stamp!.slice(0, 4));
      const month = Number(stamp!.slice(4, 6)) - 1;
      const day = Number(stamp!.slice(6, 8));
      const hour = Number(stamp!.slice(9, 11));
      const minute = Number(stamp!.slice(11, 13));
      if (Number(stamp!.slice(13, 15)) === 0) at = zonedEasternToUtc(year, month, day, hour, minute);
    } else if (!timezone && /^\d{8}T\d{6}Z$/.test(stamp!)) {
      const parsed = Date.parse(`${stamp!.slice(0, 4)}-${stamp!.slice(4, 6)}-${stamp!.slice(6, 8)}T${stamp!.slice(9, 11)}:${stamp!.slice(11, 13)}:${stamp!.slice(13, 15)}Z`);
      if (Number.isFinite(parsed)) {
        const normalized = new Date(parsed).toISOString();
        const expected = `${stamp!.slice(0, 4)}-${stamp!.slice(4, 6)}-${stamp!.slice(6, 8)}T${stamp!.slice(9, 11)}:${stamp!.slice(11, 13)}:${stamp!.slice(13, 15)}.000Z`;
        if (normalized === expected) at = normalized;
      }
    }
    const title = summaryLine.slice("SUMMARY:".length)
      .replace(/\\([,;\\])/g, "$1")
      .replace(/\\n/gi, " ")
      .trim();
    if (at && title) {
      events.push({
        at,
        title: title.slice(0, 240),
        timezone: timezone ? "America/New_York" : "UTC",
      });
    }
  }
  return [...new Map(events.map((event) => [`${event.at}:${event.title}`, event])).values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function zonedEasternToUtc(year: number, month: number, day: number, hour: number, minute: number): string | null {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const wallTime = Date.UTC(year, month, day, hour, minute);
  const date = new Date(wallTime);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // Round-trip both Eastern offsets. Zero matches means a spring DST gap;
  // two matches means an ambiguous fall hour. Neither may be guessed.
  const matches = [-4, -5].map((offset) => new Date(wallTime - offset * 60 * 60_000))
    .filter((candidate) => {
      const parts = formatter.formatToParts(candidate);
      const number = (type: string) => Number(parts.find((part) => part.type === type)?.value);
      return number("year") === year && number("month") === month + 1 && number("day") === day
        && number("hour") === hour && number("minute") === minute;
    });
  return matches.length === 1 ? matches[0]!.toISOString() : null;
}

export function htmlToText(html: string): string {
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

type SecFiling = {
  accession: string;
  form: "10-K" | "10-Q";
  filed: string;
  reportDate: string;
  acceptedAt: string;
};

type SecFactPeriod = {
  value: number;
  start: string;
  end: string;
  fiscalYear: number;
  fiscalPeriod: string;
  form: "10-K" | "10-Q";
  accession: string;
  filed: string;
  acceptedAt: string;
};

function secIssuerCiks(env: NodeJS.ProcessEnv): Record<string, string> {
  const configured = env.FIVE_BRAINS_SEC_ISSUER_MAP?.trim();
  if (!configured) return { ...DEFAULT_SEC_ISSUER_CIKS };
  let parsed: unknown;
  try {
    parsed = JSON.parse(configured) as unknown;
  } catch {
    throw new ProviderFetchError("FIVE_BRAINS_SEC_ISSUER_MAP must be a JSON object of exact ticker-to-CIK strings.", "INVALID");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ProviderFetchError("FIVE_BRAINS_SEC_ISSUER_MAP must be a JSON object of exact ticker-to-CIK strings.", "INVALID");
  }
  const map: Record<string, string> = { ...DEFAULT_SEC_ISSUER_CIKS };
  for (const [ticker, cik] of Object.entries(parsed)) {
    if (!/^[A-Z][A-Z0-9.-]{0,14}$/.test(ticker.toUpperCase()) || typeof cik !== "string"
      || !/^\d{1,10}$/.test(cik)) {
      throw new ProviderFetchError("SEC issuer map entries must use a ticker key and a numeric CIK string.", "INVALID");
    }
    map[ticker.toUpperCase()] = cik.padStart(10, "0");
  }
  return map;
}

function secNameIdentity(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim()
    .replace(/\b(CORPORATION|CORP|INCORPORATED|INC|LIMITED|LTD|COMPANY|CO|PLC)\b/g, "")
    .replace(/\s+/g, " ").trim();
}

function secFilings(submissions: Record<string, unknown>): SecFiling[] {
  const recent = (submissions.filings as Record<string, unknown> | undefined)?.recent;
  if (!recent || typeof recent !== "object" || Array.isArray(recent)) return [];
  const data = recent as Record<string, unknown>;
  const accessions = data.accessionNumber;
  const forms = data.form;
  const filedDates = data.filingDate;
  const reportDates = data.reportDate;
  const accepted = data.acceptanceDateTime;
  if (!Array.isArray(accessions) || !Array.isArray(forms) || !Array.isArray(filedDates)
    || !Array.isArray(reportDates) || !Array.isArray(accepted)) return [];
  const filings: SecFiling[] = [];
  for (let index = 0; index < accessions.length; index++) {
    const accession = accessions[index];
    const form = forms[index];
    const filed = filedDates[index];
    const reportDate = reportDates[index];
    const acceptedAt = accepted[index];
    if (typeof accession !== "string" || !/^\d{10}-\d{2}-\d{6}$/.test(accession)
      || (form !== "10-K" && form !== "10-Q") || typeof filed !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(filed) || typeof reportDate !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(reportDate) || typeof acceptedAt !== "string"
      || !Number.isFinite(Date.parse(acceptedAt))) continue;
    filings.push({ accession, form, filed, reportDate, acceptedAt });
  }
  return filings.sort((a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt));
}

function secFactPeriods(
  facts: Record<string, unknown>,
  tag: string,
  filingByAccession: Map<string, SecFiling>,
): SecFactPeriod[] {
  const usGaap = facts["us-gaap"];
  if (!usGaap || typeof usGaap !== "object" || Array.isArray(usGaap)) return [];
  const fact = (usGaap as Record<string, unknown>)[tag];
  if (!fact || typeof fact !== "object" || Array.isArray(fact)) return [];
  const units = (fact as { units?: unknown }).units;
  if (!units || typeof units !== "object" || Array.isArray(units)) return [];
  const observations = (units as Record<string, unknown>).USD;
  if (!Array.isArray(observations)) return [];
  const periods: SecFactPeriod[] = [];
  for (const observation of observations) {
    if (!observation || typeof observation !== "object" || Array.isArray(observation)) continue;
    const item = observation as Record<string, unknown>;
    const accession = typeof item.accn === "string" ? item.accn : "";
    const filing = filingByAccession.get(accession);
    if (!filing || item.form !== filing.form || item.filed !== filing.filed
      || typeof item.value !== "number" && typeof item.val !== "number") continue;
    const value = typeof item.val === "number" ? item.val : Number(item.value);
    if (!Number.isFinite(value) || typeof item.start !== "string" || typeof item.end !== "string"
      || !/^\d{4}-\d{2}-\d{2}$/.test(item.start) || !/^\d{4}-\d{2}-\d{2}$/.test(item.end)
      || typeof item.fy !== "number" || typeof item.fp !== "string") continue;
    periods.push({
      value,
      start: item.start,
      end: item.end,
      fiscalYear: item.fy,
      fiscalPeriod: item.fp,
      form: filing.form,
      accession,
      filed: filing.filed,
      acceptedAt: filing.acceptedAt,
    });
  }
  return [...new Map(periods.map((item) => [
    `${item.accession}:${item.start}:${item.end}:${item.fiscalYear}:${item.fiscalPeriod}`,
    item,
  ])).values()];
}

function factPeriod(
  periods: SecFactPeriod[],
  predicate: (period: SecFactPeriod) => boolean,
  preferAccession?: string,
): SecFactPeriod | null {
  return periods.filter(predicate).sort((a, b) =>
    Number(b.accession === preferAccession) - Number(a.accession === preferAccession)
    || b.end.localeCompare(a.end)
    || Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt)
    || durationDays(b) - durationDays(a)
  )[0] ?? null;
}

function durationDays(period: SecFactPeriod): number {
  return (Date.parse(`${period.end}T00:00:00Z`) - Date.parse(`${period.start}T00:00:00Z`)) / 86_400_000 + 1;
}

function secMetricSet(
  revenue: SecFactPeriod[],
  operatingIncome: SecFactPeriod[],
  latest: SecFiling,
): { metrics: SecCompanyFundamentals["metrics"]; periodEnd: string } | null {
  const currentRevenue = factPeriod(revenue, (period) =>
    period.accession === latest.accession && period.end === latest.reportDate && period.form === latest.form);
  const currentOperatingIncome = factPeriod(operatingIncome, (period) =>
    period.accession === latest.accession && period.end === latest.reportDate && period.form === latest.form);
  if (!currentRevenue || !currentOperatingIncome || currentRevenue.fiscalYear !== currentOperatingIncome.fiscalYear
    || currentRevenue.fiscalPeriod !== currentOperatingIncome.fiscalPeriod
    || currentRevenue.start !== currentOperatingIncome.start) return null;

  const annualFiling = latest.form === "10-K" && currentRevenue.fiscalPeriod === "FY";
  const currentDuration = durationDays(currentRevenue);
  if (annualFiling && (currentDuration < 320 || currentDuration > 400)) return null;
  if (!annualFiling && (currentDuration < 60 || currentDuration > 310
    || !/^Q[1-3]$/.test(currentRevenue.fiscalPeriod))) return null;

  const comparable = (periods: SecFactPeriod[], fy: number, fp: string, form: "10-K" | "10-Q", annual: boolean) =>
    factPeriod(periods, (period) => period.fiscalYear === fy && period.fiscalPeriod === fp
      && period.form === form && period.end < currentRevenue.end
      && (annual ? durationDays(period) >= 320 && durationDays(period) <= 400
        : Math.abs(durationDays(period) - currentDuration) <= 15));

  let trailingRevenue: number;
  let trailingOperatingIncome: number;
  let priorTrailingRevenue: number | null;
  if (annualFiling) {
    const priorRevenue = comparable(revenue, currentRevenue.fiscalYear - 1, "FY", "10-K", true);
    const priorOperatingIncome = comparable(operatingIncome, currentRevenue.fiscalYear - 1, "FY", "10-K", true);
    if (!priorRevenue || !priorOperatingIncome) return null;
    trailingRevenue = currentRevenue.value;
    trailingOperatingIncome = currentOperatingIncome.value;
    priorTrailingRevenue = priorRevenue.value;
  } else {
    const priorYearRevenue = comparable(revenue, currentRevenue.fiscalYear - 1, currentRevenue.fiscalPeriod, "10-Q", false);
    const priorYearOperating = comparable(operatingIncome, currentRevenue.fiscalYear - 1, currentRevenue.fiscalPeriod, "10-Q", false);
    const priorAnnualRevenue = comparable(revenue, currentRevenue.fiscalYear - 1, "FY", "10-K", true);
    const priorAnnualOperating = comparable(operatingIncome, currentRevenue.fiscalYear - 1, "FY", "10-K", true);
    if (!priorYearRevenue || !priorYearOperating || !priorAnnualRevenue || !priorAnnualOperating) return null;
    trailingRevenue = priorAnnualRevenue.value + currentRevenue.value - priorYearRevenue.value;
    trailingOperatingIncome = priorAnnualOperating.value + currentOperatingIncome.value - priorYearOperating.value;
    const earlierYtdRevenue = factPeriod(revenue, (period) => period.fiscalYear === currentRevenue.fiscalYear - 2
      && period.fiscalPeriod === currentRevenue.fiscalPeriod && period.form === "10-Q"
      && Math.abs(durationDays(period) - currentDuration) <= 15);
    const earlierAnnualRevenue = comparable(revenue, currentRevenue.fiscalYear - 2, "FY", "10-K", true);
    if (earlierYtdRevenue && earlierAnnualRevenue) {
      const previousTtm = earlierAnnualRevenue.value + priorYearRevenue.value - earlierYtdRevenue.value;
      priorTrailingRevenue = previousTtm > 0 ? previousTtm : null;
    } else {
      priorTrailingRevenue = null;
    }
  }
  if (!(trailingRevenue > 0) || !Number.isFinite(trailingOperatingIncome)) return null;
  const metrics: SecCompanyFundamentals["metrics"] = {
    operatingMarginPct: Math.round(trailingOperatingIncome / trailingRevenue * 10_000) / 100,
  };
  if (priorTrailingRevenue !== null && priorTrailingRevenue > 0) {
    metrics.revenueGrowthPct = Math.round((trailingRevenue / priorTrailingRevenue - 1) * 10_000) / 100;
  }
  if (!Object.values(metrics).some((value) => typeof value === "number" && Number.isFinite(value))) return null;
  return { metrics, periodEnd: currentRevenue.end };
}

export async function fetchSecPublicFundamentals(
  symbol: string,
  now = Date.now(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<SecCompanyFundamentals> {
  const ticker = symbol.trim().toUpperCase();
  const cikMap = secIssuerCiks(env);
  const cik = cikMap[ticker];
  if (!/^[A-Z][A-Z0-9.-]{0,14}$/.test(ticker) || !cik) {
    throw new ProviderFetchError(`SEC issuer CIK is not configured for exact ticker ${ticker || "(empty)"}; no issuer mapping was guessed.`);
  }
  const submissionsPath = `/submissions/CIK${cik}.json`;
  const factsPath = `/api/xbrl/companyfacts/CIK${cik}.json`;
  const identitySourceUrl = `${SEC_SUBMISSIONS_BASE_URL}CIK${cik}.json`;
  const sourceUrl = `${SEC_COMPANY_FACTS_BASE_URL}CIK${cik}.json`;
  const submissions = await fetchSecJson(submissionsPath, PUBLIC_MAX_BODY_BYTES);
  if (!submissions || typeof submissions !== "object" || Array.isArray(submissions)) {
    throw new ProviderFetchError("SEC submissions identity document has an invalid shape.", "INVALID");
  }
  const identity = submissions as Record<string, unknown>;
  const submissionsCik = String(identity.cik ?? "").padStart(10, "0");
  const tickers = identity.tickers;
  const submissionsName = typeof identity.name === "string" ? identity.name : "";
  const filings = secFilings(identity);
  if (submissionsCik !== cik || !Array.isArray(tickers)
    || !tickers.some((item) => typeof item === "string" && item.toUpperCase() === ticker)
    || !submissionsName || !filings.length) {
    throw new ProviderFetchError(`SEC submissions did not verify exact ticker ${ticker} and configured CIK ${cik}.`, "INVALID");
  }
  const latestFiling = filings[0]!;
  if (Date.parse(latestFiling.acceptedAt) > now + 60_000) {
    throw new ProviderFetchError("SEC latest company filing has a future acceptance timestamp.", "INVALID");
  }

  const companyFacts = await fetchSecJson(factsPath, SEC_MAX_BODY_BYTES);
  if (!companyFacts || typeof companyFacts !== "object" || Array.isArray(companyFacts)) {
    throw new ProviderFetchError("SEC Company Facts document has an invalid shape.", "INVALID");
  }
  const company = companyFacts as Record<string, unknown>;
  const companyCik = String(company.cik ?? "").padStart(10, "0");
  const companyName = typeof company.entityName === "string" ? company.entityName : "";
  if (companyCik !== cik || !companyName || secNameIdentity(companyName) !== secNameIdentity(submissionsName)) {
    throw new ProviderFetchError("SEC Company Facts identity did not match its verified submissions CIK and issuer name.", "INVALID");
  }
  const factsDocument = company.facts;
  if (!factsDocument || typeof factsDocument !== "object" || Array.isArray(factsDocument)) {
    throw new ProviderFetchError("SEC Company Facts document has no facts object.", "INVALID");
  }
  const filingByAccession = new Map(filings.map((filing) => [filing.accession, filing]));
  const revenue = secFactPeriods(factsDocument as Record<string, unknown>, "RevenueFromContractWithCustomerExcludingAssessedTax", filingByAccession);
  const operatingIncome = secFactPeriods(factsDocument as Record<string, unknown>, "OperatingIncomeLoss", filingByAccession);
  const selected = secMetricSet(revenue, operatingIncome, latestFiling);
  if (!selected) {
    throw new ProviderFetchError("SEC filings do not contain aligned, comparable revenue and operating-income periods for a supported trailing fundamental calculation.");
  }
  return {
    provider: "sec-edgar-companyfacts",
    symbol: ticker,
    cik,
    companyName,
    sourceUrl,
    identitySourceUrl,
    observedAt: latestFiling.acceptedAt,
    filedAt: latestFiling.filed,
    periodEnd: selected.periodEnd,
    metrics: selected.metrics,
    detail: `SEC EDGAR verified ${ticker} (${companyName}, CIK ${cik}) against ${identitySourceUrl}. Fundamentals are derived from reported US-GAAP revenue and operating income in the filing accepted ${latestFiling.acceptedAt}, filed ${latestFiling.filed}, for period ending ${selected.periodEnd}; no forecast, price, valuation multiple, ROE, or debt metric is inferred.`,
  };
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
  if (kind === "macroCalendar" && (requested === undefined || requested === "official-us-public")) {
    return {
      providerId: "official-us-macro-calendar",
       displayName: "Official US macro calendar · Fed / BLS / New York Fed / BEA",
      kind,
      mode: "public",
      configured: true,
      authenticationConfigured: false,
      sourceUrl: FEDERAL_RESERVE_CALENDAR_URL,
       detail: "Owner-authorized official schedule revalidation: Fed, CPI, Employment Situation and national GDP. All four require recently checked future dates, explicit times, timezone and citations. Publisher update timestamps remain separate and may be unknown. This calendar contains no economic results or news sentiment.",
    };
  }
  if (kind === "macroCalendar" && requested === "federal-reserve-public") {
    return {
      providerId: "federal-reserve-calendar",
      displayName: "Federal Reserve public events calendar",
      kind,
      mode: "public",
      configured: true,
      authenticationConfigured: false,
      sourceUrl: FEDERAL_RESERVE_CALENDAR_URL,
      detail: "Fed-only coverage; CPI, employment and GDP are missing, so the verified macro input remains WAIT.",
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
       detail: "Official BLS schedules with owner-authorized runtime revalidation of dates, explicit clocks and timezone. Publisher update is separate and may be unknown; Fed/GDP remain missing under this selection.",
    };
  }
  if (kind === "fundamentals" && (requested === undefined || requested === "sec-edgar-public")) {
    try {
      secIssuerCiks(env);
      return {
        providerId: "sec-edgar-companyfacts",
        displayName: "U.S. SEC EDGAR Company Facts",
        kind,
        mode: "public",
        configured: true,
        authenticationConfigured: false,
        sourceUrl: SEC_COMPANY_FACTS_BASE_URL,
        detail: "Free SEC XBRL filings for explicitly mapped issuers only; every request verifies the exact ticker, CIK and issuer name against SEC submissions. ETF/index metrics are not applicable.",
      };
    } catch (error) {
      return {
        providerId: "sec-edgar-companyfacts",
        displayName: "U.S. SEC EDGAR Company Facts",
        kind,
        mode: "disabled",
        configured: false,
        authenticationConfigured: false,
        sourceUrl: null,
        detail: error instanceof Error ? error.message : "SEC issuer map configuration is invalid.",
      };
    }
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
    displayName: kind === "fundamentals" ? "No selected public fundamentals source" : "No macro calendar provider",
    kind,
    mode: "disabled",
    configured: false,
    authenticationConfigured: false,
    sourceUrl: null,
    detail: kind === "fundamentals"
      ? "No public fundamentals provider is selected. SEC company fundamentals do not describe an ETF or index/CFD, and no index metrics are synthesized."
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