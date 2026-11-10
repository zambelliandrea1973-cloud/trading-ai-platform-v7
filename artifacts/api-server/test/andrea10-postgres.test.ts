import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, andrea10RunsTable as runs, andrea10TradesTable as trades, andrea10EventsTable as events,
  andrea10PaperRunsTable as paperRuns, andrea10PaperTradesTable as paperTrades, pool } from "@workspace/db";
import { auditEvent } from "../src/lib/andrea10/audit";

test("PostgreSQL enforces persistent deduplication and one active ANDREA10 position across symbols/modes", async () => {
  const owner = `andrea10-test-${randomUUID()}`, first = randomUUID();
  const rollback = new Error("fixture rollback");
  try {
    await assert.rejects(db.transaction(async tx => {
      await tx.insert(runs).values({ userId: owner, deviceId: "non-executable-fixture", accountId: "fixture", state: {} });
      const [row] = await tx.select().from(runs).where(eq(runs.userId, owner)).for("update");
      assert.equal(row!.mode, "OFF");
      const scope = { userId: owner, accountId: "fixture", mode: "SIMULATION" };
      const evidence = auditEvent(scope, "SIGNAL", { reason: "TEST_ONLY", side: "BUY" }, "signal", "same");
      await tx.insert(events).values(evidence);
      await tx.insert(events).values(evidence).onConflictDoNothing();
      await tx.insert(events).values(auditEvent(scope, "ORDER_NOT_SENT", { reason: "RISK_BLOCK" }, "signal"));
      const journal = await tx.select().from(events).where(eq(events.userId, owner));
      assert.equal(journal.length, 2, "signal preserved once and rejection appended, never overwriting");
      assert.ok(journal.every(e => e.recordedAt instanceof Date && e.observedAt instanceof Date));
      const seed = { id: first, userId: owner, accountId: "fixture", mode: "SIMULATION",
        signalKey: "closed-h1-us500", status: "OPEN", detail: { symbol: "US500" }, openedAt: new Date() };
      await tx.insert(trades).values(seed);
      const parallel = await tx.insert(trades).values({ ...seed, id: randomUUID(),
        signalKey: "closed-h1-nasdaq", mode: "DEMO", detail: { symbol: "NASDAQ" } })
        .onConflictDoNothing().returning();
      assert.equal(parallel.length, 0, "a second symbol/mode cannot bypass the global bot position limit");
      await tx.update(trades).set({ status: "CLOSED", closedAt: new Date() }).where(eq(trades.id, first));
      const duplicate = await tx.insert(trades).values({ ...seed, id: randomUUID() })
        .onConflictDoNothing().returning();
      assert.equal(duplicate.length, 0, "a closed signal is still consumed after restart");
      const next = await tx.insert(trades).values({ ...seed, id: randomUUID(), signalKey: "next-closed-h1" })
        .onConflictDoNothing().returning();
      assert.equal(next.length, 1);
      // A separate PAPER portfolio has its own persistent one-position limit.
      // All fixtures stay inside this transaction and can never reach a scheduler.
      await tx.insert(paperRuns).values({ userId: owner, mode: "SIMULATION",
        deviceId: "non-executable-fixture", accountId: "fixture", state: {} });
      const paperSeed = { ...seed, id: randomUUID(), signalKey: "paper-h1" };
      await tx.insert(paperTrades).values(paperSeed);
      const paperSecond = await tx.insert(paperTrades).values({ ...paperSeed,
        id: randomUUID(), signalKey: "paper-second-symbol" }).onConflictDoNothing().returning();
      assert.equal(paperSecond.length, 0, "one PAPER position across both symbols");
      await tx.update(paperRuns).set({ mode: "OFF" }).where(eq(paperRuns.userId, owner));
      assert.equal((await tx.select().from(runs).where(eq(runs.userId, owner)))[0]!.mode, "OFF",
        "independent fixture broker state unchanged");
      assert.equal((await tx.select().from(trades).where(eq(trades.userId, owner))).filter(t => t.status === "OPEN").length, 1,
        "stopping PAPER does not remove broker-channel exposure");
      assert.equal((await tx.select().from(paperTrades).where(eq(paperTrades.userId, owner))).length, 1,
        "stopping PAPER retains its own position for management");
      throw rollback;
    }), error => error === rollback);
    const persisted = await db.select().from(runs).where(eq(runs.userId, owner));
    assert.equal(persisted.length, 0, "all fixtures rolled back; no bot activation");
    assert.equal((await db.select().from(events).where(eq(events.userId, owner))).length, 0);
    assert.equal((await db.select().from(paperRuns).where(eq(paperRuns.userId, owner))).length, 0);
    assert.equal((await db.select().from(paperTrades).where(eq(paperTrades.userId, owner))).length, 0);
  } finally { await pool.end(); }
});
