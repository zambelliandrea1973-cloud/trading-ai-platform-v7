export const NYSE_CALENDAR_SUPPORTED_YEARS = {
  first: 2000,
  last: 2027,
} as const;

export type NyseSessionKind = "CLOSED" | "REGULAR" | "HALF_DAY";

export interface NyseSession {
  date: string;
  kind: NyseSessionKind;
  timeZone: "America/New_York";
  openAt?: string;
  closeAt?: string;
  forcedExitAt?: string;
  reason?: string;
}

export type NyseCalendarResult =
  | { state: "READY"; session: NyseSession }
  | { state: "WAIT_DATA"; reason: string; date: string };

const EXCEPTIONAL_CLOSURES = new Set([
  "2001-09-11", "2001-09-12", "2001-09-13", "2001-09-14",
  "2004-06-11",
  "2007-01-02",
  "2012-10-29", "2012-10-30",
  "2018-12-05",
]);

export function getNyseSession(date: string): NyseCalendarResult {
  if (!isDateOnly(date)) {
    return { state: "WAIT_DATA", date, reason: "A valid NYSE calendar date (YYYY-MM-DD) is required." };
  }
  const year = Number(date.slice(0, 4));
  if (year < NYSE_CALENDAR_SUPPORTED_YEARS.first || year > NYSE_CALENDAR_SUPPORTED_YEARS.last) {
    return {
      state: "WAIT_DATA",
      date,
      reason: `NYSE calendar is supported only for ${NYSE_CALENDAR_SUPPORTED_YEARS.first}-${NYSE_CALENDAR_SUPPORTED_YEARS.last}; no session was guessed.`,
    };
  }

  const holiday = fullDayHolidayReason(date);
  if (holiday) {
    return {
      state: "READY",
      session: { date, kind: "CLOSED", timeZone: "America/New_York", reason: holiday },
    };
  }
  if (isWeekend(date)) {
    return {
      state: "READY",
      session: {
        date, kind: "CLOSED", timeZone: "America/New_York",
        reason: "NYSE is closed on weekends.",
      },
    };
  }

  const halfDayReason = halfDayReasonFor(date);
  const kind = halfDayReason ? "HALF_DAY" : "REGULAR";
  const closeTime = kind === "HALF_DAY" ? "13:00" : "16:00";
  const openAt = newYorkTimeToUtc(date, "09:30");
  const closeAt = newYorkTimeToUtc(date, closeTime);
  const forcedExitAt = newYorkTimeToUtc(date, kind === "HALF_DAY" ? "12:55" : "15:55");
  if (!openAt || !closeAt || !forcedExitAt) {
    return { state: "WAIT_DATA", date, reason: "NYSE local session time could not be resolved safely." };
  }
  return {
    state: "READY",
    session: {
      date,
      kind,
      timeZone: "America/New_York",
      openAt,
      closeAt,
      forcedExitAt,
      ...(halfDayReason ? { reason: halfDayReason } : {}),
    },
  };
}

/** Resolve the requested date and the latest actual trading session before it. */
export function resolveNyseSessions(date: string):
  | { state: "READY"; current: NyseSession; previous: NyseSession }
  | { state: "WAIT_DATA"; reason: string; date: string } {
  const currentResult = getNyseSession(date);
  if (currentResult.state !== "READY") return currentResult;
  if (currentResult.session.kind === "CLOSED") {
    return {
      state: "WAIT_DATA",
      date,
      reason: `${date} is not a NYSE trading session (${currentResult.session.reason ?? "closed"}).`,
    };
  }
  let cursor = addDays(date, -1);
  while (Number(cursor.slice(0, 4)) >= NYSE_CALENDAR_SUPPORTED_YEARS.first) {
    const priorResult = getNyseSession(cursor);
    if (priorResult.state !== "READY") return priorResult;
    if (priorResult.session.kind !== "CLOSED") {
      return { state: "READY", current: currentResult.session, previous: priorResult.session };
    }
    cursor = addDays(cursor, -1);
  }
  return {
    state: "WAIT_DATA",
    date,
    reason: `No previous NYSE session is available within supported years ${NYSE_CALENDAR_SUPPORTED_YEARS.first}-${NYSE_CALENDAR_SUPPORTED_YEARS.last}.`,
  };
}

export function nyseCalendarReadInfo(date: string): Record<string, unknown> {
  const result = getNyseSession(date);
  return {
    source: "BUILT_IN_NYSE_RULES",
    timeZone: "America/New_York",
    supportedYears: NYSE_CALENDAR_SUPPORTED_YEARS,
    date,
    state: result.state,
    ...(result.state === "READY" ? { session: result.session } : { reason: result.reason }),
  };
}

export function sessionLastM1At(session: NyseSession): string | undefined {
  if (!session.closeAt) return undefined;
  return new Date(Date.parse(session.closeAt) - 60_000).toISOString();
}

function fullDayHolidayReason(date: string): string | undefined {
  const year = Number(date.slice(0, 4));
  if (EXCEPTIONAL_CLOSURES.has(date)) return "NYSE exceptional closure.";

  const newYear = observedFixedHoliday(year, 1, 1, false);
  const independenceDay = observedFixedHoliday(year, 7, 4, true);
  const christmas = observedFixedHoliday(year, 12, 25, true);
  const holidays = new Map<string, string>([
    [newYear, "New Year's Day."],
    [nthWeekday(year, 1, 1, 3), "Martin Luther King Jr. Day."],
    [nthWeekday(year, 2, 1, 3), "Washington's Birthday."],
    [easterDate(year, -2), "Good Friday."],
    [lastWeekday(year, 5, 1), "Memorial Day."],
    ...(year >= 2022 ? [[observedFixedHoliday(year, 6, 19, true), "Juneteenth National Independence Day."] as [string, string]] : []),
    [independenceDay, "Independence Day."],
    [nthWeekday(year, 9, 1, 1), "Labor Day."],
    [nthWeekday(year, 11, 4, 4), "Thanksgiving Day."],
    [christmas, "Christmas Day."],
  ]);
  return holidays.get(date);
}

function halfDayReasonFor(date: string): string | undefined {
  const year = Number(date.slice(0, 4));
  if (date === addDays(nthWeekday(year, 11, 4, 4), 1)) {
    return "Day after Thanksgiving early close.";
  }
  const independence = observedFixedHoliday(year, 7, 4, true);
  if (date === previousWeekday(independence)) return "NYSE early close before Independence Day.";
  if (date === `${year}-12-24` && !isWeekend(date)) return "Christmas Eve early close.";
  return undefined;
}

function observedFixedHoliday(year: number, month: number, day: number, saturdayObserved: boolean): string {
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  if (weekday === 0) return addDays(date, 1);
  if (weekday === 6 && saturdayObserved) return addDays(date, -1);
  return date;
}

function nthWeekday(year: number, month: number, weekday: number, ordinal: number): string {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const offset = (weekday - new Date(`${first}T00:00:00.000Z`).getUTCDay() + 7) % 7;
  return addDays(first, offset + 7 * (ordinal - 1));
}

function lastWeekday(year: number, month: number, weekday: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const date = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  const offset = (new Date(`${date}T00:00:00.000Z`).getUTCDay() - weekday + 7) % 7;
  return addDays(date, -offset);
}

function easterDate(year: number, offsetDays: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return addDays(date, offsetDays);
}

function previousWeekday(date: string): string {
  let prior = addDays(date, -1);
  while (isWeekend(prior)) prior = addDays(prior, -1);
  return prior;
}

function newYorkTimeToUtc(date: string, time: string): string | undefined {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  if (![year, month, day, hour, minute].every(Number.isFinite)) return undefined;
  const desiredLocalAsUtc = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  let guess = desiredLocalAsUtc;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const get = (name: string) => Number(parts.find((part) => part.type === name)?.value);
    const representedAsUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    const difference = desiredLocalAsUtc - representedAsUtc;
    if (difference === 0) return new Date(guess).toISOString();
    guess += difference;
  }
  return undefined;
}

function addDays(date: string, count: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return day === 0 || day === 6;
}

function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}