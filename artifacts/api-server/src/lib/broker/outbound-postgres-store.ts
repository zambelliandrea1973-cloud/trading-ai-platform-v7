import { and, asc, desc, eq, gt, isNotNull, isNull, lte, lt, or, sql } from "drizzle-orm";
import { assessBridgeInstallation } from "./bridge-installation";
import { assessOutboundTerminal } from "./outbound-diagnostics";
import {
  db,
  mt5OutboundCommandsTable,
  mt5OutboundDevicesTable,
  mt5OutboundPairingsTable,
  mt5ExecutionSelectionsTable,
  mt5ReadVerificationsTable,
} from "@workspace/db";
import { BACKGROUND_READ_PROMOTION_MS, isWhitelistedReadPath } from "./outbound-contract";
import type {
  OutboundCommand,
  OutboundClientIdentity,
} from "./outbound-contract";
import type {
  Mt5OutboundStore,
  OutboundCommandRecord,
  OutboundDeviceRecord,
} from "./outbound-store";

export class PostgresMt5OutboundStore implements Mt5OutboundStore {
  async createPairing(
    clerkUserId: string,
    pairingCodeHash: string,
    expiresAt: Date,
    now: Date,
    displayName: string | null = null,
  ): Promise<boolean> {
    const [created] = await db
      .insert(mt5OutboundPairingsTable)
      .values({ clerkUserId, pairingCodeHash, expiresAt, displayName, createdAt: now })
      .onConflictDoUpdate({
        target: mt5OutboundPairingsTable.clerkUserId,
        set: { pairingCodeHash, expiresAt, displayName, consumedAt: null, createdAt: now },
        setWhere: or(
          lte(mt5OutboundPairingsTable.expiresAt, now),
          isNotNull(mt5OutboundPairingsTable.consumedAt),
        ),
      })
      .returning({ clerkUserId: mt5OutboundPairingsTable.clerkUserId });
    return Boolean(created);
  }

  async listDevices(clerkUserId: string) {
    const devices = await db
      .select({
        deviceId: mt5OutboundDevicesTable.id,
        status: mt5OutboundDevicesTable.status,
        pairedAt: mt5OutboundDevicesTable.pairedAt,
        displayName: mt5OutboundDevicesTable.displayName,
        lastSeenAt: mt5OutboundDevicesTable.lastSeenAt,
        lastAccountId: mt5OutboundDevicesTable.lastAccountId,
        clientIdentity: mt5OutboundDevicesTable.clientIdentity,
        identityReceivedAt: mt5OutboundDevicesTable.identityReceivedAt,
      })
      .from(mt5OutboundDevicesTable)
      .where(eq(mt5OutboundDevicesTable.clerkUserId, clerkUserId))
      .orderBy(asc(mt5OutboundDevicesTable.pairedAt));
    // Scope devices to the authenticated owner BEFORE looking up health. No
    // machine token, account response or raw health body reaches the browser.
    return Promise.all(devices.map(async ({ clientIdentity, identityReceivedAt, ...device }) => {
      const [health] = await db.select({ body: mt5OutboundCommandsTable.responseBody,
        statusCode: mt5OutboundCommandsTable.responseStatusCode,
        completedAt: mt5OutboundCommandsTable.completedAt })
        .from(mt5OutboundCommandsTable)
        .where(and(eq(mt5OutboundCommandsTable.deviceId, device.deviceId),
          eq(mt5OutboundCommandsTable.path, "health"),
          eq(mt5OutboundCommandsTable.status, "completed")))
        .orderBy(desc(mt5OutboundCommandsTable.completedAt)).limit(1);
      const [verification] = await db.select({ report: mt5ReadVerificationsTable.report })
        .from(mt5ReadVerificationsTable)
        .where(eq(mt5ReadVerificationsTable.deviceId, device.deviceId)).limit(1);
      // Legacy clients can still identify through health. Do not refresh that
      // evidence when an old client polls without an identity.
      const identity = clientIdentity && typeof clientIdentity === "object"
        ? { ...clientIdentity, heartbeatAt: identityReceivedAt?.toISOString() }
        : health?.statusCode === 200 ? health.body : undefined;
      return { ...device, installation: assessBridgeInstallation(identity),
        terminal: assessOutboundTerminal(health, verification?.report) };
    }));
  }

  async enrollDevice(
    pairingCodeHash: string,
    device: { id: string; tokenHash: string; pairedAt: Date },
    now: Date,
  ): Promise<OutboundDeviceRecord | undefined> {
    return db.transaction(async (tx) => {
      const [pairing] = await tx
        .update(mt5OutboundPairingsTable)
        .set({ consumedAt: now })
        .where(
          and(
            eq(mt5OutboundPairingsTable.pairingCodeHash, pairingCodeHash),
            isNull(mt5OutboundPairingsTable.consumedAt),
            gt(mt5OutboundPairingsTable.expiresAt, now),
          ),
        )
        .returning({
          clerkUserId: mt5OutboundPairingsTable.clerkUserId,
          displayName: mt5OutboundPairingsTable.displayName,
        });
      if (!pairing) return undefined;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${pairing.clerkUserId}), 868450)`);
      // Pairing another PC must not silently stop or switch the legacy sole PC.
      const previous = await tx.select({ id: mt5OutboundDevicesTable.id })
        .from(mt5OutboundDevicesTable).where(and(
          eq(mt5OutboundDevicesTable.clerkUserId, pairing.clerkUserId),
          eq(mt5OutboundDevicesTable.status, "paired"),
        ));
      if (previous.length === 1) {
        await tx.insert(mt5ExecutionSelectionsTable).values({
          userId: pairing.clerkUserId, deviceId: previous[0]!.id, selectedAt: now,
        }).onConflictDoNothing();
      }
      const [created] = await tx
        .insert(mt5OutboundDevicesTable)
        .values({
          id: device.id,
          clerkUserId: pairing.clerkUserId,
          tokenHash: device.tokenHash,
          status: "paired",
          pairedAt: device.pairedAt,
          displayName: pairing.displayName,
        })
        .returning();
      if (!created) return undefined;
      return toDeviceRecord(created);
    });
  }

  async getDevice(deviceId: string): Promise<OutboundDeviceRecord | undefined> {
    const [device] = await db
      .select()
      .from(mt5OutboundDevicesTable)
      .where(eq(mt5OutboundDevicesTable.id, deviceId));
    return device ? toDeviceRecord(device) : undefined;
  }

  async enqueue(
    deviceId: string,
    path: string,
    expiresAt: Date,
    now: Date,
    readBudgetMs?: number,
  ): Promise<OutboundCommand> {
    return db.transaction(async (tx) => {
    if (readBudgetMs !== undefined) {
      if (!isWhitelistedReadPath(path) || !Number.isInteger(readBudgetMs) ||
        readBudgetMs < 1 || expiresAt.getTime() - now.getTime() !== readBudgetMs) {
        throw new Error("Invalid queued-read budget.");
      }
      // Serialize enqueue decisions across API replicas, not just adapters in
      // one process. Hash collisions only serialize unrelated reads.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(
        hashtext(${deviceId}), hashtext(${JSON.stringify([path, readBudgetMs])}))`);
    }
    await tx
      .update(mt5OutboundCommandsTable)
      .set({ status: "expired" })
      .where(
        and(
          lte(mt5OutboundCommandsTable.expiresAt, now),
          or(
            eq(mt5OutboundCommandsTable.status, "queued"),
            eq(mt5OutboundCommandsTable.status, "claimed"),
          ),
        ),
      );
    const retentionCutoff = new Date(now.getTime() - 60 * 60 * 1_000);
    await tx
      .delete(mt5OutboundCommandsTable)
      .where(
        and(
          lt(mt5OutboundCommandsTable.createdAt, retentionCutoff),
          or(
            eq(mt5OutboundCommandsTable.status, "completed"),
            eq(mt5OutboundCommandsTable.status, "expired"),
          ),
        ),
      );
    const [device] = await tx
      .select({ id: mt5OutboundDevicesTable.id })
      .from(mt5OutboundDevicesTable)
      .where(
        and(
          eq(mt5OutboundDevicesTable.id, deviceId),
          eq(mt5OutboundDevicesTable.status, "paired"),
        ),
      );
    if (!device) throw new Error("Configured outbound MT5 device is not paired.");
    if (readBudgetMs !== undefined) {
      const [existing] = await tx.select().from(mt5OutboundCommandsTable)
        .where(and(
          eq(mt5OutboundCommandsTable.deviceId, deviceId),
          eq(mt5OutboundCommandsTable.path, path),
          eq(mt5OutboundCommandsTable.status, "queued"),
          gt(mt5OutboundCommandsTable.expiresAt, now),
          sql`${mt5OutboundCommandsTable.expiresAt} = ${mt5OutboundCommandsTable.createdAt}
            + ${readBudgetMs} * interval '1 millisecond'`,
        ))
        .orderBy(asc(mt5OutboundCommandsTable.createdAt), asc(mt5OutboundCommandsTable.id))
        .limit(1).for("update", { skipLocked: true });
      // Never join a claimed/completed read, change its expiry, or reuse its
      // result as a cache. A post-dispatch request needs a new sample.
      if (existing) return { id: existing.id, path: existing.path, expiresAt: existing.expiresAt };
    }
    const [command] = await tx
      .insert(mt5OutboundCommandsTable)
      .values({
        id: crypto.randomUUID(),
        deviceId,
        path,
        status: "queued",
        expiresAt,
        createdAt: now,
      })
      .returning();
    return { id: command.id, path: command.path, expiresAt: command.expiresAt };
    });
  }

  async claimNext(deviceId: string, now: Date, identity?: OutboundClientIdentity): Promise<OutboundCommand | undefined> {
    return db.transaction(async (tx) => {
      await tx
        .update(mt5OutboundCommandsTable)
        .set({ status: "expired" })
        .where(
          and(
            eq(mt5OutboundCommandsTable.deviceId, deviceId),
            eq(mt5OutboundCommandsTable.status, "queued"),
            lte(mt5OutboundCommandsTable.expiresAt, now),
          ),
        );
      const [command] = await tx
        .select()
        .from(mt5OutboundCommandsTable)
        .where(
          and(
            eq(mt5OutboundCommandsTable.deviceId, deviceId),
            eq(mt5OutboundCommandsTable.status, "queued"),
            gt(mt5OutboundCommandsTable.expiresAt, now),
          ),
        )
        // Give strategy-grade candle/risk snapshots first access to a promoted
        // background turn. Chart-only market reads and inventory remain below
        // those snapshots, while execution and native position/state reads stay
        // first. FIFO, expiry, device scope and SKIP LOCKED remain unchanged.
        .orderBy(sql`CASE
          WHEN split_part(${mt5OutboundCommandsTable.path}, '?', 1) = 'berto/execute' THEN 0
          WHEN split_part(${mt5OutboundCommandsTable.path}, '?', 1) IN ('berto/state', 'positions') THEN 1
          WHEN split_part(${mt5OutboundCommandsTable.path}, '?', 1)
            = 'simulation/statistical-data'
            AND ${mt5OutboundCommandsTable.createdAt} <= ${new Date(now.getTime() - BACKGROUND_READ_PROMOTION_MS)}
            THEN 2
          WHEN split_part(${mt5OutboundCommandsTable.path}, '?', 1)
            IN ('simulation/inventory', 'simulation/market-data')
            AND ${mt5OutboundCommandsTable.createdAt} <= ${new Date(now.getTime() - BACKGROUND_READ_PROMOTION_MS)}
            THEN 3
          WHEN split_part(${mt5OutboundCommandsTable.path}, '?', 1) = 'simulation/statistical-data' THEN 5
          WHEN split_part(${mt5OutboundCommandsTable.path}, '?', 1)
            IN ('simulation/inventory', 'simulation/market-data') THEN 6
          ELSE 4 END`,
          asc(mt5OutboundCommandsTable.createdAt), asc(mt5OutboundCommandsTable.id))
        .limit(1)
        .for("update", { skipLocked: true });
      await tx
        .update(mt5OutboundDevicesTable)
        .set({ lastSeenAt: now, ...(identity ? {
          // Explicit projection: never persist arbitrary poll fields.
          clientIdentity: {
            bridgeRelease: identity.bridgeRelease,
            bridgeBuildId: identity.bridgeBuildId,
            bridgeProtocol: identity.bridgeProtocol,
            bridgeCapabilities: identity.bridgeCapabilities,
          },
          identityReceivedAt: now,
        } : {}) })
        .where(eq(mt5OutboundDevicesTable.id, deviceId));
      if (!command) return undefined;
      const [claimed] = await tx
        .update(mt5OutboundCommandsTable)
        .set({ status: "claimed", claimedAt: now })
        .where(
          and(
            eq(mt5OutboundCommandsTable.id, command.id),
            eq(mt5OutboundCommandsTable.status, "queued"),
          ),
        )
        .returning();
      return claimed
        ? { id: claimed.id, path: claimed.path, expiresAt: claimed.expiresAt }
        : undefined;
    });
  }

  async complete(
    deviceId: string,
    commandId: string,
    statusCode: number,
    body: unknown,
    now: Date,
  ): Promise<"completed" | "expired" | "not-claimed" | "account-changed"> {
    return db.transaction(async (tx) => {
      const [command] = await tx
        .select()
        .from(mt5OutboundCommandsTable)
        .where(
          and(
            eq(mt5OutboundCommandsTable.id, commandId),
            eq(mt5OutboundCommandsTable.deviceId, deviceId),
          ),
        )
        .for("update");
      if (!command) return "not-claimed";
      if (command.expiresAt <= now) return "expired";
      if (command.status !== "claimed") return "not-claimed";

      const accountId = readAccountIdentity(command.path, statusCode, body);
      if (accountId) {
        const [device] = await tx
          .select()
          .from(mt5OutboundDevicesTable)
          .where(eq(mt5OutboundDevicesTable.id, deviceId))
          .for("update");
        if (!device) return "not-claimed";
        if (device.lastAccountId && device.lastAccountId !== accountId) {
          return "account-changed";
        }
        if (!device.lastAccountId) {
          await tx
            .update(mt5OutboundDevicesTable)
            .set({ lastAccountId: accountId })
            .where(eq(mt5OutboundDevicesTable.id, deviceId));
        }
      }

      await tx
        .update(mt5OutboundCommandsTable)
        .set({
          status: "completed",
          responseStatusCode: statusCode,
          responseBody: body,
          completedAt: now,
        })
        .where(eq(mt5OutboundCommandsTable.id, commandId));
      return "completed";
    });
  }

  async getCommand(commandId: string): Promise<OutboundCommandRecord | undefined> {
    const [command] = await db
      .select()
      .from(mt5OutboundCommandsTable)
      .where(eq(mt5OutboundCommandsTable.id, commandId));
    return command
      ? {
          id: command.id,
          deviceId: command.deviceId,
          path: command.path,
          status: command.status as OutboundCommandRecord["status"],
          statusCode: command.responseStatusCode ?? undefined,
          body: command.responseBody ?? undefined,
          expiresAt: command.expiresAt,
        }
      : undefined;
  }

  async expireCommand(commandId: string, now: Date): Promise<void> {
    await db
      .update(mt5OutboundCommandsTable)
      .set({ status: "expired", expiresAt: now })
      .where(
        and(
          eq(mt5OutboundCommandsTable.id, commandId),
          or(
            eq(mt5OutboundCommandsTable.status, "queued"),
            eq(mt5OutboundCommandsTable.status, "claimed"),
          ),
        ),
      );
  }
}

function readAccountIdentity(path: string, statusCode: number, body: unknown): string | undefined {
  if (path.split("?")[0] !== "account" || statusCode < 200 || statusCode >= 300) {
    return undefined;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  const account = record["account"];
  const accountRecord =
    account && typeof account === "object" && !Array.isArray(account)
      ? account as Record<string, unknown>
      : record;
  const externalAccountId = accountRecord["externalAccountId"];
  return typeof externalAccountId === "string" &&
    externalAccountId.length > 0 &&
    externalAccountId.length <= 128
    ? externalAccountId
    : undefined;
}

function toDeviceRecord(device: typeof mt5OutboundDevicesTable.$inferSelect): OutboundDeviceRecord {
  return {
    deviceId: device.id,
    clerkUserId: device.clerkUserId,
    tokenHash: device.tokenHash,
    status: device.status,
    pairedAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt,
    lastAccountId: device.lastAccountId,
    displayName: device.displayName,
  };
}

export const mt5OutboundStore = new PostgresMt5OutboundStore();