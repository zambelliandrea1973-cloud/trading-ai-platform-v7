import { createHash } from "node:crypto";
import type { BertoSimulationTrade } from "@workspace/api-zod";
import { evaluateGuide, clock, localUtc, GuideExpectedWait, type GuideBook, type GuideBar, type GuideSignal, type GuideInput } from "./guide-strategies";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import { BERTO_MAIN_PAPER_ID, isGuideMethod, type GuideMethodId } from "./berto-profiles";
import { BERTO_VARIANT_2_SETTINGS } from "./berto-profiles";
import { BERTO_RULES, createBertoDailyPlan, evaluateFirstTouch, updateBertoTrailingStop,
  type BertoLevelState, type BertoSettings, type QqqDailyCandle } from "./bertoGoldenSetup";
import { derivePreviousSession } from "./strategyDemoCycle";
import { getNyseSession, resolveNyseSessions } from "./nyseCalendar";
import { newBerto2ProfitProtection, protectBerto2Profit, type Berto2ProfitProtection } from "./berto2-profit-protection";
import { advanceBerto10Paper, advanceBerto11Paper } from "./berto10-paper-engine";
import { BERTO_PAPER_IDS } from "./bot-registry";

export const PAPER_IDS = BERTO_PAPER_IDS;
export type PaperId = typeof PAPER_IDS[number];
export const paperId = (v: string): v is PaperId => (PAPER_IDS as readonly string[]).includes(v);
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const signOf = (side: "buy" | "sell") => side === "buy" ? 1 : -1;
const rnd = (n: number) => Number(n.toFixed(8));
export type PaperPnlPoint = { at: string; netProfit: number };
export type PaperTrade = BertoSimulationTrade & { profitProtection?: Berto2ProfitProtection };
export type PaperPosition = {
  id: string; group: string; side: "buy" | "sell"; entry: number; stop: number; takeProfit: number | null;
  volume: number; status: "PENDING" | "OPEN"; openedAt: string | null; createdAt: string; exitAt: string;
  kind: GuideSignal["kind"]; riskAmount: number; value: number; spread: number; extreme: number;
  initialRisk: number; groupTarget?: number; invalidateAt?: number; oco?: boolean;
  /** Trusted minute-by-minute DEMO marks, persisted with the virtual position and its closed trade. */
  pnlHistory?: PaperPnlPoint[];
  /** New GBPUSD Asia positions only: arm a break-even stop after a favorable excursion. */
  breakEvenAfterProfit?: boolean;
  /** Versioned opt-in, captured at creation; absent on all legacy positions. */
  profitProtection?: Berto2ProfitProtection;
  /** Strategy-owned state for the v1.20/v1.24 Respinta + Rottura methods. */
  berto10?: {
    method: "RESPINTA" | "REVERSAL" | "ROTTURA15";
    level: number;
    arrival: -1 | 1;
    session: 1 | 2;
    leg: number;
  };
  berto11?: PaperPosition["berto10"];
  /** The independent BERTO 1 PAPER channel snapshots its approved settings at activation. */
  bertoMain?: { level: number; initialStop: number; trailingDistancePoints: number };
};
export type PaperBook = GuideBook & {
  positions: PaperPosition[]; cash: number; equity: number; peak: number; maxDrawdown: number;
  lastBar?: string; breakout?: BertoLevelState[]; breakoutDate?: string; activeFrom?: string;
  manualCloseRequestedAt?: string;
  berto10?: Record<string, unknown>;
  berto11?: Record<string, unknown>;
  bertoSettings?: BertoSettings;
  sourceTransitions?: {
    at: string; fromTerminal: "MT4" | "MT5"; toTerminal: "MT4" | "MT5";
    previousAccountFingerprint: string; previousDeviceId: string;
    previousBook: Record<string, unknown>;
  }[];
};
export type PaperMarket = Omit<GuideInput, "id" | "book" | "balance" | "equity" | "hasExposure"> & {
  pointValue: number; minimumLot: number; maximumLot: number; lotStep: number;
  h1?: GuideBar[];
  quoteAt?: string;
  qqqCandle?: QqqDailyCandle;
  berto11Source?: {
    accountFingerprint: string; brokerSymbol: string; qqqProvider: string; qqqSessionDate: string;
  };
  russell?: {
    bid: number; ask: number; quoteAt: string; brokerSymbol: string;
    m1: GuideBar[]; pointValue: number; minimumLot: number; maximumLot: number; lotStep: number;
  };
};
export function initialPaperBook(capital: number): PaperBook {
  if (!Number.isFinite(capital) || capital <= 0) throw new Error("Capitale virtuale non valido.");
  return { positions: [], cash: capital, equity: capital, peak: capital, maxDrawdown: 0 };
}

/** Deterministic, persisted paper ledger. It has no execution transport. */
export function advancePaper(input: {
  id: PaperId; owner: string; enabled: boolean; book: PaperBook; market: PaperMarket;
  commission: number; slippage: number; manualClose?: boolean;
}): { book: PaperBook; trades: PaperTrade[]; message: string; ready: boolean;
  waitPhase?: "WAIT_SESSION" | "WAIT_FIRST_CANDLE" } {
  const { id, market: m } = input, now = m.now.toISOString(), book = structuredClone(input.book);
  if (![m.bid, m.ask, m.pointValue, m.minimumLot, m.maximumLot, m.lotStep].every(v => Number.isFinite(v) && v > 0) ||
    m.ask < m.bid || ![input.commission, input.slippage].every(v => Number.isFinite(v) && v >= 0)) {
    throw new Error("Contratto o costi della simulazione non verificati.");
  }
  if (id === "BERTO_VARIANT_10") {
    return advanceBerto10Paper({ ...input, id, book, now });
  }
  if (id === "BERTO_VARIANT_11") {
    return advanceBerto11Paper({ ...input, id: "BERTO_VARIANT_11", book, now });
  }
  if (id !== BERTO_MAIN_PAPER_ID && id !== "BERTO_VARIANT_2" && !isGuideMethod(id)) {
    throw new Error("Motore non implementato per il bot registrato; nessuna strategia sostitutiva.");
  }
  const spread = m.ask - m.bid, trades: PaperTrade[] = [];
  for (const p of book.positions) p.value = m.pointValue;
  const bars = m.m1.filter(b => Date.parse(b.timestamp) + 60000 <= m.now.getTime() &&
    (!m.closedThrough || b.timestamp <= m.closedThrough) && (!book.lastBar || b.timestamp > book.lastBar));
  const markedEquity = () => rnd(book.cash + book.positions.filter(p => p.status === "OPEN").reduce((sum, p) => sum +
    ((p.side === "buy" ? m.bid : m.ask) - p.entry) * signOf(p.side) * p.volume * p.value -
    p.volume * input.commission * 2, 0));
  function samplePnl(p: PaperPosition, price: number, at: string, force = false) {
    if (p.status !== "OPEN" || !p.openedAt) return;
    const point: PaperPnlPoint = { at, netProfit: rnd((price - p.entry) * signOf(p.side) *
      p.volume * p.value - p.volume * input.commission * 2) };
    if (!p.pnlHistory?.length) {
      p.pnlHistory = [point];
      return;
    }
    const last = p.pnlHistory.at(-1)!;
    if (!force && Date.parse(at) - Date.parse(last.at) < 60000) return;
    const lastMinute = Math.floor(Date.parse(last.at) / 60000);
    const pointMinute = Math.floor(Date.parse(at) / 60000);
    if (pointMinute === lastMinute && last.at !== p.openedAt) p.pnlHistory[p.pnlHistory.length - 1] = point;
    else if (Date.parse(at) > Date.parse(last.at)) p.pnlHistory.push(point);
  }
  const today = clock(m.now).date;
  if (book.date !== today) {
    book.dayEquity = markedEquity(); book.date = today; book.consumed = []; book.touched = {};
  }
  function trailingAt(at: string) {
    if (id === "BERTO_DAX_0910") {
      const ds = m.d1.filter(b => b.timestamp < at).slice(-20);
      return ds.length === 20 ? 0.3 * ds.reduce((sum, b) => sum + b.high - b.low, 0) / 20 : null;
    }
    if (id === "BERTO_STRADDLE_QQQ") {
      const bs = m.m5.filter(b => Date.parse(b.timestamp) + 300000 <= Date.parse(at)).slice(-15);
      return bs.length === 15 ? 8 * bs.slice(1).reduce((sum, b, i) => sum +
        Math.max(b.high - b.low, Math.abs(b.high - bs[i]!.close), Math.abs(b.low - bs[i]!.close)), 0) / 14 : null;
    }
    return null;
  }
  function close(p: PaperPosition, price: number, at: string, reason: string) {
    const exit = rnd(price - signOf(p.side) * input.slippage);
    const costs = rnd(p.volume * input.commission * 2);
    const netProfit = rnd((exit - p.entry) * signOf(p.side) * p.volume * p.value - costs);
    p.pnlHistory ??= [];
    samplePnl(p, exit, at, true);
    trades.push({ id: p.id, group: p.group, side: p.side, entry: p.entry, exit, volume: p.volume,
      netProfit, costs, riskAmount: p.riskAmount, openedAt: p.openedAt!, closedAt: at, reason,
      pnlHistory: p.pnlHistory,
      ...(p.profitProtection ? { profitProtection: structuredClone(p.profitProtection) } : {}) });
    book.cash = rnd(book.cash + netProfit);
    book.positions = book.positions.filter(x => x.id !== p.id);
  }
  if (input.manualClose) {
    const openPositions = book.positions.filter(position => position.status === "OPEN");
    const quoteAt = Date.parse(m.quoteAt ?? "");
    if (openPositions.length && (!Number.isFinite(quoteAt) || m.now.getTime() - quoteAt < -1000 ||
      m.now.getTime() - quoteAt > AXI_MAX_QUOTE_AGE_MS)) {
      throw new Error(`WAIT_QUOTE: chiusura PAPER in attesa di un prezzo verificato entro ${AXI_MAX_QUOTE_AGE_MS / 1000} secondi.`);
    }
    for (const p of [...book.positions]) {
      if (p.status === "OPEN") {
        if (!p.openedAt || quoteAt <= Date.parse(p.openedAt)) {
          throw new Error("WAIT_QUOTE: serve una quotazione successiva all'apertura della posizione.");
        }
        close(p, p.side === "buy" ? m.bid : m.ask, m.quoteAt!, "MANUAL_CLOSE");
      } else {
        // A simulated pending entry has no broker order to send or cancel.
        book.positions = book.positions.filter(position => position.id !== p.id);
      }
    }
    delete book.manualCloseRequestedAt;
    book.equity = markedEquity();
    book.peak = Math.max(book.peak, book.equity);
    book.maxDrawdown = Math.max(book.maxDrawdown, book.peak > 0 ? (book.peak - book.equity) / book.peak * 100 : 0);
    return { book, trades, message: "Posizione PAPER chiusa al prezzo Axi verificato; bot sospeso.", ready: true };
  }
  function fill(p: PaperPosition, price: number, at: string) {
    p.status = "OPEN"; p.entry = rnd(price + signOf(p.side) * input.slippage);
    p.openedAt = at; p.extreme = p.entry; p.pnlHistory = [{ at, netProfit: 0 }];
    if (p.oco) book.positions = book.positions.filter(o => o.group !== p.group || o.id === p.id);
  }
  function manage(lo: number, hi: number, open: number, at: string, candle: boolean) {
    const exitAt = candle ? new Date(Date.parse(at) + 60000).toISOString() : at;
    const active = [...book.positions];
    const ambiguousGroups = new Set<string>();
    for (const p of active.filter(p => p.status === "PENDING" && p.oco && p.createdAt <= at)) {
      const group = active.filter(o => o.group === p.group && o.status === "PENDING");
      if (group.length > 1 && group.every(o => o.side === "buy" ? hi >= o.entry : lo <= o.entry)) ambiguousGroups.add(p.group);
    }
    book.positions = book.positions.filter(p => !ambiguousGroups.has(p.group));
    for (const p of [...book.positions]) {
      if (!book.positions.some(o => o.id === p.id)) continue;
      if (p.createdAt > at || (candle && p.openedAt && at <= p.openedAt)) continue;
      const buy = p.side === "buy", s = signOf(p.side), conservativeSpread = Math.max(p.spread, spread);
      if (p.status === "PENDING") {
        const invalid = p.invalidateAt !== undefined && (buy ? lo <= p.invalidateAt : hi >= p.invalidateAt);
        if (at >= p.exitAt || invalid) { book.positions = book.positions.filter(o => o.id !== p.id); continue; }
        const crossed = p.kind === "limit" ? buy ? lo + conservativeSpread <= p.entry : hi >= p.entry :
          buy ? hi + conservativeSpread >= p.entry : lo <= p.entry;
        if (!crossed) continue;
        const execution = p.kind === "limit" ? p.entry : buy ? Math.max(p.entry, open + conservativeSpread) : Math.min(p.entry, open);
        fill(p, execution, at);
        // No invented path in a fill candle: use the worst case if its stop is touched.
        if (candle && (buy ? lo <= p.stop : hi + conservativeSpread >= p.stop)) {
          close(p, buy ? Math.min(p.stop, open) : Math.max(p.stop, open + conservativeSpread), exitAt, "AMBIGUOUS_BAR_STOP_FIRST");
          continue;
        }
        if (candle) continue; // neither TP nor favorable trailing on a pre-fill extreme
      }
      if (!book.positions.some(o => o.id === p.id)) continue;
      if (at >= p.exitAt) { close(p, buy ? open : open + conservativeSpread, exitAt, "SESSION_EXIT"); continue; }
      const stopHit = buy ? lo <= p.stop : hi + conservativeSpread >= p.stop;
      const tpHit = p.takeProfit !== null && (buy ? hi >= p.takeProfit : lo + conservativeSpread <= p.takeProfit);
      if (stopHit) close(p, buy ? Math.min(p.stop, open) : Math.max(p.stop, open + conservativeSpread), exitAt,
        tpHit ? "AMBIGUOUS_BAR_STOP_FIRST"
          : p.profitProtection?.activated && p.profitProtection.stopPrice === p.stop ? "PROFIT_PROTECTION_STOP"
          : p.breakEvenAfterProfit && p.stop === p.entry ? "BREAKEVEN_STOP" : "STOP");
      else if (tpHit) close(p, p.takeProfit!, exitAt, "TAKE_PROFIT");
      else {
        if (candle || id === "BERTO_USDJPY_ASIA") p.extreme = buy ? Math.max(p.extreme, hi) : Math.min(p.extreme, lo + conservativeSpread);
        if (p.breakEvenAfterProfit && (p.extreme - p.entry) * s > 0 &&
          (p.stop - p.entry) * s < 0) p.stop = p.entry;
        const distance = id === BERTO_MAIN_PAPER_ID ? p.bertoMain?.trailingDistancePoints :
          id === "BERTO_VARIANT_2" ? 25 : id === "BERTO_NASDAQ_ASIA" ? 2 * p.initialRisk :
          id === "BERTO_USDJPY_ASIA" ? 3 * p.initialRisk : trailingAt(at);
        const activation = id === "BERTO_DAX_0910" ? 1.5 * p.initialRisk : 0;
        if (id === BERTO_MAIN_PAPER_ID && p.bertoMain && candle) {
          const level: BertoLevelState = { price: p.bertoMain.level, state: "POSITION_OPEN",
            order: { direction: buy ? "LONG" : "SHORT", kind: "STOP", entryStop: p.entry,
              stopLoss: p.bertoMain.initialStop, takeProfit: p.takeProfit,
              trailingDistancePoints: p.bertoMain.trailingDistancePoints,
              riskPercent: p.riskAmount > 0 ? p.riskAmount / Math.max(book.cash, 1) * 100 : 0 },
            currentStop: p.stop, favorableExtreme: p.extreme };
          const next = updateBertoTrailingStop(level, { low: lo, high: hi });
          if (next.favorableExtreme !== undefined) p.extreme = next.favorableExtreme;
          if (next.currentStop !== undefined) p.stop = next.currentStop;
        } else if (distance && (p.extreme - p.entry) * s >= activation) {
          const target = p.extreme - s * distance, step = id === "BERTO_USDJPY_ASIA" ? m.pip * 0.5 : 1e-8;
          if ((target - p.stop) * s >= step) p.stop = rnd(target);
        }
        if (id === "BERTO_VARIANT_2") {
          protectBerto2Profit(p, buy ? hi : lo + (candle ? conservativeSpread : spread),
            input.commission, input.slippage);
        }
      }
    }
    // Fade updates the whole group on the second actual paper fill.
    if (id === "BERTO_FADE_QQQ") {
      const groups = [...new Set(book.positions.map(p => p.group))];
      for (const group of groups) {
        const all = book.positions.filter(p => p.group === group), opened = all.filter(p => p.status === "OPEN");
        const closed = trades.filter(t => t.group === group);
        if (opened.length + closed.length >= 2) for (const p of all) p.takeProfit = p.groupTarget ?? p.takeProfit;
        if (!opened.length && closed.length) book.positions = book.positions.filter(p => p.group !== group);
      }
    }
  }
  for (const bar of bars) {
    manage(bar.low, bar.high, bar.open, bar.timestamp, true);
    const closedAt = new Date(Date.parse(bar.timestamp) + 60000).toISOString();
    for (const position of book.positions) samplePnl(position,
      position.side === "buy" ? bar.close : bar.close + spread, closedAt);
    book.lastBar = bar.timestamp;
  }
  manage(m.bid, m.bid, m.bid, now, false);
  for (const position of book.positions) samplePnl(position, position.side === "buy" ? m.bid : m.ask, now);
  book.equity = markedEquity();
  let decision, ready = true;
  try {
    if (id === BERTO_MAIN_PAPER_ID && !book.bertoSettings) {
      throw new Error("Configurazione BERTO 1 PAPER non acquisita; nessun ingresso simulato.");
    }
    decision = isGuideMethod(id) ? evaluateGuide({ ...m, id, book, balance: book.cash, equity: book.equity,
      hasExposure: book.positions.length > 0 }) : breakout(m, book, id,
        id === BERTO_MAIN_PAPER_ID ? book.bertoSettings! : BERTO_VARIANT_2_SETTINGS);
    if ("ready" in decision) ready = decision.ready;
  } catch (error) {
    ready = false;
    decision = { book: {} as GuideBook, signals: [] as GuideSignal[],
      waitPhase: error instanceof GuideExpectedWait ? error.waitPhase : undefined,
      message: error instanceof Error ? error.message : "Regole in attesa di dati verificati." };
  }
  // Only strategy-owned fields may merge back. evaluateGuide clones its input;
  // merging that entire object would resurrect positions closed above.
  for (const key of ["date", "consumed", "touched", "dayEquity", "highWater", "previousBid", "previousQuoteAt"] as const) {
    if (decision.book[key] !== undefined) Object.assign(book, { [key]: decision.book[key] });
  }
  if (input.enabled && book.cash > 0) {
    for (const signal of decision.signals) {
      if (signal.oco && book.positions.some(p => p.status === "OPEN")) break;
      if (id !== "BERTO_FADE_QQQ" && book.positions.length && !signal.oco) break;
      const group = hash([input.owner, id, signal.group]);
      const maxSpread = id === "BERTO_GBPUSD_ASIA" ? 3 * m.pip : id === "BERTO_USDJPY_ASIA" ? 2 * m.pip :
        id === "BERTO_DAX_0910" ? 4 : id === "BERTO_NASDAQ_ASIA" ? 5 : 2;
      if (spread > maxSpread) continue;
      const s = signOf(signal.side), quote = signal.side === "buy" ? m.ask : m.bid;
      const chase = (quote - signal.entry) * s;
      const chaseMax = [BERTO_MAIN_PAPER_ID, "BERTO_VARIANT_2", "BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ"].includes(id) ? 2 :
        Math.abs(signal.entry - signal.stop) / 2;
      if (signal.kind !== "limit" && chase > chaseMax + 1e-8) continue;
      const legs = signal.groupLegs ?? 1, risk = signal.riskPercent > 0
        ? book.cash * signal.riskPercent / 100
        : id === BERTO_MAIN_PAPER_ID ? (book.bertoSettings?.fixedLots ?? 0.01) : 0;
      const distances = signal.groupDistances?.reduce((a, b) => a + b, 0) ?? Math.abs(signal.entry - signal.stop);
      const maxLots = id === BERTO_MAIN_PAPER_ID ? (book.bertoSettings?.maximumLots ?? 50) : 50;
      const rawLots = signal.riskPercent > 0
        ? risk / ((distances + legs * (spread + input.slippage) + 2 * legs * input.commission / m.pointValue) * m.pointValue)
        : risk;
      const lots = Math.floor(Math.min(rawLots, m.maximumLot, maxLots) / m.lotStep + 1e-8) * m.lotStep;
      if (lots < m.minimumLot || !Number.isFinite(lots)) continue;
      for (let leg = 0; leg < legs; leg++) {
        const key = hash([input.owner, id, signal.key, leg]);
        if (book.positions.some(p => p.id === key)) continue;
        const entry = signal.entry - s * leg * 5;
        const kind = leg ? "limit" : signal.kind;
        const p: PaperPosition = { id: key, group, side: signal.side, entry, stop: signal.stop,
          takeProfit: leg ? signal.groupTarget! : signal.tp, volume: rnd(lots), kind,
          status: "PENDING", openedAt: null, createdAt: now, exitAt: signal.exitAt, value: m.pointValue,
          riskAmount: lots * (distances + legs * spread) * m.pointValue,
          spread, extreme: entry, initialRisk: Math.abs(entry - signal.stop), groupTarget: signal.groupTarget,
          invalidateAt: signal.invalidateAt, oco: signal.oco,
          ...(id === BERTO_MAIN_PAPER_ID ? { bertoMain: {
            level: signal.entry - s * BERTO_RULES.breakoutPoints,
            initialStop: signal.stop,
            trailingDistancePoints: book.bertoSettings!.trailingDistancePoints,
          } } : {}),
          ...(id === "BERTO_VARIANT_2" ? { profitProtection: newBerto2ProfitProtection() } : {}),
          ...(id === "BERTO_GBPUSD_ASIA" ? { breakEvenAfterProfit: true } : {}) };
        book.positions.push(p);
        if (kind === "market" || (kind === "stop" && chase >= 0)) fill(p, quote, now);
      }
    }
  }
  book.equity = markedEquity();
  book.peak = Math.max(book.peak, book.equity);
  book.maxDrawdown = Math.max(book.maxDrawdown, book.peak > 0 ? (book.peak - book.equity) / book.peak * 100 : 0);
  return { book, trades, message: decision.message, ready,
    waitPhase: "waitPhase" in decision ? decision.waitPhase : undefined };
}

function breakout(m: PaperMarket, book: PaperBook, id: PaperId, settings: BertoSettings) {
  const date = clock(m.now, "America/New_York").date;
  const cal = resolveNyseSessions(date), calendarSession = getNyseSession(date);
  const empty = { book: {} as GuideBook, signals: [] as GuideSignal[], message: "Dati della sessione USA non verificati.",
    trailingDistance: settings.trailingDistancePoints, trailingActivation: BERTO_RULES.trailingActivationFromLevelPoints, ready: false,
    waitPhase: undefined as "WAIT_SESSION" | "WAIT_FIRST_CANDLE" | undefined };
  if (calendarSession.state === "READY" && calendarSession.session.kind === "CLOSED") {
    return { ...empty, waitPhase: "WAIT_SESSION" as const, message: "Sessione USA chiusa: nessun nuovo ingresso." };
  }
  if (cal.state !== "READY") return { ...empty, message: cal.reason };
  const current = cal.current, previous = cal.previous;
  if (!current.openAt || !current.forcedExitAt) return empty;
  const exitAt = Date.parse(localUtc(clock(m.now, "Europe/Rome").date, "21:55"));
  const sessionExitAt = id === BERTO_MAIN_PAPER_ID
    ? idExitAt(current.forcedExitAt, exitAt) : current.forcedExitAt;
  if (m.now.getTime() < Date.parse(current.openAt) || m.now.getTime() >= Date.parse(sessionExitAt)) {
    return { ...empty, waitPhase: "WAIT_SESSION" as const,
      message: m.now.getTime() < Date.parse(current.openAt) ? "In attesa dell'apertura della sessione USA."
        : "Finestra dei nuovi ingressi USA terminata per oggi." };
  }
  if (!m.qqqCandle) return { ...empty, message: "Dati QQQ della seduta precedente non verificati." };
  const opening = m.m1.find(b => b.timestamp === current.openAt);
  if (!opening) return m.now.getTime() < Date.parse(current.openAt) + 60000
    ? { ...empty, waitPhase: "WAIT_FIRST_CANDLE" as const, message: "In attesa della prima candela M1 chiusa." }
    : { ...empty, message: "Candela M1 di apertura USA mancante o non verificata." };
  const prior = derivePreviousSession(m.m1.filter(b => b.timestamp >= previous.openAt! &&
    b.timestamp < previous.closeAt!), previous.openAt!, new Date(Date.parse(previous.closeAt!) - 60000).toISOString(),
  previous.date, previous.kind as "REGULAR" | "HALF_DAY");
  if (!prior.value) throw new Error("Seduta precedente incompleta per Breakout QQQ simulato.");
  const plan = createBertoDailyPlan(m.qqqCandle, opening.open, { previousSession: prior.value,
    sessionKind: current.kind, settings });
  if (!plan.active || plan.direction === "NONE") return { ...empty, ready: true, message: plan.suspensionReason ?? empty.message };
  let levels = book.breakoutDate === current.date && book.breakout ? structuredClone(book.breakout) :
    plan.levels.map(l => ({ price: l.price, state: "ARMED" as const }));
  const session = m.m1.filter(b => b.timestamp >= current.openAt! && Date.parse(b.timestamp) + 60000 <= m.now.getTime() &&
    (!m.closedThrough || b.timestamp <= m.closedThrough));
  const signals: GuideSignal[] = [];
  for (let i = 0; i < session.length; i++) {
    const b = session[i]!;
    levels = levels.map(level => {
      if (level.state !== "ARMED") return level;
      const next = evaluateFirstTouch(level, { low: b.low, high: b.high, previousClose: session[i - 1]?.close ?? b.open,
        at: b.timestamp }, plan.direction as "LONG" | "SHORT", current.kind as "REGULAR" | "HALF_DAY", settings);
      const candleClosedAt = Date.parse(b.timestamp) + 60000;
      const signalLifetime = id === BERTO_MAIN_PAPER_ID ? 15000 : 120000;
      if (next.state === "PENDING_BREAKOUT" && (Date.parse(b.timestamp) < m.activatedAt.getTime() ||
        m.now.getTime() - candleClosedAt >= signalLifetime)) return { ...next, state: "EXPIRED" };
      if (next.state === "PENDING_BREAKOUT" && next.order && !book.positions.length) {
        const o = next.order, key = `${current.date}:${level.price}`;
        signals.push({ key, group: key, side: o.direction === "LONG" ? "buy" : "sell", kind: "stop",
          entry: o.entryStop, stop: o.stopLoss, tp: o.takeProfit, riskPercent: o.riskPercent, exitAt: sessionExitAt });
      }
      return next;
    });
  }
  book.breakout = levels; book.breakoutDate = current.date;
  return { ...empty, ready: true, signals, message: "Breakout QQQ: condizioni valutate con dati Axi, esecuzioni solo simulate." };
}

function idExitAt(nyseExit: string, romeExit: number) {
  return new Date(Math.min(Date.parse(nyseExit), romeExit)).toISOString();
}

export function paperStatistics(trades: BertoSimulationTrade[]) {
  const groups = new Map<string, { net: number; risk: number }>();
  let gains = 0, losses = 0, costs = 0;
  for (const t of trades) {
    const g = groups.get(t.group) ?? { net: 0, risk: 0 };
    g.net += t.netProfit; g.risk = Math.max(g.risk, t.riskAmount); groups.set(t.group, g);
    costs += t.costs;
  }
  const gs = [...groups.values()];
  for (const g of gs) { if (g.net > 0) gains += g.net; else losses -= g.net; }
  return { closedTrades: groups.size, winRate: gs.length ? gs.filter(g => g.net > 0).length / gs.length * 100 : null,
    profitFactor: losses > 0 ? gains / losses : null,
    averageR: gs.length ? gs.reduce((sum, g) => sum + (g.risk > 0 ? g.net / g.risk : 0), 0) / gs.length : null,
    totalCosts: costs };
}
