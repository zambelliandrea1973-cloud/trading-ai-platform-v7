import assert from "node:assert/strict";
import test from "node:test";

// The pure comparison mapping helpers need the DB module's schema types to load,
// but this test never connects to PostgreSQL.
process.env["DATABASE_URL"] ??= "postgres://comparison-test:unused@127.0.0.1:1/comparison";
const { mapVerifiedDemoTrade, mergeComparisonLedgerRows, stableDemoExternalTradeId } =
  await import("../src/lib/strategyComparisonStore");
const { calculateVerifiedVirtualRoundTrip } = await import("../src/lib/demoVirtualExecution");
const { calculateMetrics, buildComparisonSnapshot } =
  await import("../src/lib/strategyComparisonLab");

const userId = "user-demo-1";
const signalKey = "BERTO:US500:2026-09-28:LEVEL-12";
const base = {
  userId,
  strategyId: "BERTO_GOLDEN_SETUP",
  accountId: "account-demo-1",
  symbol: "US500",
  signalKey,
  side: "BUY",
  quantity: 0.5,
  openedAt: "2026-09-28T13:30:05.000Z",
  closedAt: "2026-09-28T13:40:05.000Z",
  openPrice: 103.25,
  closePrice: 107.75,
  spread: 2,
  slippage: 0.5,
  fees: 4,
  netPnl: 18.5,
  openEvidence: {
    accountId: "account-demo-1",
    symbol: "US500",
    bid: 102,
    ask: 103,
    spread: 1,
    slippage: 0.25,
    fees: 2,
    observedAt: "2026-09-28T13:30:01.000Z",
    provenance: {
      source: "LICENSED_HISTORICAL_QUOTES",
      provider: "verified-execution-feed",
      sourceId: "account-demo-1:US500:quote-open",
      verified: true,
      evidence: "Provider event reference OPEN",
    },
  },
  closeEvidence: {
    accountId: "account-demo-1",
    symbol: "US500",
    bid: 108,
    ask: 109,
    spread: 1,
    slippage: 0.25,
    fees: 2,
    observedAt: "2026-09-28T13:40:01.000Z",
    provenance: {
      source: "LICENSED_HISTORICAL_QUOTES",
      provider: "verified-execution-feed",
      sourceId: "account-demo-1:US500:quote-close",
      verified: true,
      evidence: "Provider event reference CLOSE",
    },
    measurement: {
      verified: true,
      closureVerified: true,
      currency: "USD",
      pointValuePerUnit: 10,
      initialCapital: 5_000,
      accountBalanceAtSizing: 5_000,
      initialStopPrice: 90.25,
      riskAmount: 65,
      riskPercent: 2,
      fixedLots: 0.5,
      maximumLots: 50,
      minimumLot: 0.1,
      stopPoints: 13,
      experimentId: "five-vs-berto-v1",
      exitReason: "TRAILING_STOP",
      evidence: "Provider stop-event record EXIT-1",
    },
  },
};

function validMapping(candidate: Record<string, unknown> = base) {
  return mapVerifiedDemoTrade(userId, "five-vs-berto-v1", candidate as never, 5_000);
}

test("verified closed DEMO Berto trade maps stable scope identity and money costs", () => {
  const result = validMapping();
  assert.equal(result.state, "INCLUDED");
  if (result.state !== "INCLUDED") return;
  assert.equal(
    result.externalTradeId,
    stableDemoExternalTradeId(userId, "BERTO_GOLDEN_SETUP", signalKey),
  );
  assert.equal(result.trade.strategy, "BERTO_GOLDEN_SETUP");
  assert.equal(result.trade.netPnl, 18.5);
  assert.equal(result.trade.initialCapital, 5_000);
  assert.equal(result.trade.riskAmount, 65);
  assert.equal(result.trade.slippage, 2.5); // 0.5 price points * 0.5 units * $10.
  assert.equal(result.trade.spreadCosts, 5); // Half-spread per fill, reported only.
  const metrics = calculateMetrics(5_000, [result.trade]);
  assert.equal(metrics.closedTrades, 1);
  assert.equal(metrics.totalCosts, 11.5);
  assert.equal(metrics.spreadCosts, 5);
});

test("missing legacy measurement and unclosed records are excluded with reasons", () => {
  const legacy = { ...base, closeEvidence: { ...base.closeEvidence, measurement: undefined } };
  const missing = validMapping(legacy);
  assert.equal(missing.state, "EXCLUDED");
  if (missing.state === "EXCLUDED") assert.equal(missing.reason, "MISSING_CLOSE_MEASUREMENT");
  const unclosed = validMapping({ ...base, closedAt: null });
  assert.equal(unclosed.state, "EXCLUDED");
  if (unclosed.state === "EXCLUDED") assert.equal(unclosed.reason, "INVALID_OR_OPEN_DEMO_TRADE");
});

test("scope, currency, capital, risk, and closure status are revalidated", () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ ...base, userId: "another-user" }, "USER_SCOPE_MISMATCH"],
    [{ ...base, strategyId: "FIVE_BRAINS_STRATEGY" }, "STRATEGY_SCOPE_MISMATCH"],
    [{ ...base, symbol: "US100" }, "EXECUTION_SYMBOL_MISMATCH"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, experimentId: "other-exp" } } }, "EXPERIMENT_SCOPE_MISMATCH"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, currency: "EUR" } } }, "UNSUPPORTED_PNL_CURRENCY"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, initialCapital: 7_500 } } }, "INITIAL_CAPITAL_MISMATCH"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, riskAmount: 0 } } }, "INVALID_RISK_AMOUNT"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, riskAmount: 64 } } }, "INITIAL_RISK_DOES_NOT_MATCH_STOP"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, pointValuePerUnit: 20, riskAmount: 130 } } }, "INITIAL_RISK_EXCEEDS_CAP"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, initialStopPrice: 0 } } }, "INVALID_INITIAL_STOP_PRICE"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, initialStopPrice: 104 } } }, "INVALID_INITIAL_STOP_DIRECTION"],
    [{ ...base, quantity: 50.01 }, "QUANTITY_EXCEEDS_MAXIMUM_LOTS"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, initialStopPrice: 87.25, riskAmount: 80 } } }, "INITIAL_STOP_DOES_NOT_MATCH_BERTO_RULE"],
    [{ ...base, closeEvidence: { ...base.closeEvidence, measurement: { ...base.closeEvidence.measurement, closureVerified: false } } }, "CLOSE_OR_CLOSURE_NOT_VERIFIED"],
    [{ ...base, netPnl: 87 }, "PNL_DOES_NOT_MATCH_VERIFIED_FILLS_AND_COSTS"],
  ];
  for (const [input, reason] of cases) {
    const result = validMapping(input);
    assert.equal(result.state, "EXCLUDED");
    if (result.state === "EXCLUDED") assert.equal(result.reason, reason);
  }
});

test("verified stop at the maximum two-point Berto chase remains measurable", () => {
  const result = validMapping({
    ...base,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        initialStopPrice: 88.25,
        riskAmount: 75,
      },
    },
  });
  assert.equal(result.state, "INCLUDED");
  if (result.state === "INCLUDED") assert.equal(result.trade.riskAmount, 75);
});

test("experiment baseline stays independent from current USD sizing balance", () => {
  const result = validMapping({
    ...base,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        initialCapital: 5_000,
        accountBalanceAtSizing: 10_000,
        riskPercent: 1,
      },
    },
  });
  assert.equal(result.state, "INCLUDED");
  if (result.state === "INCLUDED") {
    assert.equal(result.trade.initialCapital, 5_000);
    assert.equal(result.trade.riskAmount, 65);
  }
});

test("fixed-lot zero-risk mode validates configured lots without a percentage risk cap", () => {
  const fixed = validMapping({
    ...base,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        accountBalanceAtSizing: 100,
        riskPercent: 0,
        fixedLots: 0.5,
      },
    },
  });
  assert.equal(fixed.state, "INCLUDED");
  if (fixed.state === "INCLUDED") assert.equal(fixed.trade.riskAmount, 65);

  const exceeded = validMapping({
    ...base,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        riskPercent: 0,
        fixedLots: 0.49,
      },
    },
  });
  assert.equal(exceeded.state, "EXCLUDED");
  if (exceeded.state === "EXCLUDED") assert.equal(exceeded.reason, "FIXED_LOTS_EXCEEDED");
});

test("custom stopPoints and zero-mode TAKE_PROFIT survive virtual and comparison ledgers", () => {
  const customStop = validMapping({
    ...base,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        initialStopPrice: 88.25,
        riskAmount: 75,
        stopPoints: 15,
      },
    },
  });
  assert.equal(customStop.state, "INCLUDED");

  const fixedTpInput = {
    ...base,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        accountBalanceAtSizing: 100,
        riskPercent: 0,
        fixedLots: 0.5,
        exitReason: "TAKE_PROFIT",
      },
    },
  };
  const roundTrip = calculateVerifiedVirtualRoundTrip({
    accountId: fixedTpInput.accountId,
    signalKey: fixedTpInput.signalKey,
    symbol: fixedTpInput.symbol,
    side: "BUY",
    quantity: fixedTpInput.quantity,
    openedAt: fixedTpInput.openedAt,
    closedAt: fixedTpInput.closedAt,
    measurement: fixedTpInput.closeEvidence.measurement as never,
    openEvidence: fixedTpInput.openEvidence as never,
    closeEvidence: fixedTpInput.closeEvidence as never,
  });
  assert.equal(roundTrip.state, "READY");
  const ledger = validMapping(fixedTpInput);
  assert.equal(ledger.state, "INCLUDED");
  if (ledger.state === "INCLUDED") assert.equal(ledger.trade.netPnl, 18.5);
});

test("SELL risk is measured from the correct stop side and executable open fill", () => {
  const result = validMapping({
    ...base,
    side: "SELL",
    openPrice: 101.75,
    closePrice: 109.25,
    netPnl: -41.5,
    closeEvidence: {
      ...base.closeEvidence,
      measurement: {
        ...base.closeEvidence.measurement,
        initialStopPrice: 114.75,
        riskAmount: 65,
      },
    },
  });
  assert.equal(result.state, "INCLUDED");
  if (result.state === "INCLUDED") {
    assert.equal(result.trade.riskAmount, 65);
    assert.equal(result.trade.netPnl, -41.5);
  }
});

test("wrong quote account, symbol, provenance, cost, fill, or timestamps are rejected", () => {
  const openEvidence = base.openEvidence;
  const invalidQuotes = [
    { ...openEvidence, accountId: "different-account" },
    { ...openEvidence, symbol: "US100" },
    { ...openEvidence, provenance: { ...openEvidence.provenance, verified: false } },
    { ...openEvidence, provenance: { ...openEvidence.provenance, sourceId: "unscoped-source" } },
    { ...openEvidence, spread: 0.5 },
  ];
  for (const evidence of invalidQuotes) {
    const result = validMapping({ ...base, openEvidence: evidence });
    assert.equal(result.state, "EXCLUDED");
    if (result.state === "EXCLUDED") assert.equal(result.reason, "INVALID_OPEN_EXECUTION_EVIDENCE");
  }
  const staleClose = validMapping({
    ...base,
    closeEvidence: { ...base.closeEvidence, observedAt: "2026-09-28T13:39:59.000Z" },
  });
  assert.equal(staleClose.state, "EXCLUDED");
  if (staleClose.state === "EXCLUDED") {
    assert.equal(staleClose.reason, "QUOTE_TIMESTAMP_OUTSIDE_FILL_WINDOW");
  }
  const staleOpen = validMapping({
    ...base,
    openEvidence: { ...base.openEvidence, observedAt: "2026-09-28T13:29:55.000Z" },
  });
  assert.equal(staleOpen.state, "EXCLUDED");
  if (staleOpen.state === "EXCLUDED") {
    assert.equal(staleOpen.reason, "QUOTE_TIMESTAMP_OUTSIDE_FILL_WINDOW");
  }
});

test("read-only merge deduplicates signals and excludes legacy Berto imports", () => {
  const id = stableDemoExternalTradeId(userId, "BERTO_GOLDEN_SETUP", signalKey);
  const legacy = {
    strategy: "BERTO_GOLDEN_SETUP",
    externalTradeId: id,
    openedAt: base.openedAt,
    closedAt: base.closedAt,
    initialCapital: 5_000,
    netPnl: 999,
    riskAmount: 1,
    fees: 0,
    slippage: 0,
  };
  const fiveBrains = {
    strategy: "FIVE_BRAINS_STRATEGY",
    externalTradeId: "brain-1",
    openedAt: "2026-09-29T13:30:00.000Z",
    closedAt: "2026-09-29T14:30:00.000Z",
    initialCapital: 5_000,
    netPnl: -25,
    riskAmount: 25,
    fees: 2,
    slippage: 1,
  };
  const result = mergeComparisonLedgerRows(
    [legacy, fiveBrains],
    [base, base],
    userId,
    "five-vs-berto-v1",
    5_000,
  );
  assert.equal(result.trades.length, 2);
  assert.deepEqual(result.trades.map((trade) => trade.strategy).sort(), [
    "BERTO_GOLDEN_SETUP",
    "FIVE_BRAINS_STRATEGY",
  ]);
  assert.equal(result.audit.includedDemoRows, 1);
  assert.equal(result.audit.includedComparisonRows, 1);
  assert(result.audit.excluded.some((x) => x.reason === "DUPLICATE_OF_VERIFIED_DEMO_LEDGER_ROW"));
  assert(result.audit.excluded.some((x) => x.reason === "DUPLICATE_DEMO_SIGNAL"));
  const oldBerto = mergeComparisonLedgerRows(
    [{ ...legacy, externalTradeId: "old-unverified-berto-id" }],
    [],
    userId,
    "five-vs-berto-v1",
    5_000,
  );
  assert.equal(oldBerto.trades.length, 0);
  assert.equal(oldBerto.audit.excluded[0]?.reason, "LEGACY_BERTO_ROW_MISSING_VERIFIED_CLOSE_MEASUREMENT");
});

test("metric drawdown remains strategy-isolated and mixed capital cannot share a baseline", () => {
  const result = mergeComparisonLedgerRows(
    [],
    [
      base,
      {
        ...base,
        signalKey: "BERTO:US500:2026-09-29:LEVEL-8",
        openedAt: "2026-09-29T13:30:05.000Z",
        closedAt: "2026-09-29T13:40:05.000Z",
        openEvidence: {
          ...base.openEvidence,
          observedAt: "2026-09-29T13:30:01.000Z",
          provenance: {
            ...base.openEvidence.provenance,
            sourceId: "account-demo-1:US500:quote-open-2",
          },
        },
        closePrice: 102.75,
        closeEvidence: {
          ...base.closeEvidence,
          observedAt: "2026-09-29T13:40:01.000Z",
          bid: 103,
          ask: 104,
          measurement: {
            ...base.closeEvidence.measurement,
            experimentId: "five-vs-berto-v1",
          },
          provenance: {
            ...base.closeEvidence.provenance,
            sourceId: "account-demo-1:US500:quote-close-2",
          },
        },
        // BUY close fill is bid minus 0.25 = 102.75; gross loss is
        // (102.75 - 103.25) * 0.5 * $10 = -$2.50, plus $4 fees.
        netPnl: -6.5,
      },
    ],
    userId,
    "five-vs-berto-v1",
    5_000,
  );
  const berto = calculateMetrics(5_000, result.trades);
  const fiveBrains = calculateMetrics(5_000, [{
    strategy: "FIVE_BRAINS_STRATEGY",
    openedAt: "2026-09-29T13:30:00.000Z",
    closedAt: "2026-09-29T14:00:00.000Z",
    initialCapital: 5_000,
    netPnl: 100,
    riskAmount: 50,
    fees: 0,
    slippage: 0,
  }]);
  assert.equal(berto.closedTrades, 2);
  assert.equal(berto.finalCapital, 5_012);
  assert.equal(fiveBrains.finalCapital, 5_100);
  assert.throws(
    () => buildComparisonSnapshot(5_000, [{
      strategy: "BERTO_GOLDEN_SETUP",
      openedAt: base.openedAt,
      closedAt: base.closedAt,
      initialCapital: 7_500,
      netPnl: 86,
      riskAmount: 50,
      fees: 4,
      slippage: 10,
    }]),
    /same initial-capital baseline/,
  );
});