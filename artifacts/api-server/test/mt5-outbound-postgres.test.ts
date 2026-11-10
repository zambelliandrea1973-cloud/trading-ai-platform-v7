import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { db, mt5OutboundCommandsTable, mt5OutboundDevicesTable, mt5OutboundPairingsTable, mt5ReadVerificationsTable } from "@workspace/db";
import { PostgresMt5OutboundStore } from "../src/lib/broker/outbound-postgres-store";
import { Mt5OutboundService } from "../src/lib/broker/outbound-store";
import express from "express";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import expectedRelease from "../src/lib/broker/bridge-release.json";
import { createMt5OutboundRouter, createMt5OutboundMachineRouter } from "../src/routes/mt5-outbound";
import { GetMt5OutboundDeviceStatusResponse } from "@workspace/api-zod";
import { hashOutboundResult, hashSecret } from "../src/lib/broker/outbound-contract";

test("background retention skips locked inactive PCs, bounds batches and preserves live ACK windows", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const ids = [randomUUID(), randomUUID()];
  const now = new Date(), old = new Date(now.getTime() - 7_200_000);
  const future = new Date(now.getTime() + 60_000);
  const store = new PostgresMt5OutboundStore();
  const lockedId = randomUUID(), ackId = randomUUID(), leaseId = randomUUID();
  const recentId = randomUUID(), boundaryId = randomUUID();
  let release: (() => void) | undefined;
  let holder: Promise<unknown> | undefined;
  try {
    await db.insert(mt5OutboundDevicesTable).values(ids.map(id => ({
      id, clerkUserId: `retention-fixture-${id}`, tokenHash: "fixture", status: "paired",
    })));
    const row = (id: string, status: string, createdAt = old) => ({
      id, deviceId: ids[1]!, path: "health", status, createdAt,
      expiresAt: old, callerDeadlineAt: old,
    });
    await db.insert(mt5OutboundCommandsTable).values([
      ...["queued", "claimed", "expired", "completed"].map(status => row(randomUUID(), status)),
      row(lockedId, "expired"),
      { ...row(ackId, "completed"), resultCollectionUntil: future,
        claimTokenHash: hashSecret("test-claim"), responseHash: hashOutboundResult(200, { ok: true }) },
      { ...row(leaseId, "claimed"), resultCollectionUntil: future },
      row(recentId, "completed", now),
      row(boundaryId, "expired", new Date(now.getTime() - 3_600_000)),
    ]);
    const gate = new Promise<void>(resolve => { release = resolve; });
    let ready!: () => void;
    const locked = new Promise<void>(resolve => { ready = resolve; });
    holder = db.transaction(async tx => {
      await tx.execute(sql`SELECT id FROM mt5_outbound_commands WHERE id = ${lockedId} FOR UPDATE`);
      ready();
      await gate;
    });
    await locked;
    const run = async () => {
      const [deleted, command] = await Promise.all([
        store.cleanupRetainedCommands(now, 2),
        store.enqueue(ids[0]!, "health", new Date(now.getTime() + 10000), now),
      ]);
      assert.equal(deleted, 2, "cleanup processes at most the requested batch");
      assert.equal((await store.claimNext(ids[0]!, now))?.id, command.id,
        "the active PC can enqueue and claim while the inactive PC holds a row lock");
      assert.equal(await store.cleanupRetainedCommands(now, 2), 2);
    };
    // The lock remains held until after these assertions: a blocking cleanup
    // cannot pass by merely waiting for the test to release it.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([run(), new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("Retention delayed active reads")), 2000);
      })]);
    } finally { clearTimeout(deadline); }
    assert.deepEqual(await store.complete(ids[1]!, ackId, "test-claim", 200, { ok: true }, now),
      { state: "duplicate", late: false });
    for (const id of [lockedId, ackId, leaseId, recentId, boundaryId]) {
      assert.ok(await store.getCommand(id), `protected row ${id} must survive`);
    }
    release!();
    await holder;
    assert.equal(await store.cleanupRetainedCommands(now, 100), 1, "previously locked row is retried later");
    assert.equal(await store.getCommand(lockedId), undefined);
    assert.equal(await store.cleanupRetainedCommands(new Date(future.getTime() + 1), 100), 3,
      "expired collection windows and the elapsed retention boundary become eligible");
    assert.ok(await store.getCommand(recentId));
  } finally {
    release?.();
    await holder;
    await db.delete(mt5OutboundCommandsTable).where(inArray(mt5OutboundCommandsTable.deviceId, ids));
    await db.delete(mt5OutboundDevicesTable).where(inArray(mt5OutboundDevicesTable.id, ids));
  }
});

test("PostgreSQL leases replay all four documented queue timings and atomically deduplicate ACKs", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const deviceId = randomUUID();
  const owner = `lease-fixture-${deviceId}`;
  const store = new PostgresMt5OutboundStore();
  const peer = new PostgresMt5OutboundStore();
  const base = new Date();
  try {
    await db.insert(mt5OutboundDevicesTable).values({
      id: deviceId, clerkUserId: owner, tokenHash: "isolated-fixture", status: "paired",
    });
    for (const [endpoint, queueMs] of [
      ["account", 8950], ["health", 9713], ["health", 9854], ["account", 8595],
    ] as const) {
      const expiry = new Date(base.getTime() + 10000);
      const queued = await store.enqueue(deviceId, endpoint, expiry, base, expiry);
      const now = new Date(base.getTime() + queueMs);
      const claims = await Promise.all([store.claimNext(deviceId, now), peer.claimNext(deviceId, now)]);
      const claimed = claims.filter(Boolean);
      assert.equal(claimed.length, 1, "concurrent clients must not receive the same command");
      const command = claimed[0]!;
      assert.equal(command.id, queued.id);
      assert.ok(command.queueMs! >= queueMs);
      assert.ok(command.claimDatabaseMs! >= 0);
      await store.expireCommand(command.id, new Date(base.getTime() + 10001));
      assert.equal((await store.getCommand(command.id))?.status, "claimed");
      assert.equal((await store.getCommand(command.id))?.expiresAt.getTime(), expiry.getTime());
      const body = { b: { value: 2 }, a: 1 };
      const receivedAt = new Date(base.getTime() + 10020);
      const receipts = await Promise.all([
        store.complete(deviceId, command.id, command.claimToken!, 200, body, receivedAt),
        peer.complete(deviceId, command.id, command.claimToken!, 200, { a: 1, b: { value: 2 } }, receivedAt),
      ]);
      assert.deepEqual(receipts.map(value => typeof value === "string" ? value : value.state).sort(),
        ["completed", "duplicate"]);
      assert.ok(receipts.every(value => typeof value !== "string" && value.late));
      const afterLease = new Date(command.resultCollectionUntil!.getTime() + 1);
      assert.deepEqual(await store.complete(deviceId, command.id, command.claimToken!, 200, body, afterLease),
        { state: "duplicate", late: true });
      assert.equal(await store.complete(deviceId, command.id, command.claimToken!, 503, body, afterLease),
        "result-conflict");
      assert.equal(await store.complete(deviceId, command.id, "x".repeat(43), 200, body, receivedAt),
        "not-claimed");
      assert.equal(await store.complete("other-device", command.id, command.claimToken!, 200, body, receivedAt),
        "not-claimed");
      const saved = await store.getCommand(command.id);
      assert.equal(saved?.resultLate, true);
      assert.deepEqual(saved?.body, body);
    }
    const expiry = new Date(base.getTime() - 1);
    const stale = await store.enqueue(deviceId, "health", expiry,
      new Date(base.getTime() - 10001), expiry);
    assert.equal(await store.claimNext(deviceId, base), undefined);
    const saved = await store.getCommand(stale.id);
    assert.equal(saved?.status, "expired");
    assert.equal(saved?.claimedAt, null);
    assert.equal(saved?.expiresAt.getTime(), expiry.getTime());
    const unreturned = await store.enqueue(deviceId, "health",
      new Date(base.getTime() + 10000), base);
    const outstanding = (await store.claimNext(deviceId, base))!;
    const pastCollection = new Date(outstanding.resultCollectionUntil!.getTime() + 1);
    assert.equal(await store.complete(deviceId, unreturned.id, outstanding.claimToken!,
      200, { sample: "too-late-for-first-delivery" }, pastCollection), "expired");
    assert.equal((await store.getCommand(unreturned.id))?.body, undefined);
    assert.equal(await store.claimNext(deviceId, pastCollection), undefined,
      "an expired lease is never requeued for execution");
    assert.equal((await store.listDevices(owner))[0]?.terminal?.status, "UNKNOWN",
      "late health receipts are never fresh terminal evidence");
  } finally {
    await db.delete(mt5OutboundCommandsTable).where(eq(mt5OutboundCommandsTable.deviceId, deviceId));
    await db.delete(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, deviceId));
  }
});

test("database lock delays do not reject an in-lease receipt or make it fresh", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const deviceId = randomUUID();
  const store = new PostgresMt5OutboundStore();
  let release!: () => void;
  let locked!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const acquired = new Promise<void>(resolve => { locked = resolve; });
  let holder: Promise<unknown> | undefined;
  try {
    await db.insert(mt5OutboundDevicesTable).values({
      id: deviceId, clerkUserId: `db-delay-${deviceId}`, tokenHash: "isolated-fixture", status: "paired",
    });
    const queued = await store.enqueue(deviceId, "health", new Date(Date.now() + 10000), new Date());
    const claim = (await store.claimNext(deviceId, new Date()))!;
    const admissionDeadline = new Date(Date.now() + 150);
    await db.update(mt5OutboundCommandsTable).set({
      callerDeadlineAt: admissionDeadline, resultCollectionUntil: admissionDeadline,
    }).where(eq(mt5OutboundCommandsTable.id, queued.id));
    holder = db.transaction(async tx => {
      await tx.execute(sql`SELECT id FROM ${mt5OutboundCommandsTable}
        WHERE id = ${queued.id} FOR UPDATE`);
      locked();
      await gate;
    });
    await acquired;
    const receivedAt = new Date();
    // The first request reaches complete before its deadline, but waits on the row.
    const receipt = store.complete(deviceId, claim.id, claim.claimToken!, 200,
      { heartbeatAt: receivedAt.toISOString() }, receivedAt);
    await new Promise(resolve => setTimeout(resolve, 220));
    release();
    await holder;
    assert.deepEqual(await receipt, { state: "completed", late: true });
    const [record] = await db.select().from(mt5OutboundCommandsTable)
      .where(eq(mt5OutboundCommandsTable.id, queued.id));
    assert.equal(record!.resultReceivedAt!.getTime(), receivedAt.getTime());
    assert.ok(record!.completedAt!.getTime() - record!.resultReceivedAt!.getTime() >= 200);
  } finally {
    release?.();
    await holder;
    await db.delete(mt5OutboundCommandsTable).where(eq(mt5OutboundCommandsTable.deviceId, deviceId));
    await db.delete(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, deviceId));
  }
});

test("old requests on another PC cannot block enqueue or be cleaned by the active PC", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const ids = [randomUUID(), randomUUID()];
  const now = new Date();
  const old = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const store = new PostgresMt5OutboundStore();
  let release: (() => void) | undefined;
  let holder: Promise<unknown> | undefined;
  let pending: Promise<unknown> | undefined;
  try {
    await db.insert(mt5OutboundDevicesTable).values(ids.map(id => ({
      id, clerkUserId: `scope-fixture-${id}`, tokenHash: "isolated-fixture", status: "paired",
    })));
    await db.insert(mt5OutboundCommandsTable).values(
      ids.flatMap(deviceId => ["queued", "claimed", "completed"].map(status => ({
        id: randomUUID(), deviceId, path: "health", status, createdAt: old,
        expiresAt: old, callerDeadlineAt: old,
        ...(status === "claimed" ? { claimedAt: old, resultCollectionUntil: old } : {}),
      }))),
    );
    const gate = new Promise<void>(resolve => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    holder = db.transaction(async tx => {
      await tx.execute(sql`SELECT id FROM mt5_outbound_commands WHERE device_id = ${ids[1]} FOR UPDATE`);
      locked();
      await gate;
    });
    await ready;
    pending = store.enqueue(ids[0]!, "berto/state", new Date(now.getTime() + 10000), now,
      new Date(now.getTime() + 10000), 10000);
    const outcome = await Promise.race([
      pending.then(() => "enqueued"),
      new Promise<string>(resolve => setTimeout(() => resolve("blocked-by-foreign-pc"), 1500)),
    ]);
    release!();
    await holder;
    await pending;
    assert.equal(outcome, "enqueued");
    const foreign = await db.select().from(mt5OutboundCommandsTable)
      .where(eq(mt5OutboundCommandsTable.deviceId, ids[1]!));
    assert.deepEqual(foreign.map(row => row.status).sort(), ["claimed", "completed", "queued"],
      "enqueue must not inspect/update/delete another PC's stale rows");
    const own = await db.select().from(mt5OutboundCommandsTable)
      .where(eq(mt5OutboundCommandsTable.deviceId, ids[0]!));
    assert.equal(own.length, 4, "enqueue leaves retention to the separate background worker");
    assert.ok(own.some(row => row.path === "berto/state" && row.status === "queued"));
  } finally {
    release?.();
    await holder;
    await pending;
    await db.delete(mt5OutboundCommandsTable).where(inArray(mt5OutboundCommandsTable.deviceId, ids));
    await db.delete(mt5OutboundDevicesTable).where(inArray(mt5OutboundDevicesTable.id, ids));
  }
});

test("independent API stores atomically share only identical queued reads with the original deadline", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const stores = [new PostgresMt5OutboundStore(), new PostgresMt5OutboundStore()];
  const now = new Date();
  const ids = [randomUUID(), randomUUID()];
  const path = "simulation/market-data?symbol=US500&brokerSymbol=US500";
  const enqueue = (store: PostgresMt5OutboundStore, device = ids[0]!, p = path,
    budget = 10000, at = now) =>
    store.enqueue(device, p, new Date(at.getTime() + budget), at,
      new Date(at.getTime() + budget), budget);
  try {
    await db.insert(mt5OutboundDevicesTable).values(ids.map(id => ({
      id, clerkUserId: `dedupe-fixture-${id}`, tokenHash: "isolated-no-real-client", status: "paired",
    })));
    const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => enqueue(stores[i % 2]!)));
    assert.equal(new Set(burst.map(command => command.id)).size, 1);
    const first = burst[0]!;
    const later = await enqueue(stores[1]!, ids[0], path, 10000, new Date(now.getTime() + 900));
    assert.equal(later.id, first.id);
    assert.equal(later.expiresAt.getTime(), now.getTime() + 10000);
    const isolated = await Promise.all([
      enqueue(stores[0]!, ids[1]),
      enqueue(stores[0]!, ids[0], `${path}&extra=1`),
      enqueue(stores[0]!, ids[0], path, 9000),
    ]);
    assert.equal(new Set([first.id, ...isolated.map(command => command.id)]).size, 4);
    await db.update(mt5OutboundCommandsTable).set({ status: "claimed", claimedAt: now })
      .where(eq(mt5OutboundCommandsTable.id, first.id));
    const afterDispatch = await enqueue(stores[1]!);
    assert.notEqual(afterDispatch.id, first.id);
    await db.update(mt5OutboundCommandsTable).set({ status: "completed", completedAt: now,
      responseStatusCode: 200, responseBody: { sample: "must-not-be-cached" } })
      .where(eq(mt5OutboundCommandsTable.id, afterDispatch.id));
    const afterCompletion = await enqueue(stores[0]!);
    assert.notEqual(afterCompletion.id, afterDispatch.id);
    const afterExpiry = await enqueue(stores[1]!, ids[0], path, 10000,
      new Date(now.getTime() + 10001));
    assert.notEqual(afterExpiry.id, afterCompletion.id);
    await assert.rejects(enqueue(stores[0]!, ids[0], "berto/execute?intent=test"), /Invalid queued-read/);
  } finally {
    await db.delete(mt5OutboundCommandsTable).where(inArray(mt5OutboundCommandsTable.deviceId, ids));
    await db.delete(mt5OutboundDevicesTable).where(inArray(mt5OutboundDevicesTable.id, ids));
  }
});

test("execution and safety precede young simulation reads without changing expiry, ownership or FIFO within a class", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const store = new PostgresMt5OutboundStore();
  const now = new Date();
  const deviceIds = [randomUUID(), randomUUID()];
  const seed = async (deviceId: string, path: string, age: number, expired = false) => {
    const id = randomUUID();
    await db.insert(mt5OutboundCommandsTable).values({
      id, deviceId, path, status: "queued", createdAt: new Date(now.getTime() - age),
      expiresAt: new Date(now.getTime() + (expired ? -1 : 10_000)),
    });
    return id;
  };
  try {
    await db.insert(mt5OutboundDevicesTable).values(deviceIds.map(id => ({
      id, clerkUserId: `queue-fixture-${id}`, tokenHash: "isolated-fixture-no-client",
      status: "paired", pairedAt: now,
    })));
    const background1 = await seed(deviceIds[0]!, "simulation/market-data?symbol=US500", 500);
    const background2 = await seed(deviceIds[0]!, "simulation/inventory", 400);
    const health = await seed(deviceIds[0]!, "health", 3000);
    const rates = await seed(deviceIds[0]!, "rates?symbol=US500", 2000);
    // Never dispatched to a real client: the fixture only tests queue ordering.
    const execution = await seed(deviceIds[0]!, "berto/execute?intent=isolated-fixture", 1000);
    const expired = await seed(deviceIds[0]!, "health", 6000, true);
    const foreign = await seed(deviceIds[1]!, "health", 7000);
    for (const expected of [execution, health, rates, background1, background2]) {
      const claimed = await store.claimNext(deviceIds[0]!, now);
      assert.equal(claimed?.id, expected);
      assert.equal(claimed?.expiresAt.getTime(), now.getTime() + 10_000);
      assert.equal((await store.getCommand(expected))?.status, "claimed");
    }
    assert.equal(await store.claimNext(deviceIds[0]!, now), undefined);
    assert.equal((await store.getCommand(expired))?.status, "expired");
    assert.equal((await store.getCommand(foreign))?.status, "queued");
    const concurrent = [await seed(deviceIds[0]!, "health", 200),
      await seed(deviceIds[0]!, "berto/state", 100)];
    const claims = await Promise.all([store.claimNext(deviceIds[0]!, now), store.claimNext(deviceIds[0]!, now)]);
    assert.deepEqual(new Set(claims.map(command => command?.id)), new Set(concurrent));
  } finally {
    await db.delete(mt5OutboundCommandsTable).where(inArray(mt5OutboundCommandsTable.deviceId, deviceIds));
    await db.delete(mt5OutboundDevicesTable).where(inArray(mt5OutboundDevicesTable.id, deviceIds));
  }
});

test("aged common reads get a turn under ordinary polling while execution and native safety keep priority", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const store = new PostgresMt5OutboundStore();
  const device = randomUUID(), now = new Date(), deadline = new Date(now.getTime() + 10000);
  const seed = async (path: string, age: number) => {
    const id = randomUUID();
    await db.insert(mt5OutboundCommandsTable).values({ id, deviceId: device, path,
      status: "queued", createdAt: new Date(now.getTime() - age), expiresAt: deadline });
    return id;
  };
  try {
    await db.insert(mt5OutboundDevicesTable).values({ id: device, clerkUserId: `fair-queue-${device}`,
      tokenHash: "fixture-no-client", status: "paired" });
    const common = await seed("simulation/market-data?symbol=US500&brokerSymbol=US500", 3000);
    const stats = await seed("simulation/statistical-data?symbol=NASDAQ&brokerSymbol=USTECH", 3000);
    const young = await seed("simulation/inventory", 2999);
    const ordinary = await seed("health", 6000);
    const rates = await seed("rates?symbol=US500", 5000);
    const state = await seed("berto/state", 1000);
    const positions = await seed("positions", 900);
    const execution = await seed("berto/execute?intent=isolated-priority-fixture", 100);
    // Completed common samples are NOT a transport cache and are never claimed again.
    const completed = await seed("simulation/market-data?symbol=DAX", 9000);
    await db.update(mt5OutboundCommandsTable).set({ status: "completed", completedAt: now })
      .where(eq(mt5OutboundCommandsTable.id, completed));
    for (const expected of [execution, state, positions, stats, common, ordinary, rates, young]) {
      const claimed = await store.claimNext(device, now);
      assert.equal(claimed?.id, expected);
      assert.equal(claimed?.expiresAt.getTime(), deadline.getTime(), "Promotion never extends the stored deadline.");
    }
    // Simulate continuous ordinary arrivals while one common read ages.
    const start = new Date(now.getTime() + 20000);
    const persistent = await seed("simulation/market-data?symbol=GBPUSD", 0);
    await db.update(mt5OutboundCommandsTable).set({ createdAt: start,
      expiresAt: new Date(start.getTime() + 10000) }).where(eq(mt5OutboundCommandsTable.id, persistent));
    for (let second = 0; second <= 3; second++) {
      const native = await seed("quotes?symbols=US500", 0);
      const at = new Date(start.getTime() + second * 1000);
      await db.update(mt5OutboundCommandsTable).set({ createdAt: at, expiresAt: new Date(at.getTime() + 10000) })
        .where(eq(mt5OutboundCommandsTable.id, native));
      const claimed = await store.claimNext(device, at);
      assert.equal(claimed?.id, second === 3 ? persistent : native);
    }
    const saved = await store.getCommand(persistent);
    assert.equal(saved?.expiresAt.getTime(), start.getTime() + 10000);
  } finally {
    await db.delete(mt5OutboundCommandsTable).where(eq(mt5OutboundCommandsTable.deviceId, device));
    await db.delete(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, device));
  }
});

test("authenticated polling identifies MT5-down clients durably, isolates two owners and preserves legacy freshness", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const store = new PostgresMt5OutboundStore();
  let time = new Date();
  const service = new Mt5OutboundService(store, () => time);
  const owners = [`identity-a-${randomUUID()}`, `identity-b-${randomUUID()}`];
  const devices: { deviceId: string; token: string }[] = [];
  const identity = {
    bridgeRelease: expectedRelease.release, bridgeBuildId: expectedRelease.buildId,
    bridgeProtocol: expectedRelease.protocol, bridgeCapabilities: expectedRelease.capabilities,
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = req.header("x-test-owner") ?? null;
    const auth = Object.assign(() => ({
      tokenType: "session_token", userId, sessionClaims: userId ? { userId } : null,
      isAuthenticated: !!userId,
    }), { [Symbol.for("@clerk/express.auth")]: true });
    Object.defineProperty(req, "auth", { value: auth });
    next();
  });
  app.use("/api", createMt5OutboundMachineRouter({ service }));
  app.use("/api", createMt5OutboundRouter({ service }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/broker/mt5/outbound`;
  const poll = (deviceId: string, token: string, clientIdentity?: unknown) =>
    fetch(`${base}/poll`, { method: "POST", headers: {
      "content-type": "application/json", "x-mt5-device-token": token,
    }, body: JSON.stringify({ deviceId, ...(clientIdentity ? { clientIdentity } : {}) }) });
  const status = async (owner: string) => {
    const response = await fetch(`${base}/device-status`, { headers: { "x-test-owner": owner } });
    assert.equal(response.status, 200);
    const text = await response.text();
    for (const device of devices) assert.ok(!text.includes(device.token));
    assert.ok(!text.includes("private-secret"));
    assert.ok(!text.includes("tokenHash"));
    return GetMt5OutboundDeviceStatusResponse.parse(JSON.parse(text));
  };
  try {
    for (const owner of owners) {
      const pair = await service.createPairing(owner);
      devices.push(await service.enroll(pair.pairingCode));
    }
    const [a, b] = devices as [typeof devices[number], typeof devices[number]];
    assert.equal((await poll(a.deviceId, b.token, identity)).status, 401);
    assert.equal((await status(owners[0]!)).devices[0]?.installation?.status, "UNKNOWN");
    for (const invalid of [
      { ...identity, bridgeProtocol: 1.5 }, { ...identity, bridgeBuildId: "private-secret" },
      { ...identity, bridgeCapabilities: ["bad\nprivate-secret"] },
      { ...identity, bridgeCapabilities: Array(33).fill("readonly-v1") },
    ]) {
      const response = await poll(a.deviceId, a.token, invalid);
      assert.equal(response.status, 400);
      assert.ok(!(await response.text()).includes("private-secret"));
    }
    assert.equal((await poll(a.deviceId, a.token, {
      ...identity, token: "private-secret", config: { password: "private-secret" },
    })).status, 200);
    const [stored] = await db.select().from(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, a.deviceId));
    assert.deepEqual(stored!.clientIdentity, identity);
    const receivedAt = stored!.identityReceivedAt!.toISOString();
    assert.equal((await poll(b.deviceId, b.token)).status, 200); // legacy
    assert.equal((await status(owners[0]!)).devices[0]?.terminal?.status, "UNKNOWN");
    await db.insert(mt5ReadVerificationsTable).values({
      deviceId: a.deviceId, report: {
        deviceId: a.deviceId, checkedAt: new Date(time.getTime() - 1_000).toISOString(),
        reason: "verified", accountVerified: true, candlesVerified: true,
        clockAligned: true, candleCount: 10, latestClose: 6000,
        latestCandleAt: null, latestCandleAxiAt: null, latestCandleRomeAt: null,
        readOnly: true, liveEnabled: false,
      },
    });
    assert.equal((await status(owners[0]!)).devices[0]?.terminal?.status, "READS_AVAILABLE");
    // A real failed health command cannot erase the independently received identity.
    const health = await store.enqueue(a.deviceId, "health", new Date(time.getTime() + 15_000), time);
    const legacyPoll = await poll(a.deviceId, a.token);
    assert.equal(legacyPoll.status, 200);
    assert.deepEqual(await legacyPoll.json(), { commands: [] });
    assert.equal((await store.getCommand(health.id))?.status, "queued");
    const healthPoll = await poll(a.deviceId, a.token, identity);
    assert.equal(healthPoll.status, 200);
    const healthClaim = (await healthPoll.json() as { commands: { claimToken: string }[] }).commands[0]!;
    const resultInput = { deviceId: a.deviceId, commandId: health.id,
      claimToken: healthClaim.claimToken, statusCode: 503,
      body: { error: "MetaTrader 5 terminal initialization failed.", terminalState: "UNREACHABLE" } };
    const resultHeaders = {
      "content-type": "application/json", "x-mt5-device-token": a.token,
    };
    const failed = await fetch(`${base}/result`, { method: "POST", headers: resultHeaders,
      body: JSON.stringify(resultInput) });
    assert.equal(failed.status, 200);
    assert.deepEqual(await failed.json(), { accepted: true, duplicate: false, late: false });
    const replay = await fetch(`${base}/result`, { method: "POST", headers: resultHeaders,
      body: JSON.stringify(resultInput) });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { accepted: true, duplicate: true, late: false });
    const conflict = await fetch(`${base}/result`, { method: "POST", headers: resultHeaders,
      body: JSON.stringify({ ...resultInput, statusCode: 200 }) });
    assert.equal(conflict.status, 409);
    const ownerA = await status(owners[0]!);
    assert.equal(ownerA.devices.length, 1);
    assert.equal(ownerA.devices[0]?.deviceId, a.deviceId);
    assert.equal(ownerA.devices[0]?.installation?.status, "CURRENT");
    assert.equal(ownerA.devices[0]?.terminal?.status, "UNREACHABLE");
    assert.ok(!JSON.stringify(ownerA).includes(a.token));
    assert.ok(!JSON.stringify(ownerA).includes("private-secret"));
    assert.ok(!JSON.stringify(ownerA).includes("tokenHash"));
    const ownerB = await status(owners[1]!);
    assert.equal(ownerB.devices.length, 1);
    assert.equal(ownerB.devices[0]?.deviceId, b.deviceId);
    assert.equal(ownerB.devices[0]?.installation?.status, "UNKNOWN");
    assert.equal(ownerB.devices[0]?.terminal?.status, "UNKNOWN");
    const restarted = new Mt5OutboundService(new PostgresMt5OutboundStore());
    assert.equal((await restarted.listDevices(owners[0]!))[0]?.installation?.status, "CURRENT");
    assert.equal((await fetch(`${base}/device-status`)).status, 401);
    // Expire identity and terminal evidence, then legacy/new identity polling
    // must not silently revive the read proof.
    const old = new Date(Date.now() - 91_000);
    await db.update(mt5OutboundDevicesTable).set({ identityReceivedAt: old }).where(eq(mt5OutboundDevicesTable.id, a.deviceId));
    await db.update(mt5OutboundCommandsTable).set({ completedAt: old }).where(eq(mt5OutboundCommandsTable.id, health.id));
    await db.update(mt5ReadVerificationsTable).set({ report: null }).where(eq(mt5ReadVerificationsTable.deviceId, a.deviceId));
    time = new Date();
    assert.equal((await poll(a.deviceId, a.token)).status, 200);
    const stale = await status(owners[0]!);
    assert.equal(stale.devices[0]?.installation?.status, "UNKNOWN");
    assert.equal(stale.devices[0]?.installation?.checkedAt?.toISOString(), old.toISOString());
    assert.equal(stale.devices[0]?.terminal?.status, "UNKNOWN");
    assert.notEqual(receivedAt, old.toISOString());
    assert.equal((await poll(a.deviceId, a.token, identity)).status, 200);
    const refreshed = await status(owners[0]!);
    assert.equal(refreshed.devices[0]?.installation?.status, "CURRENT");
    assert.equal(refreshed.devices[0]?.terminal?.status, "UNKNOWN");
    assert.equal((await store.getDevice(a.deviceId))?.tokenHash, stored!.tokenHash);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const device of devices) {
      await db.delete(mt5ReadVerificationsTable).where(eq(mt5ReadVerificationsTable.deviceId, device.deviceId));
      await db.delete(mt5OutboundCommandsTable).where(eq(mt5OutboundCommandsTable.deviceId, device.deviceId));
      await db.delete(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, device.deviceId));
    }
    for (const owner of owners) await db.delete(mt5OutboundPairingsTable).where(eq(mt5OutboundPairingsTable.clerkUserId, owner));
  }
});

test("PostgreSQL enrollment and queue persist across independent service instances", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const owner = `mt5-outbound-test-${randomUUID()}`;
  const store = new PostgresMt5OutboundStore();
  const first = new Mt5OutboundService(store);
  const restarted = new Mt5OutboundService(new PostgresMt5OutboundStore());
  let deviceId: string | undefined;
  try {
    const pairing = await first.createPairing(owner, " PC lavoro ");
    await assert.rejects(() => first.createPairing(owner));
    const enrollmentAttempts = await Promise.allSettled([
      first.enroll(pairing.pairingCode), restarted.enroll(pairing.pairingCode),
    ]);
    const successes = enrollmentAttempts.filter((attempt) => attempt.status === "fulfilled");
    assert.equal(successes.length, 1);
    const enrollment = successes[0]!;
    assert.equal(enrollment.status, "fulfilled");
    if (enrollment.status !== "fulfilled") throw new Error("Enrollment failed.");
    deviceId = enrollment.value.deviceId;
    await restarted.authenticateDevice(deviceId, enrollment.value.token);
    assert.equal((await restarted.authenticateDevice(deviceId, enrollment.value.token)).displayName, "PC lavoro");
    assert.equal((await restarted.listDevices(owner))[0]?.displayName, "PC lavoro");
    await assert.rejects(() => restarted.authenticateDevice(deviceId!, "wrong-token"));
    assert.equal((await restarted.listDevices(owner)).length, 1);
    assert.equal((await restarted.listDevices(`other-${owner}`)).length, 0);
    // Exercise the real plain outbound path through persistence, then the
    // authenticated owner response (not just the identity classifier).
    const healthCommand = await store.enqueue(deviceId, "health", new Date(Date.now() + 10_000), new Date());
    const healthPoll = await restarted.poll(deviceId);
    assert.equal(healthPoll.commands[0]?.path, "health");
    await restarted.acceptResult({
      deviceId, commandId: healthCommand.id, claimToken: healthPoll.commands[0]!.claimToken!, statusCode: 200,
      body: { status: "healthy", bridgeRelease: expectedRelease.release,
        bridgeBuildId: expectedRelease.buildId, bridgeProtocol: expectedRelease.protocol,
        bridgeCapabilities: expectedRelease.capabilities, heartbeatAt: new Date().toISOString(),
        token: "private-test-only", config: "private-test-only" },
    });
    const app = express();
    app.use((req, _res, next) => {
      // Test authentication fixture only; production still uses Clerk.
      const userId = req.header("x-test-owner") ?? null;
      const auth = Object.assign(() => ({
        tokenType: "session_token", userId, sessionClaims: userId ? { userId } : null,
        isAuthenticated: !!userId,
      }), { [Symbol.for("@clerk/express.auth")]: true });
      Object.defineProperty(req, "auth", { value: auth });
      next();
    });
    app.use("/api", createMt5OutboundRouter({ store }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/broker/mt5/outbound/device-status`;
      const response = await fetch(url, { headers: { "x-test-owner": owner } });
      assert.equal(response.status, 200);
      const body = GetMt5OutboundDeviceStatusResponse.parse(await response.json());
      assert.equal(body.devices[0]?.installation?.status, "CURRENT");
      assert.equal(body.devices[0]?.installation?.installedBuildId, expectedRelease.buildId);
      assert.ok(!JSON.stringify(body).includes("private-test-only"));
      const other = await fetch(url, { headers: { "x-test-owner": `other-${owner}` } });
      assert.deepEqual(GetMt5OutboundDeviceStatusResponse.parse(await other.json()).devices, []);
      assert.equal((await fetch(url)).status, 401);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    const command = await store.enqueue(deviceId, "account", new Date(Date.now() + 10_000), new Date());
    const polls = await Promise.all([first.poll(deviceId), restarted.poll(deviceId)]);
    assert.equal(polls.reduce((sum, poll) => sum + poll.commands.length, 0), 1);
    const account = { account: { externalAccountId: "fake-demo-only", currency: "EUR" } };
    const claimToken = polls.flatMap(poll => poll.commands)[0]!.claimToken!;
    await restarted.acceptResult({ deviceId, commandId: command.id, claimToken, statusCode: 200, body: account });
    assert.deepEqual((await store.getCommand(command.id))?.body, account);
    assert.deepEqual(await first.acceptResult({
      deviceId: deviceId!, commandId: command.id, claimToken, statusCode: 200, body: account,
    }), { duplicate: true, late: false });
    const switched = await store.enqueue(deviceId, "account", new Date(Date.now() + 10_000), new Date());
    const switchedClaim = (await restarted.poll(deviceId)).commands[0]!;
    await assert.rejects(() => restarted.acceptResult({
      deviceId: deviceId!, commandId: switched.id, claimToken: switchedClaim.claimToken!, statusCode: 200,
      body: { account: { externalAccountId: "changed-fake-account" } },
    }));
    await assert.rejects(() => first.request(deviceId!, "demo/orders", 100));
  } finally {
    if (deviceId) {
      await db.delete(mt5OutboundCommandsTable).where(eq(mt5OutboundCommandsTable.deviceId, deviceId));
      await db.delete(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, deviceId));
    }
    await db.delete(mt5OutboundPairingsTable).where(eq(mt5OutboundPairingsTable.clerkUserId, owner));
  }
});