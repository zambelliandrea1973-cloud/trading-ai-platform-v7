import type { BertoMarketSession } from "@workspace/api-zod";
import { getNyseSession } from "./nyseCalendar";
import { getAxiTradingStatus } from "./axi-trading-hours";

// Xetra's regular hours and holiday rules follow the published
// Deutsche Börse cash-market calendar; US cash hours use the shared NYSE rules.
// BERTO 5/6 trade Axi GBPUSD/USTECH, not a US cash-equity session.
const MARKET_BY_BERTO = [
  { number: 1, marketId: "US500", timeZone: "America/New_York" },
  { number: 2, marketId: "US500", timeZone: "America/New_York" },
  { number: 3, marketId: "DAX_XETRA", timeZone: "Europe/Berlin" },
  { number: 4, marketId: "QQQ", timeZone: "America/New_York" },
  { number: 5, marketId: "GBPUSD_FX", timeZone: "America/New_York" },
  { number: 6, marketId: "NASDAQ", timeZone: "America/New_York" },
  { number: 7, marketId: "QQQ", timeZone: "America/New_York" },
  { number: 8, marketId: "USDJPY_FX", timeZone: "America/New_York" },
  { number: 10, marketId: "US500", timeZone: "America/New_York" },
  { number: 11, marketId: "US500", timeZone: "America/New_York" },
] as const;

type MarketStatus = BertoMarketSession["status"];

function localParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  return {
    date,
    minutes: Number(part("hour")) * 60 + Number(part("minute")),
    weekday: new Date(`${date}T00:00:00.000Z`).getUTCDay(),
  };
}

function usEquityStatus(at: Date): MarketStatus {
  const date = localParts(at, "America/New_York").date;
  const calendar = getNyseSession(date);
  if (calendar.state !== "READY") return "UNKNOWN";
  const session = calendar.session;
  if (session.kind === "CLOSED" || !session.openAt || !session.closeAt) return "CLOSED";
  return at.getTime() >= Date.parse(session.openAt) && at.getTime() < Date.parse(session.closeAt)
    ? "OPEN"
    : "CLOSED";
}

function easterSunday(year: number): string {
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
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDays(date: string, offset: number): string {
  const value = new Date(`${date}T12:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function isXetraHoliday(date: string): boolean {
  const year = Number(date.slice(0, 4));
  const easter = easterSunday(year);
  return new Set([
    `${year}-01-01`,
    `${year}-05-01`,
    addDays(easter, -2),
    addDays(easter, 1),
    `${year}-12-24`,
    `${year}-12-25`,
    `${year}-12-31`,
  ]).has(date);
}

function xetraStatus(at: Date): MarketStatus {
  const { date, minutes, weekday } = localParts(at, "Europe/Berlin");
  const year = Number(date.slice(0, 4));
  if (year < 2026 || year > 2032 || date === "2026-12-30") return "UNKNOWN";
  if (weekday === 0 || weekday === 6 || isXetraHoliday(date)) return "CLOSED";
  const open = minutes >= 9 * 60;
  const regularClose = minutes < 17 * 60 + 30;
  return open && regularClose ? "OPEN" : "CLOSED";
}

function forexStatus(at: Date): MarketStatus {
  const { minutes, weekday } = localParts(at, "America/New_York");
  const openMinutes = 17 * 60;
  const open =
    (weekday === 0 && minutes >= openMinutes) ||
    (weekday >= 1 && weekday <= 4) ||
    (weekday === 5 && minutes < openMinutes);
  return open ? "OPEN" : "CLOSED";
}

function getMarketStatus(marketId: (typeof MARKET_BY_BERTO)[number]["marketId"], at: Date): MarketStatus {
  switch (marketId) {
    case "US500":
    case "QQQ":
      return usEquityStatus(at);
    case "NASDAQ":
      return getAxiTradingStatus("USTECH", at);
    case "GBPUSD_FX":
      return getAxiTradingStatus("GBPUSD", at);
    case "DAX_XETRA":
      return xetraStatus(at);
    case "USDJPY_FX":
      return forexStatus(at);
  }
}

export function getBertoMarketSessions(at: Date = new Date()): BertoMarketSession[] {
  if (!Number.isFinite(at.getTime())) throw new Error("Invalid timestamp for BERTO market calendar.");
  const checkedAt = at.toISOString();
  return MARKET_BY_BERTO.map((market) => ({
    ...market,
    // BERTO 10/11 share the Axi US500 CFD calendar, including morning hours.
    // Strategy entry windows remain independent of this display calendar.
    // This is an ordinary-hours calendar, not proof of native H1/quote health.
    status: market.number === 10 || market.number === 11
      ? getAxiTradingStatus("US500", at) : getMarketStatus(market.marketId, at),
    checkedAt,
  }));
}
