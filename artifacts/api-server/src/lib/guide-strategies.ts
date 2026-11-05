/** Deterministic guide rules. No broker side effects, synthetic fills or backtest returns. */
import { centSuffix } from "./bertoGoldenSetup";
import { GUIDE_METHODS, type GuideMethodId } from "./berto-profiles";

export type GuideBar = { timestamp: string; open: number; high: number; low: number; close: number };
export type GuideBook = {
  date?: string; consumed?: string[]; touched?: Record<string, string>;
  initialBalance?: number; currency?: string; dayEquity?: number; highWater?: number;
  previousBid?: number; previousQuoteAt?: string;
};
export type GuideSignal = {
  key: string; group: string; side: "buy" | "sell"; entry: number; stop: number; tp: number | null;
  kind: "market" | "stop" | "limit"; riskPercent: number; exitAt: string; groupLegs?: number;
  groupDistances?: number[]; groupTarget?: number;
  invalidateAt?: number; oco?: boolean;
};
export type GuideInput = {
  id: GuideMethodId; now: Date; activatedAt: Date; bid: number; ask: number; pip: number;
  balance: number; equity: number; m1: GuideBar[]; m5: GuideBar[]; m15: GuideBar[]; d1: GuideBar[];
  book: GuideBook; qqq?: { high: number; low: number };
  usa?: { openAt: string; exitAt: string; halfDay: boolean };
  hasExposure: boolean;
  closedThrough?: string;
};
export type GuideDecision = {
  book: GuideBook; signals: GuideSignal[]; message: string; exitAt: string;
  trailingDistance: number | null; trailingActivation: number; tickTrailing: boolean;
  waitPhase?: "WAIT_SESSION" | "WAIT_FIRST_CANDLE";
};
export class GuideExpectedWait extends Error {
  constructor(readonly waitPhase: "WAIT_SESSION" | "WAIT_FIRST_CANDLE", message: string) { super(message); }
}
const formatters = new Map<string, Intl.DateTimeFormat>();
export function clock(at: Date | string, zone = "Europe/Rome") {
  let f = formatters.get(zone);
  if (!f) { f = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); formatters.set(zone, f); }
  const text = f.format(new Date(at));
  return { date: text.slice(0, 10), time: text.slice(11, 16) };
}
export function localUtc(date: string, time: string, zone = "Europe/Rome"): string {
  const rough = Date.parse(`${date}T${time}:00Z`);
  for (let offset = -12; offset <= 14; offset++) {
    const candidate = new Date(rough - offset * 3600000);
    const c = clock(candidate, zone);
    if (c.date === date && c.time === time) return candidate.toISOString();
  }
  throw new Error("Orario della strategia non risolvibile.");
}
export function businessExit(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  let days = 0;
  while (days < 2) { d.setUTCDate(d.getUTCDate() + 1); if (![0, 6].includes(d.getUTCDay())) days++; }
  return localUtc(d.toISOString().slice(0, 10), "21:55");
}

/** Calendar exclusions shared by strategy evaluation and the PAPER scheduler. */
export function guideClosedDayReason(id: GuideMethodId, date: string): string | undefined {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  if ([0, 6].includes(weekday)) return "Weekend: nessun nuovo ingresso.";
  if (id !== "BERTO_DAX_0910") return undefined;
  if (["01-01", "12-24", "12-25", "12-26", "12-31"].includes(date.slice(5))) {
    return "Giorno DAX escluso.";
  }
  // Good Friday and Easter Monday, Gregorian calculation.
  const y = Number(date.slice(0, 4)), a = y % 19, b = Math.floor(y / 100), cc = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) -
    Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(cc / 4) - h - cc % 4) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const easter = new Date(Date.UTC(y, month - 1, (h + l - 7 * m + 114) % 31 + 1, 12));
  if ([-2, 1].some(offset =>
    new Date(easter.getTime() + offset * 86400000).toISOString().slice(0, 10) === date)) {
    return "Sessione DAX festiva: nessun nuovo ingresso.";
  }
  return undefined;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: number[]) => {
  const a = [...xs].sort((x, y) => x - y), n = a.length;
  return n % 2 ? a[Math.floor(n / 2)]! : (a[n / 2 - 1]! + a[n / 2]!) / 2;
};
const high = (bars: GuideBar[]) => Math.max(...bars.map(b => b.high));
const low = (bars: GuideBar[]) => Math.min(...bars.map(b => b.low));
const inside = (price: number, lo: number, hi: number) => price >= lo && price <= hi;
const round = (n: number) => Number(n.toFixed(8));
export function assertGuideBars(bars: GuideBar[], now: Date) {
  if (bars.some((b, i) => !Number.isFinite(Date.parse(b.timestamp)) || Date.parse(b.timestamp) > now.getTime() ||
    [b.open, b.high, b.low, b.close].some(v => !Number.isFinite(v) || v <= 0) ||
    b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) ||
    (i > 0 && b.timestamp <= bars[i - 1]!.timestamp))) throw new Error("Candele native della guida non valide.");
}
export function evaluateGuide(input: GuideInput): GuideDecision {
  const x = input, { id, now } = x, method = GUIDE_METHODS[id], c = clock(now);
  if (![x.bid, x.ask, x.pip, x.balance, x.equity].every(v => Number.isFinite(v) && v > 0) || x.ask < x.bid) {
    throw new Error("Prezzo, pip o capitale non verificati.");
  }
  for (const bars of [x.m1, x.d1, x.m5, x.m15]) assertGuideBars(bars, now);
  const date = c.date;
  const book: GuideBook = { ...structuredClone(x.book), date,
    consumed: x.book.date === date ? [...(x.book.consumed ?? [])] : [],
    touched: x.book.date === date ? { ...x.book.touched } : {},
    dayEquity: x.book.date === date ? x.book.dayEquity ?? x.equity : x.equity,
    highWater: Math.max(x.book.highWater ?? x.balance, x.balance),
    previousBid: x.bid, previousQuoteAt: now.toISOString() };
  const earlyFx = date.endsWith("-12-24") || date.endsWith("-12-31");
  let exitAt = localUtc(date, earlyFx && ["BERTO_GBPUSD_ASIA", "BERTO_USDJPY_ASIA"].includes(id) ? "17:55" :
    id === "BERTO_NASDAQ_ASIA" && x.usa?.halfDay ? "18:45" : "21:55");
  if (id === "BERTO_USDJPY_ASIA") exitAt = businessExit(date);
  if (id === "BERTO_STRADDLE_QQQ") exitAt = x.usa?.exitAt ?? now.toISOString();
  const result: GuideDecision = { book, signals: [], exitAt, message: "In attesa delle condizioni della guida.",
    trailingDistance: null, trailingActivation: 0, tickTrailing: id === "BERTO_USDJPY_ASIA" };
  const closed = x.m1.filter(b => Date.parse(b.timestamp) + 60000 <= now.getTime() &&
    (!x.closedThrough || b.timestamp <= x.closedThrough));
  const today = x.m1.filter(b => clock(b.timestamp).date === date);
  const done = (key: string) => book.consumed!.includes(key);
  const consume = (key: string) => { if (!done(key)) book.consumed!.push(key); };
  const recent = (at: string) => Date.parse(at) >= x.activatedAt.getTime() &&
    now.getTime() - Date.parse(at) < 120000;
  if (id === "BERTO_STRADDLE_QQQ" && x.m5.length >= 15) {
    const bs = x.m5.filter(b => Date.parse(b.timestamp) + 300000 <= now.getTime()).slice(-15);
    if (bs.length === 15) result.trailingDistance = 8 * mean(bs.slice(1).map((b, i) =>
      Math.max(b.high - b.low, Math.abs(b.high - bs[i]!.close), Math.abs(b.low - bs[i]!.close))));
  }
  if (id === "BERTO_DAX_0910") {
    if (x.d1.length < 20) throw new Error("Servono 20 D1 chiuse per lo stop DAX.");
    const atr = mean(x.d1.slice(-20).map(b => b.high - b.low));
    result.trailingDistance = 0.3 * atr; result.trailingActivation = 0.3 * atr;
  }
  const closedDayReason = guideClosedDayReason(id, date);
  if (closedDayReason) { result.waitPhase = "WAIT_SESSION"; result.message = closedDayReason; return result; }
  if (!["BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ"].includes(id)) {
    const dax = id === "BERTO_DAX_0910";
    const berto5 = id === "BERTO_GBPUSD_ASIA";
    const range = today.filter(b => {
      const t = clock(b.timestamp).time;
      return t >= (dax ? "09:00" : "00:00") && t < (dax ? "10:00" : berto5 ? "08:00" : "09:00");
    });
    const start = dax ? "10:00" : berto5 ? "08:00" : "09:00";
    const end = dax ? "15:00" : berto5 ? "13:00" : id === "BERTO_NASDAQ_ASIA" ? "15:29" : "21:00";
    if (c.time < start) {
      result.waitPhase = "WAIT_SESSION"; result.message = `In attesa della finestra operativa delle ${start} (ora italiana).`; return result;
    }
    // Reporting only: keep all existing range/filter checks and ledger effects.
    if (c.time >= end) result.waitPhase = "WAIT_SESSION";
    if (range.length < (dax ? 60 : 324)) throw new Error("Range della guida incompleto: nessun ingresso.");
    const hi = high(range), lo = low(range), middle = (hi + lo) / 2;
    if (dax) {
      const byDate = new Map<string, GuideBar[]>();
      for (const b of x.m15) { const k = clock(b.timestamp); if (k.date < date && k.time >= "09:00" && k.time < "10:00") {
        const g = byDate.get(k.date) ?? []; g.push(b); byDate.set(k.date, g);
      } }
      const ranges = [...byDate.entries()].sort().filter(([, bs]) => bs.length === 4).slice(-20).map(([, bs]) => high(bs) - low(bs));
      if (ranges.length < 10) throw new Error("Mediana DAX: servono almeno 10 range storici completi.");
      if (hi - lo >= 1.2 * median(ranges) - 1e-8) { consume("day"); result.message = "Range DAX troppo ampio."; return result; }
    }
    const opening = today.find(b => clock(b.timestamp).time === start);
    if (!opening) {
      if (now.getTime() < Date.parse(localUtc(date, start)) + 60000) {
        throw new GuideExpectedWait("WAIT_FIRST_CANDLE", "In attesa della prima candela M1 chiusa.");
      }
      throw new Error("Candela di apertura del range non ancora disponibile.");
    }
    if (!inside(opening.open, lo, hi)) { consume("day"); result.message = "Apertura fuori dal range: giornata esclusa."; return result; }
    let allowed: "buy" | "sell" | null = null;
    if (["BERTO_GBPUSD_ASIA", "BERTO_NASDAQ_ASIA"].includes(id)) {
      if (x.d1.length < 20) throw new Error("Servono 20 D1 chiuse per il filtro SMA20.");
      const last = x.d1.at(-1)!, sma = mean(x.d1.slice(-20).map(b => b.close));
      allowed = last.close > sma && (id !== "BERTO_GBPUSD_ASIA" || last.close > last.open) ? "buy" :
        last.close < sma && (id !== "BERTO_GBPUSD_ASIA" || last.close < last.open) ? "sell" : null;
      if (!allowed) { consume("day"); result.message = "Filtro giornaliero: nessuna direzione consentita."; return result; }
    }
    const buffer = id === "BERTO_GBPUSD_ASIA" ? 3 * x.pip : 0;
    const upper = hi + buffer, lower = lo - buffer;
    const candidates = closed.filter(b => clock(b.timestamp).date === date && clock(b.timestamp).time >= start && clock(b.timestamp).time < end);
    const first = candidates.find(b => b.high > upper || b.low < lower);
    const buyHit = first ? first.high > upper : x.bid > upper, sellHit = first ? first.low < lower : x.bid < lower;
    if (!buyHit && !sellHit) return result;
    if (buyHit && sellHit) { consume("day"); result.message = "Prima rottura intraminuto ambigua: nessun ingresso."; return result; }
    const side = buyHit ? "buy" : "sell";
    if ((allowed && allowed !== side) || (first && !recent(first.timestamp))) consume("day");
    if (c.time >= end) {
      result.waitPhase = "WAIT_SESSION"; result.message = "Finestra dei nuovi ingressi terminata per oggi."; return result;
    }
    if (done("day") || x.hasExposure) return result;
    const entry = side === "buy" ? upper : lower, sign = side === "buy" ? 1 : -1;
    const stop = dax ? entry - sign * result.trailingActivation / 1.5 : middle;
    const risk = Math.abs(entry - stop);
    if ((id === "BERTO_NASDAQ_ASIA" && risk < 4.5) || (id === "BERTO_USDJPY_ASIA" && risk < 2.4 * x.pip)) {
      consume("day"); result.message = "Stop inferiore al minimo della guida."; return result;
    }
    if (id === "BERTO_NASDAQ_ASIA") result.trailingDistance = 2 * risk;
    if (id === "BERTO_USDJPY_ASIA") result.trailingDistance = 3 * risk;
    result.signals.push({ key: `${date}:day`, group: `${date}:day`, side, entry: round(entry), stop: round(stop), tp: null,
      kind: "market", riskPercent: method.risk, exitAt });
    consume("day");
    return result;
  }
  if (!x.qqq || !x.usa) throw new Error("Sessione USA o dati QQQ del giorno precedente non verificati.");
  const fade = id === "BERTO_FADE_QQQ", euro = fade && c.time >= "09:00" && c.time < "15:30";
  const start = euro ? localUtc(date, "09:00") : fade ? localUtc(date, "15:30") : x.usa.openAt;
  const end = fade ? localUtc(date, euro ? "15:30" : x.usa.halfDay ? "19:00" : "22:00") : x.usa.exitAt;
  result.exitAt = end;
  const lastEntry = fade ? new Date(Date.parse(end) - 3600000).toISOString() :
    new Date(Date.parse(end) - 55 * 60000).toISOString();
  if (now.getTime() < Date.parse(start) || now.getTime() >= Date.parse(lastEntry)) {
    result.waitPhase = "WAIT_SESSION";
    result.message = now.getTime() < Date.parse(start) ? "In attesa dell'apertura della sessione operativa."
      : "Finestra dei nuovi ingressi terminata per oggi.";
    return result;
  }
  if (fade && x.equity <= book.dayEquity! * 0.955) { result.message = "Stop giornaliero equity −4.5%: nessun nuovo ingresso."; return result; }
  const session = closed.filter(b => b.timestamp >= start && b.timestamp < end);
  const opening = x.m1.find(b => b.timestamp === start);
  if (!opening) {
    if (now.getTime() < Date.parse(start) + 60000) {
      throw new GuideExpectedWait("WAIT_FIRST_CANDLE", "In attesa della prima candela M1 chiusa.");
    }
    throw new Error("Apertura della sessione non verificata.");
  }
  const suffixes = [...new Set([centSuffix(x.qqq.high), centSuffix(x.qqq.low)])];
  const levels: number[] = [];
  const anchor = Math.floor(opening.open / 100) * 100;
  const sessionMin = Math.min(x.bid, low(session.length ? session : [opening]));
  const sessionMax = Math.max(x.bid, high(session.length ? session : [opening]));
  for (let base = Math.floor(sessionMin / 100) * 100 - 100; base <= Math.ceil(sessionMax / 100) * 100 + 100; base += 100) {
    for (const suffix of suffixes) levels.push(base + suffix);
  }
  void anchor;
  let allowed = new Set<"buy" | "sell">(["buy", "sell"]);
  if (!fade) {
    if (x.d1.length < 50 || !result.trailingDistance) throw new Error("SMA50 D1 o ATR14 M5 non disponibili.");
    const sma = mean(x.d1.slice(-50).map(b => b.close)), close = x.d1.at(-1)!.close;
    if (close > sma * 1.03) allowed.delete("buy");
    if (close < sma * 0.97) allowed.delete("sell");
    const preStart = localUtc(clock(now, "America/New_York").date, "04:00", "America/New_York");
    const pre = closed.filter(b => b.timestamp >= preStart && b.timestamp < x.usa!.openAt);
    if (pre.length >= 200) {
      const span = high(pre) - low(pre);
      if (span <= 0) throw new Error("Premarket senza ampiezza verificabile.");
      const pos = (opening.open - low(pre)) / span;
      if (Math.abs(pos - 0.5) < 1e-10) { result.message = "Metà premarket: regola della guida contraddittoria, nessun ingresso."; return result; }
      allowed.delete(pos > 0.5 ? "sell" : "buy");
    }
    if (!allowed.size) { result.message = "Filtri trend e premarket in conflitto."; return result; }
  }
  const night = closed.filter(b => clock(b.timestamp).date === date && clock(b.timestamp).time < "09:00");
  if (euro && night.length < 200) throw new Error("Range notturno Fade incompleto.");
  for (const level of levels) {
    const key = `${date}:${euro ? "EU" : "US"}:${level}`;
    if (done(key)) continue;
    if ((euro && inside(level, low(night), high(night))) || (fade && !euro && Math.abs(level - opening.open) <= 10)) { consume(key); continue; }
    const touchIndex = session.findIndex(b => b.low <= level && b.high >= level);
    const tickCross = x.book.previousBid !== undefined && x.book.previousQuoteAt !== undefined &&
      now.getTime() - Date.parse(x.book.previousQuoteAt) <= 15000 &&
      Math.min(x.bid, x.book.previousBid) <= level && Math.max(x.bid, x.book.previousBid) >= level;
    const touch = touchIndex >= 0 ? session[touchIndex] : tickCross ? {
      timestamp: new Date(Math.floor(now.getTime() / 60000) * 60000).toISOString(),
      open: x.bid, high: x.bid, low: x.bid, close: x.bid,
    } : undefined;
    if (!touch) continue;
    if (touch.timestamp === start || !recent(touch.timestamp)) { consume(key); continue; }
    book.touched![key] ??= touch.timestamp;
    const before = closed.filter(b => b.timestamp < touch.timestamp).slice(-15);
    if (before.length < 15) throw new Error("Impulso Fade non verificabile.");
    if (fade) {
      const startPrice = before[0]!.close, finish = before.at(-1)!.close;
      const move = finish - startPrice, side = move > 0 ? "sell" : "buy";
      let extreme = startPrice, retrace = 0;
      for (const b of before) { extreme = move > 0 ? Math.max(extreme, b.high) : Math.min(extreme, b.low);
        retrace = Math.max(retrace, move > 0 ? extreme - b.low : b.high - extreme); }
      const delta = Math.abs(move);
      if (delta < 10 || delta / startPrice * 100 < 0.35 || retrace > delta / 2) { consume(key); continue; }
      const neighbor = levels.find(l => l !== level && Math.abs(l - level) <= 10);
      if (neighbor !== undefined && ((side === "buy" && level > neighbor) || (side === "sell" && level < neighbor))) { consume(key); continue; }
      const sign = side === "buy" ? 1 : -1, euLong = euro && side === "buy";
      const entry = level - (euLong ? 10 : 0);
      result.signals.push({ key, group: key, side, entry, stop: level - sign * (euLong ? 27.5 : 17.5),
        tp: entry + sign * (euLong ? 4 : 6), kind: euLong ? "limit" : "market",
        riskPercent: x.balance < book.highWater! * 0.9 ? 1.5 : 3, exitAt: end,
        groupLegs: 3, groupDistances: [17.5, 12.5, 7.5], groupTarget: entry });
      consume(key);
      break;
    } else {
      const after = closed.filter(b => b.timestamp >= touch.timestamp);
      const invalid = [...allowed].some(side => {
        const other = side === "buy" ? level - 4 : level + 4;
        return !allowed.has(side === "buy" ? "sell" : "buy") &&
          after.some(b => side === "buy" ? b.low <= other : b.high >= other);
      });
      if (invalid) { consume(key); continue; }
      if (x.hasExposure) continue;
      for (const side of allowed) {
        const sign = side === "buy" ? 1 : -1;
        result.signals.push({ key: `${key}:${side}`, group: key, side, entry: level + sign * 4, stop: level - sign * 4,
          tp: null, kind: "stop", riskPercent: method.risk, exitAt: end, oco: allowed.size === 2,
          ...(allowed.size === 1 ? { invalidateAt: level - sign * 4 } : {}) });
      }
      consume(key); break;
    }
  }
  return result;
}
