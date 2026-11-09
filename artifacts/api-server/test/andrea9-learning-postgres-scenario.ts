import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, pool, bertoSimulationsTable as portfolios, bertoSimulationTradesTable as trades,
  andrea9EventsTable as journal, bertoDemoOrdersTable as orders } from "@workspace/db";
import { GetAndrea9Response } from "@workspace/api-zod";
import { runAndrea9Cycle, getAndrea9 } from "../src/lib/andrea9-service";
import { initialAndrea9, ANDREA9_ID, type Book } from "../src/lib/andrea9-engine";
import { initialLearning } from "../src/lib/andrea9-learning";
import { newLearningState, type RuleOutcome } from "../src/lib/adaptive-paper-learning";
import { at, nativeSnapshot } from "./andrea9-fixtures";
import { source } from "../src/lib/berto-simulation-service";

const activated = "2026-09-01T00:00:00.000Z";
function trials(rule: string, r: number): RuleOutcome[] {
  return Array.from({ length: 40 }, (_, i) => ({
    id: `${rule}:${i}`, rule, symbol: "US500", side: "buy", r, kind: "COUNTERFACTUAL",
    openedAt: new Date(Date.parse(activated) + i * 86400000 + 3600000).toISOString(),
    closedAt: new Date(Date.parse(activated) + i * 86400000 + 7200000).toISOString(),
  }));
}
try {
  for (const negative of [false, true]) {
    const user = `learning-fixture-${negative}`, device = `learning-device-${negative}`, account = `learning-account-${negative}`;
    const id = `${user}:andrea9`, peerId = `${user}:berto2`;
    const book = initialAndrea9(activated);
    book.params.commissionPerLot = 0;
    book.learning = initialLearning();
    book.learning.symbols.US500 = newLearningState(activated);
    book.learning.symbols.US500.outcomes = [...trials("baseline", .2), ...trials("responsive", 1)];
    const peerBook = { positions: [], cash: 5000, equity: 5000, peak: 5000, maxDrawdown: 0 };
    await db.insert(portfolios).values([
      { id, userId: user, strategyId: ANDREA9_ID, accountId: account, deviceId: device, enabled: true,
        initialCapital: 5000, currency: "EUR", state: book, leaseOwner: "learning-lease",
        leaseUntil: new Date(Date.now() + 60000) },
      { id: peerId, userId: user, strategyId: "BERTO_VARIANT_2", brokerSymbol: "US500",
        accountId: account, deviceId: device, enabled: true, initialCapital: 5000, currency: "EUR",
        state: peerBook, startedAt: new Date(activated) },
    ]);
    await db.insert(trades).values(trials("BERTO_VARIANT_2", negative ? -1 : .8).map(t => ({
      id: `${user}:${t.id}`, userId: user, strategyId: "BERTO_VARIANT_2", closedAt: new Date(t.closedAt),
      evidence: { id: t.id, group: t.id, side: "buy", openedAt: t.openedAt, closedAt: t.closedAt,
        riskAmount: 10, netProfit: t.r * 10 },
    })));
    // A profitable trade belonging to another owner must never enter this user's model.
    await db.insert(trades).values({ id: `${user}:foreign`, userId: `${user}-other`,
      strategyId: "BERTO_VARIANT_2", closedAt: new Date(at - 1000),
      evidence: { group: "foreign", side: "buy", openedAt: activated,
        closedAt: new Date(at - 1000).toISOString(), riskAmount: 1, netProfit: 1000000 } });
    const requests: number[] = [];
    const deps = {
      source: async () => ({
        device: { deviceId: device, clerkUserId: user, status: "paired", lastSeenAt: new Date(at) },
        main: { accountId: account, deviceId: device, state: { currency: "EUR", brokerSymbol: "US500" } },
      } as unknown as Awaited<ReturnType<typeof source>>),
      entitled: async () => true, now: () => new Date(at),
      inventory: async () => [{ brokerSymbol: "US500", symbol: "US500", description: "S&P" },
        { brokerSymbol: "USTECH", symbol: "NASDAQ", description: "Nasdaq cash" }],
      read: async (_device: string, path: string) => {
        const query = new URL(path, "https://fixture.invalid").searchParams;
        requests.push(Number(query.get("riskBudget")));
        return { ...nativeSnapshot(query.get("brokerSymbol")!, at), accountId: account,
          riskBudget: Number(query.get("riskBudget")) };
      },
    };
    const [row] = await db.select().from(portfolios).where(eq(portfolios.id, id));
    await runAndrea9Cycle(row!, "learning-lease", deps);
    const [persisted] = await db.select().from(portfolios).where(eq(portfolios.id, id));
    const updated = persisted!.state as Book;
    const state = updated.learning!.symbols.US500;
    if (!negative) {
      assert.equal(state.profile, "responsive");
      assert.ok(Math.abs(requests[0] - 20) < 1e-8, "MT5 sizing request uses learned risk, not merely a report label");
      assert.ok(updated.position, "Validated parameters actually reach the entry path");
      const [opened] = await db.select().from(journal).where(and(eq(journal.userId, user), eq(journal.type, "OPEN")));
      assert.equal((opened!.detail as { params: { zThreshold: number } }).params.zThreshold, 1.6);
      assert.equal(updated.learning!.combinations.US500.length, 1);
    } else {
      assert.equal(state.entryBlocked, true);
      assert.notEqual(updated.position?.symbol, "US500", "US500 losses block US500 entries, not an unrelated contract");
      assert.ok(state.shadows.length > 0, "Loss veto does not disable alternative observation");
      assert.match(persisted!.reason!, /WAIT_LEARNING_LOSSES/);
    }
    assert.equal(updated.cash, 5000, "Source gains and losses are never pooled into Andrea9 cash");
    const [peer] = await db.select().from(portfolios).where(eq(portfolios.id, peerId));
    assert.deepEqual(peer!.state, peerBook, "Learning does not change the source BERTO's rules or book");
    const report = GetAndrea9Response.parse(await getAndrea9(user));
    const learning = report.diagnostics.adaptiveLearning as Record<string, unknown>;
    assert.equal((learning.sources as { observations: number }[])[0].observations, 40);
    assert.ok(learning.lastCheckedAt);
    assert.ok(!JSON.stringify(learning).includes('"outcomes"'), "Large laboratory arrays stay server-side");
    assert.equal((await db.select().from(orders).where(eq(orders.userId, user))).length, 0, "No broker order path");
  }
  process.stdout.write("Andrea9 learning: persisted adoption, risk sizing, loss veto, source isolation and HTTP proof passed.\n");
} finally { await pool.end(); }
