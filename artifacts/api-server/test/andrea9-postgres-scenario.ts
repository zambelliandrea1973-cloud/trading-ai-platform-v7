import assert from "node:assert/strict";
import { eq, and, sql } from "drizzle-orm";
import { db, pool, bertoSimulationsTable as portfolios, andrea9EventsTable as journal } from "@workspace/db";
import { controlAndrea9, runAndrea9Cycle, getAndrea9 } from "../src/lib/andrea9-service";
import { ANDREA9_ID, type Book } from "../src/lib/andrea9-engine";
import { source } from "../src/lib/berto-simulation-service";
import { initialPaperBook } from "../src/lib/berto-paper-engine";
import { at, nativeSnapshot } from "./andrea9-fixtures";
import { axiOffsetMs } from "../src/lib/broker/axi-time";
import { GetAndrea9Response } from "@workspace/api-zod";

const user = "andrea9-isolated-fixture", id = "existing-berto-fixture";
let clock = at, gap = false;
const getSource = async () => ({
  device: { deviceId: "fixture-pc", clerkUserId: user, status: "paired", lastSeenAt: new Date(clock) },
  main: { accountId: "test-account", deviceId: "fixture-pc", state: { currency: "EUR", brokerSymbol: "US500" } },
} as unknown as Awaited<ReturnType<typeof source>>);
const deps = { source: getSource, entitled: async () => true,
  inventory: async () => [{ brokerSymbol: "US500", symbol: "US500", description: "S&P" },
    { brokerSymbol: "USTECH", symbol: "NASDAQ", description: "Nasdaq cash" }],
  now: () => new Date(clock),
  read: async (_device: string, path: string) => {
    const symbol = new URL(path, "https://fixture.invalid").searchParams.get("brokerSymbol")!;
    const raw = nativeSnapshot(symbol, clock);
    if (gap) {
      raw.bid = 94; raw.ask = 94.02;
      const time = Date.parse("2026-10-30T13:01:00Z");
      raw.bars.m1[raw.bars.m1.length - 1] = { time: (time + axiOffsetMs(time)) / 1000,
        open: 94, high: 94.1, low: 93.9, close: 94 };
    }
    return raw;
  },
};
try {
  const original = initialPaperBook(5000);
  await db.insert(portfolios).values({ id, userId: user, strategyId: "BERTO_VARIANT_2", deviceId: "fixture-pc",
    accountId: "test-account", currency: "EUR", initialCapital: 5000, brokerSymbol: "US500", state: original });
  await controlAndrea9(user, { action: "configure", params: { commissionPerLot: 0 } }, false, deps);
  await controlAndrea9(user, { action: "start" }, false, deps);
  const row = async () => (await db.select().from(portfolios).where(and(eq(portfolios.userId, user), eq(portfolios.strategyId, ANDREA9_ID))))[0]!;
  await db.update(portfolios).set({ state: { ...(await row()).state as Book, activeFrom: new Date(at - 3600000).toISOString() } })
    .where(eq(portfolios.strategyId, ANDREA9_ID));
  const lease = async (name: string) => (await db.update(portfolios).set({ leaseOwner: name, leaseUntil: new Date(Date.now() + 60000) })
    .where(and(eq(portfolios.userId, user), eq(portfolios.strategyId, ANDREA9_ID))).returning())[0]!;
  const staleLease = await lease("cancelled-by-owner");
  await controlAndrea9(user, { action: "pause" }, false, deps);
  await runAndrea9Cycle(staleLease, "cancelled-by-owner", deps);
  assert.equal((await db.select().from(journal)).length, 0, "Pause invalidates a cycle before its local result can commit");
  await controlAndrea9(user, { action: "start" }, false, deps);
  await db.update(portfolios).set({ state: { ...(await row()).state as Book, activeFrom: new Date(at - 3600000).toISOString() } })
    .where(eq(portfolios.strategyId, ANDREA9_ID));
  await runAndrea9Cycle(await lease("entry"), "entry", deps);
  let state = (await row()).state as Book;
  assert.ok(state.position, JSON.stringify(state.diagnostics));
  assert.equal(state.learning!.symbols.US500.phase, "EXPLORING", "An empty learning history must not prevent PAPER experimentation");
  assert.equal(state.position.learningProfile, "responsive");
  assert.equal(state.position.symbol, "US500");
  assert.equal((await db.select().from(journal).where(eq(journal.type, "OPEN"))).length, 1);
  assert.equal(state.cash, 5000);
  assert.equal(state.brokerSymbols.NASDAQ, "USTECH");
  await assert.rejects(() => controlAndrea9(user, { action: "configure", params: { riskPercent: .3 } }, false, deps), /pausa/);
  clock += 1000;
  await runAndrea9Cycle(await lease("restart"), "restart", deps);
  assert.equal((await db.select().from(journal).where(eq(journal.type, "OPEN"))).length, 1, "No duplicated entry after reload/cycle");
  await controlAndrea9(user, { action: "pause" }, false, deps);
  await controlAndrea9(user, { action: "start" }, true, deps);
  assert.equal((await row()).enabled, false, "Background enrolment cannot resume an explicitly paused strategy");
  clock = at + 120000; gap = true;
  await runAndrea9Cycle(await lease("paused-management"), "paused-management", deps);
  const report = GetAndrea9Response.parse(await getAndrea9(user));
  assert.equal(report.closedTrades, 1);
  assert.equal(report.position, null);
  assert.ok(report.balance! < 5000);
  assert.equal(report.phase, "PAUSED");
  assert.ok(report.events.some(e => e.type === "CLOSE" && e.detail.reason === "STOP"));
  const learned = ((await row()).state as Book).learning!.symbols.US500;
  assert.equal(learned.outcomes.filter(o => o.kind === "RECORDED_PAPER").length, 1,
    "An actual PAPER loss becomes learning evidence even before validation");
  assert.equal(new Set(learned.outcomes.map(o => o.id)).size, learned.outcomes.length,
    "The actual closure replaces its matching shadow result rather than doubling evidence");
  const before = report.balance;
  await controlAndrea9(user, { action: "start" }, false, deps);
  assert.equal(((await row()).state as Book).cash, before, "Restart never replenishes the portfolio");
  const [untouched] = await db.select().from(portfolios).where(eq(portfolios.id, id));
  assert.deepEqual(untouched!.state, original, "Existing BERTO book is unchanged");
  assert.equal(untouched!.enabled, false);
  const [atomic] = await db.select({ count: sql<number>`count(*)::int` }).from(journal).where(eq(journal.type, "CLOSE"));
  assert.equal(atomic!.count, 1);
  process.stdout.write("Andrea9 PostgreSQL: entry, one position, pause race, restart, stop, ledger and capital preservation passed.\n");
} finally { await pool.end(); }
