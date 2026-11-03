import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createMt5OutboundMachineRouter } from "../src/routes/mt5-outbound";
import { sharedMarketFeed } from "../src/lib/shared-market-feed-service";
import { Mt5OutboundService, OutboundRequestError } from "../src/lib/broker/outbound-store";
import { PublishMt5MarketBroadcastResponse } from "@workspace/api-zod";

test("device-only continuous broadcast authenticates first, bounds input and preserves the complete native payload", async t => {
  const delivered: unknown[] = [];
  t.mock.method(sharedMarketFeed, "exchangeBroadcast", async (_device: string, samples: unknown[]) => {
    delivered.push(samples);
    return { streams: [{ streamId: "a".repeat(64), path: "simulation/market-data?symbol=US500&brokerSymbol=US500",
      historyVersion: "b".repeat(64) }] };
  });
  const service = {
    authenticateDevice: async (id: string, token: string) => {
      if (id !== "fixture-device" || token !== "fixture-token") throw new OutboundRequestError("Unauthorized", 401);
    },
  } as unknown as Mt5OutboundService;
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(createMt5OutboundMachineRouter({ service }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/broker/mt5/outbound/market-feed`;
  const post = (body: unknown, token = "fixture-token") => fetch(url, {
    method: "POST", headers: { "content-type": "application/json", "x-mt5-device-token": token }, body: JSON.stringify(body),
  });
  assert.equal((await post({ deviceId: "fixture-device", samples: [] }, "wrong")).status, 401);
  assert.equal(delivered.length, 0);
  assert.equal((await post({ deviceId: "fixture-device", samples: Array.from({ length: 17 }, () => ({ streamId: "a".repeat(64) })) })).status, 400);
  assert.equal((await post({ deviceId: "fixture-device", samples: [], command: "berto/execute" })).status, 400);
  const payload = { accountId: "fixture-demo", readOnly: true, observedAt: "2026-11-03T17:00:00Z",
    quoteTime: 123, bars: { m1: [{ close: 7000 }] }, riskBudget: 100.5 };
  const sample = { streamId: "a".repeat(64), historyVersion: "b".repeat(64), payload };
  const response = await post({ deviceId: "fixture-device", samples: [sample] });
  assert.equal(response.status, 200);
  assert.deepEqual(delivered, [[sample]], "generated request validation must not strip native fields");
  assert.equal(PublishMt5MarketBroadcastResponse.parse(await response.json()).streams[0]!.historyVersion, "b".repeat(64));
});
