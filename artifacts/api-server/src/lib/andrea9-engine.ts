import { createHash } from "node:crypto";
import { z } from "zod";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import type { Andrea9Learning } from "./andrea9-learning";

export const ANDREA9_ID = "STATISTICAL_MEAN_REVERSION_V1";
export const Andrea9Parameters = z.object({
  emaPeriod: z.number().int().min(20).max(200).default(50),
  zPeriod: z.number().int().min(20).max(200).default(50),
  atrPeriod: z.number().int().min(5).max(50).default(14),
  zThreshold: z.number().min(1.5).max(4).default(2),
  stopAtr: z.number().min(1).max(3).default(1.5),
  minRewardRisk: z.number().min(1).max(4).default(1.2),
  maxH4SlopeAtr: z.number().positive().max(2).default(0.5),
  maxVolatilityRatio: z.number().min(1).max(4).default(2),
  maxSpreadAtr: z.number().positive().max(0.1).default(0.05),
  slippageAtr: z.number().min(0.01).max(0.1).default(0.02),
  commissionPerLot: z.number().min(0).max(100).default(1),
  riskPercent: z.number().positive().max(0.5).default(0.5),
  maxAggregateRiskPercent: z.number().positive().max(5).default(5),
  maxDailyLossPercent: z.number().positive().max(4).default(2),
  correlationLimit: z.number().min(0.5).max(1).default(0.8),
  maxHoldingBars: z.number().int().min(1).max(48).default(48),
}).strict();
export type Params = z.infer<typeof Andrea9Parameters>;
export const DEFAULT_ANDREA9 = Andrea9Parameters.parse({});
export type Bar = { timestamp: string; open: number; high: number; low: number; close: number };
export type Candidate = { side: "buy" | "sell"; signalAt: string; ema: number; atr: number; z: number; previousZ: number };
export type Assessment = { reason: string; signalAt?: string; candidate?: Candidate; z?: number; slope?: number; volatility?: number };
export type Andrea9StateFeatures = {
  signalAt: string; z: number; previousZ: number; slope: number; volatility: number; atr: number; ema: number;
};
export type PositionMovement = {
  samples: number; maxFavorableR: number; maxAdverseR: number; maxGivebackR: number;
  peakR: number; lastAt?: string;
};
export type Andrea9PositionForecast = {
  status: "READY" | "INSUFFICIENT_HISTORY";
  method: "HISTORICAL_H1_ANALOGS";
  generatedAt: string;
  horizonBars: number;
  analogCount: number;
  lookbackStart: string | null;
  lookbackEnd: string | null;
  stopPct: number | null;
  targetPct: number | null;
  horizonPct: number | null;
  meanNetProfit: number | null;
  medianNetProfit: number | null;
  p10NetProfit: number | null;
  p90NetProfit: number | null;
  meanNetR: number | null;
  meanMfeR: number | null;
  meanMaeR: number | null;
  meanGivebackR: number | null;
  reason: string | null;
};
export type Position = {
  id: string; symbol: string; brokerSymbol: string; side: "buy" | "sell"; openedAt: string;
  signalAt: string; entry: number; stop: number; takeProfit: number; volume: number; riskAmount: number;
  value: number; spread: number; slippage: number; commission: number; swapPerDay: number;
  lastBar?: string; heldBars: number; lastH1?: string; openPnl: number;
  learningProfile?: "baseline" | "responsive" | "selective" | "strict";
  entryEvidence?: { z: number; previousZ: number; slope: number; volatility: number; atr: number; ema: number;
    zThreshold: number; maxH4SlopeAtr: number; maxVolatilityRatio: number; minRewardRisk: number };
  movement?: PositionMovement;
};
export type Event = { id: string; at: string; type: string; symbol: string; detail: Record<string, unknown> };
export type Book = {
  version: 1; cash: number; equity: number; peak: number; maxDrawdown: number; activeFrom: string;
  params: Params; position: Position | null; consumed: Record<string, string>;
  brokerSymbols: Record<string, string>; diagnostics: Record<string, Assessment>;
  positionForecast?: Andrea9PositionForecast | null;
  day?: string; dayBrokerEquity?: number; dayPaperEquity?: number; lastMarkedAt?: string;
  learning?: Andrea9Learning;
};
export const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export const round = (n: number) => Number(n.toFixed(8));
export function initialAndrea9(now: string, params = DEFAULT_ANDREA9): Book {
  return { version: 1, cash: 5000, equity: 5000, peak: 5000, maxDrawdown: 0, activeFrom: now,
    params: Andrea9Parameters.parse(params), position: null, consumed: {}, brokerSymbols: {}, diagnostics: {} };
}
export function assertBars(bars: Bar[], duration: number, now: number) {
  if (!Array.isArray(bars) || bars.length < 2) throw new Error("WAIT_HISTORY: storico nativo insufficiente.");
  let previous = -Infinity;
  for (const b of bars) {
    const time = Date.parse(b.timestamp);
    if (!Number.isFinite(time) || time <= previous || time + duration > now ||
      ![b.open, b.high, b.low, b.close].every(v => Number.isFinite(v) && v > 0) ||
      b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close)) {
      throw new Error("WAIT_HISTORY: candele native chiuse non verificate.");
    }
    previous = time;
  }
}
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
export function ema(bars: Bar[], period: number) {
  if (bars.length < period) return NaN;
  let value = mean(bars.slice(0, period).map(b => b.close));
  for (const b of bars.slice(period)) value += 2 / (period + 1) * (b.close - value);
  return value;
}
export function atr(bars: Bar[], period: number) {
  if (bars.length <= period) return NaN;
  const ranges = bars.slice(1).map((b, i) =>
    Math.max(b.high - b.low, Math.abs(b.high - bars[i]!.close), Math.abs(b.low - bars[i]!.close)));
  let value = mean(ranges.slice(0, period));
  for (const r of ranges.slice(period)) value = (value * (period - 1) + r) / period;
  return value;
}
function zscore(bars: Bar[], period: number) {
  if (bars.length < period) return NaN;
  const prices = bars.slice(-period).map(b => b.close), avg = mean(prices);
  const deviation = Math.sqrt(mean(prices.map(v => (v - avg) ** 2)));
  return deviation > 0 ? (prices.at(-1)! - avg) / deviation : NaN;
}
/** Causal state features from closed native bars; usable after entry-signal freshness expires. */
export function andrea9StateFeatures(h1: Bar[], h4: Bar[], params: Params, now: number):
  { features: Andrea9StateFeatures } | { signalAt: string; reason: string } {
  assertBars(h1, 3_600_000, now); assertBars(h4, 14_400_000, now);
  const last = h1.at(-1)!, signalAt = new Date(Date.parse(last.timestamp) + 3_600_000).toISOString();
  const context = h4.filter(b => Date.parse(b.timestamp) + 14_400_000 <= Date.parse(signalAt));
  if (h1.length < Math.max(params.zPeriod + 1, params.emaPeriod + 1, params.atrPeriod + 21) ||
    context.length < Math.max(params.emaPeriod + 3, params.atrPeriod + 1)) {
    return { signalAt, reason: "WAIT_HISTORY: riscaldamento indicatori H1/H4 incompleto." };
  }
  const z = zscore(h1, params.zPeriod), previousZ = zscore(h1.slice(0, -1), params.zPeriod);
  const value = atr(h1, params.atrPeriod), contextAtr = atr(context, params.atrPeriod);
  const slope = Math.abs(ema(context, params.emaPeriod) - ema(context.slice(0, -3), params.emaPeriod)) / contextAtr;
  const previousAtr = atr(h1.slice(0, -20), params.atrPeriod), volatility = value / previousAtr;
  if (![z, previousZ, value, contextAtr, slope, volatility].every(Number.isFinite) || value <= 0) {
    return { signalAt, reason: "WAIT_INDICATORS: dispersione o ATR non calcolabili." };
  }
  return { features: { signalAt, z, previousZ, slope, volatility, atr: value, ema: ema(h1, params.emaPeriod) } };
}

/** Causal: H4 is truncated at the H1 decision boundary, never at the caller's later clock. */
export function assessAndrea9(h1: Bar[], h4: Bar[], params: Params, now: number): Assessment {
  const state = andrea9StateFeatures(h1, h4, params, now);
  if (!("features" in state)) return { signalAt: state.signalAt, reason: state.reason };
  const { signalAt, z, previousZ, slope, volatility, atr: value, ema: currentEma } = state.features;
  if (now - Date.parse(signalAt) > 300_000) {
    return { signalAt, z, slope, volatility, reason: "WAIT_H1: ultima H1 non appena chiusa; nessun ingresso retroattivo." };
  }
  const metrics = { signalAt, z, slope, volatility };
  if (slope > params.maxH4SlopeAtr) return { ...metrics, reason: "REJECT_TREND: pendenza EMA H4 eccessiva rispetto all’ATR H4." };
  if (volatility > params.maxVolatilityRatio) return { ...metrics, reason: "REJECT_VOLATILITY: ATR H1 anomalo rispetto al riferimento precedente." };
  const side = previousZ <= -params.zThreshold && z > previousZ && z < 0 ? "buy"
    : previousZ >= params.zThreshold && z < previousZ && z > 0 ? "sell" : null;
  if (!side) return { ...metrics, reason: "WAIT_REENTRY: manca una H1 di rientro da eccesso ±Z." };
  return { ...metrics, reason: "CANDIDATE", candidate: { side, signalAt, z, previousZ, atr: value, ema: currentEma } };
}
export function correlation(a: Bar[], b: Bar[], count = 50): number | null {
  const byTime = new Map(b.map((bar, i) => [bar.timestamp, i ? bar.close / b[i - 1]!.close - 1 : null]));
  const pairs = a.slice(1).flatMap((bar, i) => {
    const other = byTime.get(bar.timestamp);
    return other == null || a[i]!.timestamp !== b[(b.findIndex(v => v.timestamp === bar.timestamp)) - 1]?.timestamp
      ? [] : [[bar.close / a[i]!.close - 1, other]];
  }).slice(-count);
  if (pairs.length < count) return null;
  const ma = mean(pairs.map(p => p[0]!)), mb = mean(pairs.map(p => p[1]!));
  const varianceA = pairs.reduce((s, p) => s + (p[0]! - ma) ** 2, 0);
  const varianceB = pairs.reduce((s, p) => s + (p[1]! - mb) ** 2, 0);
  return varianceA && varianceB ? pairs.reduce((s, p) => s + (p[0]! - ma) * (p[1]! - mb), 0) / Math.sqrt(varianceA * varianceB) : null;
}
export function event(at: string, type: string, symbol: string, detail: Record<string, unknown>): Event {
  return { id: digest([ANDREA9_ID, type, symbol, at, detail]), at, type, symbol, detail };
}
/** Conservative financing estimate: charge three negative swap units per elapsed calendar day; never assume swap credits. */
const swapCost = (p: Position, at: string) => Math.floor(Math.max(0, Date.parse(at) - Date.parse(p.openedAt)) / 86_400_000) * 3 * p.swapPerDay * p.volume;
function observePositionPath(p: Position, at: string, netMarks: number[]) {
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs) || (p.movement?.lastAt && atMs <= Date.parse(p.movement.lastAt)) || p.riskAmount <= 0) return;
  const values = netMarks.map(value => value / p.riskAmount).filter(Number.isFinite);
  if (!values.length) return;
  const closeR = values.at(-1)!;
  const movement = p.movement ?? { samples: 0, maxFavorableR: 0, maxAdverseR: 0, maxGivebackR: 0, peakR: 0 };
  const peakR = Math.max(movement.peakR, ...values);
  p.movement = {
    samples: movement.samples + 1,
    maxFavorableR: Math.max(movement.maxFavorableR, ...values),
    maxAdverseR: Math.min(movement.maxAdverseR, ...values),
    maxGivebackR: Math.max(movement.maxGivebackR, peakR - closeR),
    peakR,
    lastAt: at,
  };
}
export function manageAndrea9(book: Book, input: { now: string; symbol: string; bid: number; ask: number; value: number;
  m1: Bar[]; h1: Bar[]; forceClose?: boolean; quoteAt?: string }) {
  const events: Event[] = [], p = book.position;
  if (!p || p.symbol !== input.symbol) return events;
  const direction = p.side === "buy" ? 1 : -1, spread = Math.max(p.spread, input.ask - input.bid);
  // Missing M1 coverage after downtime prevents favorable fills inferred from an incomplete path.
  const from = p.lastBar ? Date.parse(p.lastBar) + 60_000 : Math.ceil(Date.parse(p.openedAt) / 60000) * 60000;
  const held = input.h1.filter(b => Date.parse(b.timestamp) + 3_600_000 > Date.parse(p.openedAt) &&
    (!p.lastH1 || b.timestamp > p.lastH1));
  const deadlineBar = held[Math.max(0, book.params.maxHoldingBars - p.heldBars - 1)];
  const deadline = deadlineBar ? Date.parse(deadlineBar.timestamp) + 3_600_000 : null;
  if (!input.forceClose && input.m1.length && Date.parse(input.m1[0]!.timestamp) > from + 60_000) {
    throw new Error("WAIT_RECONCILIATION: storico M1 insufficiente dopo l’interruzione; posizione e capitale conservati.");
  }
  const close = (price: number, at: string, reason: string) => {
    const exit = price - direction * p.slippage;
    const costs = p.commission * p.volume * 2 + swapCost(p, at);
    const netProfit = round((exit - p.entry) * direction * p.volume * input.value - costs);
    observePositionPath(p, at, [netProfit]);
    events.push(event(at, "CLOSE", p.symbol, { ...p, exit, costs, netProfit, reason }));
    book.cash = round(book.cash + netProfit); book.position = null;
  };
  if (input.forceClose) {
    const quoteAt = Date.parse(input.quoteAt ?? "");
    const now = Date.parse(input.now);
    if (!Number.isFinite(quoteAt) || quoteAt <= Date.parse(p.openedAt) ||
      now - quoteAt < -1000 || now - quoteAt > AXI_MAX_QUOTE_AGE_MS) {
      throw new Error("WAIT_QUOTE: serve un tick Axi recente e successivo all'apertura della posizione.");
    }
    close(p.side === "buy" ? input.bid : input.ask, input.quoteAt!, "MANUAL_CLOSE");
    delete (book as Book & { manualCloseRequestedAt?: string }).manualCloseRequestedAt;
    markAndrea9(book, input.now);
    return events;
  }
  for (const bar of input.m1.filter(b => Date.parse(b.timestamp) >= from)) {
    if (deadline !== null && Date.parse(bar.timestamp) >= deadline) {
      close(bar.open + (direction < 0 ? spread : 0), bar.timestamp, "TIME_EXIT_H1"); break;
    }
    const at = new Date(Date.parse(bar.timestamp) + 60_000).toISOString();
    const lo = bar.low + (direction < 0 ? spread : 0), hi = bar.high + (direction < 0 ? spread : 0);
    const stop = direction > 0 ? lo <= p.stop : hi >= p.stop;
    const target = direction > 0 ? hi >= p.takeProfit : lo <= p.takeProfit;
    if (stop) { close(direction > 0 ? Math.min(p.stop, bar.open) : Math.max(p.stop, bar.open + spread), at,
      target ? "AMBIGUOUS_M1_STOP_FIRST" : "STOP"); break; }
    if (target) { close(p.takeProfit, at, "TAKE_PROFIT"); break; }
    const mark = (price: number) => {
      const slipped = price - direction * p.slippage;
      return (slipped - p.entry) * direction * p.volume * input.value -
        p.commission * p.volume * 2 - swapCost(p, at);
    };
    const lowMark = mark(direction > 0 ? bar.low : bar.low + spread);
    const highMark = mark(direction > 0 ? bar.high : bar.high + spread);
    const closeMark = mark(direction > 0 ? bar.close : bar.close + spread);
    observePositionPath(p, at, [lowMark, highMark, closeMark]);
    p.lastBar = bar.timestamp;
  }
  if (book.position) {
    p.heldBars += held.length; if (held.length) p.lastH1 = held.at(-1)!.timestamp;
    if (p.heldBars >= book.params.maxHoldingBars) close(direction > 0 ? input.bid : input.ask, input.now, "TIME_EXIT_H1");
    else if ((direction > 0 ? input.bid <= p.stop : input.ask >= p.stop)) close(direction > 0 ? input.bid : input.ask, input.now, "STOP_QUOTE_OR_GAP");
    else if ((direction > 0 ? input.bid >= p.takeProfit : input.ask <= p.takeProfit)) close(p.takeProfit, input.now, "TAKE_PROFIT");
  }
  if (book.position) {
    p.value = input.value;
    p.openPnl = round(((direction > 0 ? input.bid : input.ask) - p.entry) * direction * p.volume * p.value -
      p.commission * p.volume * 2 - swapCost(p, input.now));
  }
  markAndrea9(book, input.now);
  return events;
}
export function markAndrea9(book: Book, at: string) {
  book.equity = round(book.cash + (book.position?.openPnl ?? 0));
  book.peak = Math.max(book.peak, book.equity);
  book.maxDrawdown = Math.max(book.maxDrawdown, (book.peak - book.equity) / book.peak * 100);
  book.lastMarkedAt = at;
}
