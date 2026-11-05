import assert from "node:assert/strict";
import test from "node:test";
import { createBertoDailyPlan } from "../src/lib/bertoGoldenSetup";
import {
  StrategyDemoCycleService,
  buildStrategyDemoWindowMetrics,
  type DemoCycleComputation,
  type DemoCycleAdapter,
  type DemoCycleRecord,
  type DemoCycleRepository,
  type DemoCycleRequest,
  redactDemoCycleStatusForEntitlements,
  derivePreviousSession,
  hasConfirmedBreakoutCandle,
  readBertoBreakout,
  readBertoConformityBlockers,
  confirmBertoExecutableFill,
  createBertoVirtualTradeSignalKey,
} from "../src/lib/strategyDemoCycle";
import { calculateVerifiedVirtualRoundTrip } from "../src/lib/demoVirtualExecution";
import { DEFAULT_BERTO_SETTINGS } from "../src/lib/bertoGoldenSetup";
import type { BertoExecutionHistory } from "../src/lib/bertoExecutionEvidenceSource";

const cycleAt = "2025-06-03T14:30:00.000Z";

test("scheduled-window metrics reconcile outcomes and preserve legacy rows as unclassified", () => {
  assert.deepEqual(buildStrategyDemoWindowMetrics({
    attempted: "9",
    evaluated: "3",
    waitingForData: "2",
    evaluationFailed: "1",
    unresolved: "1",
    disabled: "1",
    unclassified: "1",
  }, new Date("2026-11-05T12:00:00.000Z")), {
    periodDays: 30,
    measuredAt: new Date("2026-11-05T12:00:00.000Z"),
    attempted: 9,
    evaluated: 3,
    waitingForData: 2,
    evaluationFailed: 1,
    unresolved: 1,
    disabled: 1,
    unclassified: 1,
  });
});

test("scheduled-window metrics fail explicitly when counts do not reconcile", () => {
  assert.throws(() => buildStrategyDemoWindowMetrics({
    attempted: "2",
    evaluated: "1",
    waitingForData: "0",
    evaluationFailed: "0",
    unresolved: "0",
    disabled: "0",
    unclassified: "0",
  }), /do not reconcile/);
});

const request: DemoCycleRequest = {
  symbol: "US500",
  from: "2025-06-03T14:29:00.000Z",
  to: "2025-06-03T14:30:00.000Z",
  sessionDate: "2025-06-03",
  previousSessionDate: "2025-06-02",
  previousSessionKind: "REGULAR",
  previousSessionFrom: "2025-06-02T13:30:00.000Z",
  previousSessionTo: "2025-06-02T19:59:00.000Z",
  sessionKind: "REGULAR",
};

class MemoryCycleRepository implements DemoCycleRepository {
  binding: string | undefined = "account-1";
  readonly cycles = new Map<string, DemoCycleRecord>();
  processors = 0;

  async bindAccount(_userId: string, accountId: string): Promise<void> {
    this.binding = accountId;
  }
  async getBinding(): Promise<string | undefined> {
    return this.binding;
  }
  async getStatus(): Promise<Record<string, unknown>> {
    return {};
  }
  async runOnce(
    _userId: string,
    accountId: string,
    input: DemoCycleRequest,
    timestamp: string,
    processor: (cycleAt: string) => Promise<DemoCycleComputation>,
  ): Promise<DemoCycleRecord> {
    const key = `${accountId}:${input.symbol}:${timestamp.slice(0, 16)}`;
    const previous = this.cycles.get(key);
    if (previous) return { ...previous, idempotent: true };
    this.processors += 1;
    const output = await processor(timestamp);
    const { virtualTrades, ...saved } = output;
    void virtualTrades;
    const record = { ...saved, cycleId: this.processors, idempotent: false };
    this.cycles.set(key, record);
    return record;
  }
}

function makeAdapter(accountId = "account-1"): DemoCycleAdapter {
  return {
    getStatus: async () => ({ connected: true }),
    getAccountSnapshot: async () => ({
      externalAccountId: accountId,
      balance: 10_000,
      equity: 10_000,
      currency: "USD",
    }),
    getQuotes: async () => [{
      symbol: "US500",
      bid: 5_200,
      ask: 5_200.1,
      timestamp: cycleAt,
    }],
    getNativeCandles: async () => [{
      accountId: "account-1",
      ordersCreated: 4,
      virtualTradesCreated: 2,
      symbol: "US500",
      brokerSymbol: "US500.cash",
      timeframe: "M1",
      timestamp: "2025-06-03T14:29:00.000Z",
      open: 5_199,
      high: 5_201,
      low: 5_198,
      close: 5_200,
      volume: 12,
      provenance: {
        source: "mt5-terminal",
        dataType: "native-rates",
        retrievedAt: cycleAt,
      },
    }],
  };
}

const readyQqqSource = {
  getPreviousDaily: async () => ({
    state: "READY" as const,
    data: {
      symbol: "QQQ" as const,
      sessionDate: "2025-06-02",
      publicationTime: "2025-06-02T20:00:00.000Z",
      candle: { open: 500, high: 505, low: 499, close: 503 },
      provenance: {
        source: "INVESTING_COM",
        provider: "Investing.com",
        sourceId: "qqq-daily",
        verified: true,
        evidence: "Licensed verified feed",
        timeframe: "1d",
        sessionDate: "2025-06-02",
      },
    },
    qualityInput: {
      value: {
        symbol: "QQQ" as const,
        sessionDate: "2025-06-02",
        publicationTime: "2025-06-02T20:00:00.000Z",
        candle: { open: 500, high: 505, low: 499, close: 503 },
        provenance: {
          source: "INVESTING_COM",
          provider: "Investing.com",
          sourceId: "qqq-daily",
          verified: true,
          evidence: "Licensed verified feed",
          timeframe: "1d",
          sessionDate: "2025-06-02",
        },
      },
      source: "INVESTING_COM",
      symbol: "QQQ",
      observedAt: "2025-06-02T20:00:00.000Z",
      provenance: {
        source: "INVESTING_COM",
        provider: "Investing.com",
        sourceId: "qqq-daily",
        verified: true,
        evidence: "Licensed verified feed",
        timeframe: "1d",
      },
    },
    cached: false,
    cacheExpiresAt: "2025-06-03T14:31:00.000Z",
  }),
};
const readyBertoSettingsProvider = async () => ({ ...DEFAULT_BERTO_SETTINGS });

test("shared DEMO cycle is idempotent within its cycle minute", async () => {
  const repository = new MemoryCycleRepository();
  const service = new StrategyDemoCycleService({
    adapter: makeAdapter(),
    repository,
    now: () => new Date(cycleAt),
    qqqSource: readyQqqSource,
    bertoSettingsProvider: readyBertoSettingsProvider,
  });
  const entitlements = {
    BERTO_GOLDEN_SETUP: true,
    FIVE_BRAINS_STRATEGY: true,
  };
  const first = await service.run("user-1", request, entitlements);
  const again = await service.run("user-1", request, entitlements);
  assert.equal(repository.processors, 1);
  assert.equal(first.idempotent, false);
  assert.equal(again.idempotent, true);
  assert.equal(first.cycleId, again.cycleId);
  assert.equal(first.cycleAt, again.cycleAt);
  assert.deepEqual(first.strategies.map((row) => row.strategyId), [
    "BERTO_GOLDEN_SETUP",
    "FIVE_BRAINS_STRATEGY",
  ]);
  assert.equal(first.strategies[1]?.state, "WAIT_DATA");
  assert.match(first.strategies[1]?.reason ?? "", /verified technical, macro\/news/i);
  assert.equal(first.inputQuality.ready, false);
  assert.equal(first.executionEnabled, false);
  assert.equal(first.ordersCreated, 0);
});

test("Five Brains records its separate PAPER status even while verified feeds wait", async () => {
  const repository = new MemoryCycleRepository();
  let paperCalls = 0;
  const service = new StrategyDemoCycleService({
    adapter: makeAdapter(),
    repository,
    now: () => new Date(cycleAt),
    qqqSource: readyQqqSource,
    bertoSettingsProvider: readyBertoSettingsProvider,
    fiveBrainsPaperCycle: async ({ signal }) => {
      paperCalls += 1;
      assert.equal(signal.ready, false);
      return {
        enabled: true,
        phase: "WAIT_DATA",
        reason: "Waiting for a verified Five Brains feed.",
        initialCapital: 5000,
        currency: "EUR",
        balance: 5000,
        equity: 5000,
        openPnl: 0,
        netProfit: 0,
        netReturnPct: 0,
        maxDrawdownPct: 0,
        closedTrades: 0,
        winRatePct: null,
        riskAtStop: null,
        position: null,
        lastCycleAt: null,
      };
    },
  });
  const result = await service.run("user-1", request, {
    BERTO_GOLDEN_SETUP: true,
    FIVE_BRAINS_STRATEGY: true,
  });
  assert.equal(paperCalls, 1);
  const fiveBrains = result.strategies.find(row => row.strategyId === "FIVE_BRAINS_STRATEGY");
  assert.equal(fiveBrains?.state, "WAIT_DATA");
  assert.equal((fiveBrains?.result as { paper?: { initialCapital?: number } } | undefined)?.paper?.initialCapital, 5000);
  assert.equal(result.ordersCreated, 0);
  assert.equal(result.liveEnabled, false);
});

test("BERTO keeps cycle identity fixed while post-read account/history validation uses advancing time", async () => {
  const repository = new MemoryCycleRepository();
  let clock = Date.parse(cycleAt);
  const cycleService = new StrategyDemoCycleService({
    adapter: makeAdapter(),
    repository,
    now: () => new Date(clock),
    qqqSource: readyQqqSource,
    bertoSettingsProvider: readyBertoSettingsProvider,
  });
  const entitlements = { BERTO_GOLDEN_SETUP: true, FIVE_BRAINS_STRATEGY: false };
  const firstCycle = await cycleService.run("user-1", request, entitlements);
  clock += 1_000;
  const duplicateCycle = await cycleService.run("user-1", request, entitlements);
  assert.equal(firstCycle.cycleAt, cycleAt);
  assert.equal(duplicateCycle.idempotent, true);
  assert.equal(duplicateCycle.cycleId, firstCycle.cycleId);
  assert.equal(repository.processors, 1);
  assert.equal(firstCycle.executionEnabled, false);
  assert.equal(firstCycle.liveEnabled, false);
  assert.equal(firstCycle.ordersCreated, 0);

  const validationTimes = [
    "2025-06-03T14:32:01.000Z",
    "2025-06-03T14:32:02.000Z",
  ];
  let validationTimeIndex = 0;
  const history: BertoExecutionHistory = {
    accountId: "account-1",
    symbol: "US500",
    sessionDate: "2025-06-03",
    from: "2025-06-03T14:30:00.000Z",
    to: "2025-06-03T14:31:02.000Z",
    currency: "USD",
    pointValueCurrency: "USD",
    pointValuePerUnit: 1,
    marginRequiredPerLot: 100,
    marginCurrency: "USD",
    marginVerified: true,
    minimumLot: 0.1,
    lotStep: 0.1,
    maximumLot: 5,
    ticks: Array.from({ length: 63 }, (_, index) => {
      const timestamp = new Date(Date.parse("2025-06-03T14:30:00.000Z") + index * 1_000).toISOString();
      if (timestamp === "2025-06-03T14:31:01.000Z") {
        return { timestamp, bid: 5_007.8, ask: 5_008, spread: 0.2, slippage: 0.1, feesPerLot: 0.25, feesCurrency: "USD" };
      }
      if (timestamp === "2025-06-03T14:31:02.000Z") {
        return { timestamp, bid: 4_994.8, ask: 4_995, spread: 0.2, slippage: 0.1, feesPerLot: 0.25, feesCurrency: "USD" };
      }
      return { timestamp, bid: 5_007.7, ask: 5_007.9, spread: 0.2, slippage: 0.1, feesPerLot: 0.25, feesCurrency: "USD" };
    }),
    provenance: {
      source: "LicensedBrokerTicks",
      provider: "Licensed Broker",
      sourceId: "account-1:US500:2025-06-03",
      verified: true,
      licensed: true,
      coverageComplete: true,
      evidence: "Licensed account-bound historical bid/ask evidence.",
    },
    maxGapMs: 2_000,
  };
  let historyRequestNow: string | undefined;
  const replayService = new StrategyDemoCycleService({
    adapter: makeAdapter(),
    now: () => new Date(validationTimes[validationTimeIndex++]!),
    qqqSource: readyQqqSource,
    bertoSettingsProvider: readyBertoSettingsProvider,
    bertoExecutionHistoryProvider: {
      getHistory: async (input) => {
        historyRequestNow = input.now;
        return {
          state: "READY" as const,
          history,
          accountContext: input.accountContext!,
          settings: { ...DEFAULT_BERTO_SETTINGS },
          initialCapital: 5_000,
        };
      },
    },
  });
  const getVirtualTrade = (replayService as unknown as {
    getVirtualTrade(input: Record<string, unknown>): Promise<
      { state: "READY"; trade: unknown } | { state: "WAIT_DATA"; reason: string }
    >;
  }).getVirtualTrade.bind(replayService);
  const nativeM1Candles = [
    {
      accountId: "account-1", symbol: "US500", brokerSymbol: "US500.cash", timeframe: "M1",
      timestamp: "2025-06-03T14:30:00.000Z", open: 5_000, high: 5_010, low: 4_999, close: 5_001,
      volume: 10, provenance: { source: "mt5-terminal", dataType: "native-rates", retrievedAt: "2025-06-03T14:31:00.000Z" },
    },
    {
      accountId: "account-1", symbol: "US500", brokerSymbol: "US500.cash", timeframe: "M1",
      timestamp: "2025-06-03T14:31:00.000Z", open: 5_007, high: 5_010, low: 4_994, close: 4_995,
      volume: 10, provenance: { source: "mt5-terminal", dataType: "native-rates", retrievedAt: "2025-06-03T14:32:00.000Z" },
    },
  ] as unknown as import("../src/lib/broker/contract").NormalizedNativeCandle[];
  const tradeInput = {
    userId: "user-1",
    strategyId: "BERTO_GOLDEN_SETUP",
    accountId: "account-1",
    symbol: "US500",
    side: "BUY",
    cycleAt: "2025-06-03T14:31:02.000Z",
    request: {
      ...request,
      from: "2025-06-03T14:30:00.000Z",
      to: "2025-06-03T14:31:02.000Z",
    },
    bertoBreakout: {
      side: "BUY",
      pending: {
        price: 5_000,
        state: "PENDING_BREAKOUT",
        firstTouchedAt: "2025-06-03T14:30:00.000Z",
        order: {
          direction: "LONG",
          kind: "STOP",
          entryStop: 5_008,
          stopLoss: 4_995,
          takeProfit: null,
          trailingDistancePoints: 25,
          riskPercent: 1,
          fixedLots: 0.01,
          maximumLots: 50,
          stopPoints: 13,
        },
      },
      settings: { ...DEFAULT_BERTO_SETTINGS },
    },
    nativeM1Candles,
    settings: { ...DEFAULT_BERTO_SETTINGS },
    accountSnapshot: {
      externalAccountId: "account-1",
      accountIdentityVerified: true,
      balance: 10_000,
      currency: "USD",
      freeMargin: 10_000,
      observedAt: "2025-06-03T14:31:02.001Z",
    },
    accountObservedAt: "2025-06-03T14:31:02.001Z",
  };

  const freshAccount = await getVirtualTrade(tradeInput);
  assert.equal(historyRequestNow, "2025-06-03T14:32:01.000Z");
  assert.equal(freshAccount.state, "READY");
  assert.equal(validationTimeIndex, 2);

  validationTimeIndex = 0;
  const futureAccount = await getVirtualTrade({
    ...tradeInput,
    accountSnapshot: {
      ...tradeInput.accountSnapshot,
      observedAt: "2025-06-03T14:31:02.003Z",
    },
  });
  assert.equal(futureAccount.state, "WAIT_DATA");
  assert.match(futureAccount.reason, /freshly verified current account balance/i);
  assert.equal(validationTimeIndex, 0);

  validationTimeIndex = 0;
  const staleAccount = await getVirtualTrade({
    ...tradeInput,
    accountSnapshot: {
      ...tradeInput.accountSnapshot,
      observedAt: "2025-06-03T14:20:00.000Z",
    },
  });
  assert.equal(staleAccount.state, "WAIT_DATA");
  assert.match(staleAccount.reason, /freshly verified current account balance/i);
  assert.equal(validationTimeIndex, 0);
});

test("cycle fails closed on account mismatch and records no virtual trade", async () => {
  const repository = new MemoryCycleRepository();
  const service = new StrategyDemoCycleService({
    adapter: makeAdapter("different-account"),
    repository,
    now: () => new Date(cycleAt),
    qqqSource: readyQqqSource,
    bertoSettingsProvider: readyBertoSettingsProvider,
  });
  const result = await service.run("user-1", request, {
    BERTO_GOLDEN_SETUP: true,
    FIVE_BRAINS_STRATEGY: true,
  });
  assert.equal(result.state, "WAIT_DATA");
  assert.equal(result.marketSnapshot, null);
  assert.equal(result.executionEnabled, false);
  assert.equal(result.ordersCreated, 0);
  assert.equal(result.strategies.every((strategy) => strategy.state === "WAIT_DATA"), true);
  assert.equal(result.inputQuality.ready, false);
  assert.match(
    result.inputQuality.issues.map((issue) => issue.message).join(" "),
    /account snapshot does not match/i,
  );
});

test("account binding fails closed outside the administrator self-binding allowlist", async () => {
  const repository = new MemoryCycleRepository();
  let statusReads = 0;
  const service = new StrategyDemoCycleService({
    repository,
    accountBindingAdminUserIds: ["admin-1"],
    adapter: {
      ...makeAdapter(),
      getStatus: async () => {
        statusReads += 1;
        return { connected: true };
      },
    },
  });
  await assert.rejects(
    service.bindAccount("user-1", "account-1"),
    /allowlisted administrator self-binding/i,
  );
  assert.equal(statusReads, 0);
  await service.bindAccount("admin-1", "account-1");
  assert.equal(repository.binding, "account-1");
});

test("status redacts all account and cycle data without current grants and filters revoked strategies", () => {
  const status = {
    accountBinding: { accountId: "account-1" },
    latestCycle: {
      accountId: "account-1",
      ordersCreated: 4,
      virtualTradesCreated: 2,
      marketSnapshot: { balance: 100_000 },
      inputQuality: { state: "READY", ready: true, issues: [{ message: "sensitive" }] },
      provenance: { accountId: "account-1" },
      strategies: [
        { strategyId: "BERTO_GOLDEN_SETUP", result: { signal: "allowed" } },
        { strategyId: "FIVE_BRAINS_STRATEGY", result: { signal: "revoked" } },
      ],
    },
    strategyStates: [
      { strategy_id: "BERTO_GOLDEN_SETUP" },
      { strategy_id: "FIVE_BRAINS_STRATEGY" },
    ],
    virtualPortfolios: [
      { strategy_id: "BERTO_GOLDEN_SETUP", realized_pnl: 10 },
      { strategy_id: "FIVE_BRAINS_STRATEGY", realized_pnl: 20 },
    ],
    schedule: { account_id: "account-1" },
  };
  const denied = redactDemoCycleStatusForEntitlements(status, {
    BERTO_GOLDEN_SETUP: false,
    FIVE_BRAINS_STRATEGY: false,
  });
  assert.equal(denied["accountBinding"], null);
  assert.equal(denied["latestCycle"], null);
  assert.deepEqual(denied["virtualPortfolios"], []);
  assert.equal(denied["schedule"], null);

  const partial = redactDemoCycleStatusForEntitlements(status, {
    BERTO_GOLDEN_SETUP: true,
    FIVE_BRAINS_STRATEGY: false,
  });
  const latest = partial["latestCycle"] as {
    strategies: Array<{ strategyId: string }>;
    provenance?: unknown;
    ordersCreated?: number;
    virtualTradesCreated?: number;
    inputQuality?: unknown;
  };
  assert.deepEqual(latest.strategies.map((strategy) => strategy.strategyId), ["BERTO_GOLDEN_SETUP"]);
  assert.equal(latest.provenance, undefined);
  assert.equal(latest.ordersCreated, undefined);
  assert.equal(latest.virtualTradesCreated, undefined);
  assert.equal(latest.inputQuality, undefined);
  assert.deepEqual((partial["strategyStates"] as Array<{ strategy_id: string }>).map((row) => row.strategy_id), [
    "BERTO_GOLDEN_SETUP",
  ]);
});

test("previous-session coverage rejects caller-specified partial windows", () => {
  const candle = {
    accountId: "account-1",
    symbol: "US500",
    brokerSymbol: "US500",
    timeframe: "M1",
    timestamp: "2025-06-02T13:30:00.000Z",
    open: 5000,
    high: 5001,
    low: 4999,
    close: 5000,
    provenance: { retrievedAt: "2025-06-03T14:30:00.000Z" },
  } as unknown as import("../src/lib/broker/contract").NormalizedNativeCandle;
  const result = derivePreviousSession(
    [candle, { ...candle, timestamp: "2025-06-02T13:31:00.000Z" }],
    "2025-06-02T13:30:00.000Z",
    "2025-06-02T13:31:00.000Z",
    "2025-06-02",
    "REGULAR",
  );
  assert.equal(result.value, undefined);
  assert.match(result.reason ?? "", /through the explicit regular close/i);
});

test("Berto pending breakout requires a stop-crossing candle and delegates same-minute proof to replay", () => {
  const breakout = readBertoBreakout({
    plan: { direction: "LONG" },
    touches: [{
      price: 5000,
      state: "PENDING_BREAKOUT",
      firstTouchedAt: "2025-06-03T14:30:00.000Z",
      order: {
        direction: "LONG",
        kind: "STOP",
        entryStop: 5008,
        stopLoss: 4995,
        takeProfit: null,
        trailingDistancePoints: 25,
        riskPercent: 2,
        fixedLots: 0.01,
        maximumLots: 50,
        stopPoints: 13,
      },
    }],
  });
  assert(breakout);
  const noCrossing = [{
    accountId: "account-1",
    symbol: "US500",
    brokerSymbol: "US500",
    timeframe: "M1",
    timestamp: "2025-06-03T14:31:00.000Z",
    open: 5002,
    high: 5007,
    low: 5001,
    close: 5006,
    provenance: { retrievedAt: cycleAt },
  }] as unknown as import("../src/lib/broker/contract").NormalizedNativeCandle[];
  assert.equal(hasConfirmedBreakoutCandle(noCrossing, breakout), false);
  assert.equal(hasConfirmedBreakoutCandle([{
    ...noCrossing[0]!,
    high: 5008,
  }], breakout), true);
  const crossing = { ...noCrossing[0]!, high: 5009 };
  const quoteAt = "2025-06-03T14:31:02.000Z";
  const touchMinuteCrossing = {
    ...crossing,
    timestamp: "2025-06-03T14:30:00.000Z",
  };
  assert.equal(hasConfirmedBreakoutCandle([touchMinuteCrossing], breakout), true);
  assert.equal(confirmBertoExecutableFill(
    breakout.pending,
    touchMinuteCrossing,
    "2025-06-03T14:30:02.000Z",
    5009,
    1,
    "REGULAR",
  ), false);
  const lateTouchPending = {
    ...breakout.pending,
    firstTouchedAt: "2025-06-03T14:30:59.000Z",
  };
  assert.equal(confirmBertoExecutableFill(
    lateTouchPending,
    crossing,
    "2025-06-03T14:31:02.000Z",
    5009,
    1,
    "REGULAR",
  ), false);
  assert.equal(confirmBertoExecutableFill(breakout.pending, crossing, quoteAt, 5007.9, 1, "REGULAR"), false);
  assert.equal(confirmBertoExecutableFill(breakout.pending, crossing, quoteAt, 5011, 1, "REGULAR"), false);
  assert.equal(confirmBertoExecutableFill(breakout.pending, crossing, quoteAt, 5009, 2.1, "REGULAR"), false);
  assert.equal(confirmBertoExecutableFill(breakout.pending, crossing, quoteAt, 5009, 1, "REGULAR"), true);
});

test("readBertoBreakout preserves zero-risk fixed-lot and zero-trailing level TP metadata", () => {
  const breakout = readBertoBreakout({
    plan: {
      direction: "LONG",
      settings: {
        riskPercent: 0,
        fixedLots: 1,
        maximumLots: 50,
        stopPoints: 13,
        trailingDistancePoints: 0,
        maximumPreviousRangePct: 1.3,
        maximumDistanceFromOpenPoints: 50,
        dataSource: "YAHOO",
      },
    },
    touches: [{
      price: 5000,
      state: "PENDING_BREAKOUT",
      firstTouchedAt: "2025-06-03T14:30:00.000Z",
      order: {
        direction: "LONG",
        kind: "STOP",
        entryStop: 5008,
        stopLoss: 4995,
        takeProfit: 5030,
        trailingDistancePoints: 0,
        riskPercent: 0,
        fixedLots: 1,
        maximumLots: 50,
        stopPoints: 13,
      },
    }],
  });
  assert(breakout);
  assert.deepEqual(breakout.pending.order, {
    direction: "LONG",
    kind: "STOP",
    entryStop: 5008,
    stopLoss: 4995,
    takeProfit: 5030,
    trailingDistancePoints: 0,
    riskPercent: 0,
    fixedLots: 1,
    maximumLots: 50,
    stopPoints: 13,
  });
  const sameMinute = [{
    accountId: "account-1",
    symbol: "US500",
    brokerSymbol: "US500",
    timeframe: "M1",
    timestamp: "2025-06-03T14:30:00.000Z",
    open: 5000,
    high: 5009,
    low: 4999,
    close: 5008,
    provenance: { retrievedAt: cycleAt },
  }] as unknown as import("../src/lib/broker/contract").NormalizedNativeCandle[];
  assert.equal(hasConfirmedBreakoutCandle(sameMinute, breakout), true);
});

test("Berto unresolved conformity blockers remain fail-closed", () => {
  const result = {
    plan: {
      direction: "LONG",
      conformityBlockers: [
        "An unreviewed contract rule requires explicit approval.",
      ],
    },
    touches: [{
      price: 5000,
      state: "PENDING_BREAKOUT",
      firstTouchedAt: "2025-06-03T14:30:00.000Z",
      order: {
        direction: "LONG",
        kind: "STOP",
        entryStop: 5008,
        stopLoss: 4995,
        takeProfit: null,
        trailingDistancePoints: 25,
        riskPercent: 1,
        fixedLots: 0.01,
        maximumLots: 50,
        stopPoints: 13,
      },
    }],
  };
  assert.match(readBertoConformityBlockers(result)[0] ?? "", /explicit approval/i);
  assert.equal(readBertoBreakout(result), undefined);
});

test("Berto approved 1.3 percent boundary suspends the plan and cannot replay stale pending touches", () => {
  const plan = createBertoDailyPlan(
    { open: 724, high: 737.62, low: 724.18, close: 735 },
    5000,
    { previousSession: { high: 5065, low: 5000, close: 5000, complete: true } },
  );
  assert.equal(plan.active, false);
  assert.equal(plan.suspensionReason, "PREVIOUS_SESSION_RANGE_TOO_HIGH");
  const result = {
    plan,
    touches: [{
      price: 5000,
      state: "PENDING_BREAKOUT",
      firstTouchedAt: "2025-06-03T14:30:00.000Z",
      order: {
        direction: "LONG", kind: "STOP", entryStop: 5008, stopLoss: 4995,
        takeProfit: null, trailingDistancePoints: 25, riskPercent: 1,
        fixedLots: 0.01, maximumLots: 50, stopPoints: 13,
      },
    }],
  };
  assert.deepEqual(readBertoConformityBlockers(result), []);
  assert.equal(readBertoBreakout(result), undefined);
});

test("Berto virtual signal keys remain stable as evaluation windows expand", () => {
  const signal = {
    accountId: "account-1",
    sessionDate: "2025-06-03",
    sessionKind: "REGULAR" as const,
    symbol: "US500",
    side: "BUY" as const,
    level: 5_000,
    firstTouchedAt: "2025-06-03T14:30:00.000Z",
  };
  const firstWindow = createBertoVirtualTradeSignalKey(signal);
  const expandedWindow = createBertoVirtualTradeSignalKey({ ...signal });
  assert.equal(firstWindow, expandedWindow);
  assert.deepEqual(JSON.parse(firstWindow), [
    "account-1",
    "five-vs-berto-v1",
    "BERTO_BREAKOUT_QQQ_V450",
    "4.50.0",
    "2025-06-03",
    "REGULAR",
    "US500",
    "BUY",
    5_000,
    "2025-06-03T14:30:00.000Z",
  ]);
  assert.notEqual(firstWindow, createBertoVirtualTradeSignalKey({
    ...signal,
    accountId: "account-2",
  }));
});

test("virtual execution requires verified open and close bid/ask and explicit costs", () => {
  const evidence = (observedAt: string, bid: number, ask: number) => ({
    accountId: "account-1",
    symbol: "US500",
    bid,
    ask,
    spread: ask - bid,
    slippage: 0.1,
    fees: 0.25,
    observedAt,
    provenance: {
      source: "mt5-terminal",
      provider: "verified-bridge",
      sourceId: `account-1:US500:${observedAt}`,
      verified: true as const,
      evidence: "Authenticated quote and cost evidence",
    },
  });
  const input = {
    accountId: "account-1",
    signalKey: "signal-1",
    symbol: "US500",
    side: "BUY" as const,
    quantity: 2,
    openedAt: "2025-06-03T14:30:00.000Z",
    closedAt: "2025-06-03T14:31:00.000Z",
    measurement: {
      verified: true as const,
      closureVerified: true as const,
      currency: "USD" as const,
      pointValuePerUnit: 2,
      initialCapital: 5_000,
      accountBalanceAtSizing: 10_000,
      initialStopPrice: 5_187,
      riskAmount: 53.2,
      riskPercent: 1,
      fixedLots: 0.01,
      maximumLots: 50,
      minimumLot: 0.01,
      stopPoints: 13,
      experimentId: "five-vs-berto-v1" as const,
      exitReason: "STOP_LOSS" as const,
      evidence: "Verified USD contract metadata and historical stop close.",
    },
    openEvidence: evidence("2025-06-03T14:30:00.000Z", 5200, 5200.2),
    closeEvidence: evidence("2025-06-03T14:31:00.000Z", 5201, 5201.2),
  };
  const result = calculateVerifiedVirtualRoundTrip(input);
  assert.equal(result.state, "READY");
  if (result.state === "READY") {
    assert.equal(result.trade.openPrice, 5200.3);
    assert.equal(result.trade.closePrice, 5200.9);
    assert.equal(result.trade.netPnl, 1.9);
  }
  const missingMultiplier = calculateVerifiedVirtualRoundTrip({
    ...input,
    measurement: undefined as unknown as typeof input.measurement,
  });
  assert.equal(missingMultiplier.state, "WAIT_DATA");
  if (missingMultiplier.state === "WAIT_DATA") assert.match(missingMultiplier.reason, /contract|account-currency/i);
  const riskOverCap = calculateVerifiedVirtualRoundTrip({
    ...input,
    measurement: { ...input.measurement, riskAmount: 5_000 },
  });
  assert.equal(riskOverCap.state, "WAIT_DATA");
  if (riskOverCap.state === "WAIT_DATA") assert.match(riskOverCap.reason, /initial risk/i);
  const unverifiedEvidence = {
    ...input.closeEvidence,
    provenance: { ...input.closeEvidence.provenance, verified: false },
  };
  const unverified = calculateVerifiedVirtualRoundTrip({
    ...input,
    closeEvidence: unverifiedEvidence as unknown as typeof input.closeEvidence,
  });
  assert.equal(unverified.state, "WAIT_DATA");
  if (unverified.state === "WAIT_DATA") assert.match(unverified.reason, /verified source provenance/i);
  const wrongAccount = calculateVerifiedVirtualRoundTrip({
    ...input,
    openEvidence: { ...input.openEvidence, accountId: "another-account" },
  });
  assert.equal(wrongAccount.state, "WAIT_DATA");
  if (wrongAccount.state === "WAIT_DATA") assert.match(wrongAccount.reason, /account or symbol/i);
  const stale = calculateVerifiedVirtualRoundTrip({
    ...input,
    openEvidence: evidence("2025-06-03T14:29:54.000Z", 5200, 5200.2),
  });
  assert.equal(stale.state, "WAIT_DATA");
  if (stale.state === "WAIT_DATA") assert.match(stale.reason, /stale by more than 5 seconds/i);
});
