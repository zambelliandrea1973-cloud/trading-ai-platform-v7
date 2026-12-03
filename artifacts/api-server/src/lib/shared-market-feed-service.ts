import { EventEmitter } from "node:events";
import { and, eq } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs, mt5OutboundDevicesTable as devices } from "@workspace/db";
import { Mt5OutboundService } from "./broker/outbound-store";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { hasStrategyEntitlement } from "./strategyEntitlements";
import { logger } from "./logger";
import { SharedMarketFeedStore } from "./shared-market-feed-store";
import { SHARED_FEED_WAIT, type MarketFeedScope, type MarketBroadcastSample } from "./shared-market-feed-contract";

const store = new SharedMarketFeedStore();
const transport = new Mt5OutboundService(mt5OutboundStore);
const events = new EventEmitter();

async function sourceScope(deviceId: string): Promise<MarketFeedScope> {
  const [source] = await db.select({ userId: runs.userId, accountId: runs.accountId, state: runs.state,
    deviceOwner: devices.clerkUserId, status: devices.status, lastSeenAt: devices.lastSeenAt,
    lastAccountId: devices.lastAccountId }).from(runs)
    .innerJoin(devices, eq(devices.id, runs.deviceId))
    .where(and(eq(runs.deviceId, deviceId), eq(runs.strategyId, "BERTO_GOLDEN_SETUP"))).limit(1);
  const currency = (source?.state as { currency?: string } | undefined)?.currency;
  if (!source || !currency || source.userId !== source.deviceOwner || source.status !== "paired" ||
    !source.lastSeenAt || Date.now() - source.lastSeenAt.getTime() > 30000 ||
    source.lastSeenAt.getTime() > Date.now() + 1000 ||
    (source.lastAccountId && source.lastAccountId !== source.accountId) ||
    !await hasStrategyEntitlement(source.userId, "BERTO_GOLDEN_SETUP")) {
    throw new Error(`${SHARED_FEED_WAIT}: sorgente Axi DEMO non online, non autorizzata o cambiata.`);
  }
  // Native BERTO may be paused: sharing read-only data must not restart it.
  return { userId: source.userId, deviceId, accountId: source.accountId, currency };
}

export const sharedMarketFeed = {
  async exchangeBroadcast(deviceId: string, samples: MarketBroadcastSample[]) {
    const startedAt = performance.now();
    // Authentication is enforced by the device-only route. A publisher is also
    // a live contact, independent of the native command polling worker.
    await db.update(devices).set({ lastSeenAt: new Date() })
      .where(and(eq(devices.id, deviceId), eq(devices.status, "paired"), eq(devices.terminalType, "MT5")));
    const scope = await sourceScope(deviceId);
    const scopeAt = performance.now();
    const storage = await store.broadcast(scope, samples, new Date());
    const persistedAt = performance.now();
    const current = await sourceScope(deviceId);
    if (JSON.stringify(current) !== JSON.stringify(scope)) throw new Error(`${SHARED_FEED_WAIT}: sorgente cambiata durante la pubblicazione.`);
    if (samples.length) events.emit("sample");
    const streams = await store.broadcastStreams(scope, new Date());
    const finishedAt = performance.now();
    if (finishedAt - startedAt > 2000) {
      // Timing only: never log account IDs, tokens, quotes or publication payloads.
      logger.warn({ sampleCount: samples.length, durationMs: Math.round(finishedAt - startedAt),
        storageBytes: storage?.storageBytes ?? 0, historyUpdates: storage?.historyUpdates ?? 0,
        sourceCheckMs: Math.round(scopeAt - startedAt),
        persistenceMs: Math.round(persistedAt - scopeAt),
        responseCheckMs: Math.round(finishedAt - persistedAt) },
      "Axi market publication slow; freshness limits unchanged");
    }
    return { streams };
  },
  async read(deviceId: string, path: string, consumer?: string) {
    if (path.startsWith("simulation/statistical-data?") && !consumer) {
      throw new Error(`${SHARED_FEED_WAIT}: il canale di rischio richiede un lettore identificato.`);
    }
    const scope = await sourceScope(deviceId);
    const stream = await store.subscribe(scope, path, new Date(), consumer);
    const current = await sourceScope(deviceId);
    if (JSON.stringify(current) !== JSON.stringify(scope)) throw new Error(`${SHARED_FEED_WAIT}: sorgente cambiata durante la lettura.`);
    return store.sample(stream, new Date());
  },
  onSample(listener: () => void) {
    events.on("sample", listener);
    return () => { events.off("sample", listener); };
  },
};

export async function acquireSharedMarketSample(deviceId: string, deps = {
  store,
  scope: sourceScope,
  request: (device: string, path: string) => transport.request(device, path, 10000),
  now: () => new Date(),
  notify: () => { events.emit("sample"); },
}) {
  const claim = await deps.store.claim(deviceId, deps.now());
  if (!claim) return;
  try {
    const scope = await deps.scope(deviceId);
    if (scope.userId !== claim.stream.userId || scope.accountId !== claim.stream.accountId ||
      scope.currency !== claim.stream.currency) throw new Error("Sorgente del canale comune cambiata; nessuna sostituzione.");
    const payload = await deps.request(deviceId, claim.stream.path);
    // Recheck after the terminal call, including owner, account, device and permission.
    const current = await deps.scope(deviceId);
    if (JSON.stringify(current) !== JSON.stringify(scope)) throw new Error("Identità della sorgente cambiata durante la lettura.");
    if (await deps.store.publish(claim, { payload }, deps.now())) deps.notify();
  } catch (error) {
    await deps.store.publish(claim, { error: error instanceof Error ? error.message : "Dati MT5 indisponibili." }, deps.now());
  }
}

let started = false;
/** Autonomous collector; strategies subscribe/read, never enqueue their own market requests. */
export function startSharedMarketFeed() {
  if (started) return;
  started = true;
  let busy = false, nextPrune = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const due = await store.dueDevices(new Date());
      await Promise.all(due.map(({ deviceId }) => acquireSharedMarketSample(deviceId)));
      if (Date.now() >= nextPrune) { nextPrune = Date.now() + 60000; await store.prune(new Date()); }
    } catch (error) { logger.error({ err: error }, "Shared Axi market collector unavailable; no synthetic fallback"); }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, 250);
  timer.unref();
  void tick();
}
