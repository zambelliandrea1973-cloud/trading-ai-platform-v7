import assert from "node:assert/strict";
import test from "node:test";
import { assessAndrea9, DEFAULT_ANDREA9, initialAndrea9, Andrea9Parameters, correlation, manageAndrea9,
  type Position } from "../src/lib/andrea9-engine";
import { checkAndrea9ResearchArchive, classifyAndrea9ResearchHistory, validateAndrea9Snapshot, exposureVeto,
  Andrea9Control } from "../src/lib/andrea9-service";
import { GetAndrea9Response } from "@workspace/api-zod";
import { axiServerTimestampToUtc } from "../src/lib/broker/axi-time";
import { at, reentry, bars, nativeSnapshot } from "./andrea9-fixtures";

test("Andrea9 waits for re-entry, produces symmetric BUY/SELL and uses closed H1/H4 only", () => {
  const { h1, h4 } = reentry();
  const answer = assessAndrea9(h1, h4, DEFAULT_ANDREA9, at);
  assert.equal(answer.candidate?.side, "buy");
  assert.ok(answer.candidate!.previousZ <= -2 && answer.candidate!.z > answer.candidate!.previousZ);
  const reverse = h1.map(b => ({ ...b, open: 200 - b.open, close: 200 - b.close, high: 200 - b.low, low: 200 - b.high }));
  assert.equal(assessAndrea9(reverse, h4, DEFAULT_ANDREA9, at).candidate?.side, "sell");
  const thresholdOnly = h1.slice(0, -1);
  assert.equal(assessAndrea9(thresholdOnly, h4, DEFAULT_ANDREA9, at - 3600000).candidate, undefined);
  assert.throws(() => assessAndrea9([...h1, { ...h1.at(-1)!, timestamp: new Date(at).toISOString() }], h4, DEFAULT_ANDREA9, at));
  assert.equal(assessAndrea9(h1, h4, DEFAULT_ANDREA9, at + 300000).candidate, undefined, "Never fill a historical signal late");
});

test("H4 context has no look-ahead and trend/volatility vetoes are parametrized", () => {
  const { h1, h4 } = reentry();
  const extreme = h4.map((b, i) => ({ ...b, close: b.close + i, open: b.open + i, high: b.high + i, low: b.low + i }));
  assert.match(assessAndrea9(h1, extreme, { ...DEFAULT_ANDREA9, maxH4SlopeAtr: .0001 }, at).reason, /REJECT_TREND/);
  const truncated = h4.slice(0, -1);
  assert.equal(assessAndrea9(h1, truncated, DEFAULT_ANDREA9, at).candidate?.side, "buy");
  assert.match(assessAndrea9(h1, h4, { ...DEFAULT_ANDREA9, maxVolatilityRatio: 1 }, at).reason, /REJECT_VOLATILITY/);
});

test("Andrea9 limits reject LIVE fields, excess risk, invalid periods, and unsafe duration", () => {
  for (const params of [{ riskPercent: .51 }, { emaPeriod: 2 }, { zThreshold: 0 }, { maxHoldingBars: 49 }, { commissionPerLot: -1 }]) {
    assert.equal(Andrea9Parameters.safeParse({ ...DEFAULT_ANDREA9, ...params }).success, false);
  }
  assert.equal(Andrea9Control.safeParse({ action: "start", liveEnabled: true }).success, false);
  assert.equal(Andrea9Control.safeParse({ action: "start", params: { riskPercent: .5 } }).success, false);
});

test("Native statistical reads reject wrong contracts, missing history, LIVE and stale quotes", () => {
  const scope = { accountId: "test-account", brokerSymbol: "US500" }, raw = nativeSnapshot();
  assert.equal(validateAndrea9Snapshot(raw, scope, at).h1.length, 500);
  // Advance receipt time, not the tick: moving it backwards can legitimately
  // make the fixture's last native candle still forming on the terminal.
  const boundary = Date.parse(axiServerTimestampToUtc(new Date(raw.quoteTime * 1000).toISOString())) + 10000;
  assert.doesNotThrow(() => validateAndrea9Snapshot(raw, scope, boundary));
  assert.throws(() => validateAndrea9Snapshot(raw, scope, boundary + 1), /10 secondi/);
  for (const patch of [{ accountId: "other" }, { brokerSymbol: "NAS100.fs" }, { environment: "LIVE" }, { readOnly: false },
    { observedAt: "not-a-clock" }, { quoteTime: raw.quoteTime - 11 }, { quoteTime: raw.quoteTime + 3 },
    { bars: { ...raw.bars, h4: [] } }]) {
    assert.throws(() => validateAndrea9Snapshot({ ...raw, ...patch }, scope, at));
  }
});

test("Andrea9 reports short native samples as insufficient without starting a profitability study", () => {
  const recent = new Date(at - 30 * 24 * 3600000).toISOString();
  const snapshots = [
    { strategySymbol: "US500" as const, status: "VERIFIED" as const, h1Start: recent, h4Start: recent },
    { strategySymbol: "NASDAQ" as const, status: "VERIFIED" as const, h1Start: recent, h4Start: recent },
  ];
  assert.deepEqual(classifyAndrea9ResearchHistory(snapshots), {
    status: "INSUFFICIENT_HISTORY", reason: "RECENT_FEED_ONLY_ARCHIVE_NOT_QUERIED",
  });
  assert.deepEqual(classifyAndrea9ResearchHistory([]), {
    status: "NOT_RUN", reason: "NO_VERIFIED_DATASET",
  });
});

test("Andrea9 archive check uses the owner-bound EUR DEMO account and exact native contracts", async () => {
  const requests: string[] = [];
  const adapter = {
    getAccountSnapshot: async () => ({ externalAccountId: "demo-account", balance: 5000, equity: 5000,
      currency: "EUR", terminalType: "MT5" as const, accountEnvironment: "DEMO" as const, accountIdentityVerified: true }),
    resolveBrokerSymbol: async (accountId: string, symbol: string, timeframe: string) => ({
      accountId, symbol, brokerSymbol: symbol === "US500" ? "US500" : "USTECH", timeframes: [timeframe],
    }),
    getNativeCandlesWithVerifiedSymbol: async (request: { symbol: string; timeframe: string; from?: string }) => {
      requests.push(`${request.symbol}:${request.timeframe}`);
      const step = request.timeframe === "H1" ? 3600000 : 14400000;
      return [0, 1].map((offset) => ({
        accountId: "demo-account", symbol: request.symbol,
        brokerSymbol: request.symbol === "US500" ? "US500" : "USTECH",
        timeframe: request.timeframe as "H1" | "H4",
        timestamp: new Date(Date.parse(request.from!) + offset * step).toISOString(),
        open: 100, high: 101, low: 99, close: 100.5, volume: 10,
        provenance: { source: "mt5-terminal" as const, dataType: "native-rates" as const, retrievedAt: new Date().toISOString() },
      }));
    },
  };
  const report = await checkAndrea9ResearchArchive("owner-1", {
    source: async () => ({ device: { deviceId: "paired-device" },
      main: { accountId: "demo-account", state: { currency: "EUR" } } }),
    adapterForDevice: () => adapter,
    getDevice: async () => ({ clerkUserId: "owner-1", status: "paired" }),
  });
  assert.equal(report.status, "AVAILABLE");
  assert.equal(report.series.length, 4);
  assert.equal(report.series.every((series) => series.status === "AVAILABLE"), true);
  assert.deepEqual(requests.sort(), ["NASDAQ:H1", "NASDAQ:H4", "US500:H1", "US500:H4"]);
  const fiveYearCutoff = new Date();
  fiveYearCutoff.setUTCFullYear(fiveYearCutoff.getUTCFullYear() - 5);
  assert.ok(Date.parse(report.requestedFrom) < fiveYearCutoff.getTime());
  assert.ok(Date.parse(report.requestedTo) - Date.parse(report.requestedFrom) <= 7 * 86400000);
});

test("Andrea9 archive check reports exact-contract mismatches without requesting rates", async () => {
  let rateRequests = 0;
  const adapter = {
    getAccountSnapshot: async () => ({ externalAccountId: "demo-account", balance: 5000, equity: 5000,
      currency: "EUR", terminalType: "MT5" as const, accountEnvironment: "DEMO" as const, accountIdentityVerified: true }),
    resolveBrokerSymbol: async (accountId: string, symbol: string, timeframe: string) => ({
      accountId, symbol, brokerSymbol: symbol === "US500" ? "US500" : "NAS100", timeframes: [timeframe],
    }),
    getNativeCandlesWithVerifiedSymbol: async (request: { symbol: string; timeframe: string; from?: string }) => {
      rateRequests++;
      const step = request.timeframe === "H1" ? 3600000 : 14400000;
      return [0, 1].map((offset) => ({
        accountId: "demo-account", symbol: request.symbol, brokerSymbol: "US500",
        timeframe: request.timeframe as "H1" | "H4",
        timestamp: new Date(Date.parse(request.from!) + offset * step).toISOString(),
        open: 100, high: 101, low: 99, close: 100.5, volume: 10,
        provenance: { source: "mt5-terminal" as const, dataType: "native-rates" as const, retrievedAt: new Date().toISOString() },
      }));
    },
  };
  const report = await checkAndrea9ResearchArchive("owner-1", {
    source: async () => ({ device: { deviceId: "paired-device" },
      main: { accountId: "demo-account", state: { currency: "EUR" } } }),
    adapterForDevice: () => adapter,
    getDevice: async () => ({ clerkUserId: "owner-1", status: "paired" }),
  });
  assert.equal(report.status, "PARTIAL");
  assert.equal(report.series.filter((series) => series.status === "CONTRACT_MISMATCH").length, 2);
  assert.equal(rateRequests, 2);
});

test("Risk vetoes stop overlap, unknown protection, aggregate loss and correlated exposure", () => {
  const m = validateAndrea9Snapshot(nativeSnapshot(), { accountId: "test-account", brokerSymbol: "US500" }, at);
  const book = initialAndrea9(new Date(at).toISOString());
  const input = { market: m, book, symbol: "US500", paperRisk: 0, paperSymbols: [], risk: 25 };
  assert.equal(exposureVeto(input), null);
  assert.match(exposureVeto({ ...input, market: { ...m, nativeProtected: false } })!, /PROTECTION/);
  assert.match(exposureVeto({ ...input, paperRisk: 250 })!, /AGGREGATE/);
  assert.match(exposureVeto({ ...input, paperSymbols: ["US500"] })!, /OVERLAP/);
  assert.match(exposureVeto({ ...input, market: { ...m, accountEquity: 4800 } })!, /DAILY_LOSS/);
  assert.match(exposureVeto({ ...input, paperSymbols: ["USTECH"] })!, /CORRELATION_UNKNOWN/);
  assert.ok(correlation(m.h1, m.h1)! > .99999);
  const other = { ...m, brokerSymbol: "USTECH" };
  assert.match(exposureVeto({ ...input, paperSymbols: ["USTECH"], other })!, /CORRELATION/);
});

function position(): Position {
  return { id: "one", symbol: "US500", brokerSymbol: "US500", side: "buy", openedAt: new Date(at - 120000).toISOString(),
    signalAt: new Date(at - 180000).toISOString(), entry: 100, stop: 99, takeProfit: 101, volume: 1,
    riskAmount: 2, value: 1, spread: .1, slippage: .05, commission: .1, swapPerDay: 0, heldBars: 0, openPnl: -.3 };
}

test("Paper stop takes priority in an ambiguous minute; gaps and costs reduce equity without top-ups", () => {
  const book = initialAndrea9(new Date(at - 3600000).toISOString()); book.position = position();
  const bar = { timestamp: new Date(at - 60000).toISOString(), open: 98, high: 102, low: 97, close: 100 };
  const closed = manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1, value: 1,
    m1: [bar], h1: bars(4, 3600000) });
  assert.equal(closed.length, 1);
  assert.equal(closed[0]?.detail.reason, "AMBIGUOUS_M1_STOP_FIRST");
  assert.equal(closed[0]?.detail.exit, 97.95);
  assert.equal(book.position, null);
  assert.ok(book.cash < 5000);
  assert.equal(book.cash, book.equity);
  assert.deepEqual(manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1,
    value: 1, m1: [bar], h1: bars(4, 3600000) }), [], "A closed position cannot close twice");
});

test("Andrea9 records favorable, adverse and returned profit from closed M1 candles", () => {
  const book = initialAndrea9(new Date(at - 3600000).toISOString()); book.position = position();
  const bar = { timestamp: new Date(at - 60000).toISOString(), open: 100, high: 100.6, low: 99.7, close: 100.2 };
  manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100.2, ask: 100.3, value: 1,
    m1: [bar], h1: bars(4, 3600000) });
  assert.ok(book.position);
  assert.equal(book.position.movement?.samples, 1);
  assert.ok(book.position.movement!.maxFavorableR > 0);
  assert.ok(book.position.movement!.maxAdverseR < 0);
  assert.ok(book.position.movement!.maxGivebackR > 0);
});

test("Andrea9 manual close uses a later fresh quote, records modeled costs and clears the pending request", () => {
  const book = initialAndrea9(new Date(at - 3600000).toISOString());
  book.position = position();
  Object.assign(book, { manualCloseRequestedAt: new Date(at - 5000).toISOString() });
  const quoteAt = new Date(at - 1000).toISOString();
  const events = manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500",
    bid: 100.5, ask: 100.6, value: 1, m1: [], h1: [], forceClose: true, quoteAt });
  assert.equal(events[0]?.type, "CLOSE");
  assert.equal(events[0]?.detail.reason, "MANUAL_CLOSE");
  assert.equal(events[0]?.detail.exit, 100.45);
  assert.equal(book.position, null);
  assert.equal(book.cash, 5000.25);
  assert.equal(book.equity, book.cash);
  assert.equal((book as typeof book & { manualCloseRequestedAt?: string }).manualCloseRequestedAt, undefined);

  const stale = initialAndrea9(new Date(at - 3600000).toISOString());
  stale.position = position();
  assert.throws(() => manageAndrea9(stale, { now: new Date(at).toISOString(), symbol: "US500",
    bid: 100.5, ask: 100.6, value: 1, m1: [], h1: [], forceClose: true,
    quoteAt: new Date(at - 11000).toISOString() }), /WAIT_QUOTE/);
  assert.ok(stale.position, "an unverified exit cannot erase the PAPER exposure");
});

test("Time exit is based on actual closed H1 counts and missing M1 coverage preserves the book", () => {
  const book = initialAndrea9(new Date(at - 7200000).toISOString()); book.position = position();
  book.position.heldBars = 47;
  book.position.openedAt = new Date(at - 3600000 + 1000).toISOString();
  book.position.lastBar = new Date(at - 120000).toISOString();
  const b = { timestamp: new Date(at - 60000).toISOString(), open: 100, high: 100.2, low: 99.8, close: 100 };
  const events = manageAndrea9(book, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1,
    value: 1, m1: [b], h1: bars(4, 3600000) });
  assert.equal(events[0]?.detail.reason, "TIME_EXIT_H1");
  const gap = initialAndrea9(new Date(at - 1e8).toISOString()); gap.position = position();
  gap.position.openedAt = new Date(at - 1e8).toISOString();
  assert.throws(() => manageAndrea9(gap, { now: new Date(at).toISOString(), symbol: "US500", bid: 100, ask: 100.1,
    value: 1, m1: [b], h1: bars(4, 3600000) }), /WAIT_RECONCILIATION/);
  assert.ok(gap.position, "A missing history cannot silently erase exposure");
});

test("HTTP report schema preserves position, proof diagnostics and parameter maps", () => {
  const parsed = GetAndrea9Response.parse({ strategyId: "STATISTICAL_MEAN_REVERSION_V1", label: "Andrea9",
    executionMode: "INTERNAL_SIMULATION", liveEnabled: false, enabled: false, phase: "PAUSED", reason: null,
    initialCapital: 5000, currency: "EUR", balance: 4990, equity: 4990, netProfit: -10, openPnl: null,
    maxDrawdownPct: .2, lastCycleAt: null, lastMarkedAt: null, position: null, params: DEFAULT_ANDREA9,
    diagnostics: { US500: { reason: "WAIT_CAPABILITY" } }, brokerSymbols: { NASDAQ: "USTECH" },
    closedTrades: 1, winRate: 0, profitFactor: 0, expectancy: -10, validation: "NOT_OUT_OF_SAMPLE_VALIDATED",
    warnings: ["PAPER_NOT_BROKER_FILLS"],
    research: {
      status: "NOT_RUN", reason: "NO_VERIFIED_DATASET", source: "MT5_NATIVE_RATES_BRIDGE",
      minimumHistoryYears: 5, actualPeriodStart: null, actualPeriodEnd: null,
      nativeTimeframes: ["H1", "H4"], verifiedCandles: null,
      contracts: [
        { strategySymbol: "US500", requiredBrokerSymbol: "US500", verifiedBrokerSymbol: null },
        { strategySymbol: "NASDAQ", requiredBrokerSymbol: "USTECH", verifiedBrokerSymbol: null },
      ],
      recentFeedSnapshots: [
        { strategySymbol: "US500", requiredBrokerSymbol: "US500", verifiedBrokerSymbol: "US500",
          status: "VERIFIED", observedAt: new Date(at).toISOString(), h1Candles: 500,
          h1Start: new Date(at - 500 * 3600000).toISOString(), h1End: new Date(at - 3600000).toISOString(),
          h4Candles: 300, h4Start: new Date(at - 300 * 14400000).toISOString(), h4End: new Date(at - 14400000).toISOString() },
        { strategySymbol: "NASDAQ", requiredBrokerSymbol: "USTECH", verifiedBrokerSymbol: "USTECH",
          status: "VERIFIED", observedAt: new Date(at).toISOString(), h1Candles: 500,
          h1Start: new Date(at - 500 * 3600000).toISOString(), h1End: new Date(at - 3600000).toISOString(),
          h4Candles: 300, h4Start: new Date(at - 300 * 14400000).toISOString(), h4End: new Date(at - 14400000).toISOString() },
      ],
      walkForward: {
        status: "NOT_RUN", trainingMonths: 24, testMonths: 6, purgeHoldingBars: 48,
        parameterSelection: "Training only", baseline: "No edge; not run",
      },
      costs: {
        status: "CONFIGURED_ESTIMATES_ONLY", commissionPerLotPerSide: 1,
        slippageAtrPerSide: .02, swapReserveDays: 30, negativeSwapUnitsPerDay: 3,
      },
      metrics: null,
      limitations: ["DATA_QUALITY_UNVERIFIED", "METRICS_NOT_RUN", "ESTIMATED_COSTS",
        "PAPER_NOT_EVIDENCE", "CYCLE_HISTORY_LIMITED"],
    },
    events: [] });
  assert.equal(parsed.params.riskPercent, .5);
  assert.equal(parsed.brokerSymbols.NASDAQ, "USTECH");
  assert.equal((parsed.diagnostics.US500 as { reason: string }).reason, "WAIT_CAPABILITY");
  assert.equal(parsed.research.status, "NOT_RUN");
  assert.equal(parsed.research.verifiedCandles, null);
  assert.equal(parsed.research.walkForward.purgeHoldingBars, 48);
  assert.equal(parsed.research.recentFeedSnapshots[1]?.verifiedBrokerSymbol, "USTECH");
  assert.equal(parsed.research.metrics, null, "PAPER outcomes must not appear as research metrics");
});
