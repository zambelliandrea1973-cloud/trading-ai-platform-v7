import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, mt5OutboundCommandsTable, mt5OutboundDevicesTable, mt5OutboundPairingsTable, mt5ReadVerificationsTable } from "@workspace/db";
import { PostgresMt5OutboundStore } from "../src/lib/broker/outbound-postgres-store";
import { Mt5OutboundService } from "../src/lib/broker/outbound-store";
import express from "express";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import expectedRelease from "../src/lib/broker/bridge-release.json";
import { createMt5OutboundRouter, createMt5OutboundMachineRouter } from "../src/routes/mt5-outbound";
import { GetMt5OutboundDeviceStatusResponse } from "@workspace/api-zod";

test("independent API stores atomically share only identical queued reads with the original deadline", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const stores = [new PostgresMt5OutboundStore(), new PostgresMt5OutboundStore()];
  const now = new Date();
  const ids = [randomUUID(), randomUUID()];
  const path = "simulation/market-data?symbol=US500&brokerSymbol=US500";
  const enqueue = (store: PostgresMt5OutboundStore, device = ids[0]!, p = path,
    budget = 10000, at = now) =>
    store.enqueue(device, p, new Date(at.getTime() + budget), at, budget);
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
    const aged = [common, stats].sort();
    for (const expected of [execution, state, positions, ...aged, ordinary, rates, young]) {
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
    assert.equal((await poll(a.deviceId, a.token, identity)).status, 200);
    const failed = await fetch(`${base}/result`, { method: "POST", headers: {
      "content-type": "application/json", "x-mt5-device-token": a.token,
    }, body: JSON.stringify({ deviceId: a.deviceId, commandId: health.id, statusCode: 503,
      body: { error: "MetaTrader 5 terminal initialization failed.", terminalState: "UNREACHABLE" } }) });
    assert.equal(failed.status, 200);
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
      deviceId, commandId: healthCommand.id, statusCode: 200,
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
    await restarted.acceptResult({ deviceId, commandId: command.id, statusCode: 200, body: account });
    assert.deepEqual((await store.getCommand(command.id))?.body, account);
    await assert.rejects(() => first.acceptResult({ deviceId: deviceId!, commandId: command.id, statusCode: 200, body: account }));
    const switched = await store.enqueue(deviceId, "account", new Date(Date.now() + 10_000), new Date());
    await restarted.poll(deviceId);
    await assert.rejects(() => restarted.acceptResult({
      deviceId: deviceId!, commandId: switched.id, statusCode: 200,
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