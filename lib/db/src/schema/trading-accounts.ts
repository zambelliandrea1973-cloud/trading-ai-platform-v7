import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uniqueIndex, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/** Account registry only; no credentials and no execution authorization. */
export const tradingAccountsTable = pgTable("trading_accounts", {
  userId: text("user_id").notNull(),
  // Keep referenced-column physical order aligned with the composite owner key:
  // the pinned schema introspector reads constraint columns in table order.
  id: text("id").primaryKey(),
  displayName: text("display_name").notNull(),
  mode: text("mode").notNull(),
  venue: text("venue").notNull(),
  externalAccountId: text("external_account_id"),
  deviceId: text("device_id"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  unique("trading_accounts_owner_id_unique").on(t.userId, t.id),
  uniqueIndex("trading_accounts_owner_broker_unique").on(t.userId, t.venue, t.externalAccountId, t.mode),
  check("trading_accounts_no_live", sql`${t.mode} IN ('PAPER', 'DEMO')`),
  check("trading_accounts_kind", sql`
    (${t.mode} = 'PAPER' AND ${t.venue} = 'INTERNAL' AND ${t.externalAccountId} IS NULL AND ${t.deviceId} IS NULL)
    OR (${t.mode} = 'DEMO' AND ${t.venue} IN ('MT4','MT5')
      AND ${t.externalAccountId} IS NOT NULL AND ${t.deviceId} IS NOT NULL AND ${t.verifiedAt} IS NOT NULL)`),
]);

export const insertTradingAccountSchema = createInsertSchema(tradingAccountsTable)
  .omit({ createdAt: true });
export type TradingAccount = typeof tradingAccountsTable.$inferSelect;
export type InsertTradingAccount = z.infer<typeof insertTradingAccountSchema>;
