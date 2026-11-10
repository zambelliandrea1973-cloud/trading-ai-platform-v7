import { createHash } from "node:crypto";
import { evaluateRiskBudget, type RiskControls } from "../strategyModeManager";
import { explainH1Gap, type VerifiedClosure } from "./session-calendar";

export const BOT_ID = "ANDREA10" as const;
export const HOUR = 3_600_000;
export const STRATEGY = "H1_BREAKOUT_20_1R_V1";
export type Bar = { at: number; open: number; high: number; low: number; close: number };
export type Side = "BUY" | "SELL";
export type Signal = { symbol: string; side: Side; signalAt: number; upper: number; lower: number; key: string };
export type Costs = { commissionPerLot: number; slippagePoints: number };
export type Contract = { pointValue: number; minimumLot: number; maximumLot: number; lotStep: number };
export type Quote = { bid: number; ask: number; at: number };
export type Position = {
  id: string; symbol: string; brokerSymbol: string; side: Side; entry: number; stop: number; target: number;
  volume: number; value: number; commissionPerLot: number; slippagePoints: number; riskAmount: number;
  openedAt: string; signalKey: string; lastQuoteAt: number;
  swapPerLotPerDay?: number; swapTripleDay?: number;
};
export const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export const positive = (n: unknown): n is number => finite(n) && n > 0;
export const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function freshQuote(q: Quote, now: number) {
  return [q.bid, q.ask].every(positive) && q.ask >= q.bid && finite(q.at) && q.at <= now + 1000 && now - q.at <= 10_000;
}

/** Bars are native bid bars; last H1 must be proved closed by the terminal tick. */
export function scan(symbol: string, bars: Bar[], now: number, quoteAt: number, closures: VerifiedClosure[] = []):
  { reason: string; signal?: Signal } {
  if (!["US500", "NASDAQ"].includes(symbol)) return { reason: "SYMBOL_NOT_APPROVED" };
  if (bars.length < 21) return { reason: "INSUFFICIENT_CLOSED_H1" };
  const sample = bars.slice(-21);
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i]!;
    if (![b.open, b.high, b.low, b.close].every(positive) || !finite(b.at) ||
      b.at % HOUR !== 0 || b.low > Math.min(b.open, b.close) ||
      b.high < Math.max(b.open, b.close) || b.low > b.high) return { reason: "INVALID_H1" };
    if (i) {
      const gap = explainH1Gap(symbol, sample[i - 1]!.at, b.at, closures);
      if (gap === "INVALID_ORDER") return { reason: "H1_GAP_OR_DUPLICATE" };
      if (gap === "MISSING_OPEN_H1_OR_UNVERIFIED_EXCEPTION")
        return { reason: "H1_MISSING_OPEN_OR_UNVERIFIED_EXCEPTION" };
    }
    if (b.at + HOUR > Math.min(now, quoteAt)) return { reason: "H1_NOT_CLOSED" };
  }
  const last = sample.at(-1)!;
  // A new quote must not resurrect a signal from an earlier H1.
  if (now - (last.at + HOUR) > 90_000) return { reason: "SIGNAL_EXPIRED" };
  const history = sample.slice(0, -1);
  const upper = Math.max(...history.map(b => b.high)), lower = Math.min(...history.map(b => b.low));
  if (last.close <= upper && last.close >= lower) return { reason: "NO_BREAKOUT" };
  const side = last.close > upper ? "BUY" : "SELL";
  const key = digest([STRATEGY, symbol, last.at, side]);
  return { reason: "BREAKOUT_CONFIRMED", signal: { symbol, side, signalAt: last.at + HOUR, upper, lower, key } };
}

/** Real bid/ask entry, not the historical breakout close; target is 1R from entry. */
export function size(signal: Signal, q: Quote, c: Contract, costs: Costs, equity: number, now: number) {
  if (!freshQuote(q, now)) throw new Error("WAIT_FRESH_QUOTE");
  if (![c.pointValue, c.minimumLot, c.maximumLot, c.lotStep, equity].every(positive) ||
    c.maximumLot < c.minimumLot || !finite(costs.commissionPerLot) || costs.commissionPerLot < 0 ||
    !finite(costs.slippagePoints) || costs.slippagePoints < 0) throw new Error("WAIT_VERIFIED_CONTRACT_AND_COSTS");
  if (now < signal.signalAt || now - signal.signalAt > 90_000) throw new Error("SIGNAL_EXPIRED");
  const sign = signal.side === "BUY" ? 1 : -1;
  // Require the currently executable market to remain beyond the broken boundary.
  if (signal.side === "BUY" ? q.bid <= signal.upper : q.ask >= signal.lower) throw new Error("BREAKOUT_RETRACTED");
  const entry = (sign === 1 ? q.ask : q.bid) + sign * costs.slippagePoints;
  const stop = sign === 1 ? signal.lower : signal.upper;
  const distance = sign * (entry - stop);
  const target = entry + sign * distance;
  if (!positive(distance) || !positive(stop) || !positive(target)) throw new Error("INVALID_PROTECTION");
  const riskPerLot = (distance + costs.slippagePoints) * c.pointValue + 2 * costs.commissionPerLot;
  const budget = equity * .0025;
  const volume = Number((Math.floor((Math.min(c.maximumLot, budget / riskPerLot) + 1e-12) / c.lotStep) * c.lotStep).toFixed(8));
  const riskAmount = volume * riskPerLot;
  if (volume < c.minimumLot || riskAmount > budget + 1e-8) throw new Error("MINIMUM_LOT_EXCEEDS_RISK");
  return { entry, stop, target, volume, riskAmount };
}

/** Missing risk measurements must block, never become zero or omitted checks. */
export function approveRisk(controls: RiskControls, input: {
  equity: number; riskAmount: number; nativeRisk: number; dailyLossPct: number; openPositionCount: number;
  nativeProtected: boolean; exposureSymbols: string[]; brokerSymbol: string; margin: number; freeMargin: number;
}) {
  if (![input.equity, input.margin, input.freeMargin, input.riskAmount].every(positive) ||
    ![input.nativeRisk, input.dailyLossPct, input.openPositionCount].every(n => finite(n) && n >= 0) ||
    !input.nativeProtected || input.exposureSymbols.includes(input.brokerSymbol)) return { allowed: false, reasons: ["RISK_EVIDENCE_INCOMPLETE_OR_SYMBOL_CONFLICT"] };
  if (input.riskAmount > input.equity * .0025 + 1e-8 || input.margin > input.freeMargin)
    return { allowed: false, reasons: ["RISK_OR_MARGIN_LIMIT"] };
  return evaluateRiskBudget(controls, {
    riskPerTradePct: 100 * input.riskAmount / input.equity, dailyLossPct: input.dailyLossPct,
    openExposurePct: 100 * (input.nativeRisk + input.riskAmount) / input.equity,
    openPositionCount: input.openPositionCount,
  });
}

/** Exit on first subsequent verified executable quote, including adverse gaps.
 * A historical stop/target is never used as an invented fill.
 */
export function exit(p: Position, q: Quote, now: number, pointValue = p.value, documentedFinancing?: number) {
  if (documentedFinancing !== undefined && !finite(documentedFinancing)) throw new Error("INVALID_DOCUMENTED_FINANCING");
  if (!positive(pointValue)) return null;
  if (!freshQuote(q, now) || q.at <= p.lastQuoteAt || q.at < Date.parse(p.openedAt)) return null;
  const sign = p.side === "BUY" ? 1 : -1, executable = sign === 1 ? q.bid : q.ask;
  const stopped = sign * (executable - p.stop) <= 0;
  const target = sign * (executable - p.target) >= 0;
  if (!stopped && !target) return null;
  const price = executable - sign * p.slippagePoints;
  return { price, at: new Date(q.at).toISOString(), reason: stopped ? "STOP" : "TARGET",
    netProfit: sign * (price - p.entry) * p.volume * pointValue -
      2 * p.commissionPerLot * p.volume - (documentedFinancing ?? financingCost(p, q.at)) };
}

/** Conservative PAPER expense, not broker-realized swap or assumed swap credit.
 * Axi rollover follows New York 17:00, not Italian midnight or fixed UTC time.
 */
export function financingCost(p: Position, to: number) {
  const from = Date.parse(p.openedAt), day = 86_400_000;
  if (!finite(from) || !finite(to) || to < from || to - from > 3660 * day) throw new Error("INVALID_FINANCING_TIMELINE");
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric",
    hourCycle: "h23", weekday: "short" });
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  let units = 0;
  for (let date = Math.floor(from / day) * day; date <= to; date += day) {
    for (const utcHour of [21, 22]) {
      const event = date + utcHour * 3_600_000;
      if (event <= from || event > to) continue;
      const parts = fmt.formatToParts(new Date(event));
      if (parts.find(x => x.type === "hour")?.value !== "17") continue;
      const wd = weekday.indexOf(parts.find(x => x.type === "weekday")?.value ?? "");
      if (wd < 1 || wd > 5) continue;
      if (!finite(p.swapPerLotPerDay) || p.swapPerLotPerDay < 0 ||
        !Number.isInteger(p.swapTripleDay) || p.swapTripleDay! < 1 || p.swapTripleDay! > 5)
        throw new Error("VERIFIED_OVERNIGHT_SWAP_REQUIRED");
      units += wd === p.swapTripleDay ? 3 : 1;
    }
  }
  return units * (p.swapPerLotPerDay ?? 0) * p.volume;
}
