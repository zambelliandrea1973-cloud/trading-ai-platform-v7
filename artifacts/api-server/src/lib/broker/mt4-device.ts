import { and, eq, isNull, sql } from "drizzle-orm";
import {
  db, brokerConnectionsTable as connections, mt4OutboundSelectionsTable as selections,
  mt5OutboundDevicesTable as devices,
} from "@workspace/db";
import { mt5OutboundStore } from "./outbound-postgres-store";
import { Mt5OutboundService } from "./outbound-store";
import { Mt4BridgeAdapter, mt4BridgeAdapter } from "./mt4-bridge-adapter";
import { createDeviceBridgeAuditStore } from "./audit-store";

/** MT4 has its own pairing, selection and read-only whitelist; it never shares MT5 execution state. */
export const mt4OutboundService = new Mt5OutboundService(mt5OutboundStore, undefined, undefined, "MT4");

export class Mt4LinkError extends Error {
  constructor(message: string, readonly statusCode = 409) { super(message); this.name = "Mt4LinkError"; }
}

export async function resolveOwnerMt4Device(userId: string) {
  const owned = (await mt5OutboundStore.listDevices(userId, "MT4")).filter(d => d.status === "paired");
  const [selection] = await db.select().from(selections).where(eq(selections.userId, userId));
  const selected = owned.find(d => d.deviceId === selection?.deviceId);
  if (selected) return selected;
  // A single paired MT4 PC is unambiguous; several require an explicit choice.
  return owned.length === 1 ? owned[0] : undefined;
}

export function createMt4DeviceAdapter(deviceId: string) {
  return new Mt4BridgeAdapter({
    outbound: { deviceId, transport: mt4OutboundService },
    auditStore: createDeviceBridgeAuditStore(deviceId),
  });
}

/** Owner's paired MT4 PC when present; otherwise the legacy server-configured inbound bridge. */
export async function getOwnerMt4Adapter(userId: string): Promise<Mt4BridgeAdapter> {
  const device = await resolveOwnerMt4Device(userId);
  return device ? createMt4DeviceAdapter(device.deviceId) : mt4BridgeAdapter;
}

export async function selectOwnerMt4Device(userId: string, deviceId: string) {
  const [target] = await db.select().from(devices).where(and(
    eq(devices.id, deviceId), eq(devices.clerkUserId, userId),
    eq(devices.status, "paired"), eq(devices.terminalType, "MT4"),
  ));
  if (!target) throw new Mt4LinkError("PC MT4 non disponibile per questo utente.", 404);
  const selectedAt = new Date();
  await db.insert(selections).values({ userId, deviceId, selectedAt })
    .onConflictDoUpdate({ target: selections.userId, set: { deviceId, selectedAt } });
  return { selectedDeviceId: deviceId, selectedAt: selectedAt.toISOString() };
}

/**
 * Records the MT4 DEMO account reported live by the owner's paired PC. Never
 * replaces a different linked account silently and never enables execution.
 */
export async function linkOwnerMt4Account(userId: string, adapter?: Pick<Mt4BridgeAdapter, "getAccountSnapshot">) {
  const device = await resolveOwnerMt4Device(userId);
  if (!device) throw new Mt4LinkError("Nessun PC MT4 collegato: abbina prima il bridge MT4.");
  const snapshot = await (adapter ?? createMt4DeviceAdapter(device.deviceId)).getAccountSnapshot();
  const age = Date.now() - Date.parse(snapshot.observedAt ?? "");
  if (snapshot.accountIdentityVerified !== true || snapshot.accountEnvironment !== "DEMO" ||
    snapshot.terminalType !== "MT4" || !snapshot.externalAccountId ||
    !Number.isFinite(age) || age < -5_000 || age > 30_000) {
    throw new Mt4LinkError("Il PC non ha confermato un conto Axi MT4 DEMO aggiornato.");
  }
  const accountId = snapshot.externalAccountId;
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), 868501)`);
    const rows = await tx.select().from(connections).where(and(
      eq(connections.clerkUserId, userId), eq(connections.provider, "axi"),
      eq(connections.venue, "mt4"), eq(connections.mode, "paper"),
    ));
    if (rows.length > 1) throw new Mt4LinkError("Più conti MT4 risultano collegati: serve una verifica manuale.");
    const existing = rows[0];
    if (existing?.externalAccountId?.trim() && existing.externalAccountId.trim() !== accountId) {
      throw new Mt4LinkError(`Al profilo è già collegato un altro conto MT4 (${existing.externalAccountId.trim()}); nessuna sostituzione automatica.`);
    }
    if (existing) {
      await tx.update(connections).set({ externalAccountId: accountId, status: "connected", executionEnabled: false })
        .where(and(eq(connections.id, existing.id), isNull(connections.tradingAccountId)));
    } else {
      await tx.insert(connections).values({
        clerkUserId: userId, provider: "axi", venue: "mt4", mode: "paper",
        status: "connected", executionEnabled: false, externalAccountId: accountId,
      });
    }
    return { accountId, deviceId: device.deviceId, observedAt: snapshot.observedAt! };
  });
}
