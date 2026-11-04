import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { mt5OutboundDevicesTable } from "./mt5-outbound";

/** Latest native market sample only. Never broker orders, positions or news. */
export const mt5SharedMarketFeedsTable = pgTable("mt5_shared_market_feeds", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  deviceId: text("device_id").notNull().references(() => mt5OutboundDevicesTable.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  currency: text("currency").notNull(),
  path: text("path").notNull(),
  demandUntil: timestamp("demand_until", { withTimezone: true }).notNull(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  receivedAt: timestamp("received_at", { withTimezone: true }),
  revision: integer("revision").notNull().default(0),
  payload: jsonb("payload"),
  // Separate TOAST value: quote-only writes must never serialize native history.
  // Nullable columns keep pre-existing full payloads readable until a valid publication.
  history: jsonb("history"),
  historyVersion: text("history_version"),
  fallbackHistory: boolean("fallback_history").notNull().default(false),
  lastError: text("last_error"),
}, table => [index("mt5_shared_market_feeds_demand_due_idx").on(table.demandUntil, table.nextAttemptAt)]);
export const insertMt5SharedMarketFeedSchema = createInsertSchema(mt5SharedMarketFeedsTable);
export type Mt5SharedMarketFeed = typeof mt5SharedMarketFeedsTable.$inferSelect;
