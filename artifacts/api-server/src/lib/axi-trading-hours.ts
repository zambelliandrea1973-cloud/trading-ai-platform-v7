import { axiOffsetMs } from "./broker/axi-time";

export type AxiTradingStatus = "OPEN" | "CLOSED" | "UNKNOWN";

// Public AxiTrader LLC product schedule, cash indices and major FX:
// https://www.axi.com/int/digital-product-schedule
// Axi states that the trading platform prevails if its account schedule differs.
type AxiProduct = "US500" | "USTECH" | "GER40" | "FX";

const products: Record<string, AxiProduct> = {
  US500: "US500", SPX500: "US500", SP500: "US500",
  NASDAQ: "USTECH", NAS100: "USTECH", US100: "USTECH", USTEC: "USTECH", USTECH: "USTECH",
  DAX: "GER40", DAX40: "GER40", GER40: "GER40", DE40: "GER40",
  GBPUSD: "FX", USDJPY: "FX",
};

const newYorkFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function newYorkClock(at: Date) {
  const parts = newYorkFormatter.formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(value("weekday"));
  return { weekday, minute: Number(value("hour")) * 60 + Number(value("minute")) };
}

function axiServerClock(at: Date) {
  // Axi's documented MT server clock is New York time + seven hours.
  // axiOffsetMs applies the correct US daylight-saving transition.
  const wall = new Date(at.getTime() + axiOffsetMs(at.getTime()));
  return { weekday: wall.getUTCDay(), minute: wall.getUTCHours() * 60 + wall.getUTCMinutes() };
}

function inBreak(minute: number, start: number, end: number) {
  return minute >= start && minute < end;
}

function indexStatus(product: "US500" | "USTECH" | "GER40", at: Date): AxiTradingStatus {
  const { weekday, minute } = newYorkClock(at);
  if (weekday < 0) return "UNKNOWN";
  // Axi cash-index CFDs: Sunday 18:00 to Friday 16:59, New York time.
  if (weekday === 6 || weekday === 0 && minute < 18 * 60 ||
    weekday === 5 && minute >= 16 * 60 + 59) return "CLOSED";
  if (inBreak(minute, 16 * 60 + 15, 16 * 60 + 30) ||
    inBreak(minute, 16 * 60 + 59, 18 * 60) ||
    product === "GER40" && inBreak(minute, 19 * 60, 19 * 60 + 15)) return "CLOSED";
  return "OPEN";
}

function fxStatus(at: Date): AxiTradingStatus {
  const { weekday, minute } = axiServerClock(at);
  // Axi's published major-FX schedule uses MT server time:
  // 00:01 Monday to 23:58 Friday, with a 23:59–00:01 daily break.
  const close = 23 * 60 + (weekday === 5 ? 58 : 59);
  if (weekday < 1 || weekday > 5 || minute < 1 || minute >= close) return "CLOSED";
  return "OPEN";
}

/** Unknown products deliberately stay readable; only verified Axi hours may defer bot reads. */
export function getAxiTradingStatus(symbol: string, at: Date): AxiTradingStatus {
  if (!Number.isFinite(at.getTime())) return "UNKNOWN";
  const product = products[symbol.trim().toUpperCase()];
  if (!product) return "UNKNOWN";
  return product === "FX" ? fxStatus(at) : indexStatus(product, at);
}

/** Closed sessions defer entry-only reads, but never suppress data for an open position. */
export function shouldDeferAxiEntryReads(symbol: string, hasOpenPosition: boolean, at: Date) {
  return !hasOpenPosition && getAxiTradingStatus(symbol, at) === "CLOSED";
}

export function axiClosedSessionReason(symbol: string) {
  return `WAIT_SESSION: sessione Axi chiusa per ${symbol}; letture d’ingresso sospese fino alla riapertura.`;
}
