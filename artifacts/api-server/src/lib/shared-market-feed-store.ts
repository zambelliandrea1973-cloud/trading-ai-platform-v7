import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { db, mt5SharedMarketFeedsTable as feeds, mt5SharedMarketLeasesTable as leases,
  mt5SharedMarketSubscriptionsTable as subscriptions,
  type Mt5SharedMarketFeed } from "@workspace/db";
import { DEVICE_FEED_LEASE_MS, FEED_DEMAND_MS, SHARED_FEED_WAIT, marketFeedId,
  marketFeedPath, validateSharedMarketSample, type MarketFeedScope } from "./shared-market-feed-contract";
import { marketFeedSubscriptionId } from "./shared-market-feed-contract";
import { assembleFallbackPayload, BROADCAST_FALLBACK_MS, BROADCAST_SILENCE_MS,
  type MarketBroadcastSample } from "./shared-market-feed-contract";
import { hydrateMarketFeed, prepareMarketBroadcast, splitMarketPayload } from "./shared-market-feed-storage";

// Deliberately exclude history. PostgreSQL leaves its separate TOAST value alone
// on quote patches; neither the query result nor UPDATE input contains candles.
const publicationColumns = {
  id: feeds.id, userId: feeds.userId, deviceId: feeds.deviceId, accountId: feeds.accountId,
  currency: feeds.currency, path: feeds.path, demandUntil: feeds.demandUntil,
  payload: feeds.payload, receivedAt: feeds.receivedAt, lastAttemptAt: feeds.lastAttemptAt,
  nextAttemptAt: feeds.nextAttemptAt, lastError: feeds.lastError, revision: feeds.revision,
  historyVersion: feeds.historyVersion, fallbackHistory: feeds.fallbackHistory,
  hasHistory: sql<boolean>`${feeds.history} IS NOT NULL AND NOT COALESCE(${feeds.payload} ? 'bars', false)`,
};

export type MarketFeedClaim = { stream: Mt5SharedMarketFeed; owner: string; startedAt: Date };
export class SharedMarketFeedStore {
  async broadcastStreams(scope: MarketFeedScope, now: Date) {
    const active = await db.select({
      id: feeds.id, path: feeds.path, lastError: feeds.lastError,
      historyVersion: feeds.historyVersion, payload: feeds.payload,
      hasHistory: sql<boolean>`${feeds.history} IS NOT NULL AND NOT COALESCE(${feeds.payload} ? 'bars', false)`,
    }).from(feeds).where(and(
      eq(feeds.userId, scope.userId), eq(feeds.deviceId, scope.deviceId),
      eq(feeds.accountId, scope.accountId), eq(feeds.currency, scope.currency),
      gt(feeds.demandUntil, now),
    )).orderBy(asc(feeds.id)).limit(16);
    return active.map(row => {
      const payload = row.payload as Record<string, unknown> | null;
      const version = row.hasHistory ? row.historyVersion
        : payload?.bars && typeof payload.broadcastHistoryVersion === "string" ? payload.broadcastHistoryVersion : null;
      return { streamId: row.id, path: row.path,
        ...(!row.lastError && version ? { historyVersion: version } : {}) };
    });
  }

  /** Authenticated PC broadcast; no command queue, broker order or synthetic clock. */
  async broadcast(scope: MarketFeedScope, samples: MarketBroadcastSample[], now: Date) {
    if (!samples.length) return;
    let storageMetrics = { storageBytes: 0, historyUpdates: 0 };
    // One locked read and one write for the whole publication, rather than a
    // separate database round trip/transaction for each of the seven channels.
    // Stable lock order also protects overlapping broadcasts and fallback reads.
    await db.transaction(async tx => {
      const rows = await tx.select(publicationColumns).from(feeds).where(and(
        inArray(feeds.id, [...new Set(samples.map(sample => sample.streamId))]),
        eq(feeds.userId, scope.userId), eq(feeds.deviceId, scope.deviceId),
        eq(feeds.accountId, scope.accountId), eq(feeds.currency, scope.currency),
        gt(feeds.demandUntil, now),
      )).orderBy(asc(feeds.id)).for("update");
      const current = new Map(rows.map(row => [row.id, row]));
      type Update = typeof rows[number] & { newHistory?: unknown; restoreHistory?: boolean; writePayload?: boolean };
      const changed = new Map<string, Update>();
      for (const sample of samples) {
        const row = current.get(sample.streamId);
        // A former source, foreign channel or unsolicited symbol is never accepted.
        if (!row) continue;
        const previous = row.payload as Record<string, unknown> | null;
        const incoming = sample.payload as Record<string, unknown> | undefined;
        if (typeof previous?.observedAt === "string" && typeof incoming?.observedAt === "string" &&
          Date.parse(previous.observedAt) >= Date.parse(incoming.observedAt)) continue;
        let updated: Update;
        try {
          if (sample.error) throw new Error("WAIT_SHARED_FEED: acquisizione locale Axi non riuscita.");
          const prepared = prepareMarketBroadcast(row.path, row, sample);
          validateSharedMarketSample(scope, row.path, prepared.payload, now);
          const newHistory = prepared.history ?? changed.get(row.id)?.newHistory;
          updated = { ...row, payload: prepared.payload, receivedAt: now, lastError: null, lastAttemptAt: now,
            historyVersion: prepared.historyVersion, fallbackHistory: prepared.fallbackHistory,
            hasHistory: row.hasHistory || !!prepared.history,
            newHistory,
            restoreHistory: newHistory === undefined &&
              (prepared.restoreHistory || changed.get(row.id)?.restoreHistory),
            writePayload: true,
            revision: row.revision + 1,
            nextAttemptAt: new Date(now.getTime() + (row.path === "simulation/inventory" ? 60000 : BROADCAST_SILENCE_MS)),
          };
        } catch (error) {
          updated = { ...row, ...changed.get(row.id),
            lastError: error instanceof Error ? error.message.slice(0, 1000) : "Campione Axi non verificato.",
            nextAttemptAt: new Date(now.getTime() + BROADCAST_FALLBACK_MS),
          };
        }
        // Repeated stream IDs retain the original per-sample monotonic checks.
        current.set(row.id, updated);
        changed.set(row.id, updated);
      }
      if (!changed.size) return;
      const updates = [...changed.values()].map(row => ({
        id: row.id, payload: row.writePayload ? row.payload : null, received_at: row.receivedAt,
        last_attempt_at: row.lastAttemptAt, next_attempt_at: row.nextAttemptAt,
        last_error: row.lastError, revision: row.revision,
        write_payload: !!row.writePayload, replace_history: row.newHistory !== undefined,
        history: row.newHistory ?? null, restore_history: !!row.restoreHistory,
        history_version: row.historyVersion, fallback_history: row.fallbackHistory,
      }));
      const serialized = JSON.stringify(updates);
      storageMetrics = {
        storageBytes: Buffer.byteLength(serialized),
        historyUpdates: updates.filter(row => row.replace_history || row.restore_history).length,
      };
      await tx.execute(sql`
        UPDATE ${feeds} AS f
        SET payload = CASE WHEN u.write_payload THEN u.payload ELSE f.payload END,
            history = CASE WHEN u.replace_history THEN u.history
              WHEN u.restore_history THEN jsonb_build_object('bars', f.history->'broadcastHistoryBars')
              ELSE f.history END,
            history_version = u.history_version, fallback_history = u.fallback_history,
            received_at = u.received_at,
            last_attempt_at = u.last_attempt_at, next_attempt_at = u.next_attempt_at,
            last_error = u.last_error, revision = u.revision
        FROM jsonb_to_recordset(${serialized}::jsonb)
          AS u(id text, payload jsonb, received_at timestamptz, last_attempt_at timestamptz,
               next_attempt_at timestamptz, last_error text, revision integer,
               write_payload boolean, replace_history boolean, history jsonb, restore_history boolean,
               history_version text, fallback_history boolean)
        WHERE f.id = u.id
      `);
    });
    return storageMetrics;
  }

  async subscribe(scope: MarketFeedScope, path: string, now: Date, consumer?: string) {
    path = marketFeedPath(path);
    const id = marketFeedId(scope, path), demandUntil = new Date(now.getTime() + FEED_DEMAND_MS);
    const subscriptionId = marketFeedSubscriptionId(scope, path, consumer ?? path);
    // Polling an already subscribed channel must not take the writer's row lock
    // every three seconds. Renew only in the latter half of its demand window.
    // Read both persisted clocks and the exact current parameter-set binding:
    // no process-local cache, stale risk subscription, or synthetic quote clock.
    const renewAfter = new Date(now.getTime() + FEED_DEMAND_MS / 2);
    const [active] = await db.select({ stream: feeds }).from(feeds)
      .innerJoin(subscriptions, eq(subscriptions.streamId, feeds.id))
      .where(and(eq(feeds.id, id), eq(subscriptions.id, subscriptionId),
        gt(feeds.demandUntil, renewAfter), gt(subscriptions.demandUntil, renewAfter))).limit(1);
    if (active) return active.stream;
    return db.transaction(async tx => {
      // Serialize subscription switches for this contract, not only this reader:
      // two consumers may exchange parameter sets concurrently.
      const family = marketFeedSubscriptionId(scope, path, "shared-channel-write");
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${scope.deviceId}), hashtext(${family}))`);
      const [old] = await tx.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId));
      const [row] = await tx.insert(feeds).values({ id, ...scope, path, demandUntil, nextAttemptAt: now })
        .onConflictDoUpdate({ target: feeds.id, set: {
          demandUntil: sql`GREATEST(${feeds.demandUntil}, ${demandUntil})`,
        } }).returning();
      await tx.insert(subscriptions).values({ id: subscriptionId, streamId: id, demandUntil })
        .onConflictDoUpdate({ target: subscriptions.id, set: { streamId: id, demandUntil } });
      if (old && old.streamId !== id) {
        // Retire superseded risk calculations immediately, but preserve demand
        // from any other strategy still subscribed to those exact parameters.
        await tx.update(feeds).set({
          demandUntil: sql`COALESCE((SELECT MAX(${subscriptions.demandUntil}) FROM ${subscriptions}
            WHERE ${subscriptions.streamId} = ${old.streamId}), ${now})`,
        }).where(eq(feeds.id, old.streamId));
      }
      return row!;
    });
  }

  /** Consumers only read the broadcast sample. They never call the terminal. */
  sample(stream: Mt5SharedMarketFeed, now: Date): unknown {
    stream = hydrateMarketFeed(stream);
    if (stream.lastError) throw new Error(`${SHARED_FEED_WAIT}: ultima acquisizione non riuscita: ${stream.lastError}`);
    if (!stream.receivedAt || !stream.payload || stream.receivedAt > now ||
      (stream.path === "simulation/inventory" && now.getTime() - stream.receivedAt.getTime() > 120000)) {
      throw new Error(`${SHARED_FEED_WAIT}: attendo il primo aggiornamento comune verificato.`);
    }
    validateSharedMarketSample(stream, stream.path, stream.payload, now);
    return { ...structuredClone(stream.payload as Record<string, unknown>),
      sharedMarketFeed: { sampleId: `${stream.id}:${stream.revision}`, receivedAt: stream.receivedAt.toISOString() } };
  }

  async dueDevices(now: Date) {
    return db.select({ deviceId: feeds.deviceId }).from(feeds)
      .where(and(gt(feeds.demandUntil, now), lte(feeds.nextAttemptAt, now)))
      .groupBy(feeds.deviceId).orderBy(asc(feeds.deviceId)).limit(100);
  }

  async claim(deviceId: string, now: Date): Promise<MarketFeedClaim | undefined> {
    return db.transaction(async tx => {
      await tx.insert(leases).values({ deviceId }).onConflictDoNothing();
      const [lock] = await tx.select().from(leases).where(eq(leases.deviceId, deviceId))
        .for("update", { skipLocked: true });
      if (!lock || (lock.until && lock.until > now)) return undefined;
      const [stream] = await tx.select().from(feeds).where(and(eq(feeds.deviceId, deviceId),
        gt(feeds.demandUntil, now), lte(feeds.nextAttemptAt, now)))
        .orderBy(asc(feeds.nextAttemptAt), asc(feeds.id)).limit(1).for("update", { skipLocked: true });
      if (!stream) return undefined;
      const owner = randomUUID();
      await tx.update(leases).set({ owner, until: new Date(now.getTime() + DEVICE_FEED_LEASE_MS) })
        .where(eq(leases.deviceId, deviceId));
      await tx.update(feeds).set({ lastAttemptAt: now }).where(eq(feeds.id, stream.id));
      return { stream, owner, startedAt: now };
    });
  }

  async publish(claim: MarketFeedClaim, outcome: { payload: unknown } | { error: string }, now: Date) {
    // Validate at receipt as well as at consumption; neither clock is refreshed.
    if ("payload" in outcome) {
      try { validateSharedMarketSample(claim.stream, claim.stream.path, outcome.payload, now); }
      catch (error) { outcome = { error: error instanceof Error ? error.message : "Campione MT5 non verificato." }; }
    }
    const error = "error" in outcome ? outcome.error : null;
    const payload = "payload" in outcome ? outcome.payload : null;
    const failure = error !== null;
    const delay = failure ? (/HTTP (400|403|404)/.test(error) ? 300000 : 5000)
      : claim.stream.path === "simulation/inventory" ? 60000 : 1000;
    return db.transaction(async tx => {
      const [lock] = await tx.select().from(leases).where(eq(leases.deviceId, claim.stream.deviceId)).for("update");
      if (!lock || lock.owner !== claim.owner || !lock.until || lock.until <= now) return false;
      const [current] = await tx.select().from(feeds).where(eq(feeds.id, claim.stream.id)).for("update");
      if (!current) {
        await tx.update(leases).set({ owner: null, until: null }).where(eq(leases.deviceId, claim.stream.deviceId));
        return false;
      }
      const hydrated = current ? hydrateMarketFeed(current) : undefined;
      const old = hydrated?.payload as Record<string, unknown> | null;
      const incoming = payload as Record<string, unknown> | null;
      if (typeof old?.observedAt === "string" &&
        (failure && current!.receivedAt && current!.receivedAt > claim.startedAt ||
          typeof incoming?.observedAt === "string" && Date.parse(old.observedAt) >= Date.parse(incoming.observedAt))) {
        await tx.update(leases).set({ owner: null, until: null }).where(eq(leases.deviceId, claim.stream.deviceId));
        return false;
      }
      const prepared = !failure && current
        ? splitMarketPayload(assembleFallbackPayload(hydrated?.payload, payload)) : null;
      await tx.update(feeds).set({
        nextAttemptAt: new Date(now.getTime() + delay),
        ...(failure ? { lastError: error.slice(0, 1000) } : {
          payload: prepared!.payload, history: prepared!.history ?? null,
          historyVersion: prepared!.historyVersion, fallbackHistory: prepared!.fallbackHistory,
          receivedAt: now, revision: sql`${feeds.revision} + 1`, lastError: null,
        }),
      }).where(eq(feeds.id, claim.stream.id));
      await tx.update(leases).set({ owner: null, until: null }).where(eq(leases.deviceId, claim.stream.deviceId));
      return !failure;
    });
  }

  async prune(now: Date) {
    await db.delete(feeds).where(lt(feeds.demandUntil, new Date(now.getTime() - 600000)));
  }
}
