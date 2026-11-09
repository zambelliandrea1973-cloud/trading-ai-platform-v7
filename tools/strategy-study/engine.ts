import { assessAndrea9, DEFAULT_ANDREA9, atr, ema, type Bar } from "../../artifacts/api-server/src/lib/andrea9-engine";

export type Method = "TREND" | "BREAKOUT" | "REENTRY";
export type Costs = { spread: number; pointValue: number; commission: number; slippageAtr: number };
export type Trade = { openedAt: string; closedAt: string; side: "buy" | "sell"; grossR: number; netR: number; exit: string };
export type StudyResult = { method: Method; trades: Trade[]; excludedPaths: number; signals: number };
export const methods: Method[] = ["TREND", "BREAKOUT", "REENTRY"];
const HOUR = 3600000;

/** Fixed hypotheses, not fitted parameters. Native closed bars only.
 * All entries use the NEXT H1 open, after the signal candle has closed.
 * The 10:00–17:00 UTC benchmark session is a study choice, not a BERTO rule.
 */
export function signal(method: Method, h1: Bar[], h4: Bar[], at: number) {
  if (method === "REENTRY") {
    const a = assessAndrea9(h1, h4.filter(b => Date.parse(b.timestamp) + 4 * HOUR <= at), DEFAULT_ANDREA9, at);
    return a.candidate ? { side: a.candidate.side, target: a.candidate.ema } : null;
  }
  const last = h1.at(-1)!;
  if (method === "BREAKOUT") {
    const prior = h1.slice(-21, -1);
    return last.close > Math.max(...prior.map(b => b.high)) ? { side: "buy" as const, target: null }
      : last.close < Math.min(...prior.map(b => b.low)) ? { side: "sell" as const, target: null } : null;
  }
  const slow = ema(h1, 50), fast = ema(h1, 20), before = ema(h1.slice(0, -3), 50);
  return fast > slow && slow > before ? { side: "buy" as const, target: null }
    : fast < slow && slow < before ? { side: "sell" as const, target: null } : null;
}

export function simulate(method: Method, h1: Bar[], h4: Bar[], costs: Costs, spreadFactor = 1): StudyResult {
  const result: StudyResult = { method, trades: [], excludedPaths: 0, signals: 0 };
  let position: { at: string; side: "buy" | "sell"; entry: number; reference: number; stop: number;
    target: number; risk: number; slip: number; direction: number } | null = null;
  const spread = costs.spread * spreadFactor;
  for (let i = 100; i < h1.length; i++) {
    const bar = h1[i], at = Date.parse(bar.timestamp), hour = new Date(at).getUTCHours();
    const contiguous = at - Date.parse(h1[i - 1].timestamp) === HOUR;
    if (position && !contiguous) {
      // The path is unknown; do not fabricate an exit or turn it into a zero-return trade.
      result.excludedPaths++; position = null;
    }
    if (!position && contiguous && hour >= 10 && hour < 17) {
      const history = h1.slice(0, i);
      const proposal = signal(method, history, h4, at);
      if (proposal) {
        result.signals++;
        const a = atr(history, 14), direction = proposal.side === "buy" ? 1 : -1;
        const slip = a * costs.slippageAtr, risk = 1.5 * a;
        const entry = bar.open + (direction > 0 ? spread : 0) + direction * slip;
        const target = proposal.target ?? entry + direction * 3 * a;
        if (![entry, target, risk, slip].every(Number.isFinite) || risk <= 0 || (target - entry) * direction <= 0) continue;
        if (method === "REENTRY" && ((target - entry) * direction - slip -
          2 * costs.commission / costs.pointValue) / risk < DEFAULT_ANDREA9.minRewardRisk) continue;
        position = { at: bar.timestamp, side: proposal.side, entry, reference: bar.open,
          stop: entry - direction * risk, target, risk, slip, direction };
      }
    }
    if (!position) continue;
    const p = position, offset = p.direction < 0 ? spread : 0;
    const open = bar.open + offset, low = bar.low + offset, high = bar.high + offset;
    const stop = p.direction > 0 ? low <= p.stop : high >= p.stop;
    const target = p.direction > 0 ? high >= p.target : low <= p.target;
    let price: number | null = null, reason = "", closedAt = new Date(at + HOUR).toISOString();
    if (stop) {
      price = p.direction > 0 ? Math.min(open, p.stop) : Math.max(open, p.stop);
      reason = target ? "AMBIGUOUS_STOP_FIRST" : "STOP";
    } else if (target) {
      price = p.target; reason = "TARGET";
    } else if (hour >= 16 || hour < 10) {
      price = bar.close + offset; reason = "SESSION_EXIT";
    }
    if (price !== null) {
      const exit = price - p.direction * p.slip;
      const netPoints = (exit - p.entry) * p.direction - 2 * costs.commission / costs.pointValue;
      // "Gross" strips modeled trading costs from the same hypothetical price path.
      const grossPoints = ((price - offset) - p.reference) * p.direction;
      result.trades.push({ openedAt: p.at, closedAt, side: p.side,
        grossR: grossPoints / p.risk, netR: netPoints / p.risk, exit: reason });
      position = null;
    }
  }
  if (position) result.excludedPaths++;
  return result;
}

export function statistics(trades: Trade[]) {
  let equity = 0, peak = 0, drawdown = 0;
  for (const t of trades) { equity += t.netR; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, peak - equity); }
  const gains = trades.reduce((s, t) => s + Math.max(0, t.netR), 0);
  const losses = -trades.reduce((s, t) => s + Math.min(0, t.netR), 0);
  return { count: trades.length, long: trades.filter(t => t.side === "buy").length,
    short: trades.filter(t => t.side === "sell").length,
    wins: trades.filter(t => t.netR > 0).length,
    netR: equity, meanR: trades.length ? equity / trades.length : null,
    drawdownR: drawdown, profitFactor: losses ? gains / losses : null };
}
