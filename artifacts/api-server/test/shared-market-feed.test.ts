import assert from "node:assert/strict";
import test from "node:test";
import { axiOffsetMs } from "../src/lib/broker/axi-time";
import { assembleBroadcastPayload, assembleFallbackPayload } from "../src/lib/shared-market-feed-contract";

test("fallback preserves acknowledged broadcast history separately from its own newer bars", () => {
  const version = "a".repeat(64);
  const originalBars = { m1: [{ time: 1, close: 5 }] };
  const full = assembleBroadcastPayload("simulation/market-data", null, {
    streamId: "b".repeat(64), payload: { bars: originalBars, observedAt: "first" }, historyVersion: version,
  });
  const fallback = assembleFallbackPayload(full, {
    bars: { m1: [{ time: 2, close: 6 }] }, observedAt: "fallback", quoteTime: 2,
  }) as Record<string, unknown>;
  assert.deepEqual(fallback.bars, { m1: [{ time: 2, close: 6 }] });
  assert.equal(fallback.observedAt, "fallback");
  assert.equal(fallback.broadcastHistoryVersion, version);
  assert.deepEqual(fallback.broadcastHistoryBars, originalBars);
  const anotherFallback = assembleFallbackPayload(fallback, {
    bars: { m1: [{ time: 3, close: 7 }] }, observedAt: "fallback2",
  });
  const delta = assembleBroadcastPayload("simulation/market-data", anotherFallback, {
    streamId: "b".repeat(64), baseHistoryVersion: version,
    payload: { observedAt: "latest", quoteTime: 4 },
  });
  assert.deepEqual(delta.bars, originalBars);
  assert.equal(delta.observedAt, "latest");
  assert.equal(delta.quoteTime, 4);
  assert.equal(delta.broadcastHistoryBars, undefined);
  assert.throws(() => assembleBroadcastPayload("simulation/market-data", anotherFallback, {
    streamId: "b".repeat(64), baseHistoryVersion: "c".repeat(64), payload: { quoteTime: 4 },
  }), /ripubblicare/);
  const newFull = assembleBroadcastPayload("simulation/market-data", anotherFallback, {
    streamId: "b".repeat(64), historyVersion: "c".repeat(64),
    payload: { bars: { m1: [{ time: 4, close: 8 }] }, observedAt: "new-full" },
  });
  assert.equal(newFull.broadcastHistoryBars, undefined);
  assert.equal(newFull.broadcastHistoryVersion, "c".repeat(64));
  assert.deepEqual(assembleFallbackPayload(null, { bars: originalBars }), { bars: originalBars });
});

test("common-feed quote consumption updates the actual adapter's read status and preserves failures", async () => {
  const outcomes: string[] = [];
  const base = {
    recordDataReadSuccess: async (endpoint: string) => { outcomes.push(`${endpoint}:available`); },
    recordDataReadFailure: async (endpoint: string, status: string) => { outcomes.push(`${endpoint}:${status}`); },
  } as unknown as Parameters<typeof sharedMarketBrokerReader>[0];
  const reader = sharedMarketBrokerReader(base, scope, async () => sample(), async () => {
    throw new Error("unexpected channel");
  }, () => now);
  await reader.getQuotes(["US500"]);
  assert.deepEqual(outcomes, ["quotes:available"]);
  const failed = sharedMarketBrokerReader(base, scope, async () => { throw new Error("stale quote"); },
    async () => { throw new Error("unexpected channel"); }, () => now);
  await assert.rejects(() => failed.getQuotes(["US500"]), /stale quote/);
  assert.deepEqual(outcomes, ["quotes:available", "quotes:unavailable"]);
});

test("continuous quote patches reuse only the exact acknowledged native history, never old clocks", () => {
  const bars = { m1: [{ time: 1, close: 5 }] }, version = "a".repeat(64);
  const full = assembleBroadcastPayload("simulation/market-data", null, {
    streamId: "b".repeat(64), payload: { bars, observedAt: "first", quoteTime: 1 }, historyVersion: version,
  });
  const updated = assembleBroadcastPayload("simulation/market-data", full, {
    streamId: "b".repeat(64), payload: { observedAt: "second", quoteTime: 2 }, baseHistoryVersion: version,
  });
  assert.equal(updated.observedAt, "second");
  assert.equal(updated.quoteTime, 2);
  assert.deepEqual(updated.bars, bars);
  assert.notEqual(updated.bars, bars);
  assert.throws(() => assembleBroadcastPayload("simulation/market-data", null, {
    streamId: "b".repeat(64), payload: { quoteTime: 2 }, baseHistoryVersion: version,
  }), /ripubblicare/);
  assert.throws(() => assembleBroadcastPayload("simulation/market-data", full, {
    streamId: "b".repeat(64), payload: { bars }, baseHistoryVersion: "c".repeat(64),
  }), /ripubblicare/);
});
import { marketFeedId, marketFeedPath, validateSharedMarketSample } from "../src/lib/shared-market-feed-contract";
import { sharedMarketBrokerReader } from "../src/lib/shared-market-broker-reader";

const now = new Date("2026-11-03T13:40:03Z");
const scope = { userId: "owner", deviceId: "pc", accountId: "demo", currency: "EUR" };
const path = "simulation/market-data?symbol=US500&brokerSymbol=US500";
const nativeTime = (at: number) => (at + axiOffsetMs(at)) / 1000;
const sample = () => ({ accountId: "demo", environment: "DEMO", currency: "EUR", readOnly: true,
  brokerSymbol: "US500", bid: 7000, ask: 7001, observedAt: now.toISOString(),
  quoteTime: nativeTime(now.getTime()), bars: { m1: [
    { time: nativeTime(Date.parse("2026-11-03T13:39:00Z")), open: 7000, high: 7002, low: 6999, close: 7001 },
    { time: nativeTime(Date.parse("2026-11-03T13:40:00Z")), open: 7001, high: 7002, low: 7000, close: 7001 },
  ] } });

test("shared channel keys isolate owner, terminal, account, currency, symbol and risk parameters", () => {
  const id = marketFeedId(scope, path);
  assert.equal(id, marketFeedId(scope, "simulation/market-data?brokerSymbol=US500&symbol=US500"));
  for (const other of [{ ...scope, userId: "other" }, { ...scope, deviceId: "other" },
    { ...scope, accountId: "other" }, { ...scope, currency: "USD" }]) assert.notEqual(id, marketFeedId(other, path));
  assert.notEqual(id, marketFeedId(scope, path.replaceAll("US500", "NASDAQ")));
  const statistical = "simulation/statistical-data?symbol=US500&brokerSymbol=US500&riskBudget=25&atrPeriod=14&stopAtr=1.5&slippageAtr=0.02&commissionPerLot=1";
  assert.notEqual(marketFeedId(scope, statistical), marketFeedId(scope, statistical.replace("riskBudget=25", "riskBudget=50")));
  for (const invalid of ["berto/execute?intent=test", "account", `${path}&symbol=DAX`, `${path}&extra=1`,
    statistical.replace("riskBudget=25", "riskBudget=NaN")]) assert.throws(() => marketFeedPath(invalid), /WAIT_SHARED_FEED/);
});

test("broadcast validation preserves source clocks and rejects stale, future or wrong-account quotes", () => {
  const raw = sample(), original = structuredClone(raw);
  validateSharedMarketSample(scope, path, raw, now);
  assert.deepEqual(raw, original);
  validateSharedMarketSample(scope, path, raw, new Date(now.getTime() + 10000));
  assert.throws(() => validateSharedMarketSample(scope, path, raw, new Date(now.getTime() + 10001)), /10 secondi/);
  for (const change of [{ accountId: "other" }, { currency: "USD" }, { brokerSymbol: "other" },
    { environment: "LIVE" }, { readOnly: false }, { bid: NaN }, { ask: 6990 },
    { quoteTime: nativeTime(now.getTime() + 1001) }, { observedAt: new Date(now.getTime() - 15001).toISOString() }]) {
    assert.throws(() => validateSharedMarketSample(scope, path, { ...raw, ...change }, now), /WAIT_SHARED_FEED/);
  }
});

test("Five Brains uses common quotes/native closed M1 while account and risk reads remain independent", async () => {
  let primaryReads = 0, nativeMarketReads = 0, riskReads = 0;
  const base = {
    getM1Candles: async () => { nativeMarketReads++; return []; },
    getQuotes: async () => { nativeMarketReads++; return []; },
    getAccountSnapshot: async () => { riskReads++; return { balance: 1, equity: 1, currency: "EUR" }; },
    getPositions: async () => { riskReads++; return []; },
    getHistory: async () => { riskReads++; return []; },
    getStatus: async () => { riskReads++; return {}; },
  } as unknown as Parameters<typeof sharedMarketBrokerReader>[0];
  const reader = sharedMarketBrokerReader(base, scope, async () => { primaryReads++; return sample(); },
    async () => { throw new Error("Unexpected channel"); }, () => now);
  const [quotes, candles] = await Promise.all([reader.getQuotes(["US500"]),
    reader.getM1Candles({ accountId: "demo", symbol: "US500", from: "2026-11-03T13:00:00Z",
      to: "2026-11-03T13:40:00Z", limit: 1500 })]);
  assert.equal(primaryReads, 1);
  assert.equal(nativeMarketReads, 0);
  assert.equal(quotes[0]!.timestamp, now.toISOString());
  assert.equal(candles.length, 1, "forming M1 is never manufactured as closed");
  assert.equal(candles[0]!.timestamp, "2026-11-03T13:39:00.000Z");
  await Promise.all([reader.getAccountSnapshot(), reader.getPositions(), reader.getHistory("", ""), reader.getStatus()]);
  assert.equal(riskReads, 4);
  await assert.rejects(reader.getM1Candles({ accountId: "other", symbol: "US500", from: "", to: "", limit: 1 }), /conto/);
});

test("Five Brains comparison reuses the exact owner-selected Nasdaq contract on the same common channel", async () => {
  const paths: string[] = [];
  const base = {} as Parameters<typeof sharedMarketBrokerReader>[0];
  const reader = sharedMarketBrokerReader(base, scope, async () => sample(), async (_device, requested) => {
    paths.push(requested);
    if (requested === "simulation/inventory") return { accountId: "demo", environment: "DEMO",
      symbols: [{ brokerSymbol: "USTECH", description: "cash" }, { brokerSymbol: "NAS100", description: "other" }] };
    return { ...sample(), brokerSymbol: "USTECH" };
  }, () => now, "USTECH");
  const bars = await reader.getM1Candles({ accountId: "demo", symbol: "NAS100",
    from: "2026-11-03T13:00:00Z", to: "2026-11-03T13:40:00Z", limit: 1500 });
  assert.equal(bars[0]!.brokerSymbol, "USTECH");
  assert.deepEqual(paths, ["simulation/inventory", "simulation/market-data?symbol=NASDAQ&brokerSymbol=USTECH"]);
});

test("Five Brains can use USTECH as its primary while US500 remains a separate comparison feed", async () => {
  let primaryReads = 0;
  const paths: string[] = [];
  const reader = sharedMarketBrokerReader({} as Parameters<typeof sharedMarketBrokerReader>[0], scope,
    async () => { primaryReads++; return { ...sample(), brokerSymbol: "USTECH" }; },
    async (_device, requested) => {
      paths.push(requested);
      if (requested === "simulation/inventory") return { accountId: "demo", environment: "DEMO",
        symbols: [{ brokerSymbol: "US500" }, { brokerSymbol: "USTECH" }] };
      return { ...sample(), brokerSymbol: "US500" };
    }, () => now, undefined, "NAS100");
  const tech = await reader.getQuotes(["NAS100"]);
  const sp = await reader.getQuotes(["US500"]);
  assert.equal(primaryReads, 1);
  assert.equal(tech[0]?.symbol, "NAS100");
  assert.equal(sp[0]?.symbol, "US500");
  assert.ok(paths.includes("simulation/market-data?symbol=US500&brokerSymbol=US500"));
  assert.ok(!paths.some(path => path.includes("USTECH") && path.includes("symbol=US500")));
});
