/** Independent PAPER daily loss, never the unrelated native DEMO account P&L. */
export function paperDailyLoss(context: {
  observedAt: string; lastCycleAt: string | null; historyValid: boolean;
  balance?: number; equity?: number; closedTrades: { closedAt: string; netProfit: number }[];
}, now: number): number | null {
  const cycle = Date.parse(context.lastCycleAt ?? ""), observed = Date.parse(context.observedAt);
  if (!context.historyValid || !Number.isFinite(cycle) || now - cycle < -1000 || now - cycle > 60000 ||
    !Number.isFinite(observed) || now - observed < -1000 || now - observed > 60000 ||
    !Number.isFinite(context.balance) || !Number.isFinite(context.equity)) return null;
  const start = new Date(now); start.setUTCHours(0, 0, 0, 0);
  if (context.closedTrades.some(t => !Number.isFinite(t.netProfit) || !Number.isFinite(Date.parse(t.closedAt)) ||
    Date.parse(t.closedAt) > now)) return null;
  const pnl = context.closedTrades.filter(t => Date.parse(t.closedAt) >= start.getTime())
    .reduce((sum, t) => sum + t.netProfit, 0);
  const openingBalance = context.balance! - pnl;
  return openingBalance > 0
    ? Math.max(0, -(pnl + Math.min(0, context.equity! - context.balance!)) / openingBalance * 100) : null;
}
