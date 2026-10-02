import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq } from "drizzle-orm";
import { db, mt5OutboundCommandsTable, mt5OutboundDevicesTable, mt5OutboundPairingsTable } from "@workspace/db";
import { PostgresMt5OutboundStore } from "../src/lib/broker/outbound-postgres-store";
import { Mt5OutboundService } from "../src/lib/broker/outbound-store";

test("PostgreSQL enrollment and queue persist across independent service instances", {
  skip: process.env.MT5_OUTBOUND_POSTGRES_TEST !== "true",
}, async () => {
  const owner = `mt5-outbound-test-${randomUUID()}`;
  const store = new PostgresMt5OutboundStore();
  const first = new Mt5OutboundService(store);
  const restarted = new Mt5OutboundService(new PostgresMt5OutboundStore());
  let deviceId: string | undefined;
  try {
    const pairing = await first.createPairing(owner);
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
    await assert.rejects(() => restarted.authenticateDevice(deviceId!, "wrong-token"));
    assert.equal((await restarted.listDevices(owner)).length, 1);
    assert.equal((await restarted.listDevices(`other-${owner}`)).length, 0);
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