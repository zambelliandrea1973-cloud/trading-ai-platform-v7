import assert from "node:assert/strict";
import test from "node:test";
import type { BertoDemoStatus } from "@workspace/api-zod";
import { archiveComparisonPeriods, buildComparisonHistory, commonComparison, completeNativeOrder,
  type ComparisonPeriod } from "../src/lib/berto-comparison-history";
import type { AccountCashFlows } from "../src/lib/berto-account-cash-flows";

const report: BertoDemoStatus = { enabled: false, liveEnabled: false, phase: "PAUSED", message: "", error: null,
  activatedAt: "2026-10-01T00:00:00Z", lastCycleAt: null, currency: "USD", closedTrades: 0, netProfit: null, orders: [] };
function order(id: string, accountId: string, net: number, at = "2026-10-01T14:00:00Z") {
  const opened = Date.parse(at), closed = opened + 60000;
  return { id, accountId, status: "CLOSED", level: "1", brokerOrderId: id, positionId: id, createdAt: at,
    updatedAt: new Date(closed).toISOString(), error: null, netProfit: net, fills: [
      { ticket: `${id}1`, orderId: id, positionId: id, entry: 0, price: 100, volume: 1,
        profit: 0, commission: -1, swap: 0, fee: 0, at },
      { ticket: `${id}2`, orderId: id, positionId: id, entry: 1, price: 101, volume: 1,
        profit: net + 2, commission: -1, swap: 0, fee: 0, at: new Date(closed).toISOString() },
    ] };
}
const period = (accountId: string, override: Partial<ComparisonPeriod> = {}): ComparisonPeriod => ({
  id: "2026-10-01T00:00:00Z", accountId, startedAt: "2026-10-01T00:00:00Z",
  endedAt: "2026-10-03T00:00:00Z", currency: "USD", initialCapital: 10000, riskPercent: 2,
  settingsHash: "known-settings", coverageVerified: true, finalBalance: 10000, ...override,
});
const noFlows = (accountId: string, currency = "USD"): AccountCashFlows => ({
  accountId, currency, source: "MT5_NATIVE_ACCOUNT_DEALS", readOnly: true, clock: "AXI_SERVER_WALL_TO_UTC",
  movements: [], exclusions: [], excludedTradeTickets: [],
  windows: [{ from: "2026-09-01T00:00:00Z", through: "2026-10-03T00:00:00Z",
    observedAt: "2026-10-03T00:00:00Z", complete: true, reason: "NATIVE_COUNT_VERIFIED_BOUNDED_WINDOW",
    returnedCount: 0, totalCount: 0 }],
});
test("only complete, unique, native net fills qualify", () => {
  const native = order("1", "a", 10);
  assert.equal(completeNativeOrder(native), true);
  assert.equal(completeNativeOrder({ ...native, fills: native.fills.slice(1) }), false);
  assert.equal(completeNativeOrder({ ...native, netProfit: 999 }), false);
  assert.equal(completeNativeOrder({ ...native, fills: [...native.fills, native.fills[0]!] }), false);
  assert.equal(completeNativeOrder({ ...native, fills: native.fills.map(f => ({ ...f, entry: 2 })) }), false);
});
test("pause and restart archive dates, capital, risk and account without replacing prior periods", () => {
  const first = period("a");
  const run = { accountId: "a", enabled: false, activatedAt: new Date(first.startedAt),
    state: { phase: "PAUSED", periodStartedVerified: true, periodEndedAt: first.endedAt,
      comparisonObservedAt: first.endedAt, comparisonBalance: 10100,
      initialBalance: 10000, currency: "USD", riskPercent: 2, settingsHash: "original", comparisonPeriods: [] } };
  const archived = archiveComparisonPeriods(run);
  assert.equal(archived.length, 1);
  assert.equal(archived[0]!.initialCapital, 10000);
  const restarted = JSON.parse(JSON.stringify({ ...run, activatedAt: new Date("2026-10-05T00:00:00Z"),
    state: { ...run.state, comparisonPeriods: archived, initialBalance: 10100,
      comparisonObservedAt: "2026-10-06T00:00:00Z", periodEndedAt: "2026-10-06T00:00:00Z" } }));
  restarted.activatedAt = new Date(restarted.activatedAt);
  const twice = archiveComparisonPeriods(restarted);
  assert.equal(twice.length, 2);
  assert.deepEqual(twice[0], archived[0]);
  assert.equal(twice[1]!.initialCapital, 10100);
  assert.equal(archiveComparisonPeriods({ ...restarted, state: { ...restarted.state, comparisonPeriods: twice } }).length, 2);
  assert.deepEqual(archiveComparisonPeriods({ ...run, state: { phase: "READY_DEMO" } }), []);
});
test("cumulative native P&L and loss streak survive restarts without summing returns", () => {
  const a = period("a", { endedAt: "2026-10-02T00:00:00Z", finalBalance: 9900 });
  const b = period("a", { id: "2026-10-04", startedAt: "2026-10-04T00:00:00Z",
    endedAt: "2026-10-05T00:00:00Z", initialCapital: 9900, finalBalance: 9850 });
  const history = buildComparisonHistory(report, [a, b], [
    order("1", "a", -100), order("2", "a", -50, "2026-10-04T14:00:00Z"),
  ]);
  assert.equal(history.periods.length, 2);
  assert.equal(history.totals[0]!.metrics.netProfit, -150);
  assert.equal(history.totals[0]!.metrics.maxConsecutiveLosses, 2);
  assert.equal(history.totals[0]!.metrics.netReturnPct, null);
  assert.equal(history.totals[0]!.metrics.maxDrawdownPct, null);
  assert.equal(history.totals[0]!.referenceCapital, 10000);
  assert.equal(history.totals[0]!.capitalFromClosedTrades, 9850);
});
test("currencies and legacy capital remain separate, balance increases never become trading profit", () => {
  const history = buildComparisonHistory(report, [period("a", { finalBalance: 11100 })], [
    order("1", "a", 100), order("old", "a", 500, "2026-09-20T14:00:00Z"),
  ]);
  const current = history.periods.find(p => p.id === period("a").id)!;
  assert.equal(current.balanceAdjustment, 1000);
  assert.ok(current.issues.includes("BALANCE_ADJUSTMENT"));
  const legacy = history.periods.find(p => p.id.startsWith("legacy:"))!;
  assert.equal(legacy.currency, null);
  assert.equal(legacy.initialCapital, null);
  assert.equal(legacy.metrics.netReturnPct, null);
  assert.equal(history.totals.find(t => t.currency === "USD")!.metrics.netProfit, 100);
  assert.equal(history.totals.find(t => t.currency === "USD")!.capitalFromClosedTrades, 10100,
    "The external 1000 increase must not be credited to trading capital without approval.");
});
test("common whole UTC days use each profile's own fills, never scaled BERTO trades", () => {
  const aOrders = [order("a", "a", 100)], bOrders = [order("b", "b", -200)];
  const a = buildComparisonHistory(report, [period("a", { finalBalance: 10100, riskPercent: .5, accountCashFlows: noFlows("a") })], aOrders);
  const b = buildComparisonHistory(report, [period("b", { finalBalance: 9800, accountCashFlows: noFlows("b") })], bOrders);
  const compared = commonComparison("variant", a, b, report, report, aOrders, bOrders);
  assert.equal(compared.state, "COMMON_DAYS_WITH_LIMITS");
  assert.equal(compared.days.length, 2);
  assert.equal(compared.days[0]!.main.netProfit, 100);
  assert.equal(compared.days[0]!.variant.netProfit, -200);
  assert.equal(compared.days[0]!.variant.closedTrades, 1);
  assert.equal(compared.days[1]!.main.closedTrades, 0);
  assert.equal(compared.days[1]!.main.initialCapital, 10100);
  assert.equal(commonComparison("v", a, a, report, report, aOrders, aOrders).state, "SAME_ACCOUNT");
  const euro = buildComparisonHistory(report, [period("b", { currency: "EUR", finalBalance: 9800, accountCashFlows: noFlows("b", "EUR") })], bOrders);
  assert.equal(commonComparison("v", a, euro, report, report, aOrders, bOrders).state, "CURRENCY_MISMATCH");
});
test("incomplete, duplicated, overnight and cash-adjusted evidence cannot produce common returns", () => {
  const native = order("1", "a", 100), duplicate = { ...native, id: "duplicate" };
  const duplicated = buildComparisonHistory(report, [period("a", { finalBalance: 10100 })], [native, duplicate]);
  assert.equal(duplicated.totals[0]!.metrics.closedTrades, 0);
  assert.ok(duplicated.periods[0]!.issues.includes("DUPLICATE_FILLS"));
  const baseOrders = [order("b", "b", 0)], base = buildComparisonHistory(report, [period("b")], baseOrders);
  const cashAdjusted = buildComparisonHistory(report, [period("a", { finalBalance: 11100 })], [native]);
  assert.equal(commonComparison("v", cashAdjusted, base, report, report, [native], baseOrders).days.length, 0);
  const overnight = order("night", "a", 0, "2026-10-01T23:59:30Z");
  const cross = buildComparisonHistory(report, [period("a")], [overnight]);
  assert.equal(commonComparison("v", cross, base, report, report, [overnight], baseOrders).days.length, 0);
});
