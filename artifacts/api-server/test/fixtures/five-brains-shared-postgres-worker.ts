import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, pool, bertoDemoRunsTable as native, mt5OutboundDevicesTable as devices,
  bertoSimulationsTable as portfolios, strategyEntitlementsTable as grants } from "@workspace/db";
import { GetBertoSimulationsResponse } from "@workspace/api-zod";
import { controlSimulation } from "../../src/lib/berto-simulation-service";
import { configureSharedFiveBrains, getSharedFiveBrains, runSharedFiveBrains, sharedFiveBrainsSignal } from "../../src/lib/fiveBrains-shared-simulation";
import { axiOffsetMs } from "../../src/lib/broker/axi-time";
import { initialFiveBrainsPaperBook } from "../../src/lib/fiveBrains-paper-engine";

const database = new URL(process.env.DATABASE_URL!);
assert.equal(database.hostname, "127.0.0.1");
assert.equal(database.pathname, "/berto_variant_test");
const user = `five-shared-${randomUUID()}`, pc = randomUUID(), account = "test-account";
const scope = and(eq(portfolios.userId, user), eq(portfolios.strategyId, "FIVE_BRAINS_PAPER"));
try {
  await db.insert(devices).values({ id: pc, clerkUserId: user, tokenHash: "test-only", status: "paired", lastSeenAt: new Date() });
  await db.insert(native).values({ userId: user, deviceId: pc, accountId: account,
    activatedAt: new Date(), enabled: true, state: { currency: "EUR", initialBalance: 5000, phase: "MONITORING" } });
  // Only the shared BERTO permission exists. No legacy Five Brains grant or account binding.
  await db.insert(grants).values({ userId: user, strategyId: "BERTO_GOLDEN_SETUP", enabled: true });
  const [before] = await db.select().from(native).where(eq(native.userId, user));
  await controlSimulation(user, "FIVE_BRAINS_PAPER", { action: "start" });
  let report = await getSharedFiveBrains(user);
  assert.equal(report?.enabled, true);
  assert.equal(report?.initialCapital, 5000);
  assert.equal(report?.currency, "EUR");
  const now = Date.now();
  const epoch = (t: number) => (t + axiOffsetMs(t)) / 1000;
  const bars = (ms: number, count: number) => Array.from({ length: count }, (_, i) => ({
    time: epoch(Math.floor(now / ms) * ms - (count - i) * ms),
    open: 100, high: 101, low: 99, close: 100,
  }));
  const market = () => Promise.resolve({ accountId: account, environment: "DEMO", readOnly: true,
    currency: "EUR", observedAt: new Date().toISOString(), brokerSymbol: "US500",
    quoteTime: epoch(Date.now()), bid: 100, ask: 100.2, pointValue: 1,
    minimumLot: 0.01, maximumLot: 1000, lotStep: 0.01,
    bars: { m1: bars(60000, 30), m5: bars(300000, 30) }, closedBars: true });
  const runtime = { attemptedAt: new Date().toISOString(), evaluatedAt: new Date().toISOString(),
    ready: true, proposal: { decision: "BUY", sizeMultiplier: 1 } };
  let lease = randomUUID();
  let [row] = await db.update(portfolios).set({ leaseOwner: lease, leaseUntil: new Date(Date.now() + 60000),
    state: { ...initialFiveBrainsPaperBook(), runtime } }).where(scope).returning();
  await runSharedFiveBrains(row!, lease, market);
  report = await getSharedFiveBrains(user);
  assert.equal(report?.position?.side, "buy", "Uses its own BUY, not a BERTO entry");
  assert.ok((report?.riskAtStop ?? Infinity) <= 100, "Approved 2% of EUR 5000");
  assert.equal(report?.position?.stop, 98.2, "Approved ATR14 M5 stop");
  assert.ok(report?.lastCycleAt);

  await controlSimulation(user, "FIVE_BRAINS_PAPER", { action: "pause" });
  await configureSharedFiveBrains({ userId: user, deviceId: pc, accountId: account, currency: "EUR",
    enabled: true, onlyIfMissing: true });
  report = await getSharedFiveBrains(user);
  assert.equal(report?.enabled, false, "Auto-enrolment cannot undo explicit pause");
  assert.equal(report?.position?.side, "buy", "Pause preserves the open position and history");
  assert.equal(sharedFiveBrainsSignal(runtime, false, Date.now(), true).hardVeto, false,
    "Pause is not a fabricated HOLD or risk veto");
  assert.equal(sharedFiveBrainsSignal(runtime, false, Date.now()).ready, false);
  assert.equal(sharedFiveBrainsSignal(runtime, true, Date.now() + 60000).ready, false);
  assert.equal(sharedFiveBrainsSignal({ ...runtime, ready: false }, true, Date.now()).ready, false);
  assert.equal(sharedFiveBrainsSignal({ ...runtime, evaluatedAt: new Date(Date.now() + 10000).toISOString() }, true, Date.now()).ready, false);
  await assert.rejects(configureSharedFiveBrains({ userId: user, deviceId: "other-pc", accountId: account,
    currency: "EUR", enabled: true }), /migrazione/);
  await assert.rejects(controlSimulation(user, "FIVE_BRAINS_PAPER", { action: "configure", initialCapital: 10000 }), /regole approvate/);
  const [current] = await db.select().from(portfolios).where(scope);
  lease = randomUUID();
  [row] = await db.update(portfolios).set({ leaseOwner: lease, leaseUntil: new Date(Date.now() - 1) }).where(scope).returning();
  await assert.rejects(runSharedFiveBrains(row!, lease, market), /Lease/);
  const [after] = await db.select().from(native).where(eq(native.userId, user));
  assert.deepEqual(after, before, "Native BERTO untouched");
  const [retained] = await db.select().from(portfolios).where(scope);
  assert.deepEqual(retained?.state, current?.state, "Expired worker cannot overwrite the book");
  const responseShape = GetBertoSimulationsResponse.shape.fiveBrains;
  assert.ok(responseShape.parse(await getSharedFiveBrains(user))?.runtime);
  process.stdout.write("Five Brains shared PAPER PostgreSQL checks passed\n");
} finally { await pool.end(); }
