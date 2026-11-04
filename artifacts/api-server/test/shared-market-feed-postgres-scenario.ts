import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, pool, mt5OutboundDevicesTable as devices, mt5SharedMarketFeedsTable as feeds } from "@workspace/db";
import { SharedMarketFeedStore } from "../src/lib/shared-market-feed-store";
import { hydrateMarketFeed } from "../src/lib/shared-market-feed-storage";
import { axiOffsetMs } from "../src/lib/broker/axi-time";
import type { MarketBroadcastSample } from "../src/lib/shared-market-feed-contract";

const scope = { userId: "fixture-owner", deviceId: "fixture-pc", accountId: "fixture-demo", currency: "EUR" };
const store = new SharedMarketFeedStore(), at = Date.parse("2026-11-04T12:35:00Z");
const version = "a".repeat(64), date = (ms = 0) => new Date(at + ms);
const nativeTime = (ms: number) => (ms + axiOffsetMs(ms)) / 1000;
const quote = (symbol: string, ms = 0) => ({
  accountId: scope.accountId, environment: "DEMO", currency: "EUR", readOnly: true,
  brokerSymbol: symbol, observedAt: date(ms).toISOString(), quoteTime: nativeTime(at + ms),
  bid: 100, ask: 101, bars: { m1: [{ time: nativeTime(at - 60000), open: 100, high: 102, low: 99, close: 101 }] },
});
const rawRead = async (id: string) => (await db.select().from(feeds).where(eq(feeds.id, id)))[0]!;
const read = async (id: string) => hydrateMarketFeed(await rawRead(id));

try {
  await db.insert(devices).values({ id: scope.deviceId, clerkUserId: scope.userId, tokenHash: "fixture-only" });
  const paths = ["US500", "DAX", "GBPUSD", "NASDAQ", "USDJPY"].map(symbol =>
    `simulation/market-data?symbol=${symbol}&brokerSymbol=${symbol}`);
  paths.push(...["US500", "NASDAQ"].map(symbol =>
    `simulation/statistical-data?symbol=${symbol}&brokerSymbol=${symbol}&riskBudget=25&atrPeriod=14&stopAtr=1.5&slippageAtr=0&commissionPerLot=0`));
  const channels = await Promise.all(paths.map(path => store.subscribe(scope, path, date())));
  const inventory = await store.subscribe(scope, "simulation/inventory", date());
  const full = (index: number, ms = 0): MarketBroadcastSample => ({
    streamId: channels[index]!.id, historyVersion: version,
    payload: quote(new URLSearchParams(channels[index]!.path.split("?")[1]).get("brokerSymbol")!, ms),
  });
  // Count SQL UPDATE statements only inside this disposable database.
  // Seven channels must no longer require seven serial persistence statements.
  await pool.query(`CREATE TABLE fixture_feed_writes(total integer NOT NULL);
    INSERT INTO fixture_feed_writes VALUES (0);
    CREATE FUNCTION fixture_count_feed_write() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN UPDATE fixture_feed_writes SET total=total+1; RETURN NULL; END $$;
    CREATE TRIGGER fixture_feed_write AFTER UPDATE ON mt5_shared_market_feeds
    FOR EACH STATEMENT EXECUTE FUNCTION fixture_count_feed_write()`);
  await store.broadcast(scope, [
    ...channels.map((_, index) => full(index)),
    { streamId: inventory.id, payload: { accountId: scope.accountId, environment: "DEMO", symbols: [] } },
  ], date());
  assert.equal((await pool.query("SELECT total FROM fixture_feed_writes")).rows[0].total, 1);
  for (const channel of [...channels, inventory]) {
    const row = await read(channel.id);
    assert.equal(row.revision, 1);
    assert.equal(row.lastError, null);
    assert.equal(row.receivedAt?.getTime(), at);
  }
  assert.equal((await read(inventory.id)).nextAttemptAt.getTime(), at + 60000);
  // An active publisher must not compete with queued full-history reads after
  // a normal five-second gap. This does NOT extend the ten-second quote limit.
  for (const channel of channels) {
    assert.equal((await rawRead(channel.id)).nextAttemptAt.getTime(), at + 30000);
  }
  assert.equal(await store.claim(scope.deviceId, date(5000)), undefined);
  assert.equal(await store.claim(scope.deviceId, date(29999)), undefined);
  const separated = await rawRead(channels[0]!.id);
  assert.throws(() => store.sample(separated, date(10001)), /10 secondi/);
  assert.equal((separated.payload as Record<string, unknown>).bars, undefined);
  assert.equal(separated.historyVersion, version);
  assert.deepEqual(separated.history, { bars: quote("US500").bars });

  // A bad symbol's sample must not discard valid updates from its peers.
  const stale = full(0, 1000);
  stale.payload = { ...quote("US500", 1000), quoteTime: nativeTime(at - 11000) };
  await store.broadcast(scope, [stale, full(1, 1000)], date(1000));
  const rejected = await read(channels[0]!.id);
  assert.equal(rejected.revision, 1);
  assert.equal(rejected.receivedAt?.getTime(), at);
  assert.match(rejected.lastError!, /10 secondi/);
  assert.throws(() => store.sample(rejected, date(1000)), /WAIT_SHARED_FEED/);
  assert.equal((await read(channels[1]!.id)).revision, 2);

  // History deltas recover a failed channel without changing the native clocks.
  const { bars: _bars, ...patch } = quote("US500", 2000);
  await store.broadcast(scope, [{ streamId: channels[0]!.id, baseHistoryVersion: version, payload: patch }], date(2000));
  const recovered = await read(channels[0]!.id);
  assert.equal(recovered.revision, 2);
  assert.equal(recovered.lastError, null);
  assert.equal((recovered.payload as typeof patch).observedAt, date(2000).toISOString());
  assert.deepEqual((recovered.payload as ReturnType<typeof quote>).bars, quote("US500").bars);
  assert.throws(() => store.sample(recovered, date(12001)), /10 secondi/);

  // Duplicates retain input-order checks; an older sample cannot overwrite a newer one.
  await store.broadcast(scope, [full(0, 3000), full(0, 2500)], date(3000));
  assert.equal((await read(channels[0]!.id)).revision, 3);
  assert.equal(((await read(channels[0]!.id)).payload as typeof patch).observedAt, date(3000).toISOString());
  await Promise.all([
    store.broadcast(scope, [full(1, 4500), full(0, 4500)], date(4500)),
    store.broadcast(scope, [full(0, 4000), full(1, 4000)], date(4500)),
  ]);
  for (const channel of channels.slice(0, 2)) {
    assert.equal(((await read(channel.id)).payload as typeof patch).observedAt, date(4500).toISOString());
  }

  // Every component of the source scope must remain isolated.
  for (const other of [{ userId: "other" }, { accountId: "other" }, { deviceId: "other" }, { currency: "USD" }]) {
    await store.broadcast({ ...scope, ...other }, [full(0, 5000)], date(5000));
  }
  assert.equal(((await read(channels[0]!.id)).payload as typeof patch).observedAt, date(4500).toISOString());
  await db.update(feeds).set({ demandUntil: date(5000) }).where(eq(feeds.id, channels[2]!.id));
  await store.broadcast(scope, [full(2, 5000), { ...full(0, 5000), streamId: "f".repeat(64) }], date(5000));
  assert.equal((await read(channels[2]!.id)).revision, 1);
  await store.broadcast(scope, [], date(5000));
  assert.equal((await read(channels[3]!.id)).revision, 1, "unrelated channels remain untouched");

  // Frequent bot reads do not compete with publications for a write lock.
  const beforeReads = (await pool.query("SELECT total FROM fixture_feed_writes")).rows[0].total;
  const repeated = await Promise.all(Array.from({ length: 20 }, () =>
    new SharedMarketFeedStore().subscribe(scope, paths[0]!, date(6000))));
  assert.equal((await pool.query("SELECT total FROM fixture_feed_writes")).rows[0].total, beforeReads);
  for (const stream of repeated) {
    assert.equal(stream.id, channels[0]!.id);
    assert.equal(stream.demandUntil.getTime(), at + 120000);
    assert.equal(stream.receivedAt?.getTime(), at + 4500);
    assert.equal((stream.payload as typeof patch).observedAt, date(4500).toISOString());
    assert.throws(() => store.sample(stream, date(14501)), /10 secondi/,
      "Read-only subscription reuse never refreshes an expired quote");
  }
  // Near expiry still renews persisted demand without relabelling the payload.
  const renewed = await store.subscribe(scope, paths[0]!, date(61000));
  assert.equal(renewed.demandUntil.getTime(), at + 181000);
  assert.equal(renewed.receivedAt?.getTime(), at + 4500);
  assert.equal((renewed.payload as typeof patch).observedAt, date(4500).toISOString());
  // A new consumer must acquire its own persisted subscription.
  const otherReader = await store.subscribe(scope, paths[0]!, date(62000), "other-reader");
  const beforeReuse = (await pool.query("SELECT total FROM fixture_feed_writes")).rows[0].total;
  assert.equal((await store.subscribe(scope, paths[0]!, date(63000), "other-reader")).id, otherReader.id);
  assert.equal((await pool.query("SELECT total FROM fixture_feed_writes")).rows[0].total, beforeReuse);
  // Same consumer, different risk parameters: never reuse the previous binding.
  const riskPath = paths[5]!;
  await store.subscribe(scope, riskPath, date(64000), "risk-reader");
  const changedRisk = await store.subscribe(scope, riskPath.replace("riskBudget=25", "riskBudget=20"), date(65000), "risk-reader");
  assert.notEqual(changedRisk.id, channels[5]!.id);
  const restoredRisk = await store.subscribe(scope, riskPath, date(66000), "risk-reader");
  assert.equal(restoredRisk.id, channels[5]!.id);

  // Legacy full payloads remain readable and move only on a verified publication.
  const legacyId = channels[0]!.id, legacyBars = quote("US500", 70000).bars;
  const legacy = { ...quote("US500", 70000), broadcastHistoryVersion: version };
  await db.update(feeds).set({ payload: legacy, history: null, historyVersion: null,
    fallbackHistory: false, receivedAt: date(70000), lastError: null }).where(eq(feeds.id, legacyId));
  assert.deepEqual((store.sample(await rawRead(legacyId), date(70000)) as typeof legacy).bars, legacyBars);
  assert.equal((await store.broadcastStreams(scope, date(70000))).find(s => s.streamId === legacyId)?.historyVersion, version);
  const delta = (ms: number, baseHistoryVersion = version): MarketBroadcastSample => {
    const { bars: _ignored, ...payload } = quote("US500", ms);
    return { streamId: legacyId, baseHistoryVersion, payload };
  };
  const migration = await store.broadcast(scope, [delta(71000)], date(71000));
  assert.equal(migration?.historyUpdates, 1);
  assert.deepEqual((await rawRead(legacyId)).history, { bars: legacyBars });
  assert.equal((await rawRead(legacyId)).payload && "bars" in ((await rawRead(legacyId)).payload as object), false);
  assert.deepEqual((store.sample(await rawRead(legacyId), date(71000)) as typeof legacy).bars, legacyBars);

  // Legacy fallback snapshots must restore the PC-acknowledged, not fallback, history.
  const fallbackBars = { m1: [{ ...legacyBars.m1[0]!, close: 999 }] };
  await db.update(feeds).set({ payload: { ...legacy, bars: fallbackBars, broadcastHistoryBars: legacyBars },
    history: null, historyVersion: null, receivedAt: date(70000) }).where(eq(feeds.id, legacyId));
  await store.broadcast(scope, [delta(72000)], date(72000));
  assert.deepEqual((await read(legacyId)).payload && ((await read(legacyId)).payload as typeof legacy).bars, legacyBars);

  // Native fallback remains compatible and never replaces the PC's acknowledged base.
  await db.update(feeds).set({ nextAttemptAt: date(1000000) });
  await db.update(feeds).set({ nextAttemptAt: date(73000) }).where(eq(feeds.id, legacyId));
  const claim = await store.claim(scope.deviceId, date(73000));
  assert.equal(claim?.stream.id, legacyId);
  assert.equal(await store.publish(claim!, { payload: { ...quote("US500", 74000), bars: fallbackBars } }, date(74000)), true);
  const fallbackRow = await rawRead(legacyId);
  assert.equal(fallbackRow.fallbackHistory, true);
  assert.equal(fallbackRow.historyVersion, version);
  assert.equal((fallbackRow.payload as Record<string, unknown>).bars, undefined);
  assert.deepEqual((await read(legacyId)).payload && ((await read(legacyId)).payload as typeof legacy).bars, fallbackBars);
  // Two patches in one batch must retain the pending restore-to-acknowledged history.
  await store.broadcast(scope, [delta(75000), delta(76000)], date(76000));
  assert.deepEqual(((await read(legacyId)).payload as typeof legacy).bars, legacyBars);
  assert.equal((await rawRead(legacyId)).fallbackHistory, false);
  assert.equal((await rawRead(legacyId)).receivedAt?.getTime(), at + 76000);

  // A stale collector failure cannot erase a newer direct publication.
  await db.update(feeds).set({ nextAttemptAt: date(77000) }).where(eq(feeds.id, legacyId));
  const lateClaim = await store.claim(scope.deviceId, date(77000));
  assert.ok(lateClaim);
  await store.broadcast(scope, [delta(78000)], date(78000));
  assert.equal(await store.publish(lateClaim, { error: "late collector failure" }, date(79000)), false);
  assert.equal((await rawRead(legacyId)).lastError, null);

  // Incorrect history versions fail closed and never replace the stored history.
  await store.broadcast(scope, [delta(80000, "b".repeat(64))], date(80000));
  assert.match((await rawRead(legacyId)).lastError!, /ripubblicare/);
  assert.equal((await rawRead(legacyId)).historyVersion, version);
  await store.broadcast(scope, [delta(81000)], date(81000));
  assert.equal((await rawRead(legacyId)).lastError, null);

  // Realistic heavy native history: quote-only batches neither serialize nor
  // rewrite its TOAST chunks. This is the actual persistence path, not a mock.
  const heavyBars = { m1: Array.from({ length: 3000 }, (_, i) => ({
    time: nativeTime(at - (3000 - i) * 60000),
    open: 5000 + Math.sin(i) * 30, high: 5050 + Math.cos(i) * 30,
    low: 4950 + Math.sin(i * 3) * 30, close: 5000 + Math.cos(i * 7) * 30,
  })) };
  await store.broadcast(scope, [{
    streamId: legacyId, historyVersion: version, payload: { ...quote("US500", 82000), bars: heavyBars },
  }], date(82000));
  const toastTable = (await pool.query(`SELECT reltoastrelid::regclass::text AS name
    FROM pg_class WHERE oid='mt5_shared_market_feeds'::regclass`)).rows[0].name;
  assert.match(toastTable, /^pg_toast\.pg_toast_\d+$/);
  const toastChunks = async () => (await pool.query(`SELECT chunk_id::text, chunk_seq, xmin::text
    FROM ${toastTable} ORDER BY chunk_id, chunk_seq`)).rows;
  const toastBefore = await toastChunks();
  assert.ok(toastBefore.length > 10, "fixture history really is stored out of line");
  const inputBytes = Buffer.byteLength(JSON.stringify(heavyBars));
  for (let i = 0; i < 20; i++) {
    const ms = 83000 + i * 100;
    const metrics = await new SharedMarketFeedStore().broadcast(scope, [delta(ms)], date(ms));
    assert.equal(metrics?.historyUpdates, 0);
    assert.ok(metrics!.storageBytes < 2000, "quote UPDATE input remains small regardless of history size");
    const raw = await rawRead(legacyId);
    assert.ok(Buffer.byteLength(JSON.stringify(raw.payload)) < 1000);
    assert.equal((raw.payload as Record<string, unknown>).observedAt, date(ms).toISOString());
  }
  assert.deepEqual(await toastChunks(), toastBefore, "quote patches reuse the unchanged physical history chunks");
  const consumed = store.sample(await rawRead(legacyId), date(84900)) as ReturnType<typeof quote>;
  assert.deepEqual(consumed.bars, heavyBars);
  assert.equal(consumed.observedAt, date(84900).toISOString());
  const lastRaw = await rawRead(legacyId);
  assert.throws(() => store.sample(lastRaw, date(95000)), /10 secondi/);

  // All seven market channels, twenty consumers and a publication in flight.
  await Promise.all(paths.map(path => store.subscribe(scope, path, date(85000))));
  await store.broadcast(scope, channels.map((_, index) => ({
    ...full(index, 86000), payload: { ...(full(index, 86000).payload as object), bars: heavyBars },
  })), date(86000));
  const loadedToast = await toastChunks();
  for (let batch = 0; batch < 5; batch++) {
    const ms = 87000 + batch * 1000;
    const updates = channels.map((channel, index) => {
      const { bars: _ignored, ...payload } = full(index, ms).payload as ReturnType<typeof quote>;
      return { streamId: channel.id, baseHistoryVersion: version, payload };
    });
    const [metrics] = await Promise.all([
      new SharedMarketFeedStore().broadcast(scope, updates, date(ms)),
      ...Array.from({ length: 20 }, async (_, reader) => {
        const index = reader % channels.length;
        const stream = await new SharedMarketFeedStore().subscribe(scope, paths[index]!, date(ms));
        const sample = store.sample(stream, date(ms)) as ReturnType<typeof quote>;
        assert.equal(sample.brokerSymbol,
          new URLSearchParams(paths[index]!.split("?")[1]).get("brokerSymbol"));
        assert.ok(Date.parse(sample.observedAt) >= at + 86000);
        assert.ok(Date.parse(sample.observedAt) <= at + ms);
        assert.deepEqual(sample.bars, heavyBars);
      }),
    ]);
    assert.equal(metrics?.historyUpdates, 0);
    assert.ok(metrics!.storageBytes < 14000, "all seven channels stay small with concurrent readers");
  }
  assert.deepEqual(await toastChunks(), loadedToast);
  // Rolling deployment: an old instance can briefly publish a legacy full payload
  // while new columns already contain another snapshot. Never mix the histories.
  const rollingVersion = "c".repeat(64);
  const rollingLegacy = { ...quote("US500", 92000), bars: legacyBars, broadcastHistoryVersion: rollingVersion };
  await db.update(feeds).set({ payload: rollingLegacy, receivedAt: date(92000) }).where(eq(feeds.id, legacyId));
  assert.deepEqual((store.sample(await rawRead(legacyId), date(92000)) as typeof rollingLegacy).bars, legacyBars);
  assert.equal((await store.broadcastStreams(scope, date(92000))).find(s => s.streamId === legacyId)?.historyVersion, rollingVersion);
  await store.broadcast(scope, [delta(93000, rollingVersion)], date(93000));
  assert.deepEqual(((await read(legacyId)).payload as typeof rollingLegacy).bars, legacyBars);
  assert.equal((await rawRead(legacyId)).historyVersion, rollingVersion);
  // Recovery remains available after actual publisher silence; another good
  // publication renews its grace period without refreshing any source clocks.
  await db.update(feeds).set({ nextAttemptAt: date(1000000) });
  await store.broadcast(scope, [delta(100000, rollingVersion)], date(100000));
  assert.equal(await store.claim(scope.deviceId, date(129999)), undefined);
  const silenceClaim = await store.claim(scope.deviceId, date(130000));
  assert.equal(silenceClaim?.stream.id, legacyId);
  assert.equal(await store.publish(silenceClaim!, { payload: quote("US500", 130001) }, date(130001)), true);
  assert.equal((await rawRead(legacyId)).nextAttemptAt.getTime(), at + 131001,
    "legacy queue recovery cadence stays unchanged");
  await store.broadcast(scope, [delta(130002, rollingVersion)], date(130002));
  assert.equal((await rawRead(legacyId)).nextAttemptAt.getTime(), at + 160002);
  console.log(`Separated history: ${inputBytes} bytes; quote-only storage input <2000 bytes; unchanged TOAST chunks over 20 updates`);
  console.log("Axi batch preservation passed");
} finally {
  await pool.end();
}
