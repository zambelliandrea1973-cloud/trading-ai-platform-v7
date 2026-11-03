import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, pool, mt5OutboundDevicesTable as devices, bertoDemoRunsTable as native,
  strategyEntitlementsTable as grants, mt5SharedMarketFeedsTable as feeds } from "@workspace/db";
import { axiOffsetMs } from "../../src/lib/broker/axi-time";
import { Mt5OutboundService } from "../../src/lib/broker/outbound-store";
import { SharedMarketFeedStore } from "../../src/lib/shared-market-feed-store";
import { acquireSharedMarketSample, sharedMarketFeed } from "../../src/lib/shared-market-feed-service";
import { DEVICE_FEED_LEASE_MS, type MarketFeedScope } from "../../src/lib/shared-market-feed-contract";
import { createSharedBertoFeed } from "../../src/lib/berto-shared-feed";
import { createSampleDrivenRunner } from "../../src/lib/sample-driven-runner";

const database = new URL(process.env.DATABASE_URL!);
assert.equal(database.hostname, "127.0.0.1");
assert.equal(database.pathname, "/berto_variant_test");
const scopes: MarketFeedScope[] = [], store = new SharedMarketFeedStore();
const path = "simulation/market-data?symbol=US500&brokerSymbol=US500";
const now = new Date();
const at = (ms: number) => new Date(now.getTime() + ms);
const sample = (scope: MarketFeedScope, time = now) => ({
  accountId: scope.accountId, environment: "DEMO", currency: scope.currency, readOnly: true,
  brokerSymbol: "US500", bid: 7000, ask: 7001, observedAt: time.toISOString(),
  quoteTime: (time.getTime() + axiOffsetMs(time.getTime())) / 1000, bars: { m1: [{ close: 7000 }] },
});
async function fixture() {
  const scope = { userId: `shared-feed-${randomUUID()}`, deviceId: randomUUID(), accountId: "fixture-demo", currency: "EUR" };
  scopes.push(scope);
  await db.insert(devices).values({ id: scope.deviceId, clerkUserId: scope.userId,
    tokenHash: "fixture-not-a-credential", status: "paired", lastSeenAt: new Date() });
  await db.insert(native).values({ userId: scope.userId, deviceId: scope.deviceId, accountId: scope.accountId,
    enabled: false, activatedAt: now, state: { phase: "PAUSED", currency: "EUR", initialBalance: 10000 } });
  await db.insert(grants).values({ userId: scope.userId, strategyId: "BERTO_GOLDEN_SETUP", enabled: true });
  return scope;
}
const row = async (id: string) => (await db.select().from(feeds).where(eq(feeds.id, id)))[0]!;
try {
  const scope = await fixture();
  let requests = 0;
  mock.method(Mt5OutboundService.prototype, "request", async (device: string, requested: string) => {
    requests++;
    assert.equal(device, scope.deviceId);
    assert.match(requested, /^simulation\/market-data\?/);
    return sample(scope, new Date());
  });
  const [nativeBefore] = await db.select().from(native).where(eq(native.userId, scope.userId));
  const subscriptions = await Promise.all(Array.from({ length: 10 }, () => store.subscribe(scope, path, now)));
  assert.equal(new Set(subscriptions.map(s => s.id)).size, 1);
  await assert.rejects(sharedMarketFeed.read(scope.deviceId, path), /WAIT_SHARED_FEED/);
  assert.equal(requests, 0, "Ten subscribers and a cold reader must never dispatch a terminal request.");
  await acquireSharedMarketSample(scope.deviceId);
  assert.equal(requests, 1, "The autonomous collector alone dispatches the common read.");
  const broadcasts = await Promise.all(Array.from({ length: 10 }, () => sharedMarketFeed.read(scope.deviceId, path))) as any[];
  assert.equal(new Set(broadcasts.map(s => s.sharedMarketFeed.sampleId)).size, 1);
  assert.equal(new Set(broadcasts.map(s => s.observedAt)).size, 1);
  broadcasts[0].bars.m1[0].close = -1;
  assert.equal(broadcasts[1].bars.m1[0].close, 7000);
  assert.equal(requests, 1);
  const afterRestart = await new SharedMarketFeedStore().subscribe(scope, path, new Date());
  assert.equal((store.sample(afterRestart, new Date()) as any).sharedMarketFeed.sampleId,
    broadcasts[1].sharedMarketFeed.sampleId);
  assert.deepEqual((await db.select().from(native).where(eq(native.userId, scope.userId)))[0], nativeBefore,
    "Broadcasting must not enable, restart or alter native BERTO.");
  // Account and permission changes invalidate consumption, never redirect an old sample.
  await db.update(native).set({ accountId: "changed-account" }).where(eq(native.userId, scope.userId));
  await assert.rejects(sharedMarketFeed.read(scope.deviceId, path), /WAIT_SHARED_FEED/);
  await db.update(native).set({ accountId: scope.accountId }).where(eq(native.userId, scope.userId));
  await db.update(grants).set({ enabled: false }).where(eq(grants.userId, scope.userId));
  await assert.rejects(sharedMarketFeed.read(scope.deviceId, path), /non autorizzata/);
  await db.update(grants).set({ enabled: true }).where(eq(grants.userId, scope.userId));
  assert.equal(requests, 1);
  console.log("Shared market broadcast, restart, ownership and native-pause checks passed");

  // End-to-end regression: the real common store publishes immediately after
  // readers entered WAIT_SHARED_FEED, well inside the former error-cache TTL.
  const recoveredScope = await fixture();
  const [beforeRecovery] = await db.select().from(native).where(eq(native.userId, recoveredScope.userId));
  let terminalReads = 0, notify = () => {};
  const acquisition = {
    store, scope: async () => recoveredScope, now: () => new Date(),
    request: async (_device: string, requested: string) => {
      terminalReads++;
      return requested === "simulation/inventory"
        ? { accountId: recoveredScope.accountId, environment: "DEMO", symbols: [{ brokerSymbol: "US500" }] }
        : sample(recoveredScope, new Date());
    },
    notify: () => notify(),
  };
  await store.subscribe(recoveredScope, "simulation/inventory", new Date());
  await acquireSharedMarketSample(recoveredScope.deviceId, acquisition);
  const reader = createSharedBertoFeed((device, requested) => sharedMarketFeed.read(device, requested));
  const recoveredContext = { ...recoveredScope, strategyId: "BERTO_VARIANT_2", symbol: "US500", brokerSymbol: "US500" };
  const delivered: any[] = [], waits: unknown[] = [];
  const wake = createSampleDrivenRunner(async () => {
    try { delivered.push(await reader.snapshot(recoveredContext)); }
    catch (error) { waits.push(error); }
  }, error => { throw error; });
  await wake();
  assert.equal(waits.length, 1);
  assert.match(String(waits[0]), /WAIT_SHARED_FEED/);
  assert.equal(terminalReads, 1, "a waiting consumer must not dispatch a request itself");
  let delivery: Promise<void> | undefined;
  notify = () => { delivery = wake(); };
  await acquireSharedMarketSample(recoveredScope.deviceId, acquisition);
  await delivery;
  assert.equal(delivered.length, 1, "the newly published sample must reach the waiting reader immediately");
  assert.equal(waits.length, 1, "an old cached wait must not hide the new broadcast");
  assert.ok(delivered[0].sharedMarketFeed.sampleId);
  assert.equal(terminalReads, 2, "inventory plus one shared market read, not one request per bot");
  assert.deepEqual((await db.select().from(native).where(eq(native.userId, recoveredScope.userId)))[0], beforeRecovery);
  console.log("Shared market fresh-broadcast wake and obsolete-error recovery checks passed");

  const concurrent = await fixture();
  const stream = await store.subscribe(concurrent, path, now);
  const burst = await Promise.all(Array.from({ length: 20 }, () => new SharedMarketFeedStore().claim(concurrent.deviceId, now)));
  const winners = burst.filter((claim): claim is NonNullable<typeof claim> => !!claim);
  assert.equal(winners.length, 1, "Only one process may acquire this terminal.");
  const winner = winners[0]!;
  assert.equal(await store.publish(winner, { payload: sample(concurrent) }, now), true);
  assert.throws(() => store.sample({ ...stream, payload: sample(concurrent), receivedAt: now }, at(10001)), /10 secondi/);
  const failure = await store.claim(concurrent.deviceId, at(1000));
  assert.ok(failure);
  await store.publish(failure, { error: "terminal unavailable" }, at(1000));
  const failedRow = await row(stream.id);
  assert.throws(() => store.sample(failedRow, at(1000)), /terminal unavailable/);
  const recovery = await store.claim(concurrent.deviceId, at(6000));
  assert.ok(recovery);
  await store.publish(recovery, { payload: sample(concurrent, at(6000)) }, at(6000));
  const recovered = await row(stream.id);
  assert.equal(recovered.revision, 2);
  assert.equal((store.sample(recovered, at(6000)) as any).observedAt, at(6000).toISOString());
  console.log("Shared market atomic acquisition, strict freshness, outage and recovery checks passed");

  const fenced = await fixture();
  await store.subscribe(fenced, path, now);
  const first = await store.claim(fenced.deviceId, now);
  assert.ok(first);
  assert.equal(await store.claim(fenced.deviceId, at(DEVICE_FEED_LEASE_MS - 1)), undefined);
  const replacement = await store.claim(fenced.deviceId, at(DEVICE_FEED_LEASE_MS + 1));
  assert.ok(replacement);
  assert.equal(await store.publish(first, { payload: sample(fenced, at(DEVICE_FEED_LEASE_MS + 2)) }, at(DEVICE_FEED_LEASE_MS + 2)), false);
  assert.equal(await store.publish(replacement, { payload: sample(fenced, at(DEVICE_FEED_LEASE_MS + 2)) }, at(DEVICE_FEED_LEASE_MS + 2)), true);
  const anotherDevice = await fixture();
  await store.subscribe(anotherDevice, path, now);
  assert.ok(await store.claim(anotherDevice.deviceId, now), "Another terminal has its own lease.");
  console.log("Shared market cross-process fencing and terminal isolation checks passed");

  const fair = await fixture();
  const statistical = "simulation/statistical-data?symbol=US500&brokerSymbol=US500&riskBudget=25&atrPeriod=14&stopAtr=1.5&slippageAtr=0.02&commissionPerLot=1";
  const channels = await Promise.all([path, "simulation/inventory", statistical].map(p => store.subscribe(fair, p, now)));
  const visited: string[] = [];
  for (let i = 0; i < 3; i++) {
    const claim = await store.claim(fair.deviceId, now);
    assert.ok(claim);
    visited.push(claim.stream.id);
    const payload = claim.stream.path === "simulation/inventory"
      ? { accountId: fair.accountId, environment: "DEMO", symbols: [] } : sample(fair);
    await store.publish(claim, { payload }, now);
  }
  assert.equal(new Set(visited).size, channels.length, "No subscribed channel monopolizes the terminal.");
  const differentRisk = await store.subscribe(fair, statistical.replace("riskBudget=25", "riskBudget=50"), now);
  assert.notEqual(differentRisk.id, channels[2]!.id);
  assert.equal(differentRisk.payload, null, "A different risk budget cannot inherit another calculation.");
  assert.equal(await store.claim(fair.deviceId, at(120001)), undefined, "Stopped demand ceases acquisition without trading side effects.");
  console.log("Shared market fair rotation, risk isolation and demand expiry checks passed");

  const changingRisk = await fixture();
  const risk25 = await store.subscribe(changingRisk, statistical, now, "ANDREA9");
  const sameRisk = await store.subscribe(changingRisk, statistical, now, "FUTURE_READER");
  assert.equal(risk25.id, sameRisk.id, "Equal parameters share one acquisition, even across strategies.");
  const risk50 = await store.subscribe(changingRisk, statistical.replace("riskBudget=25", "riskBudget=50"), now, "ANDREA9");
  assert.notEqual(risk25.id, risk50.id);
  assert.ok((await row(risk25.id)).demandUntil > now, "The other subscriber still requires the old parameters.");
  await store.subscribe(changingRisk, statistical.replace("riskBudget=25", "riskBudget=50"), now, "FUTURE_READER");
  assert.ok((await row(risk25.id)).demandUntil <= now, "Superseded risk calculations must not keep flooding acquisition.");
  const newestRiskClaim = await store.claim(changingRisk.deviceId, now);
  assert.equal(newestRiskClaim?.stream.id, risk50.id);
  console.log("Shared market parameter-change retirement and independent subscriber checks passed");

  const changing = await fixture();
  const changingStream = await store.subscribe(changing, path, now);
  let scopesRead = 0, notified = false;
  await acquireSharedMarketSample(changing.deviceId, { store, now: () => now,
    scope: async () => ++scopesRead === 1 ? changing : { ...changing, accountId: "changed-during-request" },
    request: async () => sample(changing), notify: () => { notified = true; } });
  assert.equal(notified, false);
  assert.equal((await row(changingStream.id)).revision, 0);
  assert.match((await row(changingStream.id)).lastError!, /Identità/);
  console.log("Shared market post-response source identity check passed");
  // Seven channels feed nine independent consumers continuously. This path uses
  // actual PostgreSQL persistence, but never enqueues terminal commands.
  {
  const broadcastScope = await fixture();
  const [nativeBeforeBroadcast] = await db.select().from(native).where(eq(native.userId, broadcastScope.userId));
  const symbols = ["US500", "DAX", "GBPUSD", "NASDAQ", "USDJPY", "US500", "NASDAQ"];
  const channels = await Promise.all(symbols.map((symbol, i) => store.subscribe(broadcastScope,
    i < 5 ? `simulation/market-data?symbol=${symbol}&brokerSymbol=${symbol}`
      : `simulation/statistical-data?symbol=${symbol}&brokerSymbol=${symbol}&riskBudget=100&atrPeriod=14&stopAtr=2&slippageAtr=0&commissionPerLot=0`,
    now, `broadcast-fixture-${i}`)));
  const version = "a".repeat(64);
  for (let cycle = 0; cycle < 15; cycle++) {
    const time = at(cycle * 2000);
    await new SharedMarketFeedStore().broadcast(broadcastScope, channels.map((channel, i) => ({
      streamId: channel.id,
      ...(cycle === 4 && i === 1 ? { error: "Native unavailable" } : {
        payload: { ...sample(broadcastScope, time), brokerSymbol: symbols[i],
          ...(cycle > 0 && !(cycle === 5 && i === 1) ? { bars: undefined } : {}) },
        ...(cycle === 0 || cycle === 5 && i === 1 ? { historyVersion: version } : { baseHistoryVersion: version }),
      }),
    })).map(frame => {
      if ("payload" in frame && frame.payload?.bars === undefined && frame.payload) delete (frame.payload as { bars?: unknown }).bars;
      return frame;
    }), time);
    const readers = [0, 0, 0, 1, 2, 3, 4, 5, 6];
    const copies = await Promise.all(readers.map(async i => {
      const state = await row(channels[i]!.id);
      if (cycle === 4 && i === 1) {
        assert.throws(() => store.sample(state, time), /acquisizione locale/);
        return null;
      }
      const result = store.sample(state, time) as { quoteTime: number; bars: unknown; sharedMarketFeed: { sampleId: string } };
      assert.equal(result.quoteTime, sample(broadcastScope, time).quoteTime);
      assert.ok(result.bars);
      assert.ok(result.sharedMarketFeed.sampleId);
      return result;
    }));
    assert.equal(copies.filter(Boolean).length, cycle === 4 ? 8 : 9);
    assert.deepEqual(copies[0], copies[1]);
    assert.notEqual(copies[0], copies[1]);
    // Regular acquisition stays suppressed while fresh broadcasts keep arriving.
    assert.equal(await store.claim(broadcastScope.deviceId, new Date(time.getTime() + 1000)), undefined);
  }
  const last = await row(channels[0]!.id), revision = last.revision;
  // An old delayed/replayed packet must not hide the current sample.
  await store.broadcast(broadcastScope, [{ streamId: channels[0]!.id,
    payload: sample(broadcastScope, now), historyVersion: version }], at(28001));
  assert.equal((await row(channels[0]!.id)).revision, revision);
  assert.equal((await row(channels[0]!.id)).lastError, null);
  // Losing the publisher automatically releases the normal collector after 5s.
  const fallback = await store.claim(broadcastScope.deviceId, at(34000));
  assert.ok(fallback);
  const fallbackSymbol = new URLSearchParams(fallback.stream.path.split("?")[1]).get("brokerSymbol")!;
  await store.broadcast(broadcastScope, [{ streamId: fallback.stream.id,
    payload: { ...sample(broadcastScope, at(35000)), brokerSymbol: fallbackSymbol }, historyVersion: version }], at(35000));
  await store.publish(fallback, { error: "older queued read timed out" }, at(35100));
  assert.equal((await row(fallback.stream.id)).lastError, null, "a late fallback error cannot erase a fresh broadcast");
  const foreignBefore = await row(channels[0]!.id);
  await store.broadcast(recoveredScope, [{ streamId: channels[0]!.id, payload: sample(recoveredScope, at(36000)), historyVersion: version }], at(36000));
  assert.deepEqual(await row(channels[0]!.id), foreignBefore);
  assert.deepEqual((await db.select().from(native).where(eq(native.userId, broadcastScope.userId)))[0], nativeBeforeBroadcast);
  console.log("Continuous Axi seven-channel/nine-consumer persistence, recovery and isolation checks passed");
  }
  console.log("Shared market PostgreSQL checks passed");
} finally {
  mock.restoreAll();
  const users = scopes.map(s => s.userId);
  if (users.length) {
    await db.delete(native).where(inArray(native.userId, users));
    await db.delete(grants).where(inArray(grants.userId, users));
    await db.delete(devices).where(inArray(devices.id, scopes.map(s => s.deviceId)));
  }
  await pool.end();
}
