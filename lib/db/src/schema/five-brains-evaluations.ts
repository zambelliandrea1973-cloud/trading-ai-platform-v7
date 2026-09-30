import { pgTable, serial, text, timestamp, jsonb, integer, numeric, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/** Append-only DEMO evidence. No broker order or actual execution is represented here. */
export const fiveBrainsEvaluationsTable = pgTable("five_brains_evaluations", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  accountId: text("account_id").notNull(),
  symbol: text("symbol").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  evidence: jsonb("evidence").notNull(),
});

export const insertFiveBrainsEvaluationSchema = createInsertSchema(fiveBrainsEvaluationsTable).omit({ id: true, createdAt: true });
export type InsertFiveBrainsEvaluation = z.infer<typeof insertFiveBrainsEvaluationSchema>;

export const fiveBrainsVirtualMarksTable = pgTable("five_brains_virtual_marks", {
  id: serial("id").primaryKey(),
  evaluationId: integer("evaluation_id").notNull().references(() => fiveBrainsEvaluationsTable.id),
  userId: text("user_id").notNull(),
  quoteAt: timestamp("quote_at", { withTimezone: true }).notNull(),
  exitPrice: numeric("exit_price", { precision: 22, scale: 8 }).notNull(),
  returnPct: numeric("return_pct", { precision: 16, scale: 6 }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [uniqueIndex("five_brains_mark_quote_idx").on(table.evaluationId, table.quoteAt)]);