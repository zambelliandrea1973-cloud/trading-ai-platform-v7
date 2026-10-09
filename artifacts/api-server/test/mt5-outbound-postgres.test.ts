import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq } from "drizzle-orm";
import { db, mt5OutboundCommandsTable, mt5OutboundDevicesTable, mt5OutboundPairingsTable } from "@workspace/db";
import { PostgresMt5OutboundStore } from "../src/lib/broker/outbound-postgres-store";
import { Mt5OutboundService } from "../src/lib/broker/outbound-store";
import express from "express";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import expectedRelease from "../src/lib/broker/bridge-release.json";
import { createMt5OutboundRouter } from "../src/routes/mt5-outbound";
import { GetMt5OutboundDeviceStatusResponse } from "@workspace/api-zod";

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