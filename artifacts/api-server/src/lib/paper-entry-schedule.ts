import { getAxiTradingStatus } from "./axi-trading-hours";
import { clock, guideClosedDayReason, localUtc } from "./guide-strategies";
import type { GuideMethodId } from "./berto-profiles";
import { BERTO_MAIN_PAPER_ID } from "./berto-profiles";
import { getNyseSession } from "./nyseCalendar";

type EntryWindow = { startAt: Date; endAt: Date };
export type PaperReadDeferral = { wakeAt: Date; reason: string };

const ROME_WINDOWS: Partial<Record<GuideMethodId, readonly [string, string]>> = {
  BERTO_DAX_0910: ["10:00", "15:00"],
  BERTO_GBPUSD_ASIA: ["08:00", "13:00"],
  BERTO_NASDAQ_ASIA: ["09:00", "15:29"],
  BERTO_USDJPY_ASIA: ["09:00", "21:00"],
};
const SCHEDULABLE_GUIDES = new Set<GuideMethodId>([
  "BERTO_DAX_0910", "BERTO_GBPUSD_ASIA", "BERTO_NASDAQ_ASIA",
  "BERTO_USDJPY_ASIA", "BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ",
]);
const MAX_LOOKAHEAD_DAYS = 14;

function addDate(date: string, days: number): string {
  const result = new Date(`${date}T12:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function windowsFor(
  strategyId: string,
  now: Date,
  lookaheadDays = MAX_LOOKAHEAD_DAYS,
): EntryWindow[] | undefined {
  if (strategyId === "BERTO_VARIANT_10") {
    const localDate = clock(now, "Europe/Rome").date;
    const windows: EntryWindow[] = [];
    for (let offset = 0; offset <= lookaheadDays; offset++) {
      const date = addDate(localDate, offset);
      const nyDate = clock(new Date(`${date}T12:00:00.000Z`), "America/New_York").date;
      const session = getNyseSession(nyDate);
      if (session.state !== "READY" || session.session.kind !== "REGULAR") continue;
      const prior = new Date(`${nyDate}T12:00:00.000Z`);
      do { prior.setUTCDate(prior.getUTCDate() - 1); } while ([0, 6].includes(prior.getUTCDay()));
      const priorSession = getNyseSession(prior.toISOString().slice(0, 10));
      if (priorSession.state !== "READY" || priorSession.session.kind !== "REGULAR") continue;
      windows.push({ startAt: new Date(localUtc(date, "08:00")), endAt: new Date(localUtc(date, "22:00")) });
    }
    return windows;
  }

  if (strategyId === "BERTO_VARIANT_2" || strategyId === "BERTO_GOLDEN_SETUP" || strategyId === BERTO_MAIN_PAPER_ID) {
    const nyDate = clock(now, "America/New_York").date;
    const windows: EntryWindow[] = [];
    for (let offset = 0; offset <= lookaheadDays; offset++) {
      const session = getNyseSession(addDate(nyDate, offset));
      if (session.state !== "READY" || session.session.kind === "CLOSED" ||
        !session.session.openAt || !session.session.forcedExitAt) continue;
      // Native BERTO 1 already stops at 21:55 Rome, or the earlier NYSE exit.
      // Scheduling must use that same boundary, not extend its entry session.
      const endAt = strategyId === "BERTO_GOLDEN_SETUP" || strategyId === BERTO_MAIN_PAPER_ID
        ? new Date(Math.min(Date.parse(session.session.forcedExitAt),
          Date.parse(localUtc(session.session.date, "21:55"))))
        : new Date(session.session.forcedExitAt);
      windows.push({ startAt: new Date(session.session.openAt), endAt });
    }
    return windows;
  }

  if (SCHEDULABLE_GUIDES.has(strategyId as GuideMethodId)) {
    const id = strategyId as GuideMethodId;
    if (ROME_WINDOWS[id]) {
      const localDate = clock(now, "Europe/Rome").date;
      const [start, end] = ROME_WINDOWS[id]!;
      const windows: EntryWindow[] = [];
      for (let offset = 0; offset <= lookaheadDays; offset++) {
        const date = addDate(localDate, offset);
        if (guideClosedDayReason(id, date)) continue;
        windows.push({
          startAt: new Date(localUtc(date, start)),
          endAt: new Date(localUtc(date, end)),
        });
      }
      return windows;
    }

    const nyDate = clock(now, "America/New_York").date;
    const windows: EntryWindow[] = [];
    for (let offset = 0; offset <= lookaheadDays; offset++) {
      const session = getNyseSession(addDate(nyDate, offset));
      if (session.state !== "READY" || session.session.kind === "CLOSED" ||
        !session.session.openAt || !session.session.forcedExitAt) continue;
      if (id === "BERTO_STRADDLE_QQQ") {
        windows.push({
          startAt: new Date(session.session.openAt),
          endAt: new Date(Date.parse(session.session.forcedExitAt) - 55 * 60_000),
        });
        continue;
      }
      // Fade has two existing entry intervals: Europe 09:00–14:30 and
      // US 15:30–21:00 (18:00 on an NYSE half-day), all in Rome time.
      const date = session.session.date;
      const usLastEntry = session.session.kind === "HALF_DAY" ? "18:00" : "21:00";
      windows.push(
        { startAt: new Date(localUtc(date, "09:00")), endAt: new Date(localUtc(date, "14:30")) },
        { startAt: new Date(localUtc(date, "15:30")), endAt: new Date(localUtc(date, usLastEntry)) },
      );
    }
    return windows;
  }
  return undefined;
}

function nextAxiOpenAtOrAfter(symbol: string, startAt: Date, endAt: Date): Date | undefined {
  let minute = Math.ceil(startAt.getTime() / 60_000) * 60_000;
  while (minute < endAt.getTime()) {
    if (getAxiTradingStatus(symbol, new Date(minute)) === "OPEN") return new Date(minute);
    minute += 60_000;
  }
  return undefined;
}

/**
 * Park only entry-only PAPER work. Unknown calendars fail open, while a
 * recognized closed Axi session is deferred until the next eligible minute.
 */
export function getPaperReadDeferral(
  strategyId: string,
  symbol: string,
  hasOpenPosition: boolean,
  now: Date,
): PaperReadDeferral | undefined {
  if (hasOpenPosition) return undefined;
  const statusNow = getAxiTradingStatus(symbol, now);
  if (statusNow === "UNKNOWN") return undefined;
  const windows = windowsFor(strategyId, now);

  if (windows === undefined) {
    if (statusNow !== "CLOSED") return undefined;
    const wakeAt = nextAxiOpenAtOrAfter(
      symbol, new Date(now.getTime() + 1), new Date(now.getTime() + MAX_LOOKAHEAD_DAYS * 86400_000),
    );
    return wakeAt ? {
      wakeAt,
      reason: `WAIT_SESSION: sessione Axi chiusa per ${symbol}; prossima lettura dopo la riapertura.`,
    } : undefined;
  }

  for (const window of windows) {
    if (window.endAt.getTime() <= now.getTime()) continue;
    const candidateAt = new Date(Math.max(now.getTime(), window.startAt.getTime()));
    const candidateStatus = getAxiTradingStatus(symbol, candidateAt);
    if (candidateStatus === "UNKNOWN") {
      // Do not suppress a read because an instrument's session is unknown.
      return candidateAt.getTime() > now.getTime() ? {
        wakeAt: candidateAt,
        reason: `WAIT_SESSION: finestra d’ingaggio non ancora aperta per ${strategyId}.`,
      } : undefined;
    }
    if (candidateStatus === "OPEN") {
      if (candidateAt.getTime() > now.getTime()) {
        return {
          wakeAt: candidateAt,
          reason: `WAIT_SESSION: finestra d’ingaggio non ancora aperta per ${strategyId}.`,
        };
      }
      return undefined;
    }
    const wakeAt = nextAxiOpenAtOrAfter(symbol, candidateAt, window.endAt);
    if (wakeAt) {
      return {
        wakeAt,
        reason: `WAIT_SESSION: sessione Axi chiusa per ${symbol}; nuova verifica alla riapertura.`,
      };
    }
  }
  return undefined;
}
