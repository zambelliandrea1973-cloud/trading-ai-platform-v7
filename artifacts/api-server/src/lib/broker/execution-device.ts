import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db, mt5ExecutionSelectionsTable as selections, mt5OutboundDevicesTable as devices,
  mt5OutboundCommandsTable as commands, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders,
} from "@workspace/db";
import { mt5OutboundStore } from "./outbound-postgres-store";
import { Mt5BridgeAdapter } from "./mt5-bridge-adapter";
import { Mt5OutboundService } from "./outbound-store";
import { createDeviceBridgeAuditStore } from "./audit-store";
import { requireFlatNativeState, requireOnlineDemoDevice, requirePausedExecution, resolveExecutionDevice } from "./execution-device-policy";
import { BERTO_MAIN_ID, bertoProfile, bertoStatePath } from "../berto-profiles";

export function createDeviceAdapter(deviceId: string, expectedAccountId?: string) {
  return new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: deviceId },
    outboundTransport: new Mt5OutboundService(mt5OutboundStore),
    auditStore: createDeviceBridgeAuditStore(deviceId),
    expectedAccountId,
  });
}

export async function resolveOwnerExecutionDevice(userId: string) {
  const owned = await mt5OutboundStore.listDevices(userId);
  const [selection] = await db.select().from(selections).where(eq(selections.userId, userId));
  return resolveExecutionDevice(owned, selection?.deviceId ?? null);
}

/** Shared by BERTO, Five Brains DEMO inputs and future native strategy adapters. */
export async function getOwnerExecutionAdapter(userId: string) {
  const device = await resolveOwnerExecutionDevice(userId);
  if (!device) throw new Error("Scegli il PC operativo in Preferenze prima di usare il collegamento MT5.");
  return createDeviceAdapter(device.deviceId);
}

interface SelectionReads {
  account?: (deviceId: string) => Promise<Parameters<typeof requireOnlineDemoDevice>[1]>;
  nativeState?: (deviceId: string) => Promise<unknown>;
}

export async function selectOwnerExecutionDevice(userId: string, deviceId: string, reads: SelectionReads = {}) {
  // This lock is also taken by BERTO start: a switch cannot race a new run.
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), 868450)`);
    const [target] = await tx.select().from(devices).where(and(
      eq(devices.id, deviceId), eq(devices.clerkUserId, userId), eq(devices.status, "paired"),
      eq(devices.terminalType, "MT5"),
    ));
    if (!target) throw new Error("Dispositivo non disponibile per questo utente.");
    const allRuns = await tx.select().from(runs).where(eq(runs.userId, userId));
    const run = allRuns.find(r => r.strategyId === BERTO_MAIN_ID);
    const [unresolved] = await tx.select({ id: orders.id }).from(orders).where(and(
      eq(orders.userId, userId), sql`${orders.status} NOT IN ('CLOSED','REJECTED','CANCELLED','EXPIRED')`,
    )).limit(1);
    const [inFlight] = await tx.select({ id: commands.id }).from(commands)
      .innerJoin(devices, eq(devices.id, commands.deviceId))
      .where(and(eq(devices.clerkUserId, userId),
        sql`${commands.path} LIKE 'berto/%'`,
        inArray(commands.status, ["queued", "claimed"]),
        sql`((${commands.status} = 'queued' AND ${commands.expiresAt} > now())
          OR (${commands.status} = 'claimed' AND
            (${commands.resultCollectionUntil} IS NULL OR ${commands.resultCollectionUntil} > now())))`)).limit(1);
    for (const candidate of allRuns) {
      requirePausedExecution((candidate.state as { phase?: string }).phase === "READY_DEMO"
        ? { ...candidate, state: { phase: "PAUSED" } } : candidate, !!unresolved, !!inFlight);
    }
    requirePausedExecution(undefined, !!unresolved, !!inFlight);
    const adapter = createDeviceAdapter(deviceId);
    const account = reads.account ? await reads.account(deviceId) : await adapter.getAccountSnapshot();
    requireOnlineDemoDevice({ deviceId, status: target.status, lastSeenAt: target.lastSeenAt }, account);
    if (run && run.accountId !== account.externalAccountId) {
      throw new Error("Il PC deve usare lo stesso conto DEMO di BERTO: il passaggio non cambia conto.");
    }
    // Native state is a read only. It must also rule out orphaned broker orders
    // that were never persisted by the platform, on the same DEMO account.
    if (run) {
      const native = reads.nativeState ? await reads.nativeState(deviceId)
        : await new Mt5OutboundService(mt5OutboundStore).request(deviceId, "berto/state", 10_000);
      requireFlatNativeState(native, account.externalAccountId!);
    }
    for (const candidate of allRuns.filter(r => r.strategyId !== BERTO_MAIN_ID &&
      r.accountId === account.externalAccountId)) {
      const native = await new Mt5OutboundService(mt5OutboundStore).request(deviceId,
        bertoStatePath(bertoProfile(candidate.strategyId).id), 10_000);
      requireFlatNativeState(native, account.externalAccountId!);
    }
    await tx.insert(selections).values({ userId, deviceId, selectedAt: new Date() })
      .onConflictDoUpdate({ target: selections.userId, set: { deviceId, selectedAt: new Date() } });
    return { selectedDeviceId: deviceId };
  });
}

export async function renameOwnerDevice(userId: string, deviceId: string, displayName: string) {
  const [saved] = await db.update(devices).set({ displayName: displayName.trim() })
    .where(and(eq(devices.id, deviceId), eq(devices.clerkUserId, userId)))
    .returning({ deviceId: devices.id, displayName: devices.displayName });
  return saved;
}
