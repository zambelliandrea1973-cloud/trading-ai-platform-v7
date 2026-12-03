/** Deterministic internal PAPER engine for the two v1.20 US500 methods. */
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import { clock, localUtc, type GuideBar } from "./guide-strategies";
import { getAxiTradingStatus } from "./axi-trading-hours";
import { getNyseSession, resolveNyseSessions } from "./nyseCalendar";
import type { PaperBook, PaperMarket, PaperPosition, PaperTrade } from "./berto-paper-engine";

const ROUND = (n: number) => Number(n.toFixed(8));
const SIDE = (direction: -1 | 1): "buy" | "sell" => direction === 1 ? "buy" : "sell";
const sign = (side: "buy" | "sell") => side === "buy" ? 1 : -1;
const keyOf = (level: number) => level.toFixed(2);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type LevelState = { state: "EXCLUDED" | "ARMED" | "RETEST" | "ACTIVE"; groups: number; lastClosedAt?: string };
type BreakoutState = { arrival: -1 | 1; touchedAt: string; state: "WAITING" | "DONE" };
type BertoPositionState = NonNullable<PaperPosition["berto10"]>;
type Berto10State = {
  date: string;
  levels: number[];
  fullDaysLeft: number;
  dayEligible: boolean;
  respPoints: number;
  respStopped: boolean;
  respSession: 0 | 1 | 2;
  breakoutSession: 0 | 1 | 2;
  preRespTouched: string[];
  preBreakoutTouched: string[];
  resp: Record<string, LevelState>;
  breakoutTouched: string[];
  breakouts: Record<string, BreakoutState>;
  reversedGroups: string[];
  groupNet: Record<string, number>;
  groupPoints: Record<string, number>;
  groupClosedLegs: Record<string, number>;
  finalizedGroups: string[];
  dataGap: boolean;
  blockedReason: string | null;
  rotationPoints?: number;
  rotationReady?: boolean;
  qqqProvider?: string;
  qqqSessionDate?: string;
};

const stateFrom = (value: unknown): Berto10State | undefined => {
  if (!isRecord(value) || typeof value.date !== "string" || !Array.isArray(value.levels)) return undefined;
  return value as unknown as Berto10State;
};

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const seed = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const factor = 2 / (period + 1);
  return values.slice(period).reduce((value, next) => value + factor * (next - value), seed);
}

function minuteEma(bars: GuideBar[], at: string): number | null {
  const closes = bars.filter(bar => Date.parse(bar.timestamp) < Date.parse(at)).map(bar => bar.close);
  return ema(closes, 50);
}

function levelSuffix(price: number) {
  return Math.round(price * 100) % 100;
}

function buildLevels(qqq: PaperMarket["qqqCandle"], price: number): number[] {
  if (!qqq || ![qqq.high, qqq.low].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error("WAIT_DATA: candela QQQ precedente non verificata.");
  }
  const suffixes = [...new Set([levelSuffix(qqq.high), levelSuffix(qqq.low)])];
  const base = Math.floor(price / 100) * 100;
  return [...new Set(suffixes.flatMap(suffix =>
    Array.from({ length: 21 }, (_, index) => ROUND(base + suffix + (index - 10) * 100))))].sort((a, b) => a - b);
}

function priorWeekday(date: string) {
  const day = new Date(`${date}T12:00:00.000Z`);
  do { day.setUTCDate(day.getUTCDate() - 1); } while ([0, 6].includes(day.getUTCDay()));
  return day.toISOString().slice(0, 10);
}

function calendarStatus(now: Date) {
  const nyDate = clock(now, "America/New_York").date;
  const fomcDays = new Set([
    "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16",
    "2026-10-28", "2026-12-09", "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09",
    "2027-07-28", "2027-09-15", "2027-10-27", "2027-12-08",
  ]);
  if (fomcDays.has(nyDate)) return { session: null, blocked: "Giorno FOMC: nessun ingresso." };
  const resolved = resolveNyseSessions(nyDate);
  if (resolved.state !== "READY") return { session: null, blocked: resolved.reason };
  if (resolved.current.kind !== "REGULAR") {
    return { session: resolved, blocked: resolved.current.reason ?? "NYSE non è in una seduta ordinaria." };
  }
  const prior = getNyseSession(priorWeekday(nyDate));
  if (prior.state !== "READY") return { session: resolved, blocked: prior.reason };
  if (prior.session.kind !== "REGULAR") {
    return { session: resolved, blocked: "Nessun ingresso: il precedente giorno feriale USA era festivo o a orario ridotto." };
  }
  return { session: resolved, blocked: null };
}

function newState(date: string, levels: number[], fullDaysLeft: number): Berto10State {
  return {
    date, levels, fullDaysLeft, dayEligible: false, respPoints: 0, respStopped: false,
    respSession: 0, breakoutSession: 0, preRespTouched: [], preBreakoutTouched: [],
    resp: {}, breakoutTouched: [], breakouts: {}, reversedGroups: [], groupNet: {},
    groupPoints: {}, groupClosedLegs: {}, finalizedGroups: [], dataGap: false, blockedReason: null,
  };
}

function normalizedLots(want: number, market: PaperMarket): number {
  if (![want, market.minimumLot, market.maximumLot, market.lotStep].every(Number.isFinite) ||
    want <= 0 || market.lotStep <= 0 || market.minimumLot <= 0 || market.maximumLot < market.minimumLot) return 0;
  const lots = Math.floor(Math.min(want, market.maximumLot, 50) / market.lotStep + 1e-9) * market.lotStep;
  return lots + 1e-10 >= market.minimumLot ? ROUND(lots) : 0;
}

function riskLots(risk: number, distance: number, pointValue: number, commission: number, legs = 1) {
  const perLot = distance * pointValue + 2 * commission * legs;
  return perLot > 0 ? risk / perLot : 0;
}

function makePosition(input: {
  id: string; group: string; market: PaperMarket; side: "buy" | "sell"; entry: number; stop: number;
  takeProfit: number | null; volume: number; riskAmount: number; spread: number; exitAt: string;
  createdAt: string; strategyNumber: 10 | 11; method: BertoPositionState["method"];
  level: number; arrival: -1 | 1; session: 1 | 2; leg: number; pending?: boolean;
}): PaperPosition {
  const strategyState: BertoPositionState = {
    method: input.method, level: input.level, arrival: input.arrival, session: input.session, leg: input.leg,
  };
  return {
    id: input.id, group: input.group, side: input.side, entry: input.entry, stop: input.stop,
    takeProfit: input.takeProfit, volume: input.volume, status: input.pending ? "PENDING" : "OPEN",
    openedAt: input.pending ? null : input.createdAt, createdAt: input.createdAt, exitAt: input.exitAt,
    kind: input.pending ? "limit" : "market", riskAmount: input.riskAmount, value: input.market.pointValue,
    spread: input.spread, extreme: input.entry, initialRisk: Math.abs(input.entry - input.stop),
    pnlHistory: input.pending ? undefined : [{ at: input.createdAt, netProfit: 0 }],
    ...(input.strategyNumber === 11 ? { berto11: strategyState } : { berto10: strategyState }),
  };
}

function advanceBertoPaperCore(input: {
  id: "BERTO_VARIANT_10" | "BERTO_VARIANT_11"; owner: string; enabled: boolean; book: PaperBook; market: PaperMarket;
  commission: number; slippage: number; manualClose?: boolean; now: string;
  /** Private deterministic Respinta-only replay; never saved as trading evidence. */
  rotationReplay?: boolean;
}): { book: PaperBook; trades: PaperTrade[]; message: string; ready: boolean;
  waitPhase?: "WAIT_SESSION" | "WAIT_FIRST_CANDLE" } {
  const strategyNumber = input.id === "BERTO_VARIANT_11" ? 11 : 10;
  const strategyStateKey = strategyNumber === 11 ? "berto11" : "berto10";
  const strategyPrefix = `BERTO${strategyNumber}`;
  const groupPrefix = `B${strategyNumber}`;
  const { market: m } = input;
  const book = structuredClone(input.book);
  const trades: PaperTrade[] = [];
  const spread = m.ask - m.bid;
  const local = clock(m.now);
  const calendar = calendarStatus(m.now);
  const closeRequested = input.manualClose === true;
  let state = stateFrom(strategyNumber === 11 ? book.berto11 : book.berto10);
  const metadata = (position: PaperPosition) => strategyNumber === 11 ? position.berto11 : position.berto10;
  const saveState = () => {
    if (strategyNumber === 11) book.berto11 = state;
    else book.berto10 = state;
  };
  const quoteAt = Date.parse(m.quoteAt ?? "");
  const freshQuote = Number.isFinite(quoteAt) && m.now.getTime() - quoteAt >= -1000 &&
    m.now.getTime() - quoteAt <= AXI_MAX_QUOTE_AGE_MS;
  // Rotation is based on the complete strategy day, including missed/paused
  // signals, NOT on the selected portfolio's actual trades or reversals.
  if (!input.rotationReplay && !closeRequested && state?.dayEligible &&
    state.rotationPoints === undefined &&
    m.now.getTime() >= Date.parse(localUtc(state.date, "17:01"))) {
    const replayNow = new Date(localUtc(state.date, "17:01"));
    // The MQ4 rotation shadow replays raw M1 bars without spread/slippage/commission,
    // then deducts its fixed half-point cost from each filled contract.
    const shadow = advanceBertoPaperCore({ ...input, enabled: true, commission: 0, slippage: 0, rotationReplay: true,
      book: { positions: [], cash: 10_000, equity: 10_000, peak: 10_000, maxDrawdown: 0,
        [strategyStateKey]: newState(state.date, state.levels, 5) },
      market: { ...m, ask: m.bid, now: replayNow, activatedAt: new Date(localUtc(state.date, "00:00")),
        quoteAt: replayNow.toISOString(), closedThrough: localUtc(state.date, "17:00"),
        m1: m.m1.filter(bar => clock(bar.timestamp).date === state!.date) },
    });
    state.rotationReady = shadow.ready;
    if (shadow.ready) state.rotationPoints = (strategyNumber === 11
      ? shadow.book.berto11 as Berto10State : shadow.book.berto10 as Berto10State).respPoints;
  }
  const freshDay = !state || state.date !== local.date;
  if (freshDay) {
    const fullDays = closeRequested ? state?.fullDaysLeft ?? 4 : state
      ? (state.rotationPoints ?? 0) < 0 ? 5
        : state.dayEligible && state.fullDaysLeft > 0 ? state.fullDaysLeft - 1 : state.fullDaysLeft
      : 4;
    const levels = closeRequested || input.rotationReplay ? state?.levels ?? [] :
      (calendar.blocked || strategyNumber === 11) && !m.qqqCandle ? [] : buildLevels(m.qqqCandle, m.bid);
    const unresolvedRotation = state?.dayEligible && state.rotationPoints === undefined;
    state = newState(local.date, levels, Math.max(0, fullDays));
    if (unresolvedRotation) state.rotationReady = false;
    book.lastBar = undefined;
  }
  if (!closeRequested && !calendar.blocked && strategyNumber === 11 &&
    !state!.levels.length && m.qqqCandle) {
    state!.levels = buildLevels(m.qqqCandle, m.bid);
  }
  state!.blockedReason = calendar.blocked;
  state!.dayEligible = !calendar.blocked;
  if (strategyNumber === 11 && m.berto11Source?.qqqProvider) {
    state!.qqqProvider = m.berto11Source.qqqProvider;
    state!.qqqSessionDate = m.berto11Source.qqqSessionDate;
  }
  saveState();
  if (closeRequested) {
    const open = book.positions.filter(position => position.status === "OPEN");
    if (open.length && (!Number.isFinite(quoteAt) || m.now.getTime() - quoteAt < -1000 ||
      m.now.getTime() - quoteAt > AXI_MAX_QUOTE_AGE_MS)) {
      throw new Error(`WAIT_QUOTE: chiusura PAPER in attesa di un prezzo verificato entro ${AXI_MAX_QUOTE_AGE_MS / 1000} secondi.`);
    }
    const groups = new Map<string, BertoPositionState>();
    for (const position of [...book.positions]) {
      const meta = metadata(position);
      if (meta?.method === "RESPINTA") groups.set(position.group, meta);
      if (position.status === "OPEN") close(position, position.side === "buy" ? m.bid : m.ask, m.quoteAt!, "MANUAL_CLOSE");
      else book.positions = book.positions.filter(item => item.id !== position.id);
    }
    for (const [group, meta] of groups) finalizeRespGroup(group, meta, m.quoteAt!);
    delete book.manualCloseRequestedAt;
    finish();
    return { book, trades, message: "Posizione PAPER chiusa al prezzo Axi verificato; bot sospeso.", ready: true };
  }

  const bars = m.m1.filter(bar => Date.parse(bar.timestamp) + 60_000 <= m.now.getTime() &&
    (!m.closedThrough || bar.timestamp <= m.closedThrough) && (!book.lastBar || bar.timestamp > book.lastBar));
  const respStart = Date.parse(localUtc(local.date, "08:00"));
  const breakoutStart = Date.parse(localUtc(local.date, "09:00"));
  const respEnd = Date.parse(localUtc(local.date, "17:00"));
  const allEnd = Date.parse(localUtc(local.date, "22:00"));
  const lastRespEntry = Date.parse(localUtc(local.date, "16:00"));
  const lastBreakoutEntry = Date.parse(localUtc(local.date, "21:00"));
  const usOpen = calendar.session?.current.openAt ? Date.parse(calendar.session.current.openAt) : Infinity;
  const respUsReset = usOpen - 60 * 60_000;
  const latest = m.m1.filter(bar => Date.parse(bar.timestamp) < m.now.getTime()).at(-1);
  const dayBars = m.m1.filter(bar => clock(bar.timestamp).date === local.date &&
    Date.parse(bar.timestamp) + 60_000 <= m.now.getTime());
  if (!calendar.blocked && local.time >= "08:00") {
    const expectedBars = new Set(dayBars.map(bar => bar.timestamp));
    const dayStart = Date.parse(localUtc(local.date, "00:00"));
    const end = Math.min(Math.floor(m.now.getTime() / 60_000) * 60_000 - 60_000, allEnd - 60_000);
    for (let minute = dayStart; minute <= end; minute += 60_000) {
      const at = new Date(minute).toISOString();
      if (!expectedBars.has(at) && getAxiTradingStatus("US500", new Date(minute)) !== "CLOSED") {
        state!.dataGap = true;
        break;
      }
    }
    if (latest && m.now.getTime() - Date.parse(latest.timestamp) > 120_000) state!.dataGap = true;
  }

  function finish() {
    const marked = book.cash + book.positions.filter(position => position.status === "OPEN").reduce((sum, position) =>
      sum + ((position.side === "buy" ? m.bid : m.ask) - position.entry) * sign(position.side) *
        position.volume * position.value - position.volume * input.commission * 2, 0);
    book.equity = ROUND(marked);
    book.peak = Math.max(book.peak, book.equity);
    book.maxDrawdown = Math.max(book.maxDrawdown, book.peak > 0 ? (book.peak - book.equity) / book.peak * 100 : 0);
  }

  function close(position: PaperPosition, rawExit: number, at: string, reason: string) {
    const b10 = metadata(position);
    const exit = ROUND(rawExit - sign(position.side) * input.slippage);
    const costs = ROUND(position.volume * input.commission * 2);
    const netProfit = ROUND((exit - position.entry) * sign(position.side) * position.volume * position.value - costs);
    const history = position.pnlHistory ?? [];
    history.push({ at, netProfit });
    trades.push({ id: position.id, group: position.group, side: position.side, entry: position.entry, exit,
      volume: position.volume, netProfit, costs, riskAmount: position.riskAmount, openedAt: position.openedAt ?? at,
      closedAt: at, reason, pnlHistory: history,
      ...((strategyNumber === 11 || m.berto11Source) && b10 ? {
        strategyVersion: strategyNumber === 11 ? "1.24" : "1.20",
        strategyRule: b10.method,
        sourceEvidence: {
          terminal: "MT4" as const, environment: "DEMO" as const,
          dataType: "MT4_NATIVE_RATES_AND_EXECUTABLE_QUOTE",
          marketSymbol: "US500", brokerSymbol: m.berto11Source?.brokerSymbol ?? "",
          accountFingerprint: m.berto11Source?.accountFingerprint ?? "",
          quoteAt: m.quoteAt ?? "",
          qqqProvider: m.berto11Source?.qqqProvider ?? "",
          qqqSessionDate: m.berto11Source?.qqqSessionDate ?? "",
          ...(strategyNumber === 11 && m.russell ? { russellBrokerSymbol: m.russell.brokerSymbol, russellQuoteAt: m.russell.quoteAt } : {}),
        },
      } : {}) });
    book.cash = ROUND(book.cash + netProfit);
    book.positions = book.positions.filter(item => item.id !== position.id);
    if (b10?.method === "RESPINTA") {
      state!.groupNet[position.group] = (state!.groupNet[position.group] ?? 0) + netProfit;
      state!.groupPoints[position.group] = (state!.groupPoints[position.group] ?? 0) +
        (exit - position.entry) * sign(position.side);
      state!.groupClosedLegs[position.group] = (state!.groupClosedLegs[position.group] ?? 0) + 1;
    }
  }

  function finalizeRespGroup(group: string, meta: BertoPositionState, at: string) {
    if (meta.method !== "RESPINTA" || state!.finalizedGroups.includes(group) ||
      book.positions.some(item => item.group === group)) return;
    if (!(state!.groupClosedLegs[group] ?? 0)) return;
    state!.finalizedGroups.push(group);
    const closedLegs = state!.groupClosedLegs[group] ?? 0;
    const points = (state!.groupPoints[group] ?? 0) -
      (input.rotationReplay ? 0.5 * closedLegs : 0);
    state!.respPoints += points;
    if (points < 0) state!.respStopped = true;
    const level = state!.resp[keyOf(meta.level)];
    if (level) {
      level.state = level.groups >= 9 ? "EXCLUDED" : "RETEST";
      level.lastClosedAt = at;
    }
  }

  function closeGroup(group: string, price: number, at: string, reason: string) {
    const positions = [...book.positions].filter(item => item.group === group);
    const meta = positions.map(metadata).find((item): item is BertoPositionState => !!item);
    for (const position of positions) {
      if (position.status === "OPEN") close(position, price, at, reason);
      else book.positions = book.positions.filter(item => item.id !== position.id);
    }
    if (meta) finalizeRespGroup(group, meta, at);
  }

  function groupPositions(group: string) { return book.positions.filter(position => position.group === group); }
  function isCrossed(bar: GuideBar, price: number, side: "buy" | "sell") {
    return side === "buy" ? bar.low + spread <= price : bar.high >= price;
  }
  function russellFactor(level: number, spTouchAt: string, entryAt: string): number {
    const r = m.russell;
    if (strategyNumber !== 11 || input.rotationReplay || !r || !m.qqqCandle ||
      ![r.bid, r.ask].every(value => Number.isFinite(value) && value > 0) ||
      !Number.isFinite(level) || !r.m1.length ||
      Date.parse(entryAt) < Date.parse(spTouchAt) ||
      !Number.isFinite(Date.parse(r.quoteAt)) ||
      Math.abs(m.now.getTime() - Date.parse(r.quoteAt)) > 5 * 60_000 ||
      m.now.getTime() - Date.parse(r.m1.at(-1)!.timestamp) > 5 * 60_000 ||
      Date.parse(r.m1[0]!.timestamp) > Date.parse(spTouchAt) - 30 * 60_000) return 1;
    const suffix = levelSuffix(level);
    const levels = buildLevels(m.qqqCandle, (r.bid + r.ask) / 2)
      .filter(value => levelSuffix(value) === suffix);
    const start = Date.parse(spTouchAt) - 30 * 60_000;
    const end = Date.parse(entryAt);
    const russellTimes = new Set(r.m1.map(bar => Date.parse(bar.timestamp)));
    for (let at = Math.ceil(start / 60_000) * 60_000; at <= end; at += 60_000) {
      if (getAxiTradingStatus("US2000", new Date(at)) !== "CLOSED" && !russellTimes.has(at)) return 1;
    }
    const touches = r.m1.filter(bar => {
      const at = Date.parse(bar.timestamp);
      return at >= start && at <= end && levels.some(value => bar.low <= value && bar.high >= value);
    });
    if (touches.some(bar => Date.parse(bar.timestamp) > Date.parse(spTouchAt))) return 2;
    if (touches.some(bar => Date.parse(bar.timestamp) <= Date.parse(spTouchAt))) return 1.5;
    return 0.75;
  }
  function fillPending(position: PaperPosition, price: number, at: string) {
    const meta = metadata(position);
    if (meta?.method === "RESPINTA" && strategyNumber === 11) {
      const factor = russellFactor(meta.level, position.createdAt, at);
      const lots = normalizedLots(position.volume * factor, m);
      if (!lots) return false;
      position.riskAmount = ROUND(position.riskAmount * lots / position.volume);
      position.volume = lots;
    }
    position.status = "OPEN";
    position.entry = ROUND(price + sign(position.side) * input.slippage);
    position.openedAt = at;
    position.extreme = position.entry;
    position.pnlHistory = [{ at, netProfit: 0 }];
    return true;
  }
  function manageBar(bar: GuideBar) {
    const at = bar.timestamp;
    const endAt = new Date(Date.parse(at) + 60_000).toISOString();
    const barTime = Date.parse(at);
    // Fill all crossed legs before evaluating group exits. A bar reaching the
    // shared stop necessarily crossed the second limit too.
    for (const position of book.positions) {
      if (position.status === "PENDING" && metadata(position)?.method === "RESPINTA" &&
        Date.parse(position.createdAt) <= barTime && barTime < lastRespEntry &&
        input.enabled && freshQuote && !state!.dataGap &&
        isCrossed(bar, position.entry, position.side) && !fillPending(position, position.entry, at)) {
        book.positions = book.positions.filter(item => item.id !== position.id);
      }
    }
    const active = [...book.positions];

    for (const position of active) {
      const meta = metadata(position);
      if (!meta || Date.parse(position.createdAt) > barTime ||
        !book.positions.some(item => item.id === position.id)) continue;
      if (position.status === "PENDING") {
        if (!input.enabled || !freshQuote || state!.dataGap ||
          barTime >= (meta.method === "RESPINTA" ? lastRespEntry : allEnd)) {
          book.positions = book.positions.filter(item => item.id !== position.id);
          continue;
        }
        if (isCrossed(bar, position.entry, position.side)) {
          if (!fillPending(position, position.entry, at)) {
            book.positions = book.positions.filter(item => item.id !== position.id);
            continue;
          }
        }
        else continue;
      }
      if (position.status !== "OPEN") continue;
      if (barTime >= (meta.method === "RESPINTA" ? respEnd : allEnd)) {
        close(position, position.side === "buy" ? bar.open : bar.open + spread, endAt, `${strategyPrefix}_SESSION_CLOSE`);
        continue;
      }

      if (meta.method === "RESPINTA") {
        const group = groupPositions(position.group);
        const opened = group.filter(item => item.status === "OPEN");
        if (opened.length >= 2) {
          const target = meta.level - meta.arrival * 3;
          for (const item of opened) item.takeProfit = target;
        } else {
          const average = minuteEma(m.m1, at);
          position.takeProfit = average !== null && -meta.arrival * (average - meta.level) >= 3
            ? average : meta.level - meta.arrival * 6;
        }
      }

      const buy = position.side === "buy";
      const stopHit = buy ? bar.low <= position.stop : bar.high + spread >= position.stop;
      const tpHit = position.takeProfit !== null &&
        (buy ? bar.high >= position.takeProfit : bar.low + spread <= position.takeProfit);
      if (stopHit) {
        const exit = buy ? Math.min(position.stop, bar.open) : Math.max(position.stop, bar.open + spread);
        const group = position.group;
        const reason = meta.method === "RESPINTA" ? `${strategyPrefix}_RESPINTA_STOP` :
          meta.method === "REVERSAL" ? `${strategyPrefix}_REVERSAL_STOP` : `${strategyPrefix}_ROTTURA_STOP`;
        close(position, exit, endAt, reason);
        if (meta.method === "RESPINTA") {
          for (const other of [...book.positions].filter(item => item.group === group && item.status === "OPEN")) {
            close(other, exit, endAt, reason);
          }
          for (const pending of [...book.positions].filter(item => item.group === group && item.status === "PENDING")) {
            book.positions = book.positions.filter(item => item.id !== pending.id);
          }
          finalizeRespGroup(group, meta, endAt);
          createReverse(meta, group, endAt, exit);
        }
        continue;
      }
      if (tpHit) {
        if (meta.method === "RESPINTA" && groupPositions(position.group).some(item => item.status === "OPEN" && item.id !== position.id)) {
          closeGroup(position.group, position.takeProfit!, endAt, `${strategyPrefix}_RESPINTA_GROUP_TARGET`);
        } else {
          const group = position.group;
          close(position, position.takeProfit!, endAt,
            meta.method === "RESPINTA" ? `${strategyPrefix}_RESPINTA_TARGET` :
              meta.method === "REVERSAL" ? `${strategyPrefix}_REVERSAL_TRAIL` : `${strategyPrefix}_ROTTURA_TRAIL`);
          if (meta.method === "RESPINTA") {
            for (const other of [...book.positions].filter(item => item.group === group)) {
              if (other.status === "OPEN") close(other, position.takeProfit!, endAt, `${strategyPrefix}_RESPINTA_GROUP_TARGET`);
              else book.positions = book.positions.filter(item => item.id !== other.id);
            }
            finalizeRespGroup(group, meta, endAt);
          }
        }
        continue;
      }
      position.extreme = buy ? Math.max(position.extreme, bar.high) : Math.min(position.extreme, bar.low + spread);
      if (meta.method === "REVERSAL" || meta.method === "ROTTURA15") {
        const distance = meta.method === "REVERSAL" ? 20 : 20;
        const trail = position.extreme - sign(position.side) * distance;
        if ((trail - position.stop) * sign(position.side) > 1e-8) position.stop = ROUND(trail);
      }
      if (position.pnlHistory) {
        const mark = buy ? bar.close : bar.close + spread;
        position.pnlHistory.push({ at: endAt,
          netProfit: ROUND((mark - position.entry) * sign(position.side) * position.volume * position.value -
            position.volume * input.commission * 2) });
      }
    }

    // A closed M1 must be wholly more than five points away before a retest re-arms a level.
    for (const [key, level] of Object.entries(state!.resp)) {
      if (level.state !== "RETEST" || !level.lastClosedAt || Date.parse(at) <= Date.parse(level.lastClosedAt)) continue;
      const price = Number(key);
      if (bar.low > price + 5 || bar.high < price - 5) level.state = level.groups >= 9 ? "EXCLUDED" : "ARMED";
    }
  }

  function respLots(factor: number) {
    const worst = 20 + Math.max(20 - 8, 0) + 2 * 5 + 4 * (spread + input.slippage);
    const risk = book.cash * (strategyNumber === 11 ? 0.009 : 0.01);
    return normalizedLots(riskLots(risk, worst, m.pointValue, input.commission, 2) * factor, m);
  }

  function createRespGroup(level: number, arrival: -1 | 1, session: 1 | 2, bar: GuideBar) {
    const levelState = state!.resp[keyOf(level)];
    const nyTime = clock(bar.timestamp, "America/New_York").time;
    if (!levelState || levelState.state !== "ARMED" || state!.respStopped || state!.respPoints >= 16 ||
      Date.parse(bar.timestamp) < respStart || Date.parse(bar.timestamp) >= lastRespEntry ||
      (session === 2 && nyTime >= "09:30" && nyTime < "10:00") ||
      spread > 3 || (!input.rotationReplay && Math.abs(m.bid - level) > 60) ||
      calendar.blocked || (!input.rotationReplay && (!freshQuote || state!.rotationReady === false ||
        Date.parse(bar.timestamp) < m.activatedAt.getTime()))) return;
    levelState.groups++;
    levelState.state = "ACTIVE";
    const factor = state!.fullDaysLeft > 0 ? 1 : 0.5;
    const lots = respLots(factor);
    if (!lots) { levelState.state = "EXCLUDED"; return; }
    const side = SIDE(-arrival as -1 | 1);
    const group = `${groupPrefix}:RS:${local.date}:${session}:${keyOf(level)}:${levelState.groups}`;
    const stop = level + arrival * 20;
    const soloEma = minuteEma(m.m1, bar.timestamp);
    const emaTarget = soloEma !== null && (-arrival) * (soloEma - level) >= 3 ? soloEma : null;
    const soloTarget = emaTarget ?? level - arrival * 6;
    const commonTarget = level - arrival * 3;
    const costBuffer = spread + input.slippage;
    const firstRisk = ROUND(lots * ((20 + 2 * costBuffer) * m.pointValue + 2 * input.commission));
    const secondRisk = ROUND(lots * ((12 + 2 * costBuffer) * m.pointValue + 2 * input.commission));
    const exitAt = localUtc(local.date, "17:00");
    const first = makePosition({ id: `${group}:1`, group, market: m, side, entry: level, stop,
      takeProfit: soloTarget, volume: lots, riskAmount: firstRisk, spread, exitAt, createdAt: bar.timestamp,
      strategyNumber, method: "RESPINTA", level, arrival, session, leg: 1, pending: true });
    const second = makePosition({ id: `${group}:2`, group, market: m, side, entry: level + arrival * 8, stop,
      takeProfit: commonTarget, volume: lots, riskAmount: secondRisk, spread, exitAt, createdAt: bar.timestamp,
      strategyNumber, method: "RESPINTA", level, arrival, session, leg: 2, pending: true });
    book.positions.push(first, second);
    const groupState = groupPositions(group);
    if (!groupState.length) levelState.state = "RETEST";
  }

  function createReverse(meta: BertoPositionState, group: string, at: string, stopFill: number) {
    if (input.rotationReplay || state!.reversedGroups.includes(group) ||
      Date.parse(at) >= allEnd || state!.dataGap) return;
    state!.reversedGroups.push(group);
    const fullLots = respLots(1);
    const lots = normalizedLots(fullLots * 2, m);
    if (!lots) return;
    // The opposite STOP is triggered by the same move, not by a later retrace.
    const entry = ROUND(stopFill + (meta.arrival === 1 ? spread : -spread) + meta.arrival * input.slippage);
    const side = SIDE(meta.arrival);
    const reverseGroup = `${group}:REV`;
    book.positions.push(makePosition({ id: `${reverseGroup}:1`, group: reverseGroup, market: m, side, entry,
      stop: entry - meta.arrival * 5, takeProfit: null, volume: lots,
      riskAmount: ROUND(lots * 5 * m.pointValue + lots * input.commission * 2),
      spread, exitAt: localUtc(local.date, "22:00"), createdAt: at, method: "REVERSAL",
       strategyNumber, level: meta.level, arrival: meta.arrival, session: meta.session, leg: 4 }));
  }

  function tryBreakout(level: number, signal: BreakoutState, at: string, bar?: GuideBar) {
    if (input.rotationReplay) return;
    if (signal.state !== "WAITING") return;
    const atMs = Date.parse(at), trigger = level + signal.arrival * 15;
    const crossed = signal.arrival === 1 ? (bar ? bar.high >= trigger : m.bid >= trigger)
      : (bar ? bar.low <= trigger : m.bid <= trigger);
    if (!crossed) return;
    signal.state = "DONE";
    if (!input.enabled || !freshQuote || state!.dataGap || calendar.blocked ||
      atMs < breakoutStart || atMs >= lastBreakoutEntry || spread > 3) return;
    const latestBarAt = bar ? Date.parse(bar.timestamp) + 60_000 : atMs;
    if (m.now.getTime() - latestBarAt > 120_000 || m.now.getTime() - atMs > 120_000) return;
    const chase = signal.arrival * (m.bid - trigger);
    if (chase < -spread - 1e-8 || chase > 3 + 1e-8) return;
    const h1 = (m.h1 ?? []).filter(item => Date.parse(item.timestamp) + 3_600_000 <= atMs);
    const emaH1 = ema(h1.map(item => item.close), 50);
    if (emaH1 === null || signal.arrival * (trigger - emaH1) > 70) return;
    const risk = book.cash * (strategyNumber === 11 ? 0.00225 : 0.0025);
    const factor = russellFactor(level, signal.touchedAt, at);
    const lots = normalizedLots(riskLots(risk, 5 + spread + input.slippage, m.pointValue, input.commission) * factor, m);
    if (!lots) return;
    const side = SIDE(signal.arrival);
    const entry = ROUND((side === "buy" ? m.ask : m.bid) + signal.arrival * input.slippage);
    const group = `${groupPrefix}:RR:${local.date}:${signal.touchedAt}:${keyOf(level)}:${signal.arrival}`;
    book.positions.push(makePosition({ id: `${group}:1`, group, market: m, side, entry,
      stop: entry - signal.arrival * 5, takeProfit: null, volume: lots, riskAmount: ROUND(risk),
      spread, exitAt: localUtc(local.date, "22:00"), createdAt: m.now.toISOString(), method: "ROTTURA15",
      strategyNumber, level, arrival: signal.arrival, session: state!.breakoutSession as 1 | 2, leg: 1 }));
  }

  function initializeSession(kind: "resp" | "breakout", session: 1 | 2, price: number) {
    if (kind === "resp") {
      state!.respSession = session;
      state!.resp = {};
      for (const level of state!.levels) {
        const key = keyOf(level);
        const excluded = session === 1 ? state!.preRespTouched.includes(key) : Math.abs(level - price) <= 10;
        state!.resp[key] = { state: excluded ? "EXCLUDED" : "ARMED", groups: 0 };
      }
    } else {
      state!.breakoutSession = session;
      state!.breakoutTouched = session === 1
        ? state!.preBreakoutTouched.map(level => `1:${level}`)
        : [];
      state!.breakouts = {};
    }
  }

  function createBreakoutTouch(level: number, arrival: -1 | 1, session: 1 | 2, at: string) {
    const key = `${session}:${keyOf(level)}`;
    if (state!.breakoutTouched.includes(key)) return;
    state!.breakoutTouched.push(key);
    state!.breakouts[key] = { arrival, touchedAt: at, state: "WAITING" };
  }

  for (const bar of bars) {
    const barMs = Date.parse(bar.timestamp);
    const barLocal = clock(bar.timestamp);
    if (barLocal.date !== local.date) { book.lastBar = bar.timestamp; continue; }
    const sessionResp: 0 | 1 | 2 = barMs < respStart ? 0 : barMs < respUsReset ? 1 : barMs < respEnd ? 2 : 0;
    const sessionBreakout: 0 | 1 | 2 = barMs < breakoutStart ? 0 : barMs < usOpen ? 1 : barMs < allEnd ? 2 : 0;
    if (sessionResp && state!.respSession !== sessionResp) initializeSession("resp", sessionResp, bar.open);
    if (sessionBreakout && state!.breakoutSession !== sessionBreakout) initializeSession("breakout", sessionBreakout, bar.open);

    const previous = m.m1.find(item => item.timestamp === new Date(barMs - 60_000).toISOString());
    const arrivalFor = (level: number): -1 | 1 => (previous?.close ?? bar.open) < level ? 1 : -1;
    for (const level of state!.levels) {
      const key = keyOf(level);
      const touched = bar.low <= level && bar.high >= level;
      // The opening M1 consumes a touched Respinta level without a trade.
      if (touched && (barMs === respStart || barMs === respUsReset) && state!.resp[key]) {
        state!.resp[key]!.state = "EXCLUDED";
      }
      if (barMs < respStart && touched) state!.preRespTouched = [...new Set([...state!.preRespTouched, key])];
       else if (sessionResp === 1 && touched && state!.resp[key]?.state === "ARMED") {
        if (input.enabled && !state!.dataGap &&
          (input.rotationReplay || m.now.getTime() - (barMs + 60_000) <= 120_000)) createRespGroup(level, arrivalFor(level), 1, bar);
        else state!.resp[key]!.state = "EXCLUDED";
      } else if (sessionResp === 2 && touched && state!.resp[key]?.state === "ARMED") {
        if (input.enabled && !state!.dataGap &&
          (input.rotationReplay || m.now.getTime() - (barMs + 60_000) <= 120_000)) createRespGroup(level, arrivalFor(level), 2, bar);
        else state!.resp[key]!.state = "EXCLUDED";
      }

      if (barMs < breakoutStart && touched) state!.preBreakoutTouched = [...new Set([...state!.preBreakoutTouched, key])];
      else if (sessionBreakout === 1 && touched) createBreakoutTouch(level, arrivalFor(level), 1, bar.timestamp);
      else if (sessionBreakout === 2 && touched) createBreakoutTouch(level, arrivalFor(level), 2, bar.timestamp);
    }
    for (const [key, signal] of Object.entries(state!.breakouts)) {
      const [sessionText, levelText] = key.split(":");
      if (Number(sessionText) !== sessionBreakout || !sessionBreakout) continue;
      tryBreakout(Number(levelText), signal, bar.timestamp, bar);
    }
    manageBar(bar);

    // Session exits and entry cutoffs are evaluated on verified closed M1 data.
    if (barMs + 60_000 >= respEnd) {
      const groups = new Map<string, BertoPositionState>();
      for (const position of [...book.positions].filter(item => metadata(item)?.method === "RESPINTA")) {
        const meta = metadata(position);
        if (meta) groups.set(position.group, meta);
        if (position.status === "OPEN") close(position, position.side === "buy" ? bar.close : bar.close + spread,
          new Date(barMs + 60_000).toISOString(), `${strategyPrefix}_SESSION_CLOSE`);
        else book.positions = book.positions.filter(item => item.id !== position.id);
      }
      for (const [group, meta] of groups) finalizeRespGroup(group, meta, new Date(barMs + 60_000).toISOString());
    }
    if (barMs + 60_000 >= allEnd) {
      for (const position of [...book.positions]) {
        if (position.status === "OPEN") close(position, position.side === "buy" ? bar.close : bar.close + spread,
          new Date(barMs + 60_000).toISOString(), `${strategyPrefix}_SESSION_CLOSE`);
        else book.positions = book.positions.filter(item => item.id !== position.id);
      }
    }
    book.lastBar = bar.timestamp;
  }

  // Existing positions are still managed from received bars; data gaps block
  // every new entry before signals are evaluated.

  if (input.enabled && freshQuote && !state!.dataGap && !calendar.blocked &&
    state!.respSession && local.time >= "08:00" && local.time < "16:00") {
    const freshTouch = latest && m.now.getTime() - Date.parse(latest.timestamp) <= 120_000;
    if (freshTouch) {
      for (const level of state!.levels.filter(value => Math.abs(m.bid - value) <= 60)) {
        const levelState = state!.resp[keyOf(level)];
        const arrival: -1 | 1 = (m.bid < level ? 1 : -1);
        if (levelState?.state === "ARMED") {
          // Pre-place internal limits near the verified quote. They cannot
          // later fill from a candle preceding this actual creation time.
          createRespGroup(level, arrival, state!.respSession === 2 ? 2 : 1,
            { timestamp: m.now.toISOString(), open: m.bid, high: m.bid, low: m.bid, close: m.bid });
        }
      }
    }
  }
  if (input.enabled && !state!.dataGap && !calendar.blocked && local.time >= "09:00" && local.time < "21:00") {
    for (const [key, signal] of Object.entries(state!.breakouts)) {
      const [sessionText, levelText] = key.split(":");
      if (Number(sessionText) === state!.breakoutSession) tryBreakout(Number(levelText), signal, m.now.toISOString());
    }
  }
  // Quote-side marks remain live; trade triggers and stops use verified M1 history.
  for (const position of book.positions) {
    if (position.status !== "OPEN") continue;
    const mark = position.side === "buy" ? m.bid : m.ask;
    if (position.pnlHistory?.at(-1)?.at !== m.now.toISOString()) {
      position.pnlHistory ??= [];
      position.pnlHistory.push({ at: m.now.toISOString(),
        netProfit: ROUND((mark - position.entry) * sign(position.side) * position.volume * position.value -
          position.volume * input.commission * 2) });
    }
  }
  finish();
  const message = state!.rotationReady === false
    ? "WAIT_DATA: rotazione Respinta non verificata; nuovi ingressi Respinta bloccati."
    : !freshQuote
    ? "WAIT_QUOTE: prezzo Axi non aggiornato; nessun nuovo ingresso."
    : state!.dataGap
    ? "WAIT_DATA: lacune o ritardo nelle candele M1; nessun nuovo ingresso."
    : calendar.blocked
      ? `Calendario USA: ${calendar.blocked}`
        : state!.respStopped || state!.respPoints >= 16
      ? "Respinta: limite giornaliero raggiunto; inversioni e Rottura 15 restano gestite."
      : `BERTO ${strategyNumber}: Respinta stop + Rottura 15 valutate su dati Axi verificati; solo PAPER.`;
  return { book, trades, message, ready: !state!.dataGap && freshQuote && state!.rotationReady !== false };
}

type BertoPaperCoreInput = Parameters<typeof advanceBertoPaperCore>[0];
type BertoPaperCoreResult = ReturnType<typeof advanceBertoPaperCore>;

export function advanceBerto10Paper(input: Omit<BertoPaperCoreInput, "id"> & { id: "BERTO_VARIANT_10" }): BertoPaperCoreResult {
  return advanceBertoPaperCore(input);
}

export function advanceBerto11Paper(input: Omit<BertoPaperCoreInput, "id"> & { id: "BERTO_VARIANT_11" }): BertoPaperCoreResult {
  return advanceBertoPaperCore(input);
}
