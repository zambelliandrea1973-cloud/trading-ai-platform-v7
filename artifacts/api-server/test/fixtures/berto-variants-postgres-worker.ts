import assert from "node:assert/strict";
import { mock } from "node:test";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, pool, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders, mt5OutboundDevicesTable as devices } from "@workspace/db";
import { BERTO_MAIN_ID, BERTO_VARIANT_2_ID } from "../../src/lib/berto-profiles";
import { verifyBertoVariant, getBertoVariants } from "../../src/lib/berto-variants";
import { startBertoDemo, stopBertoDemo, type NativeBertoState } from "../../src/lib/berto-demo-runtime";
import { Mt5BridgeAdapter } from "../../src/lib/broker/mt5-bridge-adapter";
import { Mt5OutboundService } from "../../src/lib/broker/outbound-store";
import { getBertoDemoReport } from "../../src/lib/berto-demo-report";
import { GetBertoVariantsResponse } from "@workspace/api-zod";

// This worker is launched only by the parent with an explicitly temporary DB.
const target = new URL(process.env.DATABASE_URL!);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/berto_variant_test");
const owner = "variant-owner-fixture", foreign = "foreign-fixture";
const principalPc = randomUUID(), variantPc = randomUUID(), foreignPc = randomUUID();
let accountId = "200", profileId: string | undefined = BERTO_VARIANT_2_ID;
let environment = "DEMO", readCount = 0;
const native = (): NativeBertoState => ({
  strategyId: profileId as NativeBertoState["strategyId"], accountId, environment,
  observedAt: new Date().toISOString(), executionAvailable: true, brokerSymbol: "US500.cash",
  balance: 10000, freeMargin: 10000, currency: "USD",
  quote: { bid: 7800, ask: 7800.5, time: Math.floor((Date.now() + 3 * 3600_000) / 1000) },
  contract: { minimumLot: .01, maximumLot: 50, lotStep: .01, pointValuePerLot: 10 },
  orders: [], positions: [], deals: [], historyOrders: [],
});
mock.method(Mt5BridgeAdapter.prototype, "getAccountSnapshot", async () => ({
  accountEnvironment: "DEMO", accountIdentityVerified: true, terminalType: "MT5",
  externalAccountId: accountId, balance: 10000, currency: "USD",
}));
mock.method(Mt5OutboundService.prototype, "request", async (_device: string, path: string) => {
  assert.equal(path, `berto/state?strategyId=${BERTO_VARIANT_2_ID}`, "Preparation must never send execution.");
  readCount++;
  return native();
});
const scoped = (id: string) => and(eq(runs.userId, owner), eq(runs.strategyId, id));
try {
  await db.insert(devices).values([
    { id: principalPc, clerkUserId: owner, displayName: "Main PC", tokenHash: "offline-fixture", status: "paired", lastSeenAt: new Date() },
    { id: variantPc, clerkUserId: owner, displayName: "Variant PC", tokenHash: "offline-fixture", status: "paired", lastSeenAt: new Date() },
    { id: foreignPc, clerkUserId: foreign, displayName: "Foreign PC", tokenHash: "offline-fixture", status: "paired", lastSeenAt: new Date() },
  ]);
  // Omit strategyId to exercise backward-compatible main defaults.
  await db.insert(runs).values({ userId: owner, deviceId: principalPc, accountId: "100",
    enabled: true, activatedAt: new Date(), state: { phase: "MONITORING", initialBalance: 5000, currency: "USD" } });
  const [mainBefore] = await db.select().from(runs).where(scoped(BERTO_MAIN_ID));
  assert.ok(mainBefore);
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, foreignPc), /tuo utente/);
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, principalPc), /già operativo/);
  assert.equal(readCount, 0);
  accountId = "100";
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, variantPc), /conti DEMO separati/);
  accountId = "200";
  profileId = undefined;
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, variantPc), /Bridge DEMO non pronto/);
  profileId = BERTO_MAIN_ID;
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, variantPc), /Bridge DEMO non pronto/);
  profileId = BERTO_VARIANT_2_ID;
  environment = "LIVE";
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, variantPc), /Bridge DEMO non pronto/);
  environment = "DEMO";
  assert.equal((await db.select().from(runs).where(scoped(BERTO_VARIANT_2_ID))).length, 0);
  await verifyBertoVariant(owner, BERTO_VARIANT_2_ID, variantPc);
  const [configured] = await db.select().from(runs).where(scoped(BERTO_VARIANT_2_ID));
  assert.equal(configured!.enabled, false);
  assert.equal((configured!.state as { phase: string }).phase, "READY_DEMO");
  assert.deepEqual((await db.select().from(runs).where(scoped(BERTO_MAIN_ID)))[0], mainBefore);
  await startBertoDemo(owner, BERTO_VARIANT_2_ID);
  assert.equal((await db.select().from(runs).where(scoped(BERTO_VARIANT_2_ID)))[0]!.enabled, true);
  await stopBertoDemo(owner, BERTO_VARIANT_2_ID);
  const [paused] = await db.select().from(runs).where(scoped(BERTO_VARIANT_2_ID));
  assert.equal(paused!.enabled, false);
  assert.equal((paused!.state as { phase: string }).phase, "PAUSING");
  assert.deepEqual((await db.select().from(runs).where(scoped(BERTO_MAIN_ID)))[0], mainBefore);
  await db.update(runs).set({ state: { ...paused!.state as object, phase: "PAUSED" } }).where(scoped(BERTO_VARIANT_2_ID));
  await db.insert(orders).values({ id: "uncertain-variant", userId: owner, strategyId: BERTO_VARIANT_2_ID,
    deviceId: variantPc, accountId: "200", level: "7787", intent: {}, status: "UNCERTAIN" });
  await assert.rejects(verifyBertoVariant(owner, BERTO_VARIANT_2_ID, variantPc), /riconciliare/);
  await assert.rejects(startBertoDemo(owner, BERTO_VARIANT_2_ID), /riconciliare/);
  const view = await getBertoVariants(owner);
  assert.equal(view.main.accountId, "100");
  assert.equal(view.variants[0]!.accountId, "200");
  assert.equal(view.variants[0]!.settings.riskPercent, 2);
  assert.equal(view.variants[0]!.metrics.netProfit, null);
  assert.equal(view.variants[0]!.report.orders[0]!.id, "uncertain-variant");
  assert.equal((await getBertoDemoReport(owner)).orders.length, 0);
  assert.equal((await getBertoVariants(foreign)).variants[0]!.report.orders.length, 0);
  await db.delete(orders).where(eq(orders.id, "uncertain-variant"));
  const firstStart = new Date("2026-10-10T00:00:00Z"), firstEnd = "2026-10-11T00:00:00Z";
  await db.update(runs).set({ activatedAt: firstStart, state: { phase: "PAUSED", initialBalance: 10000,
    currency: "USD", periodStartedVerified: true, riskPercent: 2, settingsHash: "historical-proof",
    periodEndedAt: firstEnd, comparisonObservedAt: firstEnd, comparisonBalance: 10010, comparisonPeriods: [] },
  }).where(scoped(BERTO_VARIANT_2_ID));
  await db.insert(orders).values({ id: "variant-history-proof", userId: owner, strategyId: BERTO_VARIANT_2_ID,
    deviceId: variantPc, accountId, level: "1", intent: {}, status: "CLOSED",
    createdAt: new Date("2026-10-10T14:00:00Z"), updatedAt: new Date("2026-10-10T14:01:00Z"),
    fills: [0, 1].map(entry => ({ ticket: 9001 + entry, order: 9000, position_id: 9000,
      entry, price: 100 + entry, volume: .1, profit: entry ? 12 : 0, commission: -1, swap: 0, fee: 0,
      time: Date.parse(`2026-10-10T17:0${entry}:00Z`) / 1000 })) });
  await startBertoDemo(owner, BERTO_VARIANT_2_ID);
  const restarted = GetBertoVariantsResponse.parse(await getBertoVariants(owner));
  const historical = restarted.variants[0]!.history!;
  assert.equal(historical.periods.length, 2, "A new activation must not erase the former activation.");
  const firstPeriod = historical.periods.find(p => p.id === firstStart.toISOString())!;
  assert.equal(firstPeriod.initialCapital, 10000);
  assert.equal(firstPeriod.endedAt, firstEnd);
  assert.equal(firstPeriod.metrics.netProfit, 10);
  assert.equal(firstPeriod.settingsHash, "historical-proof");
  assert.equal(historical.totals.find(t => t.currency === "USD")!.metrics.netProfit, 10);
  assert.equal(restarted.variants[0]!.metrics.closedTrades, 0, "Current activation and lifetime history must remain distinct.");
  assert.equal(restarted.liveEnabled, false);
  assert.deepEqual((await db.select().from(runs).where(scoped(BERTO_MAIN_ID)))[0], mainBefore);
  console.log("BERTO variant PostgreSQL checks passed");
} finally {
  mock.restoreAll();
  await pool.end();
}
