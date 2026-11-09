import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import express from "express";
import type { NormalizedM1Candle } from "../src/lib/broker/contract";
import {
  DEMO_STRATEGIES,
  evaluateBertoDemo,
  evaluateFiveBrainsDemo,
  evaluateVerifiedFiveBrainsDemo,
} from "../src/lib/strategyDemo";
import { createStrategyDemoRouter } from "../src/routes/strategy-demo";
import { adaptFiveBrainsProposal, type BertoLearningContext } from "../src/lib/berto-learning";
import { evaluateMasterDecision } from "../src/lib/masterDecisionEngine";
import { deriveFiveBrainsRiskChecks } from "../src/lib/fiveBrainsFeeds";

const sessionCandles: NormalizedM1Candle[] = [
  {
    symbol: "US500",
    brokerSymbol: "US500",
    timestamp: "2025-07-01T13:30:00.000Z",
    open: 5000,
    high: 5001,
    low: 5000,
    close: 5001,
  },
  {
    symbol: "US500",
    brokerSymbol: "US500",
    timestamp: "2025-07-01T13:31:00.000Z",
    open: 5001,
    high: 5001,
    low: 5000,
    close: 5000,
  },
];

const bertoInput = {
  accountId: "account-1",
  symbol: "US500",
  from: "2025-07-01T13:30:00.000Z",
  to: "2025-07-01T13:31:00.000Z",
  limit: 10,
  sessionDate: "2025-07-01",
  qqq: { open: 100, high: 101.02, low: 99, close: 101 },
  qqqProvenance: "USER_SUPPLIED",
  previousSession: { high: 101, low: 100, close: 100.5, complete: true },
  previousSessionProvenance: "USER_SUPPLIED",
};

async function withRouter<T>(
  router: ReturnType<typeof createStrategyDemoRouter>,
  callback: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = await new Promise<Server>((resolve, reject) => {
    const instance = createServer(app);
    instance.once("error", reject);
    instance.listen(0, "127.0.0.1", () => resolve(instance));
  });
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    return await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("Berto waits by default for missing previous QQQ candle and native M1 session open", () => {
  const missingQqq = evaluateBertoDemo(
    { ...bertoInput, qqq: undefined },
    sessionCandles,
  );
  assert.equal(missingQqq.state, "WAIT");
  assert.match(missingQqq.reason, /previous QQQ daily candle/i);

  const missingOpen = evaluateBertoDemo(
    bertoInput,
    [sessionCandles[1]!],
  );
  assert.equal(missingOpen.state, "WAIT");
  assert.match(missingOpen.reason, /09:30 session-open candle/i);
});

test("Five Brains adjusts only its same-symbol side using prior closed BERTO outcomes", () => {
  const baseline = evaluateMasterDecision({
    horizon: "intraday",
    technical: { score: 76, confidence: 80 },
    macroNews: { score: 74, confidence: 75 },
    safety: { brokerConnected: true, dataHealth: "OK" },
  });
  const context: BertoLearningContext = {
    symbol: "US500",
    asOf: "2026-10-28T14:00:00.000Z",
    windowDays: 90,
    eligibleTrades: 10,
    excludedUnverifiedTrades: 2,
    sources: {
      BERTO_1_DEMO: { closedTrades: 4, strategies: ["BERTO_GOLDEN_SETUP"] },
      BERTO_2_10_PAPER: { closedTrades: 6, strategies: ["BERTO_VARIANT_2", "BERTO_FADE_QQQ", "BERTO_VARIANT_10"] },
    },
    strategyOutcomes: {},
    bySide: {
      BUY: {
        closedTrades: 10, wins: 2, winRatePct: 20, strategyCount: 3,
        sourceCounts: { BERTO_1_DEMO: 4, BERTO_2_10_PAPER: 6 }, readyForAdaptation: true,
      },
      SELL: {
        closedTrades: 0, wins: 0, winRatePct: null, strategyCount: 0,
        sourceCounts: { BERTO_1_DEMO: 0, BERTO_2_10_PAPER: 0 }, readyForAdaptation: false,
      },
    },
    lastClosedAt: "2026-10-27T15:00:00.000Z",
  };

  const result = adaptFiveBrainsProposal(baseline, context);
  assert.equal(result.adaptation["applied"], true);
  assert.equal(result.adaptation["source"], "BERTO_1_DEMO_AND_BERTO_2_10_PAPER");
  assert.equal(result.proposal.decision, "BUY");
  assert.ok(result.proposal.finalScore! < baseline.finalScore!);
  assert.ok(result.proposal.sizeMultiplier <= baseline.sizeMultiplier);
  assert.deepEqual(result.adaptation["sourceCounts"], {
    BERTO_1_DEMO: 4,
    BERTO_2_10_PAPER: 6,
  });

  const insufficient = adaptFiveBrainsProposal(baseline, {
    ...context,
    bySide: {
      ...context.bySide,
      BUY: { ...context.bySide.BUY, closedTrades: 4, readyForAdaptation: false },
    },
  });
  assert.equal(insufficient.adaptation["applied"], false);
  assert.equal(insufficient.proposal.finalScore, baseline.finalScore);
});

test("Berto evaluates only complete supplied inputs and makes no simulated fill", () => {
  const result = evaluateBertoDemo(bertoInput, sessionCandles);
  assert.equal(result.state, "EVALUATED");
  assert.equal(result.liveEnabled, false);
  assert.equal(result.result && "source" in result.result, true);
  if (!result.result || !("source" in result.result)) assert.fail("Expected provenance metadata.");
  const bertoResult = result.result as {
    source: Record<string, unknown>;
    fillSimulation: { simulated: boolean };
  };
  assert.deepEqual(bertoResult.source, {
    m1: "MT5_NATIVE_M1",
    qqq: "USER_SUPPLIED",
    previousSession: "USER_SUPPLIED",
    qqqVerifiedInvesting: false,
    qqqVerifiedProvider: "USER_SUPPLIED",
  });
  assert.equal(bertoResult.fillSimulation.simulated, false);
});

test("public Berto evaluation cannot accept client-asserted verified provenance", () => {
  const fakeVerifiedProvenance = {
    source: "INVESTING_COM",
    provider: "client-claimed",
    sourceId: "untrusted",
    verified: true,
    evidence: "client supplied",
  };
  const result = evaluateBertoDemo({
    ...bertoInput,
    qqqProvenance: fakeVerifiedProvenance,
    previousSessionProvenance: {
      ...fakeVerifiedProvenance,
      source: "MT5_NATIVE_M1",
    },
  }, sessionCandles);
  assert.equal(result.state, "WAIT");
  assert.match(result.reason, /verified Yahoo Finance, Stooq, or Alpha Vantage/i);
});

test("Five Brains waits for explicit validated brain and market inputs", () => {
  const missing = evaluateFiveBrainsDemo({
    horizon: "intraday",
    technical: { score: 72 },
    macroNews: { score: 55 },
    safety: { dataHealth: "OK" },
  });
  assert.equal(missing.state, "WAIT");
  assert.match(missing.reason, /market inputs/i);

  const complete = evaluateFiveBrainsDemo({
    horizon: "intraday",
    technical: { score: 72, confidence: 68 },
    macroNews: { score: 55, confidence: 61 },
    safety: { dataHealth: "OK" },
    market: {
      symbol: "QQQ",
      observedAt: "2025-07-01T13:30:00.000Z",
      price: 500,
    },
  });
  assert.equal(complete.state, "EVALUATED");
  assert.equal(complete.liveEnabled, false);
  assert.equal(complete.result && "execution" in complete.result, true);
  if (!complete.result || !("execution" in complete.result)) assert.fail("Expected execution disclosure.");
  assert.deepEqual(complete.result.execution, {
    simulatedFill: false,
    status: "SHADOW_PROPOSAL_ONLY",
  });
});

test("verified Five Brains records a virtual indicative entry only for complete evidence", () => {
  const names = ["technical", "macroCalendar", "news", "fundamentals", "statistical", "account"] as const;
  const evidence = Object.fromEntries(names.map((name) => [name, {
    source: name, observedAt: "2026-09-29T12:00:00Z", checkedAt: "2026-09-29T12:00:00Z", health: "OK",
  }])) as Parameters<typeof evaluateVerifiedFiveBrainsDemo>[0]["evidence"];
  const snapshot = {
    evidence, ready: true,
    riskChecks: deriveFiveBrainsRiskChecks({ now: Date.parse("2026-09-29T12:00:00Z"),
      candles: [], technicalHistoryValid: false }),
    input: { horizon: "intraday" as const, technical: { score: 90, confidence: 90 },
      macroNews: { score: 90, confidence: 90 }, safety: { brokerConnected: true, dataHealth: "OK" as const } },
    market: { symbol: "QQQ", bid: 100, ask: 100.1, observedAt: "2026-09-29T12:00:00Z" },
  };
  const result = evaluateVerifiedFiveBrainsDemo(snapshot);
  assert.equal(result.liveEnabled, false);
  assert.equal((result.result as { execution: { virtualEntry: number } }).execution.virtualEntry, 100.1);
  const waiting = evaluateVerifiedFiveBrainsDemo({ ...snapshot, ready: false,
    evidence: { ...evidence, account: { ...evidence.account, health: "UNAVAILABLE" } } });
  assert.equal(waiting.state, "WAIT");
  assert.equal((waiting.result as { execution: { virtualEntry: null } }).execution.virtualEntry, null);
});

test("routes require Clerk identity and deny absent entitlement before any M1 read", async () => {
  let m1Reads = 0;
  let entitlementChecks = 0;
  const router = createStrategyDemoRouter({
    resolveUserId: (req) => req.header("x-test-user") === "present" ? "user-1" : undefined,
    entitlementCheck: async () => {
      entitlementChecks += 1;
      return false;
    },
    adapter: {
      getStatus: async () => ({ connected: true }),
      getM1Candles: async () => {
        m1Reads += 1;
        return sessionCandles;
      },
    },
  });
  await withRouter(router, async (baseUrl) => {
    const unauthenticated = await fetch(`${baseUrl}/strategy-demo/five-brains/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(unauthenticated.status, 401);

    const denied = await fetch(`${baseUrl}/strategy-demo/berto/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "present" },
      body: JSON.stringify(bertoInput),
    });
    assert.equal(denied.status, 403);
  });
  assert.equal(entitlementChecks, 1);
  assert.equal(m1Reads, 0);
});

test("status reports disabled grants and DB failures fail closed", async () => {
  const deniedRouter = createStrategyDemoRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async (_user, strategyId) => strategyId === DEMO_STRATEGIES.fiveBrains,
    adapter: { getStatus: async () => ({ connected: false }) },
  });
  await withRouter(deniedRouter, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-demo/status`);
    assert.equal(response.status, 200);
    const status = await response.json() as {
      mode: string;
      liveEnabled: boolean;
      broker: { connected: boolean };
      strategies: Array<{ strategyId: string; demoEnabled: boolean; state: string }>;
    };
    assert.equal(status.mode, "DEMO");
    assert.equal(status.liveEnabled, false);
    assert.equal(status.broker.connected, false);
    assert.equal(status.strategies.find((row) => row.strategyId === DEMO_STRATEGIES.berto), undefined);
  });

  const outageRouter = createStrategyDemoRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async () => { throw new Error("database unavailable"); },
    adapter: { getStatus: async () => ({ connected: true }) },
  });
  await withRouter(outageRouter, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-demo/five-brains/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 503);
  });
});

test("strategy-demo status honors current grants when redacting persisted cycle data", async () => {
  let reads = 0;
  const router = createStrategyDemoRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async (_user, strategyId) => strategyId === DEMO_STRATEGIES.berto,
    adapter: { getStatus: async () => ({ connected: true }) },
    cycleStatusReader: async () => {
      reads += 1;
      return {
        accountBinding: { accountId: "account-1" },
        latestCycle: {
          accountId: "account-1",
          marketSnapshot: { balance: 10_000 },
          strategies: [
            { strategyId: DEMO_STRATEGIES.berto, result: { signal: "allowed" } },
            { strategyId: DEMO_STRATEGIES.fiveBrains, result: { signal: "revoked" } },
          ],
        },
        strategyStates: [
          { strategy_id: DEMO_STRATEGIES.berto },
          { strategy_id: DEMO_STRATEGIES.fiveBrains },
        ],
        virtualPortfolios: [],
        schedule: null,
      };
    },
  });
  await withRouter(router, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-demo/status`);
    const body = await response.json() as {
      cycle: { latestCycle: { strategies: Array<{ strategyId: string }> } };
    };
    assert.deepEqual(body.cycle.latestCycle.strategies.map((item) => item.strategyId), [
      DEMO_STRATEGIES.berto,
    ]);
  });
  assert.equal(reads, 1);

  let deniedReads = 0;
  const deniedRouter = createStrategyDemoRouter({
    resolveUserId: () => "user-2",
    entitlementCheck: async () => false,
    cycleStatusReader: async () => {
      deniedReads += 1;
      return { accountBinding: { accountId: "must-not-leak" } };
    },
  });
  await withRouter(deniedRouter, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-demo/status`);
    const body = await response.json() as { cycle: { accountBinding: unknown; latestCycle: unknown } };
    assert.equal(body.cycle.accountBinding, null);
    assert.equal(body.cycle.latestCycle, null);
  });
  assert.equal(deniedReads, 0);
});