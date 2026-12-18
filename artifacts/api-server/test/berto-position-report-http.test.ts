import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import test from "node:test";
import { GetBertoSimulationsResponse, GetBertoDemoExecutionResponse, GetTradeHistoryResponse } from "@workspace/api-zod";
import { createBertoSimulationsRouter } from "../src/routes/berto-simulations";
import { createBertoDemoRouter } from "../src/routes/berto-demo";
import { bertoPositionMetrics, projectBertoPositionEvidence } from "../src/lib/berto-native-account";
import { bertoVariantMetrics } from "../src/lib/berto-variant-metrics";

test("owner HTTP responses retain strategy-only open profit, timestamp and freshness apart from realized results", async () => {
  const at = Date.parse("2026-11-05T12:00:00Z");
  const evidence = projectBertoPositionEvidence({ accountId: "123", currency: "EUR",
    observedAt: new Date(at).toISOString(), positions: [{ profit: 9 }, { profit: -2 }] });
  let snapshot: unknown = evidence;
  let clock = at;
  const report = () => ({
    enabled: false, liveEnabled: false as const, phase: "PAUSED", message: "Paused", error: null,
    activatedAt: new Date(at - 1000).toISOString(), lastCycleAt: null, currency: "EUR",
    closedTrades: 1, netProfit: 40, orders: [{
      id: "closed", accountId: "123", status: "CLOSED", level: "100",
      brokerOrderId: "10", positionId: "11", createdAt: new Date(at).toISOString(),
      updatedAt: new Date(at).toISOString(), error: null, netProfit: 40,
      fills: [{ ticket: "12", orderId: "10", positionId: "11", entry: 1, price: 100, volume: 1,
        profit: 40, commission: 0, swap: 0, fee: 0, at: new Date(at).toISOString() }],
    }],
    positionMetrics: bertoPositionMetrics({ nativePositionMetrics: snapshot }, "123", "BERTO_GOLDEN_SETUP", "EUR", clock),
  });
  const daxReport = () => {
    const original = report(), order = original.orders[0]!;
    return { ...original, netProfit: 17, closedTrades: 1,
      orders: [{ ...order, netProfit: 17, fills: order.fills.map(fill => ({ ...fill, profit: 17 })) }] };
  };
  const comparison = () => ({
    executionMode: "INTERNAL_SIMULATION" as const, liveEnabled: false as const,
    native: report(), nativeMetrics: bertoVariantMetrics(report(), 1000),
    berto3Demo: { report: daxReport(), metrics: bertoVariantMetrics(daxReport(), 1000) },
     simulations: [], marketSessions: [], sourceDevice: "pc", sourceLastSeenAt: new Date(at), sourceOnline: true,
    capitalDefault: 1000, currency: "EUR", warnings: [],
    nativeAccount: { status: "READY" as const, reason: null, currency: "EUR",
      observedAt: new Date(at).toISOString(), balance: 5000, equity: 5200,
      margin: 100, freeMargin: 5100, strategyOpenPnl: 7, strategyObservedAt: new Date(at).toISOString() },
  });
  const app = express()
    .use(createBertoDemoRouter({ resolveUser: () => "owner", entitled: async () => true, report: async () => report() }))
    .use(createBertoSimulationsRouter({
      owner: () => "owner", entitled: async () => true, get: async user => {
        assert.equal(user, "owner");
        return comparison();
      },
      control: async () => { throw new Error("Read must never control execution"); },
      symbols: async () => ({ symbols: [] }),
      history: async (_user, input) => ({
        strategyId: input.strategyId, source: "AXI_DEMO", from: input.from ? new Date(input.from) : null,
        to: input.to ? new Date(input.to) : null, offset: input.offset ?? 0, limit: input.limit ?? 100,
        total: 1, hasMore: false, items: [{
          id: "demo-closure", occurredAt: new Date(at), openedAt: new Date(at - 1000),
          status: "CLOSED", symbol: "US500", side: "buy", volume: 1, entry: 100, exit: 110,
          netProfit: 40, currency: "EUR", costs: 0, reason: null,
        }],
      }),
    }));
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/strategy-demo`;
  try {
    for (const state of ["READY", "STALE", "UNAVAILABLE"] as const) {
      clock = state === "STALE" ? at + 30_001 : at;
      snapshot = state === "UNAVAILABLE" ? undefined : evidence;
      const response = await fetch(`${base}/berto-simulations`);
      assert.equal(response.status, 200);
      const body = GetBertoSimulationsResponse.parse(await response.json());
      assert.equal(body.sourceLastSeenAt?.toISOString(), new Date(at).toISOString());
      assert.equal(body.native.positionMetrics?.status, state);
      assert.equal(body.native.positionMetrics?.openPnl, state === "READY" ? 7 : null);
      assert.equal(body.native.positionMetrics?.observedAt, state === "UNAVAILABLE" ? null : evidence!.observedAt);
      assert.equal(body.native.positionMetrics?.expiresAt, state === "UNAVAILABLE" ? null : new Date(at + 30000).toISOString());
      assert.equal(body.native.netProfit, 40);
      assert.equal(body.nativeMetrics.netProfit, 40); // Never 40 + 7.
      assert.equal(body.nativeMetrics.finalCapital, 1040); // Realized capital, not equity.
      assert.equal(body.berto3Demo.report.netProfit, 17);
      assert.equal(body.berto3Demo.metrics.netProfit, 17); // BERTO 3 DEMO never pools BERTO 1 or PAPER.
      assert.equal(body.nativeAccount?.equity, 5200); // Account-wide, NOT strategy equity.
      const nativeResponse = await fetch(`${base}/berto-execution`);
      assert.equal(nativeResponse.status, 200);
      const native = GetBertoDemoExecutionResponse.parse(await nativeResponse.json());
      assert.deepEqual(native.positionMetrics, body.native.positionMetrics);
    }
    const history = await fetch(`${base}/trade-history?strategyId=BERTO_GOLDEN_SETUP&from=2026-11-05T00%3A00%3A00.000Z&to=2026-11-06T00%3A00%3A00.000Z&offset=0&limit=25`);
    assert.equal(history.status, 200);
    const historyBody = GetTradeHistoryResponse.parse(await history.json());
    assert.equal(historyBody.source, "AXI_DEMO");
    assert.equal(historyBody.total, 1);
    assert.equal(historyBody.items[0].id, "demo-closure");
    assert.equal(historyBody.items[0].netProfit, 40);
    assert.equal(historyBody.from?.toISOString(), "2026-11-05T00:00:00.000Z");
    assert.equal(historyBody.to?.toISOString(), "2026-11-06T00:00:00.000Z");
    const invalidRange = await fetch(`${base}/trade-history?strategyId=BERTO_GOLDEN_SETUP&from=2026-11-07T00%3A00%3A00.000Z&to=2026-11-06T00%3A00%3A00.000Z`);
    assert.equal(invalidRange.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
