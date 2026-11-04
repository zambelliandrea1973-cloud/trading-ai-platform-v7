import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, pool, mt5OutboundDevicesTable as devices, mt5SharedMarketFeedsTable as feeds } from "@workspace/db";
import { SharedMarketFeedStore } from "../src/lib/shared-market-feed-store";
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
const read = async (id: string) => (await db.select().from(feeds).where(eq(feeds.id, id)))[0]!;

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
  console.log("Axi batch preservation passed");
} finally {
  await pool.end();
}
