import assert from "node:assert/strict";
import test from "node:test";
import { GetBertoMt4ConnectionResponse } from "@workspace/api-zod";
import { verifyMt4ReadSource } from "../src/lib/mt4-read-diagnostics";
import type { Mt4BridgeAdapter } from "../src/lib/broker/mt4-bridge-adapter";
import { readMt4Connection } from "../src/lib/mt4-connection-read";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const at = (delta = 0) => new Date(NOW + delta).toISOString();
const mapping = async () => [{ externalAccountId: "private-account" }];
type Reader = Pick<Mt4BridgeAdapter, "getStatus" | "getAccountSnapshot" | "getVerifiedQuote" | "getNativeCandles">;
function reader(overrides: Partial<Reader> = {}): Reader {
  return {
    getStatus: async () => ({ connected: true, status: "connected", lastHeartbeatAt: at() } as Awaited<ReturnType<Reader["getStatus"]>>),
    getAccountSnapshot: async () => ({
      externalAccountId: "private-account", accountIdentityVerified: true,
      accountEnvironment: "DEMO", terminalType: "MT4", currency: "EUR",
      balance: 10_000, equity: 10_000, observedAt: at(),
    }),
    getVerifiedQuote: async () => ({
      accountId: "private-account", symbol: "US500", brokerSymbol: "SP500",
      terminalType: "MT4", accountEnvironment: "DEMO", timestamp: at(), bid: 6000, ask: 6001,
      provenance: { source: "mt4-terminal", dataType: "executable-quote", retrievedAt: at() },
    }),
    getNativeCandles: async () => [{
      accountId: "private-account", symbol: "US500", brokerSymbol: "SP500", timeframe: "M1",
      timestamp: at(-60_000), open: 5999, close: 6000, low: 5998, high: 6001, volume: 20,
      provenance: { source: "mt4-terminal", dataType: "native-rates", retrievedAt: at() },
    }],
    ...overrides,
  };
}

test("valid MT4 proof survives HTTP response schema without exposing account or balances", async () => {
  const d = await verifyMt4ReadSource(mapping, reader(), () => NOW);
  assert.equal(d.mapping, "LINKED");
  assert.equal(d.account, "VERIFIED");
  assert.equal(d.market, "VERIFIED");
  const body = GetBertoMt4ConnectionResponse.parse({
    status: "UNAVAILABLE", reason: "ATTRIBUTION_MISSING", observedAt: null, currency: null,
    openPositions: null, closedTrades: null, netProfit: null, trades: [], diagnostics: d,
    historyComplete: false,
    monthly: { complete: false, closedTrades: null, netProfit: null },
    yearly: { complete: false, closedTrades: null, netProfit: null },
  });
  assert.deepEqual(body.diagnostics, d);
  assert.equal(JSON.stringify(body).includes("private-account"), false);
  assert.equal(JSON.stringify(body).includes("balance"), false);
});

test("missing/ambiguous mapping still distinguishes heartbeat without reading an unowned account", async () => {
  for (const rows of [[], [{ externalAccountId: "a" }, { externalAccountId: "b" }]]) {
    const d = await verifyMt4ReadSource(async () => rows, reader({
      getAccountSnapshot: async () => { throw new Error("Must not read an unowned account"); },
    }), () => NOW);
    assert.equal(d.mapping, rows.length ? "AMBIGUOUS" : "MISSING");
    assert.equal(d.bridge, "CONNECTED");
    assert.equal(d.account, "NOT_CHECKED");
    assert.equal(d.market, "NOT_CHECKED");
  }
});

test("database failures are unknown service state, never proof of PC disconnection", async () => {
  const d = await verifyMt4ReadSource(async () => { throw new Error("secret database error"); },
    reader({ getStatus: async () => { assert.fail("No bridge traffic during DB failure"); } }), () => NOW);
  assert.equal(d.mapping, "UNAVAILABLE");
  assert.equal(d.bridge, "UNKNOWN");
  assert.equal(JSON.stringify(d).includes("secret"), false);
});

test("blocked bridge prevents account and market qualification", async () => {
  const d = await verifyMt4ReadSource(mapping, reader({
    getStatus: async () => ({ connected: false, status: "blocked" } as Awaited<ReturnType<Reader["getStatus"]>>),
    getAccountSnapshot: async () => { assert.fail("Blocked bridge read"); },
  }), () => NOW);
  assert.equal(d.bridge, "BLOCKED");
  assert.equal(d.account, "NOT_CHECKED");
});

test("wrong, old, live and MT5 identities fail closed", async () => {
  const base = await reader().getAccountSnapshot();
  for (const patch of [{ externalAccountId: "other" }, { observedAt: at(-31_000) },
    { observedAt: at(5000) }, { accountEnvironment: "REAL" as const }, { terminalType: "MT5" as const }]) {
    const d = await verifyMt4ReadSource(mapping, reader({
      getAccountSnapshot: async () => ({ ...base, ...patch }),
      getVerifiedQuote: async () => { assert.fail("Unqualified account read"); },
    }), () => NOW);
    assert.equal(d.account, "UNVERIFIED");
    assert.equal(d.market, "NOT_CHECKED");
  }
});

test("stale quotes and old or forming candles cannot become a current verified feed", async () => {
  const quote = await reader().getVerifiedQuote("private-account", "US500");
  const bars = await reader().getNativeCandles({ accountId: "private-account", symbol: "US500", timeframe: "M1", count: 20 });
  for (const override of [
    { getVerifiedQuote: async () => ({ ...quote, timestamp: at(-10_001) }) },
    { getNativeCandles: async () => [{ ...bars[0], timestamp: at(-180_000) }] },
    { getNativeCandles: async () => [{ ...bars[0], timestamp: at() }] },
    { getNativeCandles: async () => [{ ...bars[0], brokerSymbol: "OTHER" }] },
  ]) {
    const d = await verifyMt4ReadSource(mapping, reader(override), () => NOW);
    assert.equal(d.market, "UNAVAILABLE");
    assert.equal(d.quoteAt, null);
  }
});

test("account switches during verification cannot retain current market evidence", async () => {
  let reads = 0;
  const base = await reader().getAccountSnapshot();
  const d = await verifyMt4ReadSource(mapping, reader({
    getAccountSnapshot: async () => ++reads === 1 ? base : { ...base, externalAccountId: "other" },
  }), () => NOW);
  assert.equal(d.account, "UNVERIFIED");
  assert.equal(d.market, "UNAVAILABLE");
  assert.equal(d.brokerSymbol, null);
});

test("a forming M1 bar is ignored when a valid recently closed bar exists", async () => {
  const bars = await reader().getNativeCandles({ accountId: "private-account", symbol: "US500", timeframe: "M1", count: 20 });
  const d = await verifyMt4ReadSource(mapping, reader({
    getNativeCandles: async () => [...bars, { ...bars[0], timestamp: at() }],
  }), () => NOW);
  assert.equal(d.market, "VERIFIED");
  assert.equal(d.latestCandleAt, at(-60_000));
});

test("a slow failed market read records completion without renewing expired source evidence", async () => {
  let clock = NOW;
  const d = await verifyMt4ReadSource(mapping, reader({
    getNativeCandles: async () => {
      clock += 36_000;
      throw new Error("private bridge failure");
    },
  }), () => clock);
  assert.equal(d.checkedAt, at(36_000));
  assert.equal(d.accountObservedAt, at());
  assert.equal(d.account, "UNVERIFIED");
  assert.equal(d.bridge, "UNKNOWN");
  assert.equal(d.market, "UNAVAILABLE");
  assert.equal(d.quoteAt, null);
  assert.equal(JSON.stringify(d).includes("private bridge failure"), false);
});

test("a failed market guard and an early identity failure both use completion time", async () => {
  let clock = NOW;
  const base = reader();
  const d = await verifyMt4ReadSource(mapping, reader({
    getVerifiedQuote: async () => {
      clock += 12_000;
      return { ...await base.getVerifiedQuote("private-account", "US500"), timestamp: at(-20_000) };
    },
    getAccountSnapshot: async () => ({ ...await base.getAccountSnapshot(), observedAt: new Date(clock).toISOString() }),
  }), () => clock);
  assert.equal(d.checkedAt, at(12_000));
  assert.equal(d.market, "UNAVAILABLE");
  assert.equal(d.account, "VERIFIED");

  clock = NOW;
  const wrong = await verifyMt4ReadSource(mapping, reader({
    getAccountSnapshot: async () => {
      clock += 5_000;
      return { ...await base.getAccountSnapshot(), externalAccountId: "other" };
    },
  }), () => clock);
  assert.equal(wrong.checkedAt, at(5_000));
  assert.equal(wrong.account, "UNVERIFIED");
});

test("slow candles are fetched before a fresh quote without increasing the quote age limit", async () => {
  let clock = NOW;
  const order: string[] = [];
  const base = reader();
  const d = await verifyMt4ReadSource(mapping, reader({
    getAccountSnapshot: async () => ({ ...await base.getAccountSnapshot(), observedAt: new Date(clock).toISOString() }),
    getNativeCandles: async () => {
      order.push("candles");
      clock += 15_000;
      return base.getNativeCandles({ accountId: "private-account", symbol: "US500", timeframe: "M1", count: 20 });
    },
    getVerifiedQuote: async () => {
      order.push("quote");
      return { ...await base.getVerifiedQuote("private-account", "US500"), timestamp: new Date(clock).toISOString() };
    },
  }), () => clock);
  assert.deepEqual(order, ["candles", "quote"]);
  assert.equal(d.checkedAt, at(15_000));
  assert.equal(d.market, "VERIFIED");
});

test("ledger latency precedes the final feed check and cannot age its quote afterward", async () => {
  let clock = NOW;
  const order: string[] = [];
  const base = reader();
  const report = await readMt4Connection(mapping, {
    ...base,
    getStatus: async () => ({ connected: true, status: "connected", lastHeartbeatAt: new Date(clock).toISOString() } as Awaited<ReturnType<Reader["getStatus"]>>),
    getAccountSnapshot: async () => ({ ...await base.getAccountSnapshot(), observedAt: new Date(clock).toISOString() }),
    getPositions: async () => { order.push("positions"); return []; },
    getHistoryWithCoverage: async (from?: string, to?: string) => {
      if (!from) { order.push("history"); clock += 25_000; }
      return { entries: [], complete: true, total: 0 };
    },
    getNativeCandles: async () => {
      order.push("candles");
      return base.getNativeCandles({ accountId: "private-account", symbol: "US500", timeframe: "M1", count: 20 });
    },
    getVerifiedQuote: async () => {
      order.push("quote");
      return { ...await base.getVerifiedQuote("private-account", "US500"), timestamp: new Date(clock).toISOString() };
    },
  }, () => clock);
  assert.deepEqual(order, ["positions", "history", "candles", "quote"]);
  assert.equal(report.diagnostics?.market, "VERIFIED");
  assert.equal(report.diagnostics?.quoteAt, at(25_000));
  assert.equal(report.diagnostics?.checkedAt, at(25_000));
  assert.equal(report.status, "READY");
});

test("missing ownership or blocked transport never triggers ledger reads", async () => {
  for (const rows of [[], [{ externalAccountId: "a" }, { externalAccountId: "b" }], [{ externalAccountId: "private-account" }]]) {
    const report = await readMt4Connection(async () => rows, {
      ...reader({
        getStatus: async () => ({ connected: false, status: "blocked" } as Awaited<ReturnType<Reader["getStatus"]>>),
        getAccountSnapshot: async () => { assert.fail("Unqualified account read"); },
      }),
      getPositions: async () => { assert.fail("Unqualified positions read"); },
      getHistoryWithCoverage: async () => { assert.fail("Unqualified history read"); },
    }, () => NOW);
    assert.equal(report.status, "UNAVAILABLE");
  }
});

test("a later source identity failure cannot expose an earlier successful ledger", async () => {
  const base = reader();
  let accounts = 0;
  const report = await readMt4Connection(mapping, {
    ...base,
    getAccountSnapshot: async () => ({
      ...await base.getAccountSnapshot(),
      externalAccountId: ++accounts > 2 ? "different-account" : "private-account",
    }),
    getPositions: async () => [],
    getHistoryWithCoverage: async () => ({ entries: [], complete: true, total: 0 }),
  }, () => NOW);
  assert.equal(report.status, "UNAVAILABLE");
  assert.equal(report.reason, "IDENTITY_UNVERIFIED");
  assert.equal(report.diagnostics?.account, "UNVERIFIED");
  assert.equal(report.openPositions, null);
});

test("a quote failure is distinguished from successfully read native candles", async () => {
  const d = await verifyMt4ReadSource(mapping, reader({
    getVerifiedQuote: async (_account, _symbol, purpose) => {
      assert.equal(purpose, "READ_VERIFICATION");
      throw new Error("private terminal payload");
    },
  }), () => NOW);
  assert.equal(d.failureCode, "QUOTE_READ_FAILED");
  assert.equal(d.latestCandleAt, at(-60_000));
  assert.equal(d.market, "UNAVAILABLE");
  assert.equal(d.quoteAt, null);
  const body = GetBertoMt4ConnectionResponse.parse({
    status: "UNAVAILABLE", reason: "BRIDGE_UNAVAILABLE", observedAt: null, currency: null,
    openPositions: null, closedTrades: null, netProfit: null, trades: [], diagnostics: d,
    historyComplete: false,
    monthly: { complete: false, closedTrades: null, netProfit: null },
    yearly: { complete: false, closedTrades: null, netProfit: null },
  });
  assert.equal(body.diagnostics?.failureCode, "QUOTE_READ_FAILED");
  assert.equal(JSON.stringify(body).includes("private terminal payload"), false);
});

test("candle read failures and stale candles retain distinct closed diagnostic codes", async () => {
  const failed = await verifyMt4ReadSource(mapping, reader({
    getNativeCandles: async () => { throw new Error("secret candle response"); },
  }), () => NOW);
  assert.equal(failed.failureCode, "CANDLES_READ_FAILED");
  assert.equal(failed.latestCandleAt, null);
  const base = reader();
  const old = await base.getNativeCandles({ accountId: "private-account", symbol: "US500", timeframe: "M1", count: 20 });
  const stale = await verifyMt4ReadSource(mapping, reader({
    getNativeCandles: async () => [{ ...old[0], timestamp: at(-180_000) }],
    getVerifiedQuote: async () => { assert.fail("Do not read a quote to bless stale candles"); },
  }), () => NOW);
  assert.equal(stale.failureCode, "CANDLES_STALE");
  assert.equal(stale.market, "UNAVAILABLE");
});
