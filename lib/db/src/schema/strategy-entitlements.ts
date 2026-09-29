import { pgTable, primaryKey, serial, text, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * An enabled row grants DEMO entitlement only. It does not set or imply the
 * user's run mode, and it can never authorize LIVE execution.
 */
export const strategyEntitlementsTable = pgTable("strategy_entitlements", {
  userId: text("user_id").notNull(),
  strategyId: text("strategy_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  updatedByAdminUserId: text("updated_by_admin_user_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.strategyId] }),
]);

/** Append-only record of each explicit admin grant or revoke. */
export const strategyEntitlementAuditTable = pgTable("strategy_entitlement_audit", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  strategyId: text("strategy_id").notNull(),
  enabled: boolean("enabled").notNull(),
  changedByAdminUserId: text("changed_by_admin_user_id").notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }).defaultNow().notNull(),
});

export const insertStrategyEntitlementSchema =
  createInsertSchema(strategyEntitlementsTable).omit({ updatedAt: true });
export const insertStrategyEntitlementAuditSchema =
  createInsertSchema(strategyEntitlementAuditTable).omit({ id: true, changedAt: true });
export type InsertStrategyEntitlement = z.infer<typeof insertStrategyEntitlementSchema>;
export type InsertStrategyEntitlementAudit =
  z.infer<typeof insertStrategyEntitlementAuditSchema>;
export type StrategyEntitlement = typeof strategyEntitlementsTable.$inferSelect;
export type StrategyEntitlementAudit = typeof strategyEntitlementAuditTable.$inferSelect;