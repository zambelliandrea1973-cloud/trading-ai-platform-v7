import { boolean, doublePrecision, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/** Internal paper portfolios never share tables with broker order intents. */
export const bertoSimulationsTable = pgTable("berto_simulations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  strategyId: text("strategy_id").notNull(),
  deviceId: text("device_id").notNull(),
  accountId: text("account_id").notNull(),
  brokerSymbol: text("broker_symbol"),
  enabled: boolean("enabled").notNull().default(false),
  initialCapital: doublePrecision("initial_capital").notNull(),
  currency: text("currency").notNull(),
  commissionPerLot: doublePrecision("commission_per_lot").notNull().default(0),
  slippagePoints: doublePrecision("slippage_points").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  lastCycleAt: timestamp("last_cycle_at", { withTimezone: true }),
  phase: text("phase").notNull().default("WAIT_DATA"),
  reason: text("reason"),
  state: jsonb("state").notNull().default({}),
  leaseOwner: text("lease_owner"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
}, t => [uniqueIndex("berto_simulations_owner_method").on(t.userId, t.strategyId)]);

export const bertoSimulationTradesTable = pgTable("berto_simulation_trades", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  strategyId: text("strategy_id").notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
  evidence: jsonb("evidence").notNull(),
});
