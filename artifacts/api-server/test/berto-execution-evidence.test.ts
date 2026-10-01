import assert from "node:assert/strict";
import test from "node:test";
import {
  createBertoExecutionHistorySource,
  replayBertoExecutionHistory,
  type BertoExecutionHistory,
  type BertoExecutionHistoryConfiguration,
  type BertoExecutionHistoryRequest,
  type BertoExecutableTick,
} from "../src/lib/bertoExecutionEvidenceSource";
import type { BertoLevelState } from "../src/lib/bertoGoldenSetup";
import type { NormalizedNativeCandle } from "../src/lib/broker/contract";

const sessionDate = "2025-06-03";
const touchAt = "2025-06-03T14:30:00.000Z";
const windowTo = "2025-06-03T14:31:00.000Z";
const replayTo = "2025-06-03T14:32:00.000Z";
const cycleAt = windowTo;

const request: BertoExecutionHistoryRequest = {
  accountId: "account-1",
  symbol: "US500",
  sessionDate,
  sessionKind: "REGULAR",
  from: touchAt,
  to: windowTo,
  now: cycleAt,
};

const configuration: BertoExecutionHistoryConfiguration = {
  endpoint: "https://licensed.example/history",
  allowedHosts: ["licensed.example"],
  source: "LicensedBrokerTicks",
  licensed: true,
  verified: true,
  verificationEvidence: "Operator supplied current broker license evidence.",
  maxGapMs: 2_000,
  timeoutMs: 3_000,
  maxBodyBytes: 1_000_000,
  initialCapital: 5_000,
};

const pending: BertoLevelState = {
  price: 5_000,
  state: "PENDING_BREAKOUT",
  firstTouchedAt: touchAt,
  order: {
    direction: "LONG",
    kind: "STOP",
    entryStop: 5_008,
    stopLoss: 4_995,
    takeProfit: null,
    trailingDistancePoints: 25,
    riskPercent: 2,
  },
};

function tick(timestamp: string, bid: number, ask: number): BertoExecutableTick {
  return {
    timestamp,
    bid,
    ask,
    spread: ask - bid,
    slippage: 0.1,
    feesUsdPerLot: 0.25,
  };
}

function m1(
  timestamp: string,
  open: number,
  high: number,
  low: number,
  close: number,
  retrievedAt = replayTo,
): NormalizedNativeCandle {
  return {
    accountId: request.accountId,
    symbol: request.symbol,
    brokerSymbol: "US500.cash",
    timeframe: "M1",
    timestamp,
    open,
    high,
    low,
    close,
    volume: 10,
    provenance: {
      source: "mt5-terminal",
      dataType: "native-rates",
      retrievedAt,
    },
  };
}

const defaultM1Candles = [
  m1("2025-06-03T14:30:00.000Z", 5_000, 5_005, 4_999, 5_001),
  m1("2025-06-03T14:31:00.000Z", 5_007.8, 5_010, 5_007, 5_009),
];

function oneSecondTicks(
  endAt: string,
  overrides: Record<string, BertoExecutableTick> = {},
): BertoExecutableTick[] {
  const ticks = [tick(touchAt, 5_007.7, 5_007.9)];
  for (let at = Date.parse(touchAt) + 1_000; at <= Date.parse(endAt); at += 1_000) {
    const timestamp = new Date(at).toISOString();
    ticks.push(overrides[timestamp] ?? tick(timestamp, 5_007.7, 5_007.9));
  }
  return ticks;
}

function makeHistory(
  ticks: BertoExecutableTick[],
  overrides: Partial<BertoExecutionHistory> = {},
): BertoExecutionHistory {
  return {
    accountId: request.accountId,
    symbol: request.symbol,
    sessionDate,
    from: touchAt,
    to: ticks[ticks.length - 1]?.timestamp ?? replayTo,
    currency: "USD",
    pointValuePerUnit: 1,
    minimumLot: 0.1,
    lotStep: 0.1,
    maximumLot: 5,
    ticks,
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
    ...overrides,
  };
}

function replay(
  history: BertoExecutionHistory,
  options: {
    capital?: number;
    symbol?: string;
    nativeM1Candles?: NormalizedNativeCandle[];
    pending?: BertoLevelState;
  } = {},
) {
  return replayBertoExecutionHistory({
    history,
    nativeM1Candles: options.nativeM1Candles ?? defaultM1Candles,
    accountId: "account-1",
    symbol: options.symbol ?? "US500",
    sessionDate,
    sessionKind: "REGULAR",
    from: history.from,
    to: history.to,
    cycleAt: history.to,
    now: history.to,
    signalKey: "stable-internal-signal",
    pending: options.pending ?? pending,
    initialCapital: options.capital ?? 5_000,
  });
}

function payloadFor(
  requested: BertoExecutionHistoryRequest,
  ticks: BertoExecutableTick[],
  overrides: Record<string, unknown> = {},
) {
  return {
    accountId: requested.accountId,
    symbol: requested.symbol,
    sessionDate: requested.sessionDate,
    from: requested.from,
    to: requested.to,
    currency: "USD",
    contract: {
      currency: "USD",
      verified: true,
      pointValuePerUnit: 1,
      minimumLot: 0.1,
      lotStep: 0.1,
      maximumLot: 5,
    },
    provenance: {
      source: "LicensedBrokerTicks",
      provider: "Licensed Broker",
      sourceId: `${requested.accountId}:${requested.symbol}:${requested.sessionDate}`,
      verified: true,
      licensed: true,
      coverageComplete: true,
      evidence: "Licensed account-bound bid/ask data and contract evidence.",
      publishedAt: requested.now,
      coverageFrom: requested.from,
      coverageTo: requested.to,
    },
    ticks,
    ...overrides,
  };
}

test("licensed HTTPS history source is explicit, scoped, bounded and sends no user identity", async () => {
  const quotes = oneSecondTicks(windowTo);
  let receivedRequest: BertoExecutionHistoryRequest | undefined;
  const source = createBertoExecutionHistorySource(configuration, async (_endpoint, timeout, scope) => {
    assert.equal(timeout, configuration.timeoutMs);
    receivedRequest = scope;
    return payloadFor(scope, quotes);
  });
  const result = await source.getHistory(request);
  assert.equal(result.state, "READY");
  assert.deepEqual(receivedRequest, request);
  assert.equal("userId" in (receivedRequest ?? {}), false);

  let calls = 0;
  const disabled = createBertoExecutionHistorySource(undefined, async () => {
    calls += 1;
    return {};
  });
  const blocked = await disabled.getHistory(request);
  assert.equal(blocked.state, "WAIT_DATA");
  assert.equal(calls, 0);

  const http = createBertoExecutionHistorySource({
    ...configuration,
    endpoint: "http://licensed.example/history",
  }, async () => {
    calls += 1;
    return {};
  });
  assert.equal((await http.getHistory(request)).state, "WAIT_DATA");
  assert.equal(calls, 0);
  const permissiveGap = createBertoExecutionHistorySource({
    ...configuration,
    maxGapMs: 3_600_000,
  }, async () => {
    calls += 1;
    return {};
  });
  assert.equal((await permissiveGap.getHistory(request)).state, "WAIT_DATA");
  assert.equal(calls, 0);
});

test("history adapter rejects wrong scope, unlicensed rows, malformed costs and quote gaps", async () => {
  const quotes = [
    tick(touchAt, 5_007.8, 5_008),
    tick("2025-06-03T14:30:01.000Z", 5_008, 5_008.2),
  ];
  const load = (payload: unknown) => createBertoExecutionHistorySource(
    configuration,
    async () => payload,
  ).getHistory(request);

  const wrongAccount = await load(payloadFor(request, quotes, { accountId: "other-account" }));
  assert.equal(wrongAccount.state, "WAIT_DATA");
  const unlicensed = await load(payloadFor(request, quotes, {
    provenance: {
      ...payloadFor(request, quotes).provenance,
      licensed: false,
    },
  }));
  assert.equal(unlicensed.state, "WAIT_DATA");
  const incompleteCoverage = await load(payloadFor(request, quotes, {
    provenance: {
      ...payloadFor(request, quotes).provenance,
      coverageComplete: false,
    },
  }));
  assert.equal(incompleteCoverage.state, "WAIT_DATA");
  const inconsistentSpread = await load(payloadFor(request, [
    { ...quotes[0]!, spread: 0 },
    quotes[1]!,
  ]));
  assert.equal(inconsistentSpread.state, "WAIT_DATA");
  const gap = await load(payloadFor(request, [
    quotes[0]!,
    tick("2025-06-03T14:30:03.000Z", 5_008, 5_008.2),
  ]));
  assert.equal(gap.state, "WAIT_DATA");

  const missingTail = await load(payloadFor(
    request,
    oneSecondTicks("2025-06-03T14:30:57.000Z"),
  ));
  assert.equal(missingTail.state, "WAIT_DATA");
});

test("Berto replay computes lot size and a closed USD stop trade only from executable quotes", () => {
  const history = makeHistory(oneSecondTicks("2025-06-03T14:31:02.000Z", {
    "2025-06-03T14:31:01.000Z": tick("2025-06-03T14:31:01.000Z", 5_007.8, 5_008),
    "2025-06-03T14:31:02.000Z": tick("2025-06-03T14:31:02.000Z", 4_994.8, 4_995),
  }));
  const result = replay(history);
  assert.equal(result.state, "READY");
  if (result.state === "READY") {
    assert.equal(result.trade.openedAt, "2025-06-03T14:31:01.000Z");
    assert.equal(result.trade.closedAt, "2025-06-03T14:31:02.000Z");
    assert.equal(result.trade.measurement.exitReason, "STOP_LOSS");
    assert.equal(result.trade.measurement.currency, "USD");
    assert.equal(result.trade.measurement.pointValuePerUnit, 1);
    assert.equal(result.trade.measurement.riskAmount, 49.78);
    assert.equal(result.trade.closeEvidence.bid, 4_994.8);
    assert.ok(result.trade.quantity > 0);
    assert.ok(result.trade.openEvidence.provenance.sourceId.startsWith("account-1:US500:"));
  }

  const stillOpen = replay(makeHistory(history.ticks.slice(0, -1)));
  assert.equal(stillOpen.state, "WAIT_DATA");
  if (stillOpen.state === "WAIT_DATA") {
    assert.match(stillOpen.reason, /no verified Berto stop or timely forced-session exit/i);
  }

  const notYetLaterCandle = replay(makeHistory([
    tick(touchAt, 5_007.7, 5_007.9),
    tick("2025-06-03T14:30:01.000Z", 5_007.8, 5_008),
    tick("2025-06-03T14:30:02.000Z", 4_994.8, 4_995),
  ]));
  assert.equal(notYetLaterCandle.state, "WAIT_DATA");

  const lateTouchAt = "2025-06-03T14:30:59.000Z";
  const latePending = { ...pending, firstTouchedAt: lateTouchAt };
  const lateTicks = [tick(lateTouchAt, 5_007.7, 5_007.9)];
  for (let at = Date.parse(lateTouchAt) + 1_000;
    at <= Date.parse("2025-06-03T14:32:00.000Z");
    at += 1_000) {
    const timestamp = new Date(at).toISOString();
    const quote = timestamp === "2025-06-03T14:31:01.000Z"
      || timestamp === "2025-06-03T14:31:58.000Z"
      || timestamp === "2025-06-03T14:31:59.000Z"
      ? tick(timestamp, 5_007.8, 5_008)
      : timestamp === "2025-06-03T14:32:00.000Z"
        ? tick(timestamp, 4_994.8, 4_995)
        : tick(timestamp, 5_007.7, 5_007.9);
    lateTicks.push(quote);
  }
  const lateTouchTrade = replay(makeHistory(lateTicks, { from: lateTouchAt }), {
    pending: latePending,
  });
  assert.equal(lateTouchTrade.state, "READY");
  if (lateTouchTrade.state === "READY") {
    assert.equal(lateTouchTrade.trade.openedAt, "2025-06-03T14:31:59.000Z");
  }

  const empty = replay(makeHistory([]));
  assert.equal(empty.state, "WAIT_DATA");
  const duplicate = replay(makeHistory([
    history.ticks[0]!,
    history.ticks[1]!,
    history.ticks[1]!,
    history.ticks[2]!,
  ]));
  assert.equal(duplicate.state, "WAIT_DATA");

  const truncatedCoverage = replay(makeHistory(
    oneSecondTicks("2025-06-03T14:31:01.000Z"),
    { to: "2025-06-03T14:31:04.000Z" },
  ));
  assert.equal(truncatedCoverage.state, "WAIT_DATA");
  if (truncatedCoverage.state === "WAIT_DATA") {
    assert.match(truncatedCoverage.reason, /ends too far before/i);
  }
});

test("Berto replay rejects excess entry-chase risk and non-US500 symbols", () => {
  const riskHistory = makeHistory(oneSecondTicks("2025-06-03T14:31:02.000Z", {
    "2025-06-03T14:31:01.000Z": tick("2025-06-03T14:31:01.000Z", 5_007.1, 5_009),
    "2025-06-03T14:31:02.000Z": tick("2025-06-03T14:31:02.000Z", 4_994.8, 4_995),
  }), {
    pointValuePerUnit: 7.6,
    minimumLot: 1,
    lotStep: 1,
    maximumLot: 1,
  });
  const risk = replay(riskHistory);
  assert.equal(risk.state, "WAIT_DATA");
  if (risk.state === "WAIT_DATA") assert.match(risk.reason, /actual entry chase/i);

  const wrongSymbol = replay(makeHistory([
    tick(touchAt, 5_007.8, 5_008),
    tick("2025-06-03T14:31:01.000Z", 5_007.8, 5_008),
  ]), { symbol: "XAUUSD" });
  assert.equal(wrongSymbol.state, "WAIT_DATA");
  if (wrongSymbol.state === "WAIT_DATA") assert.match(wrongSymbol.reason, /US500/i);
});

test("intraminute spikes do not trail before M1 close and stop fills remain executable ticks", () => {
  const trailing = replay(makeHistory(oneSecondTicks("2025-06-03T14:33:01.000Z", {
    "2025-06-03T14:31:00.000Z": tick("2025-06-03T14:31:00.000Z", 5_007.7, 5_007.9),
    "2025-06-03T14:31:01.000Z": tick("2025-06-03T14:31:01.000Z", 5_007.8, 5_008),
    "2025-06-03T14:31:02.000Z": tick("2025-06-03T14:31:02.000Z", 5_040, 5_040.2),
    "2025-06-03T14:31:03.000Z": tick("2025-06-03T14:31:03.000Z", 5_010, 5_010.2),
    "2025-06-03T14:32:00.000Z": tick("2025-06-03T14:32:00.000Z", 5_010, 5_010.2),
    "2025-06-03T14:33:00.000Z": tick("2025-06-03T14:33:00.000Z", 5_010, 5_010.2),
    "2025-06-03T14:33:01.000Z": tick("2025-06-03T14:33:01.000Z", 5_004, 5_004.2),
  })), {
    nativeM1Candles: [
      m1("2025-06-03T14:30:00.000Z", 5_000, 5_005, 4_999, 5_001),
      m1("2025-06-03T14:31:00.000Z", 5_007.8, 5_040, 5_007.8, 5_010),
      m1("2025-06-03T14:32:00.000Z", 5_010, 5_030, 5_009, 5_010, "2025-06-03T14:33:00.000Z"),
    ],
  });
  assert.equal(trailing.state, "READY");
  if (trailing.state === "READY") {
    assert.equal(trailing.trade.measurement.exitReason, "TRAILING_STOP");
    assert.equal(trailing.trade.closedAt, "2025-06-03T14:33:01.000Z");
    assert.equal(trailing.trade.closeEvidence.bid, 5_004);
    assert.equal(trailing.trade.closeEvidence.slippage, 0.1);
  }

  const closeAt = "2025-06-03T19:55:00.000Z";
  const forcedTicks = [tick(touchAt, 5_007.7, 5_007.9)];
  for (let timestamp = Date.parse(touchAt) + 5_000;
    timestamp <= Date.parse(closeAt);
    timestamp += 5_000) {
    const at = new Date(timestamp).toISOString();
    forcedTicks.push(at === "2025-06-03T14:31:00.000Z"
      ? tick(at, 5_007.8, 5_008)
      : timestamp < Date.parse("2025-06-03T14:31:00.000Z")
        ? tick(at, 5_007.7, 5_007.9)
        : tick(at, 5_008, 5_008.2));
  }
  const forcedM1: NormalizedNativeCandle[] = [];
  for (let timestamp = Date.parse("2025-06-03T14:30:00.000Z");
    timestamp < Date.parse(closeAt);
    timestamp += 60_000) {
    const at = new Date(timestamp).toISOString();
    forcedM1.push(m1(at, 5_008, 5_010, 5_007, 5_008, closeAt));
  }
  const forcedWithM1 = replay(makeHistory(forcedTicks, {
    to: closeAt,
    maxGapMs: 5_000,
  }), { nativeM1Candles: forcedM1 });
  assert.equal(forcedWithM1.state, "READY");
  if (forcedWithM1.state === "READY") {
    assert.equal(forcedWithM1.trade.closedAt, closeAt);
    assert.equal(forcedWithM1.trade.measurement.exitReason, "FORCED_SESSION_EXIT");
  }
});

test("spread uses the raw quote and slippage is checked separately against chase", () => {
  const rawSpreadAllowed = replay(makeHistory(oneSecondTicks("2025-06-03T14:31:02.000Z", {
    "2025-06-03T14:31:01.000Z": tick("2025-06-03T14:31:01.000Z", 5_006.1, 5_008),
    "2025-06-03T14:31:02.000Z": tick("2025-06-03T14:31:02.000Z", 4_994.8, 4_995),
  })));
  assert.equal(rawSpreadAllowed.state, "READY");

  const excessiveSlippage = replay(makeHistory(oneSecondTicks("2025-06-03T14:31:02.000Z", {
    "2025-06-03T14:31:01.000Z": {
      ...tick("2025-06-03T14:31:01.000Z", 5_007.9, 5_009.9),
      slippage: 0.3,
    },
    "2025-06-03T14:31:02.000Z": tick("2025-06-03T14:31:02.000Z", 4_994.8, 4_995),
  })));
  assert.equal(excessiveSlippage.state, "WAIT_DATA");
  if (excessiveSlippage.state === "WAIT_DATA") {
    assert.match(excessiveSlippage.reason, /adverse slippage/i);
  }
});

test("forced close accepts the first executable quote up to five seconds after the boundary", () => {
  const boundary = "2025-06-03T19:55:00.000Z";
  const firstAllowedQuote = "2025-06-03T19:55:04.999Z";
  const quotes = [tick(touchAt, 5_007.7, 5_007.9)];
  for (let timestamp = Date.parse(touchAt) + 5_000;
    timestamp < Date.parse("2025-06-03T19:54:59.999Z");
    timestamp += 5_000) {
    const at = new Date(timestamp).toISOString();
    quotes.push(at === "2025-06-03T14:31:00.000Z"
      ? tick(at, 5_007.8, 5_008)
      : timestamp < Date.parse("2025-06-03T14:31:00.000Z")
        ? tick(at, 5_007.7, 5_007.9)
        : tick(at, 5_008, 5_008.2));
  }
  quotes.push(tick("2025-06-03T19:54:59.999Z", 5_008, 5_008.2));
  quotes.push(tick(firstAllowedQuote, 5_008, 5_008.2));
  const bars: NormalizedNativeCandle[] = [];
  for (let timestamp = Date.parse("2025-06-03T14:30:00.000Z");
    timestamp < Date.parse(boundary);
    timestamp += 60_000) {
    bars.push(m1(new Date(timestamp).toISOString(), 5_008, 5_010, 5_007, 5_008, firstAllowedQuote));
  }
  const accepted = replay(makeHistory(quotes, {
    to: firstAllowedQuote,
    maxGapMs: 5_000,
  }), { nativeM1Candles: bars });
  assert.equal(accepted.state, "READY");
  if (accepted.state === "READY") {
    assert.equal(accepted.trade.closedAt, firstAllowedQuote);
    assert.equal(accepted.trade.measurement.exitReason, "FORCED_SESSION_EXIT");
  }
});

test("forced close rejects a position with no timely boundary quote", () => {
  const closeAt = "2025-06-03T19:55:00.000Z";
  const quotes = [
    ...oneSecondTicks("2025-06-03T14:31:01.000Z", {
      "2025-06-03T14:31:01.000Z": tick("2025-06-03T14:31:01.000Z", 5_007.8, 5_008),
    }),
  ];
  for (let timestamp = Date.parse("2025-06-03T14:31:02.000Z");
    timestamp < Date.parse("2025-06-03T19:54:55.000Z");
    timestamp += 5_000) {
    const at = new Date(timestamp).toISOString();
    quotes.push(tick(at, 5_008, 5_008.2));
  }
  quotes.push(tick("2025-06-03T19:54:55.000Z", 5_008, 5_008.2));
  const bars: NormalizedNativeCandle[] = [];
  for (let timestamp = Date.parse("2025-06-03T14:30:00.000Z");
    timestamp < Date.parse(closeAt);
    timestamp += 60_000) {
    bars.push(m1(
      new Date(timestamp).toISOString(),
      5_008,
      5_010,
      5_007,
      5_008,
      "2025-06-03T19:54:55.000Z",
    ));
  }
  const missingBoundary = replay(makeHistory(quotes, {
    to: "2025-06-03T19:54:55.000Z",
    maxGapMs: 5_000,
  }), { nativeM1Candles: bars });
  assert.equal(missingBoundary.state, "WAIT_DATA");
  if (missingBoundary.state === "WAIT_DATA") {
    assert.match(missingBoundary.reason, /no verified Berto stop or timely forced-session exit/i);
  }
});