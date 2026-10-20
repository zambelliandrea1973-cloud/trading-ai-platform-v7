import { boolean, jsonb, pgTable, uniqueIndex, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export const bertoDemoRunsTable = pgTable("berto_demo_runs", {
  userId: text("user_id").notNull(),
  strategyId: text("strategy_id").notNull().default("BERTO_GOLDEN_SETUP"),
  deviceId: text("device_id").notNull(),
  accountId: text("account_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  activatedAt: timestamp("activated_at", { withTimezone: true }).notNull(),
  state: jsonb("state").notNull().default({}),
  leaseOwner: text("lease_owner"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  lastCycleAt: timestamp("last_cycle_at", { withTimezone: true }),
  error: text("error"),
// Keep profile uniqueness without a primary-key replacement: Publish adds
// columns before indexes, but can create replacement primary keys too early.
}, table => [uniqueIndex("berto_demo_runs_user_strategy_unique").on(table.userId, table.strategyId)]);
export const bertoDemoOrdersTable = pgTable("berto_demo_orders", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  strategyId: text("strategy_id").notNull().default("BERTO_GOLDEN_SETUP"),
  deviceId: text("device_id").notNull(),
  accountId: text("account_id").notNull(),
  level: text("level").notNull(),
  intent: jsonb("intent").notNull(),
  receipt: jsonb("receipt"),
  brokerOrderId: text("broker_order_id"),
  positionId: text("position_id"),
  status: text("status").notNull().default("SUBMITTING"),
  fills: jsonb("fills").notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  error: text("error"),
});
export const insertBertoDemoRunSchema = createInsertSchema(bertoDemoRunsTable);
export const insertBertoDemoOrderSchema = createInsertSchema(bertoDemoOrdersTable);
