import assert from "node:assert/strict";
import { test } from "node:test";
import { getBotCapitalUsage, summarizeCapital, validateMarginEvidence } from "../src/lib/bot-capital-usage";
import { isWhitelistedReadPath } from "../src/lib/broker/outbound-contract";
import { GetBertoSimulationsResponse } from "@workspace/api-zod";

const now = Date.now(), at = new Date(now).toISOString();
const usage = { strategyId: "BERTO_VARIANT_10", mode: "PAPER" as const, openPositions: 2,
  margin: null, capital: 5000, currency: "EUR", observedAt: at, reason: "MT5_ORDER_CALC_MARGIN",
  positions: [{ id: "one", margin: 200 }, { id: "two", margin: 100 }] };
const payload = { accountId: "123", currency: "EUR", environment: "DEMO",
  source: "MT5_ORDER_CALC_MARGIN", readOnly: true, observedAt: at,
  items: [{ key: 0, margin: 200 }], native: [] };

test("totals require complete position evidence, never pool pending orders or invent zero", () => {
  assert.equal(summarizeCapital(usage).margin, 300);
  assert.equal(summarizeCapital({ ...usage, positions: [{ id: "one", margin: null }, usage.positions[1]!] }).margin, null);
  assert.equal(summarizeCapital({ ...usage, openPositions: 3 }).margin, null);
  assert.equal(summarizeCapital({ ...usage, openPositions: 0, positions: [] }).margin, 0);
});

test("margin evidence is account, currency, clock and key bound", () => {
  assert.equal(validateMarginEvidence(payload, "123", "EUR", [0], now).items.get(0), 200);
  for (const patch of [{ accountId: "other" }, { currency: "USD" }, { readOnly: false },
    { observedAt: new Date(now - 31_000).toISOString() }, { observedAt: new Date(now + 2000).toISOString() },
    { items: [] }, { items: [{ key: 1, margin: 200 }] }, { items: [payload.items[0], payload.items[0]] }]) {
    assert.throws(() => validateMarginEvidence({ ...payload, ...patch }, "123", "EUR", [0], now));
  }
  assert.equal(validateMarginEvidence({ ...payload, items: [{ key: 0, margin: -10 }] }, "123", "EUR", [0], now).items.get(0), null);
});

test("the public response schema preserves all-bot capital reporting", () => {
  const parsed = GetBertoSimulationsResponse.shape.capitalUsage.parse([summarizeCapital(usage)]);
  assert.equal(parsed?.[0]?.margin, 300);
});

test("all PAPER bots use exact open volumes and native DEMO stays strategy-scoped", async () => {
  const rows = ["BERTO_VARIANT_2", "BERTO_VARIANT_10", "FIVE_BRAINS_PAPER", "STATISTICAL_MEAN_REVERSION_V1"]
    .map((strategyId, i) => ({
      strategyId, deviceId: "d", accountId: "123", currency: "EUR", initialCapital: 5000,
      brokerSymbol: "US500.exact", state: i < 2
        ? { positions: [{ id: `p${i}`, status: "OPEN", side: "buy", volume: 1.2 },
          { id: "pending", status: "PENDING", side: "buy", volume: 100 }] }
        : { position: { id: `p${i}`, openedAt: at, side: "sell", volume: 2.6 } },
    }));
  const input = { userId: "capital-test", rows, main: { deviceId: "d", accountId: "123", state: { initialBalance: 5000 } },
    device: { deviceId: "d", lastSeenAt: new Date(now), clientIdentity: {
      bridgeCapabilities: ["position-margin-readonly-v1"], bridgeBuildId: "test" } },
    native: { currency: "EUR", orders: [{ id: "order", positionId: "native-id", status: "OPEN" }],
      positionMetrics: { status: "READY", openPositions: 1, observedAt: at } } } as any;
  let calls = 0;
  const deps = { now: () => now, request: async (_device: string, path: string) => {
    calls++;
    assert.equal(isWhitelistedReadPath(path), true);
    const url = new URL(path, "https://example.com/");
    const items = JSON.parse(Buffer.from(url.searchParams.get("items")!, "base64url").toString());
    assert.equal(items.length, 4);
    assert.deepEqual(items.map((r: any[]) => r[3]).sort(), [1.2, 1.2, 2.6, 2.6]);
    return { ...payload, items: items.map((r: any[]) => ({ key: r[0], margin: 125 })),
      native: [{ id: "native-id", ticket: "9", margin: 250 }] };
  } };
  const pending = await getBotCapitalUsage(input, deps);
  assert.equal(pending.length, 5);
  assert.ok(pending.every(p => p.margin === null));
  await new Promise(resolve => setImmediate(resolve));
  const result = await getBotCapitalUsage(input, deps);
  assert.equal(calls, 1);
  assert.ok(result.filter(p => p.mode === "PAPER").every(p => p.openPositions === 1 && p.margin === 125));
  assert.equal(result.find(p => p.mode === "DEMO")?.margin, 250);
  assert.equal(result.find(p => p.strategyId === "FIVE_BRAINS_PAPER")?.positions[0]?.id, `five-brains-${at}`);
  assert.equal(result.find(p => p.strategyId === "STATISTICAL_MEAN_REVERSION_V1")?.positions[0]?.id, `andrea9-${at}`);
  const oldBridge = await getBotCapitalUsage({ ...input, device: { ...input.device, clientIdentity: {} } }, deps);
  assert.ok(oldBridge.every(p => p.margin === null && p.reason === "BRIDGE_UPDATE_REQUIRED"));
  assert.equal(calls, 1);
  const expired = await getBotCapitalUsage(input, { ...deps, now: () => now + 31_000 });
  assert.ok(expired.every(p => p.margin === null));
});
