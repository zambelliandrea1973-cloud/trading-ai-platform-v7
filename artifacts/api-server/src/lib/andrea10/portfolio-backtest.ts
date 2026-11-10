import { exit, freshQuote, positive, scan, size, type Costs, type Position } from "./engine";
import type { Dataset, HistoricalQuote } from "./historical-types";
import { historicalFinancing } from "./historical-financing";
import { isClosedInterval, validateClosures, AXI_CALENDAR_SOURCE } from "./session-calendar";

type Trade = { symbol: string; openedAt: string; closedAt: string; netProfit: number };
function metrics(trades: Trade[]) {
  const gains = trades.filter(t => t.netProfit > 0).reduce((n, t) => n + t.netProfit, 0);
  const losses = -trades.filter(t => t.netProfit < 0).reduce((n, t) => n + t.netProfit, 0);
  const net = trades.reduce((n, t) => n + t.netProfit, 0);
  return { closedTrades: trades.length, netProfit: trades.length ? net : null,
    expectancyNet: trades.length ? net / trades.length : null,
    winRate: trades.length ? 100 * trades.filter(t => t.netProfit > 0).length / trades.length : null,
    profitFactor: losses > 0 ? gains / losses : null,
    profitFactorUnavailableReason: losses > 0 ? null : trades.length ? "NO_LOSING_TRADES" : "NO_CLOSED_TRADES" };
}
function validCosts(c: Costs) {
  return !!c && Number.isFinite(c.commissionPerLot) && c.commissionPerLot >= 0 &&
    Number.isFinite(c.slippagePoints) && c.slippagePoints >= 0;
}
function validate(d: Dataset) {
  if (d.source !== "AXI_MT5_EXECUTABLE_HISTORY" || d.currency !== "EUR" ||
    !["US500", "NASDAQ"].includes(d.symbol) ||
    !d.provenance?.historyId || !d.provenance.costEvidenceId ||
    d.provenance.timestampBasis !== "UTC" ||
    d.brokerSymbol !== (d.symbol === "US500" ? "US500" : "USTECH") || !validCosts(d.costs))
    throw new Error("VERIFIED_AXI_DATASET_AND_COST_EVIDENCE_REQUIRED");
  validateClosures(d.exceptionalClosures ?? []);
  if (!d.quotes.length || d.quotes.some((q, i) =>
    !freshQuote(q, q.at) || !q.contract ||
    ![q.contract.pointValue, q.contract.minimumLot, q.contract.maximumLot, q.contract.lotStep].every(positive) ||
    q.contract.maximumLot < q.contract.minimumLot ||
    q.costs !== undefined && !validCosts(q.costs) ||
    i > 0 && q.at <= d.quotes[i - 1]!.at) ||
    d.bars.some((b, i) => !Number.isFinite(b.at) || i > 0 && b.at <= d.bars[i - 1]!.at))
    throw new Error("INVALID_CHRONOLOGICAL_DATASET");
  for (let i = 1; i < d.quotes.length; i++) {
    const previous = d.quotes[i - 1]!, q = d.quotes[i]!;
    if (q.at - previous.at > 10000 &&
      !isClosedInterval(d.symbol, previous.at + 10000, q.at, d.exceptionalClosures))
      throw new Error(`EXECUTABLE_QUOTE_COVERAGE_GAP:${d.symbol}`);
  }
  if (d.financing) {
    const f = d.financing;
    if (!f.evidenceId || !Number.isFinite(f.from) || !Number.isFinite(f.to) || f.to <= f.from ||
      f.events.some((e, i) => !Number.isFinite(e.at) || e.at < f.from || e.at > f.to ||
        !e.evidenceId || !Number.isFinite(e.buyPerLot) || !Number.isFinite(e.sellPerLot) ||
        i > 0 && e.at <= f.events[i - 1]!.at)) throw new Error("INVALID_HISTORICAL_FINANCING_EVIDENCE");
  }
}

/** Independent chronological IS/OOS folds, fixed strategy, no fitting on OOS.
 * Boundary positions are reported open, never liquidated at invented prices.
 * Quotes for both cash products merge into ONE capital/position stream.
 * Equal-timestamp priority is US500 then NASDAQ, fixed before seeing results.
 */
export function replayPortfolio(datasets: Dataset[], splitAt: number, initialCapital: number, requireBoth: boolean) {
  if (!datasets.length || new Set(datasets.map(d => d.symbol)).size !== datasets.length ||
    requireBoth && (datasets.length !== 2 || !datasets.some(d => d.symbol === "US500") ||
      !datasets.some(d => d.symbol === "NASDAQ"))) throw new Error("BOTH_APPROVED_CASH_INSTRUMENTS_REQUIRED");
  datasets.forEach(validate);
  if (!Number.isFinite(splitAt) || !positive(initialCapital)) throw new Error("INVALID_REPLAY_PARAMETERS");
  const start = Math.max(...datasets.map(d => d.quotes[0]!.at));
  const end = Math.min(...datasets.map(d => d.quotes.at(-1)!.at));
  if (splitAt <= start || splitAt >= end) throw new Error("OUT_OF_SAMPLE_SPLIT_REQUIRED");
  const events = datasets.flatMap(d => d.quotes.filter(q => q.at >= start && q.at <= end).map(q => ({ d, q })))
    .sort((a, b) => a.q.at - b.q.at || (a.d.symbol === "US500" ? -1 : 1));
  const run = (outOfSample: boolean) => {
    let cash = initialCapital, high = cash, maxDrawdownPct = 0, maxDrawdown = 0, rejected = 0;
    let held: { p: Position; d: Dataset } | undefined;
    const closed: Trade[] = [], used = new Set<string>(), reasons: Record<string, number> = {};
    const latest = new Map<string, HistoricalQuote>(), cursors = new Map<string, number>();
    const snapshots: { at: number; equity: number }[] = [];
    for (let index = 0; index < events.length;) {
      const at = events[index]!.q.at, group = [];
      while (index < events.length && events[index]!.q.at === at) group.push(events[index++]!);
      if ((at >= splitAt) !== outOfSample) continue;
      for (const { d, q } of group) latest.set(d.symbol, q);
      const wasHeld = !!held;
      if (held) {
        const own = group.find(x => x.d.symbol === held!.d.symbol);
        if (own) {
          const { p, d } = held, costs = own.q.costs ?? d.costs;
          const funding = historicalFinancing(p, at, d);
          const outcome = exit({ ...p, slippagePoints: costs.slippagePoints }, own.q, at, own.q.contract.pointValue, funding);
          if (outcome) {
            // Entry and exit each use the documented cost applicable at that fill.
            const netProfit = outcome.netProfit + (p.commissionPerLot - costs.commissionPerLot) * p.volume;
            cash += netProfit;
            closed.push({ symbol: d.symbol, openedAt: p.openedAt, closedAt: outcome.at, netProfit });
            held = undefined;
          } else p.lastQuoteAt = at;
        }
      }
      if (!wasHeld) {
        for (const { d, q } of group) {
          let cursor = cursors.get(d.symbol) ?? 0;
          while (cursor < d.bars.length && d.bars[cursor]!.at + 3600000 <= at) cursor++;
          cursors.set(d.symbol, cursor);
          const result = scan(d.symbol, d.bars.slice(Math.max(0, cursor - 21), cursor), at, at, d.exceptionalClosures);
          if (!result.signal) {
            reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
            continue;
          }
          const s = result.signal;
          if (used.has(s.key)) continue;
          try {
            const costs = q.costs ?? d.costs, sized = size(s, q, q.contract, costs, cash, at);
            used.add(s.key);
            held = { d, p: { id: s.key, symbol: d.symbol, brokerSymbol: d.brokerSymbol, side: s.side,
              ...sized, ...costs, value: q.contract.pointValue, openedAt: new Date(at).toISOString(),
              signalKey: s.key, lastQuoteAt: at } };
            break;
          } catch (e) {
            rejected++;
            const reason = e instanceof Error ? e.message : "INVALID_SIZE";
            reasons[reason] = (reasons[reason] ?? 0) + 1;
          }
        }
      }
      let equity = cash;
      if (held) {
        const { p, d } = held, quote = latest.get(d.symbol)!;
        const costs = quote.costs ?? d.costs, sign = p.side === "BUY" ? 1 : -1;
        const liquidation = (sign === 1 ? quote.bid : quote.ask) - sign * costs.slippagePoints;
        equity += sign * (liquidation - p.entry) * p.volume * quote.contract.pointValue -
          (p.commissionPerLot + costs.commissionPerLot) * p.volume - historicalFinancing(p, at, d);
      }
      high = Math.max(high, equity);
      maxDrawdown = Math.max(maxDrawdown, high - equity);
      maxDrawdownPct = Math.max(maxDrawdownPct, 100 * (high - equity) / high);
      snapshots.push({ at, equity });
    }
    const months = [...new Set(snapshots.map(s => new Date(s.at).toISOString().slice(0, 7)))];
    const byMonth = months.map(month => ({ month, ...metrics(closed.filter(t => t.closedAt.startsWith(month))) }));
    return { trades: closed, ...metrics(closed), maxDrawdown, maxDrawdownPct, rejected, reasons,
      openPosition: !!held, terminalEquity: snapshots.at(-1)?.equity ?? null,
      stability: { byMonth, bySymbol: datasets.map(d => ({ symbol: d.symbol, ...metrics(closed.filter(t => t.symbol === d.symbol)) })),
        positiveMonths: byMonth.filter(m => (m.netProfit ?? 0) > 0).length,
        assessment: closed.length >= 40 && months.length >= 3 ? "DESCRIPTIVE_ONLY_NOT_PROFITABILITY_PROOF" : "INSUFFICIENT_SAMPLE" },
      maximumConcurrentPositions: held || closed.length ? 1 : 0 };
  };
  return { strategy: "H1_BREAKOUT_20_1R_V1", splitAt: new Date(splitAt).toISOString(),
    commonCoverage: { from: new Date(start).toISOString(), to: new Date(end).toISOString() },
    mode: requireBoth ? "SINGLE_POSITION_PORTFOLIO" : "SINGLE_INSTRUMENT_RESEARCH",
    tiePriority: ["US500", "NASDAQ"], independentFolds: true,
    calendarSource: AXI_CALENDAR_SOURCE,
    evidenceStatus: "CALLER_SUPPLIED_PROVENANCE_REQUIRES_INDEPENDENT_REVIEW",
    inSample: run(false), outOfSample: run(true),
    validation: "RESEARCH_ONLY_NOT_DEMO_AUTHORIZATION", monteCarloUsed: false };
}
