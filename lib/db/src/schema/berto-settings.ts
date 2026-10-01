import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** User-owned parameters, never broker credentials or execution authorizations. */
export const bertoSettingsTable = pgTable("berto_settings", {
  userId: text("user_id").primaryKey(),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});