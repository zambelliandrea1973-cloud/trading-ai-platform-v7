import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { NativeBertoState } from "../src/lib/berto-demo-runtime";
import { BERTO_RULES, createBertoDailyPlan } from "../src/lib/bertoGoldenSetup";
import { cycleStatePatch } from "../src/lib/berto-demo-review";
import { BertoStaleQuoteError } from "../src/lib/berto-quote-recovery";
import { BERTO_MAIN_ID, BERTO_VARIANT_2_ID, bertoProfileSettings, bertoStatePath, type BertoProfileId } from "../src/lib/berto-profiles";

// This worker must never connect to either the project DB or a real bridge.
process.env.DATABASE_URL = "postgres://isolated:unused@127.0.0.1:1/berto_runtime_fixture";
const { db, pool, bertoDemoRunsTable: runs, bertoDemoOrdersTable: orders,
  bertoSettingsTable: settingsTable, strategyEntitlementsTable: entitlements } = await import("@workspace/db");
const { runBertoCycle, startBertoDemo, digest, canManuallyRetryWaitData } = await import("../src/lib/berto-demo-runtime");
const { Mt5OutboundService } = await import("../src/lib/broker/outbound-store");
const { mt5OutboundStore } = await import("../src/lib/broker/outbound-postgres-store");
const { Mt5BridgeAdapter } = await import("../src/lib/broker/mt5-bridge-adapter");
const { completeBertoSettings } = await import("../src/lib/bertoSettingsStore");
const dialect = new PgDialect();
const now = Date.parse("2026-10-12T13:35:00.000Z");
type Run = typeof runs.$inferSelect;
type OrderRow = typeof orders.$inferSelect;
type Candle = { timestamp: string; open: number; high: number; low: number; close: number };

test("manual WAIT_DATA retry requires no active lease, broker exposure, or unresolved order", () => {
  const clock = new Date(now);
  const eligible = {
    phase: "WAIT_DATA", leaseOwner: null, leaseUntil: null,
    nativeOrders: 0, nativePositions: 0, unresolvedOrders: false, now: clock,
  };
  assert.equal(canManuallyRetryWaitData(eligible), true);
  assert.equal(canManuallyRetryWaitData({ ...eligible, phase: "WAIT_QUOTE" }), false);
  assert.equal(canManuallyRetryWaitData({
    ...eligible, leaseOwner: "active-worker", leaseUntil: new Date(now + 1),
  }), false);
  assert.equal(canManuallyRetryWaitData({ ...eligible, nativeOrders: 1 }), false);
  assert.equal(canManuallyRetryWaitData({ ...eligible, nativePositions: 1 }), false);
  assert.equal(canManuallyRetryWaitData({ ...eligible, unresolvedOrders: true }), false);
});

function fixture(t: TestContext, strategyId: BertoProfileId = BERTO_MAIN_ID) {
  t.mock.timers.enable({ apis: ["Date"], now });
  t.mock.method(pool, "query", () => { throw new Error("Real database access forbidden in runtime fixtures."); });
  const plan = createBertoDailyPlan({ open: 102, high: 102.37, low: 101.87, close: 101.90 }, 7814, {
    previousSession: { high: 7835, low: 7800, close: 7814, complete: true },
    ...(strategyId === BERTO_VARIANT_2_ID ? { settings: bertoProfileSettings(strategyId) } : {}),
  });
  assert.equal(plan.direction, "SHORT");
  const settings = completeBertoSettings(plan.settings);
  const run: Run = {
    userId: "fixture-owner", strategyId, deviceId: "fixture-pc", accountId: "12345", enabled: true,
    activatedAt: new Date("2026-10-12T13:29:00.000Z"),
    leaseOwner: "fixture-lease", leaseUntil: new Date(now + 90_000), lastCycleAt: null, error: null,
    state: { date: "2026-10-12", plan, levels: plan.levels.map(l => ({ price: l.price, state: "ARMED" })),
      settingsHash: digest({ rules: BERTO_RULES, settings }), phase: "MONITORING",
      sessionReview: { independentlySaved: true } },
  };
  const bars: Candle[] = [
    { timestamp: "2026-10-12T13:30:00.000Z", open: 7814, high: 7816, low: 7812, close: 7814 },
    { timestamp: "2026-10-12T13:31:00.000Z", open: 7814, high: 7815, low: 7786, close: 7790 },
    { timestamp: "2026-10-12T13:32:00.000Z", open: 7790, high: 7791, low: 7770, close: 7775 },
    { timestamp: "2026-10-12T13:33:00.000Z", open: 7775, high: 7780, low: 7750, close: 7770 },
    { timestamp: "2026-10-12T13:34:00.000Z", open: 7770, high: 7785, low: 7768, close: 7780 },
  ];
  const native: NativeBertoState = {
    ...(strategyId === BERTO_VARIANT_2_ID ? { strategyId } : {}),
    accountId: run.accountId, environment: "DEMO", executionAvailable: true,
    observedAt: new Date(now).toISOString(), brokerSymbol: "US500.cash", balance: 10000,
    freeMargin: 10000, currency: "USD",
    quote: { bid: 7780, ask: 7780.5, time: (now + 3 * 3600_000) / 1000 },
    contract: { minimumLot: .01, maximumLot: 50, lotStep: .01, pointValuePerLot: 10 },
    orders: [], positions: [], deals: [], historyOrders: [],
  };
  const orderRows: OrderRow[] = [];
  const sent: { action: string; requestId: string; stopLoss?: number; strategyId?: string;
    volume?: number; takeProfit?: number | null }[] = [];
  let storedRun = structuredClone(run);
  let failReadAt = 0, reads = 0, failProtectAt = 0, protections = 0;
  let uncertainPlace = false, loseLeaseOnHistory = false, delayHistory = false, failStateCommit = false;
  const historyReads: { from: string; to: string }[] = [];

  function queryRows(table: unknown, condition?: SQL) {
    const params = condition ? dialect.sqlToQuery(condition).params : [];
    const selectedProfile = params.find(p => p === BERTO_MAIN_ID || p === BERTO_VARIANT_2_ID);
    if (table === runs) {
      if (selectedProfile && storedRun.strategyId !== selectedProfile) return [];
      if (params.includes("fixture-lease") &&
        (storedRun.leaseOwner !== "fixture-lease" || !storedRun.leaseUntil || storedRun.leaseUntil <= new Date())) return [];
      return [structuredClone(storedRun)];
    }
    if (table === orders) return structuredClone(orderRows.filter(row => !selectedProfile || row.strategyId === selectedProfile));
    if (table === settingsTable) return [{ settings, updatedAt: new Date(now) }];
    if (table === entitlements) return [{ enabled: true }];
    throw new Error("Unexpected fixture table.");
  }
  t.mock.method(db, "select", (() => ({
    from: (table: unknown) => ({
      where: (condition: SQL) => {
        const result = Promise.resolve(queryRows(table, condition));
        return Object.assign(result, { limit: () => result });
      },
    }),
  })) as unknown as typeof db.select);
  t.mock.method(db, "update", ((table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: async (condition: SQL) => {
        const params = dialect.sqlToQuery(condition).params;
        if (table === runs) {
          if (!queryRows(runs, condition).length) return;
          if (failStateCommit) throw new Error("Isolated state persistence failure.");
          const patch = values.state as SQL;
          const serialized = dialect.sqlToQuery(patch).params.find(p => typeof p === "string");
          assert.equal(typeof serialized, "string");
          storedRun = { ...storedRun, ...values,
            state: { ...storedRun.state as object, ...JSON.parse(serialized as string) } } as Run;
        } else if (table === orders) {
          const row = orderRows.find(r => params.includes(r.id));
          assert.ok(row, "Order updates must address an existing unique fixture row.");
          Object.assign(row, structuredClone(values));
        } else throw new Error("Unexpected fixture update.");
      },
    }),
  })) as unknown as typeof db.update);
  t.mock.method(db, "insert", ((table: unknown) => ({
    values: (values: Partial<OrderRow>) => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          assert.equal(table, orders);
          if (orderRows.some(r => r.id === values.id)) return [];
          const row = { strategyId: "BERTO_GOLDEN_SETUP", status: "SUBMITTING", fills: [], receipt: null, brokerOrderId: null,
            positionId: null, error: null, createdAt: new Date(), updatedAt: new Date(), ...values } as OrderRow;
          orderRows.push(row);
          return [structuredClone(row)];
        },
      }),
    }),
  })) as unknown as typeof db.insert);
  t.mock.method(mt5OutboundStore, "getDevice", async () => ({
    deviceId: run.deviceId, clerkUserId: run.userId, status: "paired",
  }));
  t.mock.method(Mt5BridgeAdapter.prototype, "getNativeCandles", async (input: { from: string; to: string }) => {
    historyReads.push(input);
    if (loseLeaseOnHistory) storedRun.leaseOwner = "another-worker";
    if (delayHistory) t.mock.timers.tick(11_000);
    return structuredClone(bars);
  });
  t.mock.method(Mt5OutboundService.prototype, "request", async (_device: string, path: string) => {
    if (path === bertoStatePath(strategyId)) {
      reads++;
      if (reads === failReadAt) throw new Error("Isolated snapshot read failure.");
      return structuredClone(native);
    }
    const payload = JSON.parse(Buffer.from(new URLSearchParams(path.split("?")[1]).get("intent")!, "base64url").toString());
    sent.push(payload);
    if (payload.action === "protect" && ++protections === failProtectAt) throw new Error("Isolated protection interruption.");
    if (payload.action === "place" && uncertainPlace) throw new Error("Isolated uncertain submission.");
    if (payload.action === "protect") {
      const position = native.positions.find(p => String(p.ticket) === payload.ticket);
      assert.ok(position, "Protection must target a fixture broker position.");
      position.sl = payload.stopLoss;
    }
    return { status: "CONFIRMED", accountId: run.accountId, requestId: payload.requestId, orderId: "900" };
  });
  return {
    run, bars, plan, native, orderRows, sent, historyReads,
    stored: () => storedRun,
    next: () => structuredClone(storedRun),
    failRead: (n: number) => { failReadAt = n; },
    failProtect: (n: number) => { failProtectAt = n; },
    failCommit: (enabled: boolean) => { failStateCommit = enabled; },
    delayHistory: () => { delayHistory = true; },
    recoverQuote: () => {
      delayHistory = false;
      native.observedAt = new Date().toISOString();
      native.quote.time = Math.floor((Date.now() + 3 * 3600_000) / 1000);
    },
    uncertainPlace: () => { uncertainPlace = true; },
    loseLease: () => { loseLeaseOnHistory = true; },
  };
}

function withoutReadMetrics(state: unknown) {
  const { nativePositionMetrics: _readEvidence, nativeReadObservedAt: _readTime, ...checkpoint } = state as Record<string, unknown>;
  return checkpoint;
}

test("native cycle parks outside its window without reading MT5, candles or sending orders", async t => {
  const f = fixture(t);
  t.mock.timers.setTime(now - 2 * 3600_000);
  f.failRead(1); // Any accidental terminal request would fail this test.
  const initial = structuredClone(f.run.state);
  await runBertoCycle(f.run, "fixture-lease");
  const saved = f.stored();
  assert.equal((saved.state as Record<string, unknown>).phase, "WAIT_SESSION");
  assert.equal(saved.leaseUntil?.toISOString(), "2026-10-12T13:30:00.000Z");
  assert.equal(saved.lastCycleAt, null); // A scheduled wait is not a new verified cycle.
  assert.deepEqual((saved.state as Record<string, unknown>).levels,
    (initial as Record<string, unknown>).levels);
  assert.equal(f.historyReads.length, 0);
  assert.equal(f.sent.length, 0);
});

test("final quote read failure rolls back candle progress and preserves the first touch on recovery", async t => {
  const f = fixture(t);
  const initial = structuredClone(f.run.state);
  f.delayHistory();
  f.failRead(2);
  await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /snapshot read failure/);
  assert.deepEqual(cycleStatePatch(f.run.state as Record<string, unknown>), cycleStatePatch(initial as Record<string, unknown>));
  assert.deepEqual(withoutReadMetrics(f.stored().state), initial);
  assert.equal(f.sent.length, 0);
  f.recoverQuote();
  await runBertoCycle(f.next(), "fixture-lease");
  const state = f.stored().state as { lastCandle: string; levels: { price: number; firstTouchedAt: string }[] };
  assert.equal(state.lastCandle, f.bars.at(-1)!.timestamp);
  assert.equal(state.levels.find(l => l.price === 7787)!.firstTouchedAt, f.bars[1]!.timestamp);
  assert.equal(f.sent.filter(s => s.action === "place").length, 1);
  assert.deepEqual((f.stored().state as Record<string, unknown>).sessionReview, { independentlySaved: true });
});

test("native account proof is durable even when a later quote read fails, without sending an order", async t => {
  const f = fixture(t);
  const evidence = {
    source: "MT5_NATIVE_ACCOUNT_DEALS", accountId: f.run.accountId, currency: "USD",
    readOnly: true, clock: "AXI_SERVER_WALL_TO_UTC", movements: [],
    excludedTradeTickets: [], exclusions: [],
    windows: [{ from: "2026-09-01T00:00:00.000Z", through: f.native.observedAt,
      observedAt: f.native.observedAt, complete: true, reason: "NATIVE_COUNT_VERIFIED_BOUNDED_WINDOW",
      returnedCount: 0, totalCount: 0 }],
  };
  f.native.accountCashFlows = evidence;
  f.delayHistory();
  f.failRead(2);
  await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /snapshot read failure/);
  assert.deepEqual((f.stored().state as Record<string, unknown>).accountCashFlows, evidence);
  assert.equal(f.sent.length, 0);
  assert.deepEqual(cycleStatePatch(f.stored().state as Record<string, unknown>),
    cycleStatePatch(f.run.state as Record<string, unknown>));
});

test("exhausted ten-second quote gate never commits partial levels or advances the candle cursor", async t => {
  const f = fixture(t);
  const initial = structuredClone(f.run.state);
  f.delayHistory();
  await assert.rejects(runBertoCycle(f.run, "fixture-lease"), BertoStaleQuoteError);
  assert.deepEqual(f.run.state, initial);
  assert.equal(f.sent.length, 0);
});

test("interrupted protection after processed candles restores both cursor and favorable extremes on recovery", async t => {
  const f = fixture(t);
  const pending = (await import("../src/lib/bertoGoldenSetup")).evaluateFirstTouch(
    { price: 7787, state: "ARMED" },
    { low: 7786, high: 7815, previousClose: 7814, at: f.bars[1]!.timestamp }, "SHORT",
  );
  f.run.state = { ...f.run.state as object, lastCandle: f.bars[1]!.timestamp,
    levels: [{ ...pending, favorableExtreme: 7779 }] };
  // Test a resumed run with an already broker-confirmed position.
  Object.assign(f.stored(), { state: structuredClone(f.run.state) });
  f.native.positions.push({ ticket: 900, identifier: 901, comment: "BERTO_position", sl: 7792,
    time: (Date.parse(f.bars[2]!.timestamp) + 3 * 3600_000) / 1000 });
  f.orderRows.push({ id: "position", userId: f.run.userId, strategyId: f.run.strategyId, deviceId: f.run.deviceId, accountId: f.run.accountId,
    level: "7787", status: "OPEN", positionId: "901", brokerOrderId: "900", fills: [], intent: {},
    receipt: null, error: null, createdAt: f.run.activatedAt, updatedAt: f.run.activatedAt });
  const initial = structuredClone(f.run.state);
  // 13:32 processes a favorable extreme without moving SL; 13:33 needs protection.
  f.failProtect(1);
  await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /protection interruption/);
  assert.deepEqual(f.run.state, initial);
  assert.deepEqual(withoutReadMetrics(f.stored().state), initial);
  f.failProtect(0);
  await runBertoCycle(f.next(), "fixture-lease");
  const state = f.stored().state as { lastCandle: string; levels: { favorableExtreme: number }[] };
  assert.equal(state.lastCandle, f.bars.at(-1)!.timestamp);
  assert.equal(state.levels[0]!.favorableExtreme, 7750);
  assert.deepEqual(f.sent.filter(s => s.action === "protect").map(s => s.stopLoss), [7775, 7775]);
  assert.equal(f.sent.some(s => s.action === "place"), false);
});

test("a touch in a completed candle is not skipped when a later candle's protection fails", async t => {
  const f = fixture(t);
  const { buildBertoOrders } = await import("../src/lib/bertoGoldenSetup");
  f.run.state = { ...f.run.state as object,
    levels: [{ price: 7787, state: "ARMED" },
      { price: 7837, state: "PENDING_BREAKOUT", firstTouchedAt: f.bars[0]!.timestamp,
        order: buildBertoOrders(7837, "SHORT"), favorableExtreme: 7829 }] };
  Object.assign(f.stored(), { state: structuredClone(f.run.state) });
  f.native.positions.push({ ticket: 900, identifier: 901, comment: "BERTO_position", sl: 7842,
    time: (Date.parse(f.bars[0]!.timestamp) + 3 * 3600_000) / 1000 });
  f.orderRows.push({ id: "position", userId: f.run.userId, strategyId: f.run.strategyId, deviceId: f.run.deviceId, accountId: f.run.accountId,
    level: "7837", status: "OPEN", positionId: "901", brokerOrderId: "900", fills: [], intent: {},
    receipt: null, error: null, createdAt: f.run.activatedAt, updatedAt: f.run.activatedAt });
  const initial = structuredClone(f.run.state);
  f.failProtect(3); // First touch at 13:31; interrupt on the following candle.
  await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /protection interruption/);
  assert.deepEqual(f.run.state, initial);
  assert.deepEqual(withoutReadMetrics(f.stored().state), initial);
  assert.equal(f.native.positions[0]!.sl, 7811, "Confirmed broker protection survives state rollback.");
  f.failProtect(0);
  await runBertoCycle(f.next(), "fixture-lease");
  const levels = (f.stored().state as { levels: { price: number; firstTouchedAt: string; favorableExtreme?: number }[] }).levels;
  assert.equal(levels.find(l => l.price === 7787)!.firstTouchedAt, f.bars[1]!.timestamp);
  assert.equal(levels.find(l => l.price === 7837)!.favorableExtreme, 7750);
  assert.equal(f.sent.some(s => s.action === "place"), false);
});

test("an interrupted final state write reconstructs the strongest extreme, not just later weaker candles", async t => {
  const f = fixture(t);
  const { buildBertoOrders } = await import("../src/lib/bertoGoldenSetup");
  f.bars[2]!.low = 7750;
  f.bars[3]!.low = 7774;
  f.bars[3]!.close = 7776;
  f.bars[4]!.open = 7776;
  f.bars[4]!.low = 7772;
  f.run.state = { ...f.run.state as object, lastCandle: f.bars[1]!.timestamp,
    levels: [{ price: 7787, state: "PENDING_BREAKOUT", firstTouchedAt: f.bars[1]!.timestamp,
      order: buildBertoOrders(7787, "SHORT"), favorableExtreme: 7779 }] };
  Object.assign(f.stored(), { state: structuredClone(f.run.state) });
  f.native.positions.push({ ticket: 900, identifier: 901, comment: "BERTO_position", sl: 7792,
    time: (Date.parse(f.bars[2]!.timestamp) + 3 * 3600_000) / 1000 });
  f.orderRows.push({ id: "position", userId: f.run.userId, strategyId: f.run.strategyId, deviceId: f.run.deviceId, accountId: f.run.accountId,
    level: "7787", status: "OPEN", positionId: "901", brokerOrderId: "900", fills: [], intent: {},
    receipt: null, error: null, createdAt: f.run.activatedAt, updatedAt: f.run.activatedAt });
  const initial = structuredClone(f.run.state);
  f.failCommit(true);
  await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /persistence failure/);
  assert.deepEqual(f.run.state, initial);
  f.failCommit(false);
  await runBertoCycle(f.next(), "fixture-lease");
  const state = f.stored().state as { lastCandle: string; levels: { favorableExtreme: number }[] };
  assert.equal(state.lastCandle, f.bars.at(-1)!.timestamp);
  assert.equal(state.levels[0]!.favorableExtreme, 7750);
  assert.equal(f.native.positions[0]!.sl, 7775);
  assert.equal(f.sent.filter(s => s.action === "protect").length, 1);
  assert.equal(f.sent.some(s => s.action === "place"), false);
});

test("historical pre-activation touches remain expired after a failed cycle is reconstructed", async t => {
  const f = fixture(t);
  f.run.activatedAt = new Date(f.bars[2]!.timestamp);
  Object.assign(f.stored(), { activatedAt: f.run.activatedAt });
  await runBertoCycle(f.run, "fixture-lease");
  const state = f.stored().state as { levels: { price: number; state: string }[] };
  assert.equal(state.levels.find(l => l.price === 7787)!.state, "EXPIRED");
  assert.equal(f.sent.some(s => s.action === "place"), false);
});

test("uncertain placement is persisted once and reconciliation never submits it again", async t => {
  const f = fixture(t);
  f.uncertainPlace();
  await runBertoCycle(f.run, "fixture-lease");
  assert.equal(f.orderRows.length, 1);
  assert.equal(f.orderRows[0]!.status, "UNCERTAIN");
  Object.assign(f.stored(), { leaseOwner: "fixture-lease", leaseUntil: new Date(now + 90_000) });
  await runBertoCycle(f.next(), "fixture-lease");
  assert.equal(f.sent.filter(s => s.action === "place").length, 1);
  assert.equal(f.orderRows.length, 1);
  assert.equal(f.sent[0]!.requestId, f.orderRows[0]!.id);
});

test("lease takeover prevents broker submission and strategy commit, preserving earlier read-only evidence", async t => {
  const f = fixture(t);
  const initial = structuredClone(f.stored().state);
  f.loseLease();
  await runBertoCycle(f.run, "fixture-lease");
  assert.deepEqual(withoutReadMetrics(f.stored().state), initial);
  assert.equal((f.stored().state as Record<string, any>).nativePositionMetrics.openPnl, 0);
  assert.equal(f.orderRows.length, 0);
  assert.equal(f.sent.length, 0);
});

test("an already-lost lease cannot persist new read-only evidence or send orders", async t => {
  const f = fixture(t);
  const initial = structuredClone(f.stored().state);
  f.stored().leaseOwner = "another-owner";
  await runBertoCycle(f.run, "fixture-lease");
  assert.deepEqual(f.stored().state, initial);
  assert.equal(f.orderRows.length, 0);
  assert.equal(f.sent.length, 0);
});

test("wrong account and LIVE native snapshots are rejected before candle processing", async t => {
  const f = fixture(t);
  for (const change of [{ accountId: "777" }, { accountId: f.run.accountId, environment: "LIVE" }]) {
    Object.assign(f.native, change);
    await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /Bridge DEMO non pronto/);
  }
  assert.equal(f.historyReads.length, 0);
  assert.equal(f.sent.length, 0);
});

test("Variante 2 uses the guide's 2% sizing including spread, independent order identity and no fixed TP", async t => {
  const f = fixture(t, BERTO_VARIANT_2_ID);
  await runBertoCycle(f.run, "fixture-lease");
  const intent = f.sent.find(s => s.action === "place")!;
  assert.equal(intent.strategyId, BERTO_VARIANT_2_ID);
  assert.equal(intent.volume, 1.48); // 200 / ((13 + .5) * 10), rounded down to .01.
  assert.equal(intent.takeProfit, null);
  assert.equal(f.orderRows[0]!.strategyId, BERTO_VARIANT_2_ID);
  assert.equal(intent.requestId, digest([BERTO_VARIANT_2_ID, f.run.userId, f.run.activatedAt.toISOString(), "2026-10-12", 7787]));
  assert.notEqual(intent.requestId, digest([BERTO_MAIN_ID, f.run.userId, f.run.activatedAt.toISOString(), "2026-10-12", 7787]));
});

test("manual retry of enabled WAIT_DATA releases only the backoff, preserving the trading period", async t => {
  const f = fixture(t);
  const stored = f.stored();
  stored.state = { ...stored.state as object, phase: "WAIT_DATA" };
  stored.leaseOwner = null;
  stored.leaseUntil = new Date(now + 90_000);
  const originalPeriod = stored.activatedAt.toISOString();
  let updates = 0;
  t.mock.method(mt5OutboundStore, "listDevices", async () => [{
    deviceId: stored.deviceId, status: "paired", lastSeenAt: new Date(now),
  }]);
  t.mock.method(Mt5BridgeAdapter.prototype, "getAccountSnapshot", async () => ({
    accountEnvironment: "DEMO", accountIdentityVerified: true, terminalType: "MT5",
    externalAccountId: stored.accountId, balance: 10000, currency: "USD",
  }));
  t.mock.method(db, "select", (() => ({
    from: (table: unknown) => ({
      where: () => {
        const rows = table === runs ? [structuredClone(stored)] :
          table === settingsTable ? [{ settings: completeBertoSettings(f.plan.settings), updatedAt: new Date(now) }] : [];
        const result = Promise.resolve(rows);
        return Object.assign(result, { limit: () => result });
      },
    }),
  })) as unknown as typeof db.select);
  t.mock.method(db, "transaction", (async (callback: (tx: unknown) => Promise<unknown>) => callback({
    execute: async () => undefined,
    select: db.select,
    update: () => ({
      set: (values: Partial<Run>) => ({
        where: () => ({
          returning: async () => { updates++; Object.assign(stored, values); return [stored]; },
        }),
      }),
    }),
  })) as unknown as typeof db.transaction);
  await startBertoDemo(stored.userId);
  assert.equal(updates, 1, "An enabled WAIT_DATA run must actually release the retry delay, not silently return.");
  assert.equal(stored.enabled, true);
  assert.equal(stored.leaseOwner, null);
  assert.equal(stored.leaseUntil, null);
  assert.equal(stored.activatedAt.toISOString(), originalPeriod);
  assert.equal((stored.state as { phase: string }).phase, "WAIT_DATA");
  assert.equal(f.sent.length, 0, "The retry action itself must not send trading commands.");
  f.native.positions.push({ ticket: "existing-position" });
  await assert.rejects(startBertoDemo(stored.userId), /Riattivazione bloccata/);
  assert.equal(updates, 1);
});

test("Variante 2 rejects an old or main-only bridge before reading candles or submitting", async t => {
  const f = fixture(t, BERTO_VARIANT_2_ID);
  for (const identity of [undefined, BERTO_MAIN_ID] as const) {
    f.native.strategyId = identity;
    await assert.rejects(runBertoCycle(f.run, "fixture-lease"), /Bridge DEMO non pronto/);
  }
  assert.equal(f.historyReads.length, 0);
  assert.equal(f.sent.length, 0);
});

test("Variante 2 neither reconciles nor overwrites the principal's order ledger", async t => {
  const f = fixture(t, BERTO_VARIANT_2_ID);
  f.orderRows.push({ id: "principal-order", userId: f.run.userId, strategyId: BERTO_MAIN_ID,
    deviceId: f.run.deviceId, accountId: f.run.accountId, level: "7787", status: "UNCERTAIN",
    brokerOrderId: null, positionId: null, receipt: null, fills: [], intent: {}, error: "Keep evidence",
    createdAt: f.run.activatedAt, updatedAt: f.run.activatedAt });
  const principal = structuredClone(f.orderRows[0]);
  await runBertoCycle(f.run, "fixture-lease");
  assert.deepEqual(f.orderRows[0], principal);
  assert.equal(f.orderRows[1]!.strategyId, BERTO_VARIANT_2_ID);
});
