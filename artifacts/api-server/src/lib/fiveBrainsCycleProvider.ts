import { collectFiveBrainsFeeds, officialScheduleCheckedAt } from "./fiveBrainsFeeds";
import type { DemoQualityInput } from "./demoInputQuality";
import type { FiveBrainsInputProvider } from "./strategyDemoCycle";
import { mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";

/** Read-only adapter. This cannot create virtual fills or dispatch broker orders. */
export function createFiveBrainsCycleProvider(
  broker = mt5BridgeAdapter,
  collect = collectFiveBrainsFeeds,
): FiveBrainsInputProvider {
  return async context => {
    const snapshot = await collect({
      accountId: context.accountId, symbol: context.symbol,
      comparisonSymbol: context.comparisonSymbol ?? "NAS100", horizon: "intraday",
    }, {
      getM1Candles: async request => request.accountId === context.accountId && request.symbol === context.symbol
        ? context.candles.filter(candle => Date.parse(candle.timestamp) >= Date.parse(request.from)
          && Date.parse(candle.timestamp) < Date.parse(request.to))
        : broker.getM1Candles(request),
      getQuotes: symbols => context.quote && symbols.length === 1 && symbols[0] === context.symbol
        ? Promise.resolve([context.quote]) : broker.getQuotes(symbols),
      getAccountSnapshot: () => context.account ? Promise.resolve(context.account) : broker.getAccountSnapshot(),
      getPositions: () => broker.getPositions(),
      getHistory: (from, to) => broker.getHistory(from, to),
      getStatus: () => broker.getStatus(),
    }, Date.parse(context.cycleAt));
    const qualityInputs: Record<string, DemoQualityInput | undefined> = {};
    for (const name of ["technical", "macroNews", "fundamentals", "statistical", "safety"] as const) {
      const evidence = name === "macroNews"
        ? [snapshot.evidence.macroCalendar, snapshot.evidence.news]
        : [snapshot.evidence[name === "safety" ? "account" : name]];
      const value = snapshot.input[name];
      const effectiveTimes = evidence.map(item => name === "macroNews" && item === snapshot.evidence.macroCalendar
        ? officialScheduleCheckedAt(item.coverage) ?? item.observedAt : item.observedAt);
      if (value == null || evidence.some(item => item.health !== "OK")
        || effectiveTimes.some(time => !time || !Number.isFinite(Date.parse(time)))) continue;
      const oldestIndex = effectiveTimes.reduce((oldest, time, index) =>
        Date.parse(time!) < Date.parse(effectiveTimes[oldest]!) ? index : oldest, 0);
      const oldest = evidence[oldestIndex]!;
      // News publication remains the actual publisher clock; calendar recheck time
      // is only freshness evidence for a schedule, never a fabricated publication.
      const publishedAt = name === "macroNews" ? snapshot.evidence.news.observedAt : oldest.observedAt;
      qualityInputs[name] = {
        value, source: evidence.map(item => item.source).join("+"),
        observedAt: effectiveTimes[oldestIndex]!, symbol: context.symbol,
        provenance: {
          source: "verified-five-brains-feeds",
          provider: name === "fundamentals" ? oldest.source : "verified-five-brains-feeds",
          sourceId: evidence.map(item => item.sourceUrl ?? item.source).join("+"),
          ...(publishedAt ? { publishedAt } : {}),
          verified: snapshot.ready,
          evidence: JSON.stringify({
            feeds: evidence,
            ...(name === "safety" ? { riskChecks: snapshot.riskChecks } : {}),
          }),
        },
      };
    }
    return {
      input: snapshot.input, qualityInputs,
      evidence: snapshot.evidence, ready: snapshot.ready,
    };
  };
}
