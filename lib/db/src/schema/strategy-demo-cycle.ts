import {
  bigint,
  bigserial,
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

export const strategyDemoAccountBindingsTable = pgTable(
  "strategy_demo_account_bindings",
  {
    userId: text("user_id").notNull(),
    accountId: text("account_id").notNull(),
    boundAt: timestamp("bound_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId] })],
);

export const strategyDemoCycleRunsTable = pgTable(
  "strategy_demo_cycle_runs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    cycleAt: timestamp("cycle_at", { withTimezone: true }).notNull(),
    state: text("state").notNull(),
    marketSnapshot: jsonb("market_snapshot").$type<Record<string, unknown>>(),
    inputQuality: jsonb("input_quality").$type<Record<string, unknown>>().notNull(),
    strategyStates: jsonb("strategy_states").$type<Record<string, unknown>>().notNull(),
    provenance: jsonb("provenance").$type<Record<string, unknown>>().notNull(),
    executionEnabled: boolean("execution_enabled").notNull().default(false),
    decisionInfluence: boolean("decision_influence").notNull().default(false),
    ordersCreated: integer("orders_created").notNull().default(0),
    virtualTradesCreated: integer("virtual_trades_created").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("strategy_demo_cycle_runs_idempotency_key_unique").on(table.idempotencyKey),
  ],
);

export const strategyDemoStrategyStatesTable = pgTable(
  "strategy_demo_strategy_states",
  {
    userId: text("user_id").notNull(),
    strategyId: text("strategy_id").notNull(),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    state: text("state").notNull(),
    reason: text("reason").notNull(),
    latestRunId: bigint("latest_run_id", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.strategyId] })],
);

export const strategyDemoVirtualPortfoliosTable = pgTable(
  "strategy_demo_virtual_portfolios",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    strategyId: text("strategy_id").notNull(),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    state: text("state").notNull().default("WAIT_DATA"),
    cash: numeric("cash", { precision: 20, scale: 8 }),
    realizedPnl: numeric("realized_pnl", { precision: 20, scale: 8 }),
    unrealizedPnl: numeric("unrealized_pnl", { precision: 20, scale: 8 }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("strategy_demo_virtual_portfolio_scope_unique").on(
      table.userId,
      table.strategyId,
      table.accountId,
      table.symbol,
    ),
  ],
);

export const strategyDemoVirtualOrdersTable = pgTable(
  "strategy_demo_virtual_orders",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    strategyId: text("strategy_id").notNull(),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    signalKey: text("signal_key").notNull(),
    cycleRunId: bigint("cycle_run_id", { mode: "number" }).notNull(),
    side: text("side").notNull(),
    quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
    executablePrice: numeric("executable_price", { precision: 20, scale: 8 }).notNull(),
    spread: numeric("spread", { precision: 20, scale: 8 }).notNull(),
    slippage: numeric("slippage", { precision: 20, scale: 8 }).notNull(),
    fees: numeric("fees", { precision: 20, scale: 8 }).notNull(),
    priceEvidence: jsonb("price_evidence").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("strategy_demo_virtual_orders_signal_key_unique").on(
      table.userId,
      table.strategyId,
      table.signalKey,
    ),
  ],
);

export const strategyDemoVirtualPositionsTable = pgTable(
  "strategy_demo_virtual_positions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    strategyId: text("strategy_id").notNull(),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    signalKey: text("signal_key").notNull(),
    side: text("side").notNull(),
    quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    openPrice: numeric("open_price", { precision: 20, scale: 8 }).notNull(),
    openEvidence: jsonb("open_evidence").$type<Record<string, unknown>>().notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closePrice: numeric("close_price", { precision: 20, scale: 8 }),
    closeEvidence: jsonb("close_evidence").$type<Record<string, unknown>>(),
    netPnl: numeric("net_pnl", { precision: 20, scale: 8 }),
  },
  (table) => [
    unique("strategy_demo_virtual_positions_signal_key_unique").on(
      table.userId,
      table.strategyId,
      table.signalKey,
    ),
  ],
);

export const strategyDemoVirtualTradesTable = pgTable(
  "strategy_demo_virtual_trades",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    strategyId: text("strategy_id").notNull(),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    signalKey: text("signal_key").notNull(),
    cycleRunId: bigint("cycle_run_id", { mode: "number" }).notNull(),
    side: text("side").notNull(),
    quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    openPrice: numeric("open_price", { precision: 20, scale: 8 }).notNull(),
    closePrice: numeric("close_price", { precision: 20, scale: 8 }).notNull(),
    spread: numeric("spread", { precision: 20, scale: 8 }).notNull(),
    slippage: numeric("slippage", { precision: 20, scale: 8 }).notNull(),
    fees: numeric("fees", { precision: 20, scale: 8 }).notNull(),
    netPnl: numeric("net_pnl", { precision: 20, scale: 8 }).notNull(),
    openEvidence: jsonb("open_evidence").$type<Record<string, unknown>>().notNull(),
    closeEvidence: jsonb("close_evidence").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("strategy_demo_virtual_trades_signal_key_unique").on(
      table.userId,
      table.strategyId,
      table.signalKey,
    ),
  ],
);

export const strategyDemoSchedulesTable = pgTable(
  "strategy_demo_schedules",
  {
    userId: text("user_id").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    accountId: text("account_id").notNull(),
    symbol: text("symbol").notNull(),
    from: timestamp("window_from", { withTimezone: true }).notNull(),
    to: timestamp("window_to", { withTimezone: true }).notNull(),
    sessionDate: text("session_date").notNull(),
    previousSessionDate: text("previous_session_date").notNull(),
    previousSessionKind: text("previous_session_kind"),
    previousSessionFrom: timestamp("previous_session_from", { withTimezone: true }).notNull(),
    previousSessionTo: timestamp("previous_session_to", { withTimezone: true }).notNull(),
    sessionKind: text("session_kind").notNull(),
    intervalSeconds: integer("interval_seconds").notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastState: text("last_state"),
    lastReason: text("last_reason"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId] })],
);

export const strategyDemoWorkerLeasesTable = pgTable(
  "strategy_demo_worker_leases",
  {
    leaseName: text("lease_name").notNull(),
    ownerId: text("owner_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.leaseName] })],
);

export const strategyDemoScheduleWindowsTable = pgTable(
  "strategy_demo_schedule_windows",
  {
    userId: text("user_id").notNull(),
    windowKey: text("window_key").notNull(),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.windowKey] })],
);