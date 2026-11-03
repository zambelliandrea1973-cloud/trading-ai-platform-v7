import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { mt5OutboundDevicesTable } from "./mt5-outbound";

/** One acquisition in flight per physical terminal, across API replicas. */
export const mt5SharedMarketLeasesTable = pgTable("mt5_shared_market_leases", {
  deviceId: text("device_id").primaryKey().references(() => mt5OutboundDevicesTable.id, { onDelete: "cascade" }),
  owner: text("owner"),
  until: timestamp("until", { withTimezone: true }),
});
export const insertMt5SharedMarketLeaseSchema = createInsertSchema(mt5SharedMarketLeasesTable);
export type Mt5SharedMarketLease = typeof mt5SharedMarketLeasesTable.$inferSelect;
