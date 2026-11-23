import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { and, eq, isNull } from "drizzle-orm";
import {
  db, pool, tradingAccountsTable as accounts, decisionMemoryTable as memory,
  auditEventsTable as audit,
  brokerAccountDataStatusTable as readStatuses,
} from "@workspace/db";
import { createV72Router } from "../src/routes/v72";
import { AccountIsolationError } from "../src/lib/broker/account-isolation";
import {
  assignHistoricalMemory, listUnassignedHistory, requireOwnedTradingAccount,
  saveAccountReadStatus,
} from "../src/lib/broker/trading-accounts";

test("PostgreSQL + HTTP isolate two owners and two accounts, preserving ambiguous history", async () => {
  const user = `scope-test-${randomUUID()}`, stranger = `scope-other-${randomUUID()}`;
  const first = randomUUID(), second = randomUUID(), foreign = randomUUID();
  const rollback = new Error("rollback all non-executable fixtures");
  try {
    await assert.rejects(db.transaction(async tx => {
      await tx.insert(accounts).values([
        { id: first, userId: user, displayName: "First test", mode: "PAPER", venue: "INTERNAL" },
        { id: second, userId: user, displayName: "Second test", mode: "PAPER", venue: "INTERNAL" },
        { id: foreign, userId: stranger, displayName: "Other owner", mode: "PAPER", venue: "INTERNAL" },
      ]);
      await assert.rejects(requireOwnedTradingAccount({ userId: stranger, tradingAccountId: first }, tx), AccountIsolationError);
      const app = express();
      app.use(express.json());
      app.use(createV72Router({
        store: tx,
        context: req => {
          const owner = req.header("x-fixture-user");
          const id = req.header("x-trading-account-id");
          if (!owner || !id) throw new AccountIsolationError("Missing explicit fixture context.");
          return Object.freeze({ userId: owner, tradingAccountId: id });
        },
      }));
      const server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const base = `http://127.0.0.1:${address.port}`;
      const call = (path: string, account: string = first, owner = user, method = "GET", body?: unknown) => fetch(base + path, {
        method, headers: { "x-fixture-user": owner, "x-trading-account-id": account, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const seed = { externalId: "same-external-id", symbol: "TEST", algorithmVersion: "fixture",
        regime: "fixture", decision: "WAIT", userId: stranger, tradingAccountId: foreign,
        confidence: "0", sizeMultiplier: "0", rationale: "test only", brainSnapshot: {}, marketSnapshot: {} };
      try {
        assert.equal((await call("/decision-memory/recent", "")).status, 403);
        assert.equal((await call("/decision-memory/recent", foreign)).status, 403);
        assert.equal((await call("/decision-memory/recent", first, stranger)).status, 403);
        const created = await call("/decision-memory", first, user, "POST", seed);
        assert.equal(created.status, 201);
        const row = await created.json() as typeof memory.$inferSelect;
        assert.equal(row.userId, user, "body cannot override authenticated owner");
        assert.equal(row.tradingAccountId, first, "body cannot override selected account");
        assert.equal((await call("/decision-memory", first, user, "POST", seed)).status, 409);
        assert.equal((await call("/decision-memory", second, user, "POST", seed)).status, 201,
          "deduplication belongs to account, not global external identifier");
        assert.equal((await call("/decision-memory/same-external-id/outcome", foreign, stranger, "PATCH", { outcomeR: 99 })).status, 404);
        assert.equal((await call("/decision-memory/same-external-id/outcome", first, user, "PATCH", { outcomeR: 2 })).status, 200);
        const listFirst = await (await call("/decision-memory/recent", first)).json() as Array<typeof memory.$inferSelect>;
        const listSecond = await (await call("/decision-memory/recent", second)).json() as Array<typeof memory.$inferSelect>;
        assert.equal(listFirst.length, 1); assert.equal(listSecond.length, 1);
        assert.equal(Number(listFirst[0]!.outcomeR), 2);
        assert.equal(listSecond[0]!.outcomeR, null);
        const interleaved = await Promise.all(Array.from({ length: 16 }, async (_, i) => {
          const account = i % 2 ? second : first;
          const response = await call("/decision-memory/recent", account);
          return { account, rows: await response.json() as Array<typeof memory.$inferSelect> };
        }));
        assert.ok(interleaved.every(result =>
          result.rows.length === 1 && result.rows.every(row => row.tradingAccountId === result.account && row.userId === user)),
        "overlapping HTTP requests never share a mutable account context");
        await saveAccountReadStatus({ userId: user, tradingAccountId: first }, "history", "available", tx);
        await saveAccountReadStatus({ userId: user, tradingAccountId: second }, "history", "unavailable", tx);
        const statuses = await tx.select().from(readStatuses).where(eq(readStatuses.userId, user));
        assert.equal(statuses.find(s => s.tradingAccountId === first)?.status, "available");
        assert.equal(statuses.find(s => s.tradingAccountId === second)?.status, "unavailable");
        const [legacy] = await tx.insert(memory).values({ ...seed, externalId: "legacy",
          userId: user, tradingAccountId: null }).returning();
        const [unowned] = await tx.insert(memory).values({ ...seed, externalId: "unowned-legacy",
          userId: null, tradingAccountId: null }).returning();
        assert.deepEqual((await listUnassignedHistory(user, tx)).map(r => r.id), [legacy!.id]);
        assert.equal((await (await call("/decision-memory/recent", first)).json() as unknown[]).length, 1,
          "legacy does not silently become selected-account data");
        await assert.rejects(assignHistoricalMemory({ userId: stranger, tradingAccountId: foreign }, legacy!.id, tx), AccountIsolationError);
        await assert.rejects(assignHistoricalMemory({ userId: user, tradingAccountId: first }, unowned!.id, tx), AccountIsolationError);
        await assignHistoricalMemory({ userId: user, tradingAccountId: first }, legacy!.id, tx);
        await assignHistoricalMemory({ userId: user, tradingAccountId: first }, legacy!.id, tx);
        assert.equal((await tx.select().from(audit).where(and(eq(audit.clerkUserId, user),
          eq(audit.tradingAccountId, first)))).length, 1, "idempotent confirmation writes one audit event");
        await assert.rejects(assignHistoricalMemory({ userId: user, tradingAccountId: second }, legacy!.id, tx),
          /cannot be reassigned/);
        assert.equal((await (await call("/decision-memory/recent", first)).json() as unknown[]).length, 2);
        assert.equal((await tx.select().from(memory).where(and(eq(memory.id, unowned!.id), isNull(memory.userId)))).length, 1,
          "unowned history preserved untouched");
        await assert.rejects(tx.transaction(async savepoint => {
          await savepoint.insert(memory).values({ ...seed, externalId: "bad-owner", userId: stranger, tradingAccountId: first });
        }), error => error instanceof Error && (error.cause as { code?: string })?.code === "23503");
        await assert.rejects(tx.transaction(async savepoint => {
          await savepoint.insert(accounts).values({ id: randomUUID(), userId: user, displayName: "No live",
            mode: "LIVE", venue: "MT5" });
        }), error => error instanceof Error && (error.cause as { code?: string })?.code === "23514");
      } finally {
        server.close();
        server.closeAllConnections();
        await once(server, "close");
      }
      throw rollback;
    }), error => error === rollback);
    assert.equal((await db.select().from(accounts).where(eq(accounts.userId, user))).length, 0);
    assert.equal((await db.select().from(memory).where(eq(memory.userId, user))).length, 0);
  } finally { await pool.end(); }
});
