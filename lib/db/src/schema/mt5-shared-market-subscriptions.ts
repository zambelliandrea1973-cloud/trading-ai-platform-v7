import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { mt5SharedMarketFeedsTable } from "./mt5-shared-market-feeds";

/** One current parameter set per consumer/channel; equal subscriptions share a stream. */
export const mt5SharedMarketSubscriptionsTable = pgTable("mt5_shared_market_subscriptions", {
  id: text("id").primaryKey(),
  streamId: text("stream_id").notNull().references(() => mt5SharedMarketFeedsTable.id, { onDelete: "cascade" }),
  demandUntil: timestamp("demand_until", { withTimezone: true }).notNull(),
});
export const insertMt5SharedMarketSubscriptionSchema = createInsertSchema(mt5SharedMarketSubscriptionsTable);
export type Mt5SharedMarketSubscription = typeof mt5SharedMarketSubscriptionsTable.$inferSelect;
