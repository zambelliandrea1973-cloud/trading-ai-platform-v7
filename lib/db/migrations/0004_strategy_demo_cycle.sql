CREATE TABLE IF NOT EXISTS "strategy_demo_account_bindings" (
  "user_id" text PRIMARY KEY NOT NULL,
  "account_id" text NOT NULL,
  "bound_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "strategy_demo_cycle_runs" (
  "id" bigserial PRIMARY KEY,
  "user_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "idempotency_key" text NOT NULL UNIQUE,
  "cycle_at" timestamptz NOT NULL,
  "state" text NOT NULL CHECK ("state" IN ('WAIT_DATA', 'EVALUATED')),
  "market_snapshot" jsonb,
  "input_quality" jsonb NOT NULL,
  "strategy_states" jsonb NOT NULL,
  "provenance" jsonb NOT NULL,
  "execution_enabled" boolean NOT NULL DEFAULT false CHECK ("execution_enabled" = false),
  "decision_influence" boolean NOT NULL DEFAULT false CHECK ("decision_influence" = false),
  "orders_created" integer NOT NULL DEFAULT 0 CHECK ("orders_created" >= 0),
  "virtual_trades_created" integer NOT NULL DEFAULT 0 CHECK ("virtual_trades_created" >= 0),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "strategy_demo_cycle_runs_user_created_idx"
  ON "strategy_demo_cycle_runs" ("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "strategy_demo_strategy_states" (
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "state" text NOT NULL CHECK ("state" IN ('DISABLED', 'WAIT_DATA', 'EVALUATED')),
  "reason" text NOT NULL,
  "latest_run_id" bigint NOT NULL REFERENCES "strategy_demo_cycle_runs"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "strategy_id")
);

CREATE TABLE IF NOT EXISTS "strategy_demo_virtual_portfolios" (
  "id" serial PRIMARY KEY,
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "state" text NOT NULL DEFAULT 'WAIT_DATA' CHECK ("state" IN ('WAIT_DATA', 'READY')),
  "cash" numeric(20,8),
  "realized_pnl" numeric(20,8),
  "unrealized_pnl" numeric(20,8),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "strategy_demo_virtual_portfolio_scope_unique"
    UNIQUE ("user_id", "strategy_id", "account_id", "symbol")
);

CREATE TABLE IF NOT EXISTS "strategy_demo_virtual_orders" (
  "id" bigserial PRIMARY KEY,
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "signal_key" text NOT NULL,
  "cycle_run_id" bigint NOT NULL REFERENCES "strategy_demo_cycle_runs"("id"),
  "side" text NOT NULL CHECK ("side" IN ('BUY', 'SELL')),
  "quantity" numeric(20,8) NOT NULL CHECK ("quantity" > 0),
  "executable_price" numeric(20,8) NOT NULL CHECK ("executable_price" > 0),
  "spread" numeric(20,8) NOT NULL CHECK ("spread" >= 0),
  "slippage" numeric(20,8) NOT NULL CHECK ("slippage" >= 0),
  "fees" numeric(20,8) NOT NULL CHECK ("fees" >= 0),
  "price_evidence" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "strategy_demo_virtual_orders_signal_key_unique"
    UNIQUE ("user_id", "strategy_id", "signal_key")
);

CREATE TABLE IF NOT EXISTS "strategy_demo_virtual_positions" (
  "id" bigserial PRIMARY KEY,
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "signal_key" text NOT NULL,
  "side" text NOT NULL CHECK ("side" IN ('BUY', 'SELL')),
  "quantity" numeric(20,8) NOT NULL CHECK ("quantity" > 0),
  "opened_at" timestamptz NOT NULL,
  "open_price" numeric(20,8) NOT NULL CHECK ("open_price" > 0),
  "open_evidence" jsonb NOT NULL,
  "closed_at" timestamptz,
  "close_price" numeric(20,8),
  "close_evidence" jsonb,
  "net_pnl" numeric(20,8),
  CONSTRAINT "strategy_demo_virtual_positions_signal_key_unique"
    UNIQUE ("user_id", "strategy_id", "signal_key"),
  CHECK (("closed_at" IS NULL AND "close_price" IS NULL AND "close_evidence" IS NULL AND "net_pnl" IS NULL)
    OR ("closed_at" IS NOT NULL AND "closed_at" >= "opened_at"
      AND "close_price" IS NOT NULL AND "close_price" > 0
      AND "close_evidence" IS NOT NULL AND "net_pnl" IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS "strategy_demo_virtual_trades" (
  "id" bigserial PRIMARY KEY,
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "signal_key" text NOT NULL,
  "cycle_run_id" bigint NOT NULL REFERENCES "strategy_demo_cycle_runs"("id"),
  "side" text NOT NULL CHECK ("side" IN ('BUY', 'SELL')),
  "quantity" numeric(20,8) NOT NULL CHECK ("quantity" > 0),
  "opened_at" timestamptz NOT NULL,
  "closed_at" timestamptz NOT NULL CHECK ("closed_at" > "opened_at"),
  "open_price" numeric(20,8) NOT NULL CHECK ("open_price" > 0),
  "close_price" numeric(20,8) NOT NULL CHECK ("close_price" > 0),
  "spread" numeric(20,8) NOT NULL CHECK ("spread" >= 0),
  "slippage" numeric(20,8) NOT NULL CHECK ("slippage" >= 0),
  "fees" numeric(20,8) NOT NULL CHECK ("fees" >= 0),
  "net_pnl" numeric(20,8) NOT NULL,
  "open_evidence" jsonb NOT NULL,
  "close_evidence" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "strategy_demo_virtual_trades_signal_key_unique"
    UNIQUE ("user_id", "strategy_id", "signal_key")
);

CREATE TABLE IF NOT EXISTS "strategy_demo_schedules" (
  "user_id" text PRIMARY KEY NOT NULL,
  "enabled" boolean NOT NULL DEFAULT false,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "window_from" timestamptz NOT NULL,
  "window_to" timestamptz NOT NULL,
  "session_date" text NOT NULL CHECK ("session_date" ~ '^\d{4}-\d{2}-\d{2}$'),
  "previous_session_date" text NOT NULL CHECK ("previous_session_date" ~ '^\d{4}-\d{2}-\d{2}$'),
  "previous_session_kind" text CHECK ("previous_session_kind" IS NULL OR "previous_session_kind" IN ('REGULAR', 'HALF_DAY')),
  "previous_session_from" timestamptz NOT NULL,
  "previous_session_to" timestamptz NOT NULL,
  "session_kind" text NOT NULL CHECK ("session_kind" IN ('REGULAR', 'HALF_DAY')),
  "interval_seconds" integer NOT NULL CHECK ("interval_seconds" >= 60),
  "next_run_at" timestamptz NOT NULL,
  "last_attempt_at" timestamptz,
  "last_state" text CHECK ("last_state" IN ('WAIT_DATA', 'EVALUATED', 'DISABLED')),
  "last_reason" text,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CHECK ("window_to" > "window_from"),
  CHECK ("previous_session_to" > "previous_session_from"),
  CHECK ("previous_session_date" < "session_date")
);
ALTER TABLE "strategy_demo_schedules"
  ADD COLUMN IF NOT EXISTS "previous_session_kind" text
  CHECK ("previous_session_kind" IN ('REGULAR', 'HALF_DAY'));
CREATE INDEX IF NOT EXISTS "strategy_demo_schedules_due_idx"
  ON "strategy_demo_schedules" ("enabled", "next_run_at");

CREATE TABLE IF NOT EXISTS "strategy_demo_worker_leases" (
  "lease_name" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "strategy_demo_schedule_windows" (
  "user_id" text NOT NULL,
  "window_key" text NOT NULL,
  "attempted_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "window_key")
);