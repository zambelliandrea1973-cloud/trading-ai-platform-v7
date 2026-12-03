import {
  integer,
  index,
  jsonb,
  boolean,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const mt5OutboundPairingsTable = pgTable("mt5_outbound_pairings", {
  clerkUserId: text("clerk_user_id").primaryKey(),
  pairingCodeHash: text("pairing_code_hash").notNull().unique(),
  displayName: text("display_name"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mt4OutboundPairingsTable = pgTable("mt4_outbound_pairings", {
  clerkUserId: text("clerk_user_id").primaryKey(),
  pairingCodeHash: text("pairing_code_hash").notNull().unique(),
  displayName: text("display_name"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mt5OutboundDevicesTable = pgTable("mt5_outbound_devices", {
  id: text("id").primaryKey(),
  clerkUserId: text("clerk_user_id").notNull(),
  terminalType: text("terminal_type").notNull().default("MT5"),
  tokenHash: text("token_hash").notNull(),
  status: text("status").notNull().default("paired"),
  pairedAt: timestamp("paired_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  lastAccountId: text("last_account_id"),
  displayName: text("display_name"),
  clientIdentity: jsonb("client_identity"),
  identityReceivedAt: timestamp("identity_received_at", { withTimezone: true }),
});

export const mt5ExecutionSelectionsTable = pgTable("mt5_execution_selections", {
  userId: text("user_id").primaryKey(),
  deviceId: text("device_id").notNull()
    .references(() => mt5OutboundDevicesTable.id),
  selectedAt: timestamp("selected_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mt4OutboundSelectionsTable = pgTable("mt4_outbound_selections", {
  userId: text("user_id").primaryKey(),
  deviceId: text("device_id").notNull()
    .references(() => mt5OutboundDevicesTable.id),
  selectedAt: timestamp("selected_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mt5ReadVerificationsTable = pgTable("mt5_read_verifications", {
  deviceId: text("device_id").primaryKey()
    .references(() => mt5OutboundDevicesTable.id, { onDelete: "cascade" }),
  report: jsonb("report"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  attemptId: text("attempt_id"),
});

export const mt5OutboundCommandsTable = pgTable("mt5_outbound_commands", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  path: text("path").notNull(),
  status: text("status").notNull().default("queued"),
  responseStatusCode: integer("response_status_code"),
  responseBody: jsonb("response_body"),
  responseHash: text("response_hash"),
  claimTokenHash: text("claim_token_hash"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  callerDeadlineAt: timestamp("caller_deadline_at", { withTimezone: true })
    .notNull().defaultNow(),
  resultCollectionUntil: timestamp("result_collection_until", { withTimezone: true }),
  resultReceivedAt: timestamp("result_received_at", { withTimezone: true }),
  resultLate: boolean("result_late").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  index("mt5_outbound_commands_status_expiry_idx").on(table.status, table.expiresAt),
  index("mt5_outbound_commands_status_created_idx").on(table.status, table.createdAt),
  index("mt5_outbound_commands_result_collection_idx").on(
    table.status, table.resultCollectionUntil,
  ),
]);