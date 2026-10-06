import { collectFiveBrainsFeeds } from "./fiveBrainsFeeds";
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
      if (value == null || evidence.some(item => item.health !== "OK" || !item.observedAt)) continue;
      const oldest = evidence.reduce((a, b) =>
        Date.parse(a.observedAt!) <= Date.parse(b.observedAt!) ? a : b);
      qualityInputs[name] = {
        value, source: evidence.map(item => item.source).join("+"),
        observedAt: oldest.observedAt!, symbol: context.symbol,
        provenance: {
          source: "verified-five-brains-feeds",
          provider: name === "fundamentals" ? oldest.source : "verified-five-brains-feeds",
          sourceId: evidence.map(item => item.sourceUrl ?? item.source).join("+"),
          publishedAt: oldest.observedAt!,
          verified: snapshot.ready,
          evidence: JSON.stringify(evidence),
        },
      };
    }
    return {
      input: snapshot.input, qualityInputs,
      evidence: snapshot.evidence, ready: snapshot.ready,
    };
  };
}
