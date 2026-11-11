import type { Mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { resolveSharedSymbol } from "./berto-shared-feed";
import { validateSharedMarketSample, type MarketFeedScope } from "./shared-market-feed-contract";

type Reader = Pick<Mt5BridgeAdapter, "getM1Candles" | "getQuotes" | "getAccountSnapshot" | "getPositions" | "getHistory" | "getStatus"> &
  Partial<Pick<Mt5BridgeAdapter, "recordDataReadSuccess" | "recordDataReadFailure">>;
type RawMarket = { brokerSymbol: string; bid: number; ask: number; quoteTime: number;
  bars: { m1: { time: number; open: number; high: number; low: number; close: number }[] } };

/** Five Brains shares prices/history, NOT cached account/risk state or other bots' signals. */
export function sharedMarketBrokerReader(base: Reader, scope: MarketFeedScope,
  primary: () => Promise<unknown>, read: (device: string, path: string) => Promise<unknown>,
  now = () => new Date(), preferredComparison?: string | null, primarySymbol = "US500"): Reader {
  const snapshots = new Map<string, Promise<RawMarket>>();
  const snapshot = (symbol: string) => {
    let pending = snapshots.get(symbol);
    if (!pending) {
      pending = (async () => {
        let raw: unknown, normalized: string, brokerSymbol: string;
        if (symbol !== "US500" && symbol !== "NAS100") throw new Error("WAIT_SHARED_FEED: strumento Five Brains non verificato.");
        normalized = symbol === "US500" ? "US500" : "NASDAQ";
        if (symbol === primarySymbol) {
          raw = await primary();
          brokerSymbol = (raw as RawMarket)?.brokerSymbol;
        } else {
          const inventory = await read(scope.deviceId, "simulation/inventory") as {
            symbols: { brokerSymbol: string; description: string; symbol?: string }[] };
          brokerSymbol = resolveSharedSymbol(inventory.symbols, normalized, preferredComparison).brokerSymbol;
          raw = await read(scope.deviceId, `simulation/market-data?${new URLSearchParams({ symbol: normalized, brokerSymbol })}`);
        }
        validateSharedMarketSample(scope, `simulation/market-data?${new URLSearchParams({ symbol: normalized, brokerSymbol })}`, raw, now());
        return raw as RawMarket;
      })();
      snapshots.set(symbol, pending);
    }
    return pending;
  };
  return {
    getM1Candles: async request => {
      if (request.accountId !== scope.accountId) throw new Error("WAIT_SHARED_FEED: conto dello storico diverso.");
      const raw = await snapshot(request.symbol);
      if (!Array.isArray(raw.bars?.m1)) throw new Error("WAIT_SHARED_FEED: M1 nativi mancanti.");
      const quoteAt = Date.parse(axiServerTimestampToUtc(new Date(raw.quoteTime * 1000).toISOString()));
      const candles = raw.bars.m1.map(bar => {
        if (![bar.time, bar.open, bar.high, bar.low, bar.close].every(value => Number.isFinite(value) && value > 0)) {
          throw new Error("WAIT_SHARED_FEED: candela nativa non verificata.");
        }
        return { symbol: request.symbol, brokerSymbol: raw.brokerSymbol,
          timestamp: axiServerTimestampToUtc(new Date(bar.time * 1000).toISOString()),
          open: bar.open, high: bar.high, low: bar.low, close: bar.close };
      }).filter(bar => Date.parse(bar.timestamp) >= Date.parse(request.from) &&
        Date.parse(bar.timestamp) <= Date.parse(request.to) && Date.parse(bar.timestamp) + 60000 <= quoteAt);
      return candles.slice(-(request.limit ?? 1500));
    },
    getQuotes: async symbols => {
      try {
        const quotes = await Promise.all(symbols.map(async symbol => {
          const raw = await snapshot(symbol);
          return { symbol, bid: raw.bid, ask: raw.ask,
            timestamp: axiServerTimestampToUtc(new Date(raw.quoteTime * 1000).toISOString()) };
        }));
        if (quotes.length) await base.recordDataReadSuccess?.("quotes");
        return quotes;
      } catch (error) {
        await base.recordDataReadFailure?.("quotes", "unavailable");
        throw error;
      }
    },
    getAccountSnapshot: () => base.getAccountSnapshot(),
    getPositions: () => base.getPositions(),
    getHistory: (from, to) => base.getHistory(from, to),
    getStatus: () => base.getStatus(),
  };
}
