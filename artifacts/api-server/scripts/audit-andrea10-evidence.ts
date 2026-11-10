import { readFile, writeFile } from "node:fs/promises";
import { axiServerTimestampToUtc } from "../src/lib/broker/axi-time";
import { explainH1Gap } from "../src/lib/andrea10/session-calendar";
import { logger } from "../src/lib/logger";

/** Offline audit of sanitized production read-only snapshots.
 * Does not query a device, mutate a bot, construct ask bars or run a P&L study. */
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: audit-andrea10-evidence.ts <snapshot.json> <summary.json>");
const snapshots = JSON.parse(await readFile(input, "utf8")) as {
  symbol: string; receivedAt: string; h1: { time: number }[]; bid: number; ask: number; quoteTime: number;
}[];
const canonical = (seconds: number) => Date.parse(axiServerTimestampToUtc(new Date(seconds * 1000).toISOString()));
const result = snapshots.map(s => {
  const bars = s.h1.map(b => canonical(b.time));
  const gaps: Record<string, number> = {};
  for (let i = 1; i < bars.length; i++) {
    const reason = explainH1Gap(s.symbol, bars[i - 1]!, bars[i]!);
    gaps[reason] = (gaps[reason] ?? 0) + 1;
  }
  return { symbol: s.symbol, receivedAt: s.receivedAt, h1Bars: bars.length,
    firstH1Utc: new Date(bars[0]!).toISOString(), lastH1Utc: new Date(bars.at(-1)!).toISOString(),
    gaps, latestSpreadPriceUnits: s.ask - s.bid,
    quoteUtc: new Date(canonical(s.quoteTime)).toISOString(),
    continuousHistoricalBidAskSeriesAvailable: false, verifiedHistoricalCostSeries: false,
    performanceStudyStatus: "BLOCKED_MISSING_EXECUTABLE_HISTORY_AND_COSTS",
    note: "Real H1 OHLC plus ONE current bid/ask snapshot; never synthetic ask history." };
});
await writeFile(output, JSON.stringify(result, null, 2));
logger.info({ audit: result }, "ANDREA10 real-data availability audit, not a profitability backtest");
