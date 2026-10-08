import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, mt5OutboundDevicesTable as devices, mt5ExecutionSelectionsTable as selections,
  bertoDemoRunsTable as runs } from "@workspace/db";
import { renameOwnerDevice, resolveOwnerExecutionDevice, selectOwnerExecutionDevice } from "../src/lib/broker/execution-device";

test("manual PC selection persists, scopes owners, refuses live/active/dirty/changed accounts and never starts BERTO",
  { skip: process.env.MT5_EXECUTION_POSTGRES_TEST !== "true" }, async () => {
    const userId = `pc-test-${randomUUID()}`;
    const laptop = randomUUID(), desktop = randomUUID();
    const account = { accountEnvironment: "DEMO", accountIdentityVerified: true,
      terminalType: "MT5", externalAccountId: "999991" };
    const reads = {
      account: async () => account,
      nativeState: async () => ({ accountId: "999991", environment: "DEMO",
        observedAt: new Date().toISOString(), orders: [], positions: [] }),
    };
    try {
      await db.insert(devices).values([laptop, desktop].map(id => ({
        id, clerkUserId: userId, tokenHash: "test-fixture-not-an-authentication-token",
        lastSeenAt: new Date(), status: "paired",
      })));
      assert.equal(await resolveOwnerExecutionDevice(userId), undefined);
      assert.equal(await renameOwnerDevice("foreign-user", laptop, "Wrong"), undefined);
      assert.equal((await renameOwnerDevice(userId, laptop, " Portatile casa "))?.displayName, "Portatile casa");
      await assert.rejects(selectOwnerExecutionDevice("foreign-user", laptop, reads));
      await assert.rejects(selectOwnerExecutionDevice(userId, desktop, {
        account: async () => ({ ...account, accountEnvironment: "REAL" }),
      }));
      assert.equal(await resolveOwnerExecutionDevice(userId), undefined);
      await selectOwnerExecutionDevice(userId, laptop, reads);
      assert.equal((await resolveOwnerExecutionDevice(userId))?.deviceId, laptop);
      assert.equal((await db.select().from(runs).where(eq(runs.userId, userId))).length, 0);
      await db.insert(runs).values({ userId, deviceId: laptop, accountId: "999991",
        activatedAt: new Date(), enabled: true, state: { phase: "MONITORING" } });
      await assert.rejects(selectOwnerExecutionDevice(userId, desktop, reads), /pausa/);
      await db.update(runs).set({ enabled: false, state: { phase: "PAUSED" } }).where(eq(runs.userId, userId));
      await assert.rejects(selectOwnerExecutionDevice(userId, desktop, {
        ...reads, nativeState: async () => ({ accountId: "999991", environment: "DEMO",
          observedAt: new Date().toISOString(), orders: [{}], positions: [] }),
      }), /nativo/);
      await assert.rejects(selectOwnerExecutionDevice(userId, desktop, {
        ...reads, account: async () => ({ ...account, externalAccountId: "999992" }),
      }), /stesso conto/);
      await selectOwnerExecutionDevice(userId, desktop, reads);
      assert.equal((await resolveOwnerExecutionDevice(userId))?.deviceId, desktop);
      const [run] = await db.select().from(runs).where(eq(runs.userId, userId));
      assert.equal(run?.enabled, false);
      assert.deepEqual(run?.state, { phase: "PAUSED" });
      await db.update(devices).set({ lastSeenAt: null }).where(eq(devices.id, desktop));
      assert.equal((await resolveOwnerExecutionDevice(userId))?.deviceId, desktop);
    } finally {
      await db.delete(runs).where(eq(runs.userId, userId));
      await db.delete(selections).where(eq(selections.userId, userId));
      await db.delete(devices).where(eq(devices.clerkUserId, userId));
    }
  });
