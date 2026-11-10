import { pgTable, text, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

// Dedicated append-only application journal; no BERTO permissions or ledger reuse.
export const andrea10EventsTable = pgTable("andrea10_events", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  accountId: text("account_id").notNull(),
  mode: text("mode").notNull(),
  kind: text("kind").notNull(),
  correlationId: text("correlation_id"),
  detail: jsonb("detail").notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("andrea10_events_owner_time").on(t.userId, t.recordedAt)]);

export const insertAndrea10EventSchema = createInsertSchema(andrea10EventsTable);
export type Andrea10Event = typeof andrea10EventsTable.$inferSelect;
