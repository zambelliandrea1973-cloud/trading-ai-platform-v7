CREATE TABLE IF NOT EXISTS "five_brains_evaluations" (
  "id" serial PRIMARY KEY,
  "user_id" text NOT NULL,
  "account_id" text NOT NULL,
  "symbol" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "evidence" jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS "five_brains_evaluations_user_time_idx"
  ON "five_brains_evaluations" ("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "five_brains_virtual_marks" (
  "id" serial PRIMARY KEY,
  "evaluation_id" integer NOT NULL REFERENCES "five_brains_evaluations" ("id"),
  "user_id" text NOT NULL,
  "quote_at" timestamptz NOT NULL,
  "exit_price" numeric(22, 8) NOT NULL,
  "return_pct" numeric(16, 6) NOT NULL,
  "recorded_at" timestamptz DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "five_brains_mark_quote_idx"
  ON "five_brains_virtual_marks" ("evaluation_id", "quote_at");