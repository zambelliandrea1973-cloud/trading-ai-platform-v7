import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  db, tradingAccountsTable as accounts, decisionMemoryTable as memory,
  auditEventsTable as audit, mt5OutboundDevicesTable as devices,
  brokerAccountDataStatusTable as readStatuses,
} from "@workspace/db";
import type { TradingAccount } from "@workspace/db";
import { createDeviceAdapter } from "./execution-device";
import { AccountIsolationError } from "./account-isolation";
import type { BrokerDataEndpoint, BrokerDataReadStatus } from "./contract";

export type AccountContext = Readonly<{ userId: string; tradingAccountId: string }>;
export class AccountConflictError extends Error {}
export type AccountDatabase = Pick<typeof db, "select" | "insert" | "update" | "transaction">;

export function accountSummary(account: TradingAccount) {
  return {
    id: account.id, displayName: account.displayName, mode: account.mode,
    venue: account.venue, externalAccountId: account.externalAccountId,
    deviceId: account.deviceId, verifiedAt: account.verifiedAt?.toISOString() ?? null,
  };
}

export async function requireOwnedTradingAccount(context: AccountContext, store: AccountDatabase = db) {
  if (!context.userId?.trim() || !context.tradingAccountId?.trim()) {
    throw new AccountIsolationError("Explicit authenticated trading-account context required.");
  }
  const [account] = await store.select().from(accounts).where(and(
    eq(accounts.userId, context.userId), eq(accounts.id, context.tradingAccountId),
  ));
  if (!account) throw new AccountIsolationError("Trading account unavailable for this user.");
  return account;
}

export async function listOwnedTradingAccounts(userId: string, store: AccountDatabase = db) {
  return store.select().from(accounts).where(eq(accounts.userId, userId)).orderBy(desc(accounts.createdAt));
}

export async function saveAccountReadStatus(context: AccountContext, endpoint: BrokerDataEndpoint,
  status: BrokerDataReadStatus, store: AccountDatabase = db) {
  await requireOwnedTradingAccount(context, store);
  const lastCheckedAt = new Date();
  await store.insert(readStatuses).values({ ...context, endpoint, status, lastCheckedAt })
    .onConflictDoUpdate({
      target: [readStatuses.userId, readStatuses.tradingAccountId, readStatuses.endpoint],
      set: { status, lastCheckedAt },
    });
}

export async function registerOwnedTradingAccount(userId: string, input: {
  displayName: string; mode: "PAPER" | "DEMO"; deviceId?: string;
}) {
  if (!userId.trim() || !input.displayName.trim() || input.displayName.trim().length > 80) {
    throw new AccountConflictError("A valid owner and account name are required.");
  }
  let native: { externalAccountId: string; deviceId: string; verifiedAt: Date } | null = null;
  if (input.mode === "DEMO") {
    if (!input.deviceId) throw new AccountConflictError("Select an owned, online MT5 PC.");
    const [device] = await db.select().from(devices).where(and(
      eq(devices.id, input.deviceId), eq(devices.clerkUserId, userId), eq(devices.status, "paired"),
      eq(devices.terminalType, "MT5"),
    ));
    const age = Date.now() - (device?.lastSeenAt?.getTime() ?? 0);
    if (!device || age < -1000 || age > 30_000) throw new AccountConflictError("Owned MT5 PC is not online.");
    const snapshot = await createDeviceAdapter(device.id).getAccountSnapshot();
    const snapshotAge = Date.now() - Date.parse(snapshot.observedAt ?? "");
    if (snapshot.accountIdentityVerified !== true || snapshot.accountEnvironment !== "DEMO" ||
      snapshot.terminalType !== "MT5" || !snapshot.externalAccountId ||
      !Number.isFinite(snapshotAge) || snapshotAge < -1000 || snapshotAge > 30_000) {
      throw new AccountConflictError("Fresh native DEMO identity required; no broker order was sent.");
    }
    native = { externalAccountId: snapshot.externalAccountId, deviceId: device.id, verifiedAt: new Date(snapshot.observedAt!) };
  } else if (input.deviceId) {
    throw new AccountConflictError("An internal PAPER account cannot bind a broker PC.");
  }
  return db.transaction(async tx => {
    const [created] = await tx.insert(accounts).values({
      id: randomUUID(), userId, displayName: input.displayName.trim(),
      mode: input.mode, venue: native ? "MT5" : "INTERNAL",
      externalAccountId: native?.externalAccountId ?? null,
      deviceId: native?.deviceId ?? null, verifiedAt: native?.verifiedAt ?? null,
    }).onConflictDoNothing().returning();
    if (created) return created;
    // Re-registration is not an implicit device or account switch.
    if (native) {
      const [existing] = await tx.select().from(accounts).where(and(
        eq(accounts.userId, userId), eq(accounts.venue, "MT5"),
        eq(accounts.mode, "DEMO"), eq(accounts.externalAccountId, native.externalAccountId),
      ));
      if (existing?.deviceId === native.deviceId) return existing;
    }
    throw new AccountConflictError("Account already registered with a different binding.");
  });
}

export async function listUnassignedHistory(userId: string, store: AccountDatabase = db) {
  return store.select({ id: memory.id, symbol: memory.symbol, createdAt: memory.createdAt })
    .from(memory).where(and(eq(memory.userId, userId), isNull(memory.tradingAccountId)))
    .orderBy(desc(memory.createdAt));
}

/** Only an explicit, owner-authenticated confirmation may assign ambiguous history. */
export async function assignHistoricalMemory(context: AccountContext, recordId: number,
  store: AccountDatabase = db) {
  if (!Number.isSafeInteger(recordId) || recordId < 1) throw new AccountConflictError("Invalid history identifier.");
  return store.transaction(async tx => {
    const account = await requireOwnedTradingAccount(context, tx);
    const [record] = await tx.select().from(memory).where(and(
      eq(memory.id, recordId), eq(memory.userId, context.userId),
    )).for("update");
    if (!record) throw new AccountIsolationError("Historical record unavailable for this user.");
    if (record.tradingAccountId && record.tradingAccountId !== account.id) {
      throw new AccountConflictError("History already belongs to another account and cannot be reassigned.");
    }
    if (!record.tradingAccountId) {
      const snapshot = record.marketSnapshot as Record<string, unknown> | null;
      const historicalAccount = snapshot?.externalAccountId ?? snapshot?.accountId;
      if (historicalAccount != null && String(historicalAccount) !== account.externalAccountId) {
        throw new AccountConflictError("Selected account conflicts with historical broker evidence.");
      }
      await tx.update(memory).set({ tradingAccountId: account.id }).where(and(
        eq(memory.id, record.id), eq(memory.userId, context.userId), isNull(memory.tradingAccountId),
      ));
      await tx.insert(audit).values({
        clerkUserId: context.userId, tradingAccountId: account.id, actor: "system", mode: "paper",
        eventType: "account.history.assigned",
        previousValue: { table: "decision_memory", id: record.id, tradingAccountId: null },
        nextValue: { table: "decision_memory", id: record.id, tradingAccountId: account.id, confirmedByOwner: true },
      });
    }
    return { id: record.id, tradingAccountId: account.id };
  });
}
