type PaperSummary = {
  initialCapital: number | null;
  balance: number | null;
  equity: number | null;
  openPnl: number | null;
  netProfit: number | null;
  closedTrades: number | null;
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The API supplies this history from the Five Brains-only persisted trade ledger. */
export function hasVerifiedFiveBrainsPerformance(
  paper: PaperSummary | undefined,
  trades: unknown,
): boolean {
  if (!paper || !Array.isArray(trades) || !Number.isInteger(paper.closedTrades) ||
    paper.closedTrades == null || paper.closedTrades < 1 || trades.length !== paper.closedTrades) return false;
  if (![paper.initialCapital, paper.balance, paper.equity, paper.openPnl, paper.netProfit].every(finite) ||
    paper.initialCapital! <= 0) return false;

  const ids = new Set<string>();
  let realized = 0;
  for (const value of trades) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const trade = value as Record<string, unknown>;
    const openedAt = typeof trade.openedAt === "string" ? Date.parse(trade.openedAt) : NaN;
    const closedAt = typeof trade.closedAt === "string" ? Date.parse(trade.closedAt) : NaN;
    if (typeof trade.id !== "string" || !trade.id.trim() || ids.has(trade.id) ||
      typeof trade.group !== "string" || !trade.group.trim() ||
      !["buy", "sell"].includes(String(trade.side)) ||
      ![trade.entry, trade.exit, trade.volume].every(finite) ||
      (trade.entry as number) <= 0 || (trade.exit as number) <= 0 || (trade.volume as number) <= 0 ||
      !finite(trade.netProfit) || !finite(trade.costs) || !finite(trade.riskAmount) ||
      trade.riskAmount < 0 || !Number.isFinite(openedAt) || !Number.isFinite(closedAt) ||
      openedAt > closedAt || typeof trade.reason !== "string" || !trade.reason.trim()) return false;
    ids.add(trade.id);
    realized += trade.netProfit;
  }

  // Reconcile the saved portfolio figures with the complete, uniquely
  // persisted closed-trade ledger before treating them as comparable results.
  const tolerance = Math.max(0.011, paper.closedTrades * 0.005);
  return Math.abs(realized - paper.netProfit!) <= tolerance &&
    Math.abs(paper.balance! - paper.initialCapital! - realized) <= tolerance &&
    Math.abs(paper.equity! - paper.balance! - paper.openPnl!) <= 0.011;
}
