import { exit, freshQuote, scan, size, type Bar, type Costs, type Contract, type Position, type Quote } from "./engine";

export type HistoricalQuote = Quote & { contract: Contract };
export type Dataset = {
  source: "AXI_MT5_EXECUTABLE_HISTORY"; symbol: "US500" | "NASDAQ"; brokerSymbol: "US500" | "USTECH";
  currency: "EUR"; bars: Bar[]; quotes: HistoricalQuote[]; costs: Costs;
  // Evidence identifiers, not flags that authorize trading.
  provenance: { historyId: string; costEvidenceId: string; timestampBasis: "UTC" };
};
type Closed = { openedAt: string; closedAt: string; netProfit: number };

/** Deterministic chronological bid/ask replay. No OHLC-invented stop fills,
 * future bars, random paths, tuning on test data, or forced terminal closure.
 * Overnight swaps are not modelled: datasets spanning a rollover are rejected.
 */
export function backtest(dataset: Dataset, splitAt: number, initialCapital = 5000) {
  if (dataset.source !== "AXI_MT5_EXECUTABLE_HISTORY" || dataset.currency !== "EUR" ||
    !dataset.provenance.historyId || !dataset.provenance.costEvidenceId ||
    dataset.provenance.timestampBasis !== "UTC" ||
    dataset.brokerSymbol !== (dataset.symbol === "US500" ? "US500" : "USTECH"))
    throw new Error("VERIFIED_AXI_DATASET_AND_COST_EVIDENCE_REQUIRED");
  if (!Number.isFinite(splitAt) || !Number.isFinite(initialCapital) || initialCapital <= 0 ||
    !dataset.quotes.length || dataset.quotes.some((q, i) => !freshQuote(q, q.at) ||
      i > 0 && q.at <= dataset.quotes[i - 1]!.at) ||
    dataset.bars.some((b, i) => !Number.isFinite(b.at) || i > 0 && b.at <= dataset.bars[i - 1]!.at))
    throw new Error("INVALID_CHRONOLOGICAL_DATASET");
  if (splitAt <= dataset.quotes[0]!.at || splitAt >= dataset.quotes.at(-1)!.at)
    throw new Error("OUT_OF_SAMPLE_SPLIT_REQUIRED");
  const run = (outOfSample: boolean) => {
    let cash = initialCapital, high = cash, maxDrawdownPct = 0, position: Position | undefined;
    const used = new Set<string>(), closed: Closed[] = [];
    let rejected = 0;
    for (const q of dataset.quotes) {
      if ((q.at >= splitAt) !== outOfSample) continue;
      if (position) {
        // Without historical rollover swap evidence, do not report a misleading
        // all-cost backtest. This limitation cannot be bypassed with zero swap.
        if (new Date(q.at).toISOString().slice(0, 10) !== position.openedAt.slice(0, 10))
          throw new Error("OVERNIGHT_SWAP_HISTORY_REQUIRED");
        const outcome = exit({ ...position, value: q.contract.pointValue }, q, q.at);
        if (outcome) {
          cash += outcome.netProfit;
          closed.push({ openedAt: position.openedAt, closedAt: outcome.at, netProfit: outcome.netProfit });
          position = undefined;
        } else position.lastQuoteAt = q.at;
      } else {
        const bars = dataset.bars.filter(b => b.at + 3_600_000 <= q.at);
        const s = scan(dataset.symbol, bars, q.at, q.at).signal;
        if (!s || used.has(s.key)) continue;
        try {
          const sized = size(s, q, q.contract, dataset.costs, cash, q.at);
          used.add(s.key);
          position = { id: s.key, symbol: dataset.symbol, brokerSymbol: dataset.brokerSymbol, side: s.side,
            ...sized, ...dataset.costs, value: q.contract.pointValue, openedAt: new Date(q.at).toISOString(),
            signalKey: s.key, lastQuoteAt: q.at };
        } catch { rejected++; }
      }
      const sign = position?.side === "BUY" ? 1 : -1;
      const equity = cash + (position ? sign * ((sign === 1 ? q.bid : q.ask) - position.entry) *
        position.volume * q.contract.pointValue - 2 * position.commissionPerLot * position.volume : 0);
      high = Math.max(high, equity);
      maxDrawdownPct = Math.max(maxDrawdownPct, 100 * (high - equity) / high);
    }
    const wins = closed.filter(t => t.netProfit > 0);
    const gains = wins.reduce((n, t) => n + t.netProfit, 0);
    const losses = -closed.filter(t => t.netProfit < 0).reduce((n, t) => n + t.netProfit, 0);
    return { trades: closed, netProfit: closed.length ? cash - initialCapital : null,
      closedTrades: closed.length, winRate: closed.length ? 100 * wins.length / closed.length : null,
      profitFactor: losses ? gains / losses : null, maxDrawdownPct, rejected, openPosition: !!position };
  };
  return { strategy: "H1_BREAKOUT_20_1R_V1", splitAt: new Date(splitAt).toISOString(),
    inSample: run(false), outOfSample: run(true),
    validation: "RESEARCH_ONLY_NOT_DEMO_AUTHORIZATION", monteCarloUsed: false };
}
