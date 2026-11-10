import { pgTable, text, timestamp, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { sql } from "drizzle-orm";

// A dedicated row is also the cross-symbol, cross-process serialization lock.
export const andrea10RunsTable = pgTable("andrea10_runs", {
  userId: text("user_id").primaryKey(),
  mode: text("mode").notNull().default("OFF"),
  deviceId: text("device_id").notNull(),
  accountId: text("account_id").notNull(),
  state: jsonb("state").notNull().default({}),
  lastCycleAt: timestamp("last_cycle_at", { withTimezone: true }),
  nextCycleAt: timestamp("next_cycle_at", { withTimezone: true }),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  leaseOwner: text("lease_owner"),
});
export const andrea10TradesTable = pgTable("andrea10_trades", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  accountId: text("account_id").notNull(),
  mode: text("mode").notNull(),
  signalKey: text("signal_key").notNull(),
  status: text("status").notNull(),
  detail: jsonb("detail").notNull(),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
}, t => [
  uniqueIndex("andrea10_signal_unique").on(t.userId, t.accountId, t.mode, t.signalKey),
  uniqueIndex("andrea10_one_active_position").on(t.userId)
    .where(sql`${t.status} IN ('OPEN','SUBMITTING','UNCERTAIN')`),
]);
export const insertAndrea10RunSchema = createInsertSchema(andrea10RunsTable);
export const insertAndrea10TradeSchema = createInsertSchema(andrea10TradesTable);
export type Andrea10Run = typeof andrea10RunsTable.$inferSelect;
export type Andrea10Trade = typeof andrea10TradesTable.$inferSelect;
