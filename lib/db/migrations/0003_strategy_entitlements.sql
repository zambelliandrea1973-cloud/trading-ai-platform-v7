CREATE TABLE IF NOT EXISTS "strategy_entitlements" (
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "updated_by_admin_user_id" text,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "strategy_entitlements_pk" PRIMARY KEY ("user_id", "strategy_id")
);

CREATE INDEX IF NOT EXISTS "strategy_entitlements_strategy_idx"
  ON "strategy_entitlements" ("strategy_id", "enabled");

CREATE TABLE IF NOT EXISTS "strategy_entitlement_audit" (
  "id" serial PRIMARY KEY,
  "user_id" text NOT NULL,
  "strategy_id" text NOT NULL,
  "enabled" boolean NOT NULL,
  "changed_by_admin_user_id" text NOT NULL,
  "changed_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "strategy_entitlement_audit_lookup_idx"
  ON "strategy_entitlement_audit" ("user_id", "strategy_id", "changed_at");