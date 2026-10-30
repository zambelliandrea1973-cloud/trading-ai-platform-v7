import { jsonb, pgTable, text, timestamp, index } from "drizzle-orm/pg-core";

/** Append-only PAPER decisions, including rejected signals; these are not broker fills. */
export const andrea9EventsTable = pgTable("andrea9_events", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  type: text("type").notNull(),
  symbol: text("symbol").notNull(),
  detail: jsonb("detail").notNull(),
}, t => [index("andrea9_events_owner_time").on(t.userId, t.observedAt)]);
