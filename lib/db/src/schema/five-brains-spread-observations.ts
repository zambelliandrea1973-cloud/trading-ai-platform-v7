import { numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/** Append-only, account- and symbol-scoped MT5 quotes used only for PAPER risk evidence. */
export const fiveBrainsSpreadObservationsTable = pgTable("five_brains_spread_observations", {
  id: serial("id").primaryKey(),
  accountId: text("account_id").notNull(),
  symbol: text("symbol").notNull(),
  bid: numeric("bid", { precision: 22, scale: 10 }).notNull(),
  ask: numeric("ask", { precision: 22, scale: 10 }).notNull(),
  spread: numeric("spread", { precision: 22, scale: 10 }).notNull(),
  source: text("source").notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
}, table => [
  uniqueIndex("five_brains_spread_scope_time_idx").on(table.accountId, table.symbol, table.observedAt),
]);

export const insertFiveBrainsSpreadObservationSchema = createInsertSchema(fiveBrainsSpreadObservationsTable);
export type InsertFiveBrainsSpreadObservation = z.infer<typeof insertFiveBrainsSpreadObservationSchema>;
export type FiveBrainsSpreadObservation = typeof fiveBrainsSpreadObservationsTable.$inferSelect;
