import type { BertoDemoStatus, BertoVariantMetrics } from "@workspace/api-zod";

/** Closed native trades only: never scale BERTO fills into fictitious variant results. */
export function bertoVariantMetrics(report: BertoDemoStatus, initialCapital: unknown): BertoVariantMetrics {
  const capital = typeof initialCapital === "number" && Number.isFinite(initialCapital) && initialCapital > 0
    ? initialCapital : null;
  const activated = report.activatedAt ? Date.parse(report.activatedAt) : Infinity;
  const trades = report.orders.filter(o => o.status === "CLOSED" && o.netProfit !== null &&
    Date.parse(o.createdAt) >= activated).sort((a, b) =>
    Math.max(...a.fills.map(f => Date.parse(f.at)), Date.parse(a.createdAt)) -
    Math.max(...b.fills.map(f => Date.parse(f.at)), Date.parse(b.createdAt)));
  const empty: BertoVariantMetrics = { closedTrades: trades.length, initialCapital: capital,
    finalCapital: null, netProfit: null, netReturnPct: null, maxDrawdownPct: null,
    maxConsecutiveLosses: null, profitFactor: null, totalCosts: null, from: null, to: null };
  if (!trades.length) return empty;
  let equity = capital ?? 0, peak = equity, drawdown = 0, lossStreak = 0, maxLossStreak = 0;
  let pnl = 0, gains = 0, losses = 0, costs = 0;
  for (const order of trades) {
    const net = order.netProfit!;
    pnl += net;
    equity += net;
    peak = Math.max(peak, equity);
    if (capital !== null && peak > 0) drawdown = Math.max(drawdown, (peak - equity) / peak * 100);
    if (net < 0) { losses -= net; maxLossStreak = Math.max(maxLossStreak, ++lossStreak); }
    else { gains += net; lossStreak = 0; }
    costs += order.fills.reduce((sum, fill) => sum - fill.commission - fill.swap - fill.fee, 0);
  }
  return { ...empty, finalCapital: capital === null ? null : equity, netProfit: pnl,
    netReturnPct: capital === null ? null : pnl / capital * 100,
    maxDrawdownPct: capital === null ? null : drawdown, maxConsecutiveLosses: maxLossStreak,
    profitFactor: losses > 0 ? gains / losses : null, totalCosts: costs,
    from: trades[0]!.fills.find(f => f.entry === 0)?.at ?? trades[0]!.createdAt,
    to: new Date(Math.max(...trades.at(-1)!.fills.map(f => Date.parse(f.at)),
      Date.parse(trades.at(-1)!.createdAt))).toISOString() };
}
