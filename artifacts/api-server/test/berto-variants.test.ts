import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import { GetBertoVariantsResponse, type BertoDemoStatus, type BertoVariantsStatus } from "@workspace/api-zod";
import { BERTO_DAX_DEMO_ID, BERTO_MAIN_ID, BERTO_VARIANT_2_ID, bertoDemoProfilesMayShareAccount,
  bertoProfile, bertoProfileSettings } from "../src/lib/berto-profiles";
import { bertoVariantMetrics } from "../src/lib/berto-variant-metrics";
import { createBertoVariantsRouter } from "../src/routes/berto-variants";
import { encodeBertoCommand, isBertoCommandPath } from "../src/lib/broker/berto-command";

const report = (): BertoDemoStatus => ({ enabled: false, liveEnabled: false, phase: "NOT_STARTED",
  message: "Not started", error: null, activatedAt: null, lastCycleAt: null, currency: null,
  closedTrades: 0, netProfit: null, orders: [] });
const status = (): BertoVariantsStatus => {
  const info = (id: typeof BERTO_MAIN_ID | typeof BERTO_VARIANT_2_ID | typeof BERTO_DAX_DEMO_ID) => ({
    strategyId: id, label: bertoProfile(id).label, settings: bertoProfileSettings(id),
    settingsLocked: id === BERTO_VARIANT_2_ID, report: report(), metrics: bertoVariantMetrics(report(), undefined),
    deviceId: null, displayName: null, accountId: null, connectionVerifiedAt: null,
  });
  return { liveEnabled: false, executionMode: "AXI_DEMO", main: info(BERTO_MAIN_ID),
    variants: [info(BERTO_VARIANT_2_ID), info(BERTO_DAX_DEMO_ID)], devices: [],
    verdict: "INSUFFICIENT_DATA", minimumClosedTradesForReview: 100 };
};

test("guide profile is immutable, isolated from edited main settings and registry rejects arbitrary variants", () => {
  const main = bertoProfileSettings(BERTO_MAIN_ID, { riskPercent: .5, trailingDistancePoints: 0 });
  const variant = bertoProfileSettings(BERTO_VARIANT_2_ID, main);
  assert.equal(main.riskPercent, .5);
  assert.equal(main.trailingDistancePoints, 0);
  assert.equal(variant.riskPercent, 2);
  assert.equal(variant.trailingDistancePoints, 25);
  assert.equal(variant.stopPoints, 13);
  variant.riskPercent = .1;
  assert.equal(bertoProfileSettings(BERTO_VARIANT_2_ID).riskPercent, 2);
  assert.equal(bertoProfile(BERTO_DAX_DEMO_ID).symbol, "DAX");
  assert.equal(bertoProfileSettings(BERTO_DAX_DEMO_ID).riskPercent, .5);
  assert.throws(() => bertoProfile("BERTO_VARIANT_999"));
});

test("variant execution identity is closed, optional for legacy BERTO, and cannot accept invented profiles", () => {
  const command = { action: "place" as const, requestId: "a".repeat(64), accountId: "12345",
    brokerSymbol: "US500.cash", settingsHash: "b".repeat(64), expiresAt: "2026-10-12T18:00:00Z" };
  assert.equal(isBertoCommandPath(encodeBertoCommand(command)), true);
  assert.equal(isBertoCommandPath(encodeBertoCommand({ ...command, strategyId: BERTO_VARIANT_2_ID })), true);
  assert.equal(isBertoCommandPath(encodeBertoCommand({ ...command, strategyId: BERTO_DAX_DEMO_ID,
    brokerSymbol: "GER40.cash" })), true);
  assert.throws(() => encodeBertoCommand({ ...command, strategyId: "UNKNOWN" as never }));
});

test("only BERTO 1 and BERTO 3 may share one paired DEMO account on different symbols", () => {
  const b1 = { strategyId: BERTO_MAIN_ID, deviceId: "pc", accountId: "12345", brokerSymbol: "US500.cash" } as const;
  const b3 = { strategyId: BERTO_DAX_DEMO_ID, deviceId: "pc", accountId: "12345", brokerSymbol: "GER40.cash" } as const;
  assert.equal(bertoDemoProfilesMayShareAccount(b1, b3), true);
  assert.equal(bertoDemoProfilesMayShareAccount(b1, { ...b3, brokerSymbol: "US500.cash" }), false);
  assert.equal(bertoDemoProfilesMayShareAccount(b1, { ...b3, deviceId: "other-pc" }), false);
  assert.equal(bertoDemoProfilesMayShareAccount(b1, { ...b3, accountId: "other-account" }), false);
  assert.equal(bertoDemoProfilesMayShareAccount(b1, { ...b3, strategyId: BERTO_VARIANT_2_ID }), false);
});

test("unstarted variants publish null outcomes, not multiplied or invented principal results", () => {
  const data = GetBertoVariantsResponse.parse(status());
  assert.equal(data.variants[0]!.metrics.netProfit, null);
  assert.equal(data.variants[0]!.metrics.maxDrawdownPct, null);
  assert.equal(data.variants[0]!.report.enabled, false);
  assert.equal(data.liveEnabled, false);
});

test("risk comparison compounds actual closed net fills, includes costs and ignores earlier activations", () => {
  const data = report();
  data.activatedAt = "2026-10-12T13:29:00Z";
  data.orders = [100, -50, -100, 200].map((net, i) => ({
    id: String(i), status: "CLOSED", level: "7787", brokerOrderId: String(i + 1), positionId: String(i + 1),
    createdAt: `2026-10-12T1${i + 3}:30:00Z`, updatedAt: `2026-10-12T1${i + 3}:35:00Z`, error: null,
    netProfit: net, fills: [{ ticket: String(i + 1), orderId: String(i + 1), positionId: String(i + 1),
      entry: 1, price: 7780, volume: .1, profit: net + 2, commission: -1, swap: -.5, fee: -.5,
      at: `2026-10-12T1${i + 3}:35:00Z` }],
  }));
  data.orders.push({ ...data.orders[0]!, id: "old", createdAt: "2026-10-09T14:00:00Z", netProfit: 999 });
  const metrics = bertoVariantMetrics(data, 1000);
  assert.equal(metrics.closedTrades, 4);
  assert.equal(metrics.netProfit, 150);
  assert.equal(metrics.finalCapital, 1150);
  assert.equal(metrics.netReturnPct, 15);
  assert.equal(metrics.maxConsecutiveLosses, 2);
  assert.ok(Math.abs(metrics.maxDrawdownPct! - 150 / 1100 * 100) < 1e-8);
  assert.equal(metrics.totalCosts, 8);
  assert.equal(metrics.profitFactor, 2);
});

type Deps = Parameters<typeof createBertoVariantsRouter>[0];
async function withApi(deps: Deps, check: (url: string) => Promise<void>) {
  const app = express().use(express.json()).use(createBertoVariantsRouter(deps));
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try { await check(`http://127.0.0.1:${address.port}/strategy-demo/berto-variants`); }
  finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
}
const post = (data: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

test("variant permissions inherit BERTO, anonymous/foreign-profile/malformed requests never touch runtime", async () => {
  let effects = 0;
  const deps: Deps = { resolveUser: () => undefined, entitled: async () => false,
    status: async () => { effects++; return status(); }, start: async () => { effects++; },
    verify: async () => { effects++; } };
  await withApi(deps, async url => {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(`${url}/${BERTO_VARIANT_2_ID}`, post({ action: "start" }))).status, 401);
  });
  await withApi({ ...deps, resolveUser: () => "owner" }, async url => {
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(`${url}/${BERTO_DAX_DEMO_ID}`, post({ action: "start" }))).status, 403);
    assert.equal((await fetch(`${url}/${BERTO_MAIN_ID}`, post({ action: "start" }))).status, 400);
    for (const data of [{ action: "verify" }, { action: "start", deviceId: "pc" },
      { action: "start", riskPercent: 4 }, { action: "LIVE" }, { action: "start", userId: "other" }]) {
      assert.equal((await fetch(`${url}/${BERTO_VARIANT_2_ID}`, post(data))).status, 400);
    }
  });
  assert.equal(effects, 0);
});

test("GET and verification never authorize orders; starting is explicit and always uses server-derived owner", async () => {
  const seen: unknown[][] = [];
  await withApi({ resolveUser: () => "owner", entitled: async (owner, id) => {
    assert.equal(owner, "owner"); assert.equal(id, BERTO_MAIN_ID); return true;
  }, status: async () => status(), verify: async (...args) => { seen.push(["verify", ...args]); },
  start: async (...args) => { seen.push(["start", ...args]); } }, async url => {
    assert.equal((await fetch(url)).status, 200);
    assert.equal(seen.length, 0);
    assert.equal((await fetch(`${url}/${BERTO_VARIANT_2_ID}`, post({ action: "verify", deviceId: "owned-pc" }))).status, 200);
    assert.deepEqual(seen, [["verify", "owner", BERTO_VARIANT_2_ID, "owned-pc"]]);
    assert.equal((await fetch(`${url}/${BERTO_VARIANT_2_ID}`, post({ action: "start" }))).status, 200);
    assert.deepEqual(seen[1], ["start", "owner", BERTO_VARIANT_2_ID]);
    assert.equal((await fetch(`${url}/${BERTO_DAX_DEMO_ID}`, post({ action: "verify", deviceId: "owned-pc" }))).status, 200);
    assert.deepEqual(seen[2], ["verify", "owner", BERTO_DAX_DEMO_ID, "owned-pc"]);
    assert.equal((await fetch(`${url}/${BERTO_DAX_DEMO_ID}`, post({ action: "start" }))).status, 200);
    assert.deepEqual(seen[3], ["start", "owner", BERTO_DAX_DEMO_ID]);
  });
});

test("revoked permission still permits protective pause; readiness failures are visible and not success", async () => {
  let paused = "";
  await withApi({ resolveUser: () => "owner", entitled: async () => false, status: async () => status(),
    stop: async (owner, id) => { paused = `${owner}:${id}`; } }, async url => {
    assert.equal((await fetch(`${url}/${BERTO_VARIANT_2_ID}`, post({ action: "stop" }))).status, 200);
  });
  assert.equal(paused, `owner:${BERTO_VARIANT_2_ID}`);
  await withApi({ resolveUser: () => "owner", entitled: async () => true,
    verify: async () => { throw new Error("Conto DEMO separato richiesto."); } }, async url => {
    const response = await fetch(`${url}/${BERTO_VARIANT_2_ID}`, post({ action: "verify", deviceId: "pc" }));
    assert.equal(response.status, 409);
    assert.equal(((await response.json()) as { error: string }).error, "Conto DEMO separato richiesto.");
  });
});
