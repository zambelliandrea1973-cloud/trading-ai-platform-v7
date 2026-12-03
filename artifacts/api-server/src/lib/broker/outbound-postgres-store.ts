import { and, asc, desc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { performance } from "node:perf_hooks";
import { logger } from "../logger";
import { assessBridgeInstallation } from "./bridge-installation";
import { assessOutboundTerminal } from "./outbound-diagnostics";
import {
  db,
  mt5OutboundCommandsTable,
  mt5OutboundDevicesTable,
  mt5OutboundPairingsTable,
  mt4OutboundPairingsTable,
  mt4OutboundSelectionsTable,
  mt5ExecutionSelectionsTable,
  mt5ReadVerificationsTable,
} from "@workspace/db";
import {
  BACKGROUND_READ_PROMOTION_MS,
  hashOutboundResult,
  hashSecret,
  isWhitelistedReadPath,
  newSecret,
  OUTBOUND_RESULT_COLLECTION_TTL_MS,
  secretMatches,
} from "./outbound-contract";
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
  /** One bounded, non-waiting batch across all devices, outside the read path. */
  async cleanupRetainedCommands(now: Date = new Date(), batchSize = 100): Promise<number> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new Error("Invalid outbound cleanup batch size.");
    }
    const cutoff = new Date(now.getTime() - 60 * 60 * 1000);
    return db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '100ms'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '1000ms'`);
      const lease = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(
        hashtext('mt5-outbound-retention'), 1) AS acquired`);
      if (!lease.rows[0]?.acquired) return 0;
      // SKIP LOCKED protects in-flight result/ACK processing. Even an old row
      // remains available while its result-collection window is still open.
      const deleted = await tx.execute(sql`
        WITH candidates AS (
          SELECT id FROM ${mt5OutboundCommandsTable}
          WHERE created_at < ${cutoff}
            AND status IN ('queued', 'claimed', 'completed', 'expired')
            AND expires_at <= ${now}
            AND (result_collection_until IS NULL OR result_collection_until <= ${now})
          ORDER BY created_at, id
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM ${mt5OutboundCommandsTable} AS commands
        USING candidates WHERE commands.id = candidates.id
        RETURNING commands.id
      `);
      return deleted.rows.length;
    });
  }

  async createPairing(
    clerkUserId: string,
    pairingCodeHash: string,
    expiresAt: Date,
    now: Date,
    displayName: string | null = null,
    terminalType: "MT4" | "MT5" = "MT5",
  ): Promise<boolean> {
    if (terminalType === "MT4") {
      const [created] = await db
        .insert(mt4OutboundPairingsTable)
        .values({ clerkUserId, pairingCodeHash, expiresAt, displayName, createdAt: now })
        .onConflictDoUpdate({
          target: mt4OutboundPairingsTable.clerkUserId,
          set: { pairingCodeHash, expiresAt, displayName, consumedAt: null, createdAt: now },
          setWhere: or(
            lte(mt4OutboundPairingsTable.expiresAt, now),
            isNotNull(mt4OutboundPairingsTable.consumedAt),
          ),
        })
        .returning({ clerkUserId: mt4OutboundPairingsTable.clerkUserId });
      return Boolean(created);
    }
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

  async listDevices(clerkUserId: string, terminalType: "MT4" | "MT5" = "MT5") {
    const devices = await db
      .select({
        deviceId: mt5OutboundDevicesTable.id,
        terminalType: mt5OutboundDevicesTable.terminalType,
        status: mt5OutboundDevicesTable.status,
        pairedAt: mt5OutboundDevicesTable.pairedAt,
        displayName: mt5OutboundDevicesTable.displayName,
        lastSeenAt: mt5OutboundDevicesTable.lastSeenAt,
        lastAccountId: mt5OutboundDevicesTable.lastAccountId,
        clientIdentity: mt5OutboundDevicesTable.clientIdentity,
        identityReceivedAt: mt5OutboundDevicesTable.identityReceivedAt,
      })
      .from(mt5OutboundDevicesTable)
      .where(and(eq(mt5OutboundDevicesTable.clerkUserId, clerkUserId),
        eq(mt5OutboundDevicesTable.terminalType, terminalType)))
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
          eq(mt5OutboundCommandsTable.status, "completed"),
          eq(mt5OutboundCommandsTable.resultLate, false)))
        .orderBy(desc(mt5OutboundCommandsTable.completedAt)).limit(1);
      const [verification] = await db.select({ report: mt5ReadVerificationsTable.report })
        .from(mt5ReadVerificationsTable)
        .where(eq(mt5ReadVerificationsTable.deviceId, device.deviceId)).limit(1);
      // Legacy clients can still identify through health. Do not refresh that
      // evidence when an old client polls without an identity.
      const identity = clientIdentity && typeof clientIdentity === "object"
        ? { ...clientIdentity, heartbeatAt: identityReceivedAt?.toISOString() }
        : health?.statusCode === 200 ? health.body : undefined;
      return { ...device, terminalType: device.terminalType === "MT4" ? "MT4" as const : "MT5" as const,
        installation: assessBridgeInstallation(identity),
        terminal: assessOutboundTerminal(health, verification?.report) };
    }));
  }

  async enrollDevice(
    pairingCodeHash: string,
    device: { id: string; tokenHash: string; pairedAt: Date; terminalType?: "MT4" | "MT5" },
    now: Date,
  ): Promise<OutboundDeviceRecord | undefined> {
    return db.transaction(async (tx) => {
      // Each enroll endpoint consumes only codes created for its own terminal family.
      const wanted = device.terminalType ?? "MT5";
      const [mt5Pairing] = wanted !== "MT5" ? [] : await tx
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
      const [mt4Pairing] = mt5Pairing || wanted !== "MT4" ? [] : await tx
        .update(mt4OutboundPairingsTable)
        .set({ consumedAt: now })
        .where(and(
          eq(mt4OutboundPairingsTable.pairingCodeHash, pairingCodeHash),
          isNull(mt4OutboundPairingsTable.consumedAt),
          gt(mt4OutboundPairingsTable.expiresAt, now),
        ))
        .returning({
          clerkUserId: mt4OutboundPairingsTable.clerkUserId,
          displayName: mt4OutboundPairingsTable.displayName,
        });
      const pairing = mt5Pairing
        ? { ...mt5Pairing, terminalType: "MT5" as const }
        : mt4Pairing ? { ...mt4Pairing, terminalType: "MT4" as const } : undefined;
      if (!pairing) return undefined;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${pairing.clerkUserId}), 868450)`);
      // Pairing another PC must not silently stop or switch the legacy sole PC.
      const previous = await tx.select({ id: mt5OutboundDevicesTable.id })
        .from(mt5OutboundDevicesTable).where(and(
          eq(mt5OutboundDevicesTable.clerkUserId, pairing.clerkUserId),
          eq(mt5OutboundDevicesTable.terminalType, pairing.terminalType),
          eq(mt5OutboundDevicesTable.status, "paired"),
        ));
      if (previous.length === 1) {
        // Keep the earlier sole PC selected within its own terminal family.
        await tx.insert(pairing.terminalType === "MT4" ? mt4OutboundSelectionsTable : mt5ExecutionSelectionsTable).values({
          userId: pairing.clerkUserId, deviceId: previous[0]!.id, selectedAt: now,
        }).onConflictDoNothing();
      }
      const [created] = await tx
        .insert(mt5OutboundDevicesTable)
        .values({
          id: device.id,
          clerkUserId: pairing.clerkUserId,
          terminalType: pairing.terminalType,
          tokenHash: device.tokenHash,
          status: "paired",
          pairedAt: device.pairedAt,
          displayName: pairing.displayName,
        })
        .returning();
      if (!created) return undefined;
      if (pairing.terminalType === "MT4") {
        await tx.insert(mt4OutboundSelectionsTable).values({
          userId: pairing.clerkUserId,
          deviceId: created.id,
          selectedAt: now,
        }).onConflictDoNothing();
      }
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
    callerDeadlineAt: Date = expiresAt,
    readBudgetMs?: number,
    terminalType: "MT4" | "MT5" = "MT5",
  ): Promise<OutboundCommand> {
    const started = performance.now();
    const expiredBeforeClaim: { id: string; deviceId: string }[] = [];
    const command = await db.transaction(async (tx) => {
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
    const expiredQueued = await tx
      .update(mt5OutboundCommandsTable)
      .set({ status: "expired" })
      .where(
        and(
          eq(mt5OutboundCommandsTable.deviceId, deviceId),
          lte(mt5OutboundCommandsTable.expiresAt, now),
          eq(mt5OutboundCommandsTable.status, "queued"),
        ),
      )
      .returning({ id: mt5OutboundCommandsTable.id, deviceId: mt5OutboundCommandsTable.deviceId });
    expiredBeforeClaim.push(...expiredQueued);
    await tx
      .update(mt5OutboundCommandsTable)
      .set({ status: "expired" })
      .where(and(
        eq(mt5OutboundCommandsTable.deviceId, deviceId),
        eq(mt5OutboundCommandsTable.status, "claimed"),
        or(
          lte(mt5OutboundCommandsTable.resultCollectionUntil, now),
          and(isNull(mt5OutboundCommandsTable.resultCollectionUntil),
            lte(mt5OutboundCommandsTable.expiresAt, now)),
        ),
      ));
      const [device] = await tx
      .select({ id: mt5OutboundDevicesTable.id })
      .from(mt5OutboundDevicesTable)
      .where(
        and(
          eq(mt5OutboundDevicesTable.id, deviceId),
          eq(mt5OutboundDevicesTable.terminalType, terminalType),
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
        callerDeadlineAt,
        createdAt: now,
      })
      .returning();
    return { id: command.id, path: command.path, expiresAt: command.expiresAt };
    });
    logExpiredBeforeClaim(expiredBeforeClaim);
    logger.info({
      event: "mt5_outbound_enqueue",
      endpoint: command.path.split("?")[0],
      dbMs: roundMs(performance.now() - started),
    }, "Outbound command queued");
    return command;
  }

  async claimNext(
    deviceId: string,
    now: Date,
    identity?: OutboundClientIdentity,
    claimToken: string = newSecret(),
  ): Promise<OutboundCommand | undefined> {
    const started = performance.now();
    const expiredBeforeClaim: { id: string; deviceId: string }[] = [];
    const result = await db.transaction(async (tx) => {
      const expiredQueued = await tx
        .update(mt5OutboundCommandsTable)
        .set({ status: "expired" })
        .where(
          and(
            eq(mt5OutboundCommandsTable.deviceId, deviceId),
            eq(mt5OutboundCommandsTable.status, "queued"),
            lte(mt5OutboundCommandsTable.expiresAt, now),
          ),
        )
        .returning({ id: mt5OutboundCommandsTable.id, deviceId: mt5OutboundCommandsTable.deviceId });
      expiredBeforeClaim.push(...expiredQueued);
      await tx
        .update(mt5OutboundCommandsTable)
        .set({ status: "expired" })
        .where(and(
          eq(mt5OutboundCommandsTable.deviceId, deviceId),
          eq(mt5OutboundCommandsTable.status, "claimed"),
          or(
            lte(mt5OutboundCommandsTable.resultCollectionUntil, now),
            and(isNull(mt5OutboundCommandsTable.resultCollectionUntil),
              lte(mt5OutboundCommandsTable.expiresAt, now)),
          ),
        ));
      await tx
        .update(mt5OutboundDevicesTable)
        .set({ lastSeenAt: now, ...(identity ? {
          clientIdentity: {
            bridgeRelease: identity.bridgeRelease,
            bridgeBuildId: identity.bridgeBuildId,
            bridgeProtocol: identity.bridgeProtocol,
            bridgeCapabilities: identity.bridgeCapabilities,
          },
          identityReceivedAt: now,
        } : {}) })
        .where(eq(mt5OutboundDevicesTable.id, deviceId));

      // Legacy clients may still report process identity, but must not execute
      // commands without the lease and monotonic-deadline protocol.
      if (!claimToken) return undefined;
      for (;;) {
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
        if (!command) return undefined;
        // Recheck after row-lock acquisition: the `now` captured before the
        // transaction may be stale after a database wait.
        const claimedAt = new Date(now.getTime() + Math.ceil(performance.now() - started));
        if (command.expiresAt <= claimedAt) {
          const expired = await tx.update(mt5OutboundCommandsTable)
            .set({ status: "expired" })
            .where(and(eq(mt5OutboundCommandsTable.id, command.id),
              eq(mt5OutboundCommandsTable.status, "queued")))
            .returning({ id: mt5OutboundCommandsTable.id, deviceId: mt5OutboundCommandsTable.deviceId });
          expiredBeforeClaim.push(...expired);
          continue;
        }
        const resultCollectionUntil = new Date(
          claimedAt.getTime() + OUTBOUND_RESULT_COLLECTION_TTL_MS,
        );
        const [claimed] = await tx
          .update(mt5OutboundCommandsTable)
          .set({
            status: "claimed",
            claimedAt,
            claimTokenHash: hashSecret(claimToken),
            resultCollectionUntil,
          })
          .where(and(
            eq(mt5OutboundCommandsTable.id, command.id),
            eq(mt5OutboundCommandsTable.status, "queued"),
            gt(mt5OutboundCommandsTable.expiresAt, claimedAt),
          ))
          .returning();
        if (!claimed) continue;
        return {
          id: claimed.id,
          path: claimed.path,
          expiresAt: claimed.expiresAt,
          claimToken,
          resultCollectionUntil,
          queueMs: Math.max(0, claimedAt.getTime() - claimed.createdAt.getTime()),
        };
      }
    });
    logExpiredBeforeClaim(expiredBeforeClaim);
    const claimDatabaseMs = roundMs(performance.now() - started);
    logger.info({
      event: "mt5_outbound_poll_claim",
      deviceId,
      endpoint: result?.path.split("?")[0] ?? null,
      queueMs: result?.queueMs ?? null,
      databaseMs: claimDatabaseMs,
    }, "Outbound poll completed");
    return result ? { ...result, claimDatabaseMs } : undefined;
  }

  async complete(
    deviceId: string,
    commandId: string,
    claimToken: string,
    statusCode: number,
    body: unknown,
    now: Date,
  ): Promise<import("./outbound-store").OutboundCompleteResult> {
    const started = performance.now();
    const responseHash = hashOutboundResult(statusCode, body);
    const result = await db.transaction(async (tx) => {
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
      // Receipt admission and database processing are separate. A row-lock wait
      // cannot turn a result received within its lease into an expired receipt.
      const receivedAt = now;
      if (command.status === "completed") {
        if (!command.claimTokenHash ||
          !secretMatches(claimToken, command.claimTokenHash)) return "not-claimed";
        if (command.responseHash !== responseHash) return "result-conflict";
        return { state: "duplicate", late: command.resultLate } as const;
      }
      if (!["claimed", "expired"].includes(command.status) || !command.claimTokenHash ||
        !secretMatches(claimToken, command.claimTokenHash)) return "not-claimed";
      if (!command.resultCollectionUntil || command.resultCollectionUntil <= receivedAt) {
        return "expired";
      }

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

      const recordedAt = new Date(now.getTime() + Math.ceil(performance.now() - started));
      const late = recordedAt >= command.callerDeadlineAt || receivedAt >= command.expiresAt;
      await tx
        .update(mt5OutboundCommandsTable)
        .set({
          status: "completed",
          responseStatusCode: statusCode,
          responseBody: body,
          responseHash,
          resultLate: late,
          resultReceivedAt: receivedAt,
          completedAt: recordedAt,
        })
        .where(eq(mt5OutboundCommandsTable.id, commandId));
      return {
        state: "completed",
        late,
      } as const;
    });
    logger.info({
      event: "mt5_outbound_result",
      commandId,
      resultState: typeof result === "string" ? result : result.state,
      late: typeof result === "string" ? null : result.late,
      resultReceivedAt: now.toISOString(),
      databaseMs: roundMs(performance.now() - started),
    }, "Outbound result processed");
    return result;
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
          callerDeadlineAt: command.callerDeadlineAt,
          resultCollectionUntil: command.resultCollectionUntil,
          claimTokenHash: command.claimTokenHash,
          resultHash: command.responseHash,
          resultLate: command.resultLate,
          createdAt: command.createdAt,
          claimedAt: command.claimedAt,
        }
      : undefined;
  }

  async expireCommand(commandId: string, now: Date): Promise<void> {
    const expired = await db
      .update(mt5OutboundCommandsTable)
      .set({ status: "expired" })
      .where(
        and(
          eq(mt5OutboundCommandsTable.id, commandId),
          eq(mt5OutboundCommandsTable.status, "queued"),
          lte(mt5OutboundCommandsTable.expiresAt, now),
        ),
      )
      .returning({ id: mt5OutboundCommandsTable.id, deviceId: mt5OutboundCommandsTable.deviceId });
    logExpiredBeforeClaim(expired);
  }
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function logExpiredBeforeClaim(rows: { id: string; deviceId: string }[]): void {
  if (!rows.length) return;
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.deviceId, (counts.get(row.deviceId) ?? 0) + 1);
  for (const [deviceId, count] of counts) {
    logger.info({
      event: "mt5_outbound_expired_before_claim",
      deviceId,
      count,
    }, "Outbound commands expired before claim");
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
    terminalType: device.terminalType === "MT4" ? "MT4" : "MT5",
    tokenHash: device.tokenHash,
    status: device.status,
    pairedAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt,
    lastAccountId: device.lastAccountId,
    displayName: device.displayName,
  };
}

export const mt5OutboundStore = new PostgresMt5OutboundStore();