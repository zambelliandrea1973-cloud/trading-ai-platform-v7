import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createServer } from "node:http";
import { createAxiMarketFeed, projectAxiMarket, type Instrument } from "../src/lib/axi-market-feed";
import { createMarketsRouter } from "../src/routes/markets";
import { axiOffsetMs } from "../src/lib/broker/axi-time";
import { GetMarketsResponse } from "@workspace/api-zod";

const now = Date.parse("2026-10-29T19:50:00Z");
const epoch = (time: number) => (time + axiOffsetMs(time)) / 1000;
const item: Instrument = { symbol: "US500", brokerSymbol: "US500", name: "US500 · BERTO 1", assetClass: "Index" };
const scope = { deviceId: "test-pc", accountId: "owner", currency: "EUR", name: "Test PC", instruments: [item] };
function raw(accountId = scope.accountId) {
  return { accountId, environment: "DEMO", readOnly: true, currency: "EUR", brokerSymbol: "US500",
    observedAt: new Date(now).toISOString(), quoteTime: epoch(now - 1000), bid: 100, ask: 100.2,
    bars: {
      m1: [4, 2, 1, 0].map((minutes, i) => ({ time: epoch(now - minutes * 60000),
        open: 99, high: 102, low: 98, close: 99 + i })),
      d1: [{ time: epoch(Date.parse("2026-10-28T00:00:00Z")), open: 98, high: 102, low: 95, close: 99 }],
    } };
}

test("Axi market projection preserves native values, clocks and missing periods, excluding the forming M1", () => {
  const row = projectAxiMarket(item, raw(), scope, now);
  assert.equal(row.price, 100);
  assert.equal(row.bid, 100);
  assert.equal(row.ask, 100.2);
  assert.equal(row.quoteAt, "2026-10-29T19:49:59.000Z");
  assert.deepEqual(row.sparkline, [99, 100, 101], "No interpolated candle for the missing minute");
  assert.equal(row.candles?.length, 3);
  assert.equal(row.change, 1);
  assert.equal(row.changePercent, 1 / 99 * 100);
  assert.equal(row.status, "FRESH");
  const old = projectAxiMarket(item, raw(), scope, now + 10000);
  assert.equal(old.status, "STALE");
  assert.equal(old.quoteAt, row.quoteAt);
  assert.equal(old.price, row.price, "Historical price is explicit, never a fake fresh replacement");
  const absent = projectAxiMarket(item, { ...raw(), bars: {} }, scope, now);
  assert.equal(absent.changePercent, null);
  assert.deepEqual(absent.sparkline, []);
});

test("Axi projection rejects wrong account, LIVE, unverified source, future clocks and inverted spreads", () => {
  for (const patch of [{ accountId: "other" }, { environment: "LIVE" }, { readOnly: false },
    { quoteTime: epoch(now + 2000) }, { observedAt: new Date(now + 2000).toISOString() },
    { bid: 101, ask: 100 }, { quoteTime: NaN }]) {
    assert.throws(() => projectAxiMarket(item, { ...raw(), ...patch }, scope, now));
  }
});

test("market watchlist is owner configured only, preserves exact contracts, coalesces reads and isolates owners", async () => {
  const calls: { symbol: string; brokerSymbol: string | null }[] = [];
  let clock = now;
  const service = createAxiMarketFeed({
    now: () => clock,
    source: async user => ({ ...scope, deviceId: user, accountId: user }),
    feed: {
      inventory: async () => [{ symbol: item.symbol, brokerSymbol: "US500", description: item.name },
        { brokerSymbol: "BTCUSD", description: "Unused instrument" }],
      snapshot: async request => { calls.push(request); return raw(request.accountId); },
    },
  });
  const first = await service.get("alice");
  assert.equal(first.markets.length, 1, "No generic Forex/gold/crypto watchlist");
  assert.equal(first.markets[0]?.price, null);
  await service.get("alice"); // No duplicate refresh while the first is pending.
  await service.waitForRefresh();
  assert.equal(calls.length, 1);
  const result = GetMarketsResponse.parse(await service.get("alice"));
  assert.equal(result.markets[0]?.price, 100);
  assert.equal(result.markets[0]?.brokerSymbol, "US500");
  const bob = await service.get("bob");
  assert.equal(bob.markets[0]?.price, null, "Another owner cannot inherit Alice's snapshot");
  await service.waitForRefresh();
  assert.equal(calls.length, 2);
  clock += 10000;
  assert.equal((await service.get("alice")).markets[0]?.status, "STALE");
  await service.waitForRefresh();
});

test("failed/ambiguous contract reads have no replacement prices or graphs", async () => {
  const service = createAxiMarketFeed({ now: () => now, source: async () => scope, feed: {
    inventory: async () => [], snapshot: async () => { throw new Error("Must not read an invented contract"); },
  } });
  await service.get("owner"); await service.waitForRefresh();
  const feed = await service.get("owner");
  assert.equal(feed.markets[0]?.status, "UNAVAILABLE");
  assert.equal(feed.markets[0]?.price, null);
  assert.deepEqual(feed.markets[0]?.sparkline, []);
});

test("markets HTTP route requires an owner and publishes the full verified contract without caching", async () => {
  let owner: string | null = null;
  const app = express();
  app.use(createMarketsRouter({ owner: () => owner, feed: {
    get: async () => ({ source: "AXI_MT5", environment: "DEMO", checkedAt: new Date(now).toISOString(),
      sourceDevice: "Test PC", updating: false, markets: [projectAxiMarket(item, raw(), scope, now)] }),
    waitForRefresh: async () => {},
  } }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    const url = `http://127.0.0.1:${address.port}/markets`;
    assert.equal((await fetch(url)).status, 401);
    owner = "owner";
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = GetMarketsResponse.parse(await response.json());
    assert.equal(body.markets[0]?.quoteAt, "2026-10-29T19:49:59.000Z");
    assert.equal(body.markets[0]?.candles?.length, 3);
    assert.equal(body.environment, "DEMO");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
