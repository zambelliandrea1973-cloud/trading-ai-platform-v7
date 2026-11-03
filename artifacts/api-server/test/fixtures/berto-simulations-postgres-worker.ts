import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { and, eq } from "drizzle-orm";
import { db, pool, bertoDemoRunsTable as mainRuns, mt5OutboundDevicesTable as devices,
  strategyEntitlementsTable as grants, bertoSimulationsTable as runs, bertoSimulationTradesTable as trades } from "@workspace/db";
import { GetBertoSimulationsResponse } from "@workspace/api-zod";
import { Mt5OutboundService } from "../../src/lib/broker/outbound-store";
import { mt5OutboundStore } from "../../src/lib/broker/outbound-postgres-store";
import { controlSimulation, getSimulations, runSimulation as runSimulationCycle, validatePaperSnapshot } from "../../src/lib/berto-simulation-service";
import { createSharedBertoFeed } from "../../src/lib/berto-shared-feed";
import { initialPaperBook, PAPER_IDS, type PaperBook, type PaperPosition } from "../../src/lib/berto-paper-engine";
import { axiOffsetMs } from "../../src/lib/broker/axi-time";
const database = new URL(process.env.DATABASE_URL!);
assert.equal(database.hostname, "127.0.0.1"); assert.equal(database.pathname, "/berto_variant_test");
const user = `paper-fixture-${randomUUID()}`, device = randomUUID(), account = "900001";
// Exercise the explicit legacy reader as an injected compatibility dependency.
// The default autonomous broadcast path has its own PostgreSQL scenario.
const compatibility = createSharedBertoFeed((pc, path, timeout) => new Mt5OutboundService(mt5OutboundStore).request(pc, path, timeout));
const runSimulation: typeof runSimulationCycle = (row, lease) => runSimulationCycle(row, lease, () =>
  compatibility.snapshot({ deviceId: row.deviceId, accountId: row.accountId, currency: row.currency,
    strategyId: row.strategyId, symbol: "US500", brokerSymbol: row.brokerSymbol }));
let remoteReads = 0, environment = "DEMO", legacy = false;
const scope = (method: string) => and(eq(runs.userId, user), eq(runs.strategyId, method));
function brokerEpoch(now: Date) {
  return Math.floor((now.getTime() + axiOffsetMs(now.getTime())) / 1000);
}
const snapshot = () => {
  const now = new Date(), stamp = brokerEpoch(now), minute = Math.floor(stamp / 60) * 60;
  return { accountId: account, environment, readOnly: true, observedAt: now.toISOString(), currency: "EUR", brokerSymbol: "US500",
    bid: 94, ask: 95, quoteTime: stamp, pip: .01, pointValue: 1, minimumLot: .01, maximumLot: 50, lotStep: .01,
    bars: { m1: [{ time: minute - 60, open: 98, high: 99, low: 94, close: 94 },
      { time: minute, open: 94, high: 94, low: 94, close: 94 }], m5: [], m15: [], d1: [] } };
};
mock.method(Mt5OutboundService.prototype, "request", async (_pc: string, path: string) => {
  assert.match(path, /^(simulation\/(inventory|market-data)(\?|$)|symbols\?|rates\?|berto\/state$)/,
    "Paper portfolios must never dispatch execution.");
  remoteReads++;
  if (legacy) {
    if (path.startsWith("simulation/")) throw new Error("Bridge read endpoint returned HTTP 403.");
    if (path.startsWith("symbols?")) return { accountId: account, symbols: [
      { symbol: "US500", brokerSymbol: "US500", timeframes: ["M1"] }] };
    const raw = snapshot();
    if (path === "berto/state") return { accountId: account, environment, currency: "EUR", brokerSymbol: "US500",
      observedAt: raw.observedAt, quote: { bid: raw.bid, ask: raw.ask, time: raw.quoteTime },
      contract: { minimumLot: .01, maximumLot: 50, lotStep: .01, pointValuePerLot: 1 } };
    const params = new URLSearchParams(path.slice(6)), count = Number(params.get("count"));
    return { accountId: account, normalizedSymbol: "US500", brokerSymbol: "US500", timeframe: "M1",
      provenance: { source: "mt5-terminal", dataType: "native-rates" },
      candles: Array.from({ length: count }, (_, i) => ({
        timestamp: new Date((Math.floor(raw.quoteTime / 60) * 60 - (count - i) * 60) * 1000).toISOString(),
        open: 94, high: 95, low: 93, close: 94,
      })) };
  }
  if (path === "simulation/inventory") return { accountId: account, environment, symbols: [
    { brokerSymbol: "GBPUSD.exact", description: "Exact native" }, { brokerSymbol: "US500", description: "Native US500" }] };
  return snapshot();
});
mock.method(globalThis, "fetch", async () => { throw new Error("No external source in fixture."); });
try {
  await db.insert(devices).values({ id: device, clerkUserId: user, displayName: "Isolated paper feed",
    tokenHash: "non-credential-fixture", status: "paired", lastSeenAt: new Date() });
  await db.insert(grants).values({ userId: user, strategyId: "BERTO_GOLDEN_SETUP", enabled: true, updatedByAdminUserId: "fixture" });
  await db.insert(mainRuns).values({ userId: user, deviceId: device, accountId: account, enabled: true,
    activatedAt: new Date(), state: { phase: "MONITORING", initialBalance: 10000, currency: "EUR" } });
  const [mainBefore] = await db.select().from(mainRuns).where(eq(mainRuns.userId, user));
  await controlSimulation(user, "ALL", { action: "start", initialCapital: 10000 });
  let rows = await db.select().from(runs).where(eq(runs.userId, user));
  assert.equal(rows.length, 7); assert.ok(rows.every(r => r.initialCapital === 10000 && r.deviceId === device && r.enabled));
  assert.equal(remoteReads, 0, "Starting a virtual portfolio needs no broker-side authorization or side effect.");
  assert.equal(rows.filter(r => r.phase === "WAIT_MAPPING").length, 4);
  const response = GetBertoSimulationsResponse.parse(await getSimulations(user));
  assert.equal(response.simulations.length, 7); assert.equal(response.executionMode, "INTERNAL_SIMULATION");
  assert.equal(response.liveEnabled, false); assert.ok(response.simulations.every(s => s.netProfit === 0 && s.trades.length === 0));
  await assert.rejects(controlSimulation(user, "ALL", { action: "start", initialCapital: 20000 }), /Capitale/);
  assert.ok((await db.select().from(runs).where(eq(runs.userId, user))).every(r => r.initialCapital === 10000));
  const id = PAPER_IDS[0], now = new Date();
  const opened = new Date(now.getTime() - 600000).toISOString();
  const position: PaperPosition = { id: randomUUID(), group: "isolated-group", side: "buy", entry: 100, stop: 95,
    takeProfit: null, volume: 1, status: "OPEN", openedAt: opened, createdAt: opened, exitAt: new Date(now.getTime() + 600000).toISOString(),
    kind: "market", riskAmount: 5, value: 1, spread: 1, extreme: 100, initialRisk: 5 };
  const book = initialPaperBook(10000); book.positions = [position];
  let lease = randomUUID();
  const [claimed] = await db.update(runs).set({ state: book, leaseOwner: lease, leaseUntil: new Date(Date.now() + 60000) })
    .where(scope(id)).returning();
  await runSimulation(claimed!, lease);
  let [saved] = await db.select().from(runs).where(scope(id));
  assert.equal((saved!.state as PaperBook).positions.length, 0);
  assert.equal((saved!.state as PaperBook).cash, 9995);
  assert.equal((await db.select().from(trades).where(eq(trades.userId, user))).length, 1);
  await controlSimulation(user, id, { action: "pause" });
  await controlSimulation(user, id, { action: "start" });
  lease = randomUUID();
  const [again] = await db.update(runs).set({ leaseOwner: lease, leaseUntil: new Date(Date.now() + 60000) }).where(scope(id)).returning();
  await runSimulation(again!, lease);
  [saved] = await db.select().from(runs).where(scope(id));
  assert.equal((saved!.state as PaperBook).cash, 9995);
  assert.equal((await db.select().from(trades).where(eq(trades.userId, user))).length, 1);
  const exposed = GetBertoSimulationsResponse.parse(await getSimulations(user)).simulations.find(r => r.strategyId === id)!;
  assert.equal(exposed.netProfit, -5); assert.equal(exposed.closedTrades, 1); assert.equal(exposed.trades.length, 1);
  assert.equal(exposed.trades[0]!.reason, "STOP", "Response schema must preserve persisted proof.");
  assert.equal(exposed.trades[0]!.pnlHistory?.at(-1)?.netProfit, -5,
    "Minute-by-minute P&L evidence must survive JSONB persistence and the owner-facing response.");
  const oldLease = randomUUID();
  const [stale] = await db.update(runs).set({ leaseOwner: oldLease, leaseUntil: new Date(Date.now() + 60000) }).where(scope(id)).returning();
  await controlSimulation(user, id, { action: "pause" });
  await runSimulation(stale!, oldLease);
  [saved] = await db.select().from(runs).where(scope(id));
  assert.equal(saved!.phase, "PAUSED", "A flat paused portfolio completes its pause and fences stale workers.");
  legacy = true;
  const compatibilityLease = randomUUID();
  const [compatible] = await db.update(runs).set({ leaseOwner: compatibilityLease,
    leaseUntil: new Date(Date.now() + 60000) }).where(scope(id)).returning();
  await runSimulation(compatible!, compatibilityLease);
  [saved] = await db.select().from(runs).where(scope(id));
  assert.equal(saved!.phase, "PAUSED");
  assert.equal((saved!.state as PaperBook).cash, 9995, "Legacy shared reads never reset prior simulated losses.");
  assert.equal(saved!.brokerSymbol, "US500", "Persist only the exact verified native mapping.");
  const closed = snapshot();
  const verifiedClosed = validatePaperSnapshot({ ...closed, closedBars: true, bars: { ...closed.bars,
    d1: [{ time: closed.quoteTime - 2 * 86400, open: 94, high: 95, low: 93, close: 94 }],
    m5: [{ time: closed.quoteTime - 2 * 300, open: 94, high: 95, low: 93, close: 94 }] } },
    account, "EUR", new Date());
  assert.equal(verifiedClosed.d1.length, 1, "Do not discard the last native closed daily bar.");
  assert.equal(verifiedClosed.m5.length, 1, "Do not discard the last native closed ATR bar.");
  const nativeBefore = JSON.stringify(mainBefore);
  assert.equal(JSON.stringify((await db.select().from(mainRuns).where(eq(mainRuns.userId, user)))[0]), nativeBefore);
  environment = "LIVE";
  assert.throws(() => validatePaperSnapshot(snapshot(), account, "EUR", new Date()), /DEMO/);
  const late = snapshot(); environment = "DEMO"; late.environment = "DEMO"; late.quoteTime -= 11;
  assert.throws(() => validatePaperSnapshot(late, account, "EUR", new Date()), /10 secondi/);
  assert.equal((await getSimulations("other-owner-no-data")).simulations.every(r => !r.startedAt), true);
  console.log("BERTO internal simulation PostgreSQL checks passed");
} finally { mock.restoreAll(); await pool.end(); }
