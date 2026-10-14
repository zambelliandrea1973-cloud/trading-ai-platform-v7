import { and, eq, isNull, sql } from "drizzle-orm";
import {
  db,
  bertoSettingsTable,
  instrumentLocksTable,
  strategyDemoVirtualPositionsTable,
  bertoDemoRunsTable,
  bertoDemoOrdersTable,
} from "@workspace/db";
import {
  DEFAULT_BERTO_SETTINGS,
  validateBertoSettings,
  type BertoSettings,
} from "./bertoGoldenSetup";
import type { BertoSettingsInput } from "@workspace/api-zod";
import { BERTO_MAIN_ID } from "./berto-profiles";

export class BertoSettingsConflict extends Error {}

export function completeBertoSettings(input: BertoSettings): BertoSettingsInput {
  return {
    riskPercent: input.riskPercent,
    fixedLots: input.fixedLots ?? DEFAULT_BERTO_SETTINGS.fixedLots ?? 0.01,
    maximumLots: input.maximumLots ?? DEFAULT_BERTO_SETTINGS.maximumLots ?? 50,
    stopPoints: input.stopPoints ?? DEFAULT_BERTO_SETTINGS.stopPoints ?? 13,
    trailingDistancePoints: input.trailingDistancePoints,
    maximumPreviousRangePct: input.maximumPreviousRangePct,
    maximumDistanceFromOpenPoints: input.maximumDistanceFromOpenPoints,
    dataSource: input.dataSource,
  };
}

export async function readBertoConfiguration(userId: string) {
  const [row] = await db.select().from(bertoSettingsTable)
    .where(eq(bertoSettingsTable.userId, userId)).limit(1);
  const result = validateBertoSettings(row?.settings ?? DEFAULT_BERTO_SETTINGS);
  if (!result.valid) throw new Error("Stored BERTO settings are invalid; execution must remain disabled.");
  return {
    settings: completeBertoSettings(result.settings),
    settingsUpdatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

/** Used by the verified cycle; storage failure is never replaced with defaults. */
export async function getBertoSettings(userId: string): Promise<BertoSettings> {
  return (await readBertoConfiguration(userId)).settings;
}

export async function persistBertoSettings(userId: string, input: BertoSettingsInput) {
  const parsed = validateBertoSettings(input);
  if (!parsed.valid) throw new Error(parsed.errors.join(" "));
  const settings = completeBertoSettings(parsed.settings);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), 868450)`);
    const [run] = await tx.select().from(bertoDemoRunsTable).where(and(eq(bertoDemoRunsTable.userId, userId),
      eq(bertoDemoRunsTable.strategyId, BERTO_MAIN_ID)));
    const nativeOrders = await tx.select({ id: bertoDemoOrdersTable.id }).from(bertoDemoOrdersTable)
      .where(and(eq(bertoDemoOrdersTable.userId, userId),
        eq(bertoDemoOrdersTable.strategyId, BERTO_MAIN_ID),
        sql`${bertoDemoOrdersTable.status} NOT IN ('CLOSED','CANCELLED','EXPIRED','REJECTED')`)).limit(1);
    if (run?.enabled || (run && (run.state as { phase?: string }).phase !== "PAUSED") || nativeOrders.length) {
      throw new BertoSettingsConflict("Arrestare BERTO DEMO e attendere la riconciliazione broker prima di modificare i parametri.");
    }
    // Parameters cannot be edited around an owned pending/open/closing position.
    const [locks, positions] = await Promise.all([
      tx.select({ symbol: instrumentLocksTable.canonicalSymbol }).from(instrumentLocksTable)
        .where(eq(instrumentLocksTable.userId, userId)).limit(1),
      tx.select({ id: strategyDemoVirtualPositionsTable.id }).from(strategyDemoVirtualPositionsTable)
        .where(and(
          eq(strategyDemoVirtualPositionsTable.userId, userId),
          eq(strategyDemoVirtualPositionsTable.strategyId, "BERTO_GOLDEN_SETUP"),
          isNull(strategyDemoVirtualPositionsTable.closedAt),
        )).limit(1),
    ]);
    if (locks.length || positions.length) {
      throw new BertoSettingsConflict("Parameters cannot change while an owned position or order is active.");
    }
    await tx.insert(bertoSettingsTable).values({ userId, settings: { ...settings }, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: bertoSettingsTable.userId,
        set: { settings: { ...settings }, updatedAt: new Date() },
      });
    return settings;
  });
}