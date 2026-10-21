import assert from "node:assert/strict";
import test from "node:test";
import { GetBertoVariantsResponse, type BertoDemoStatus } from "@workspace/api-zod";
import { axiOffsetMs } from "../src/lib/broker/axi-time";
import { qualifyAccountCashFlows, mergeAccountCashFlows, periodCashFlows,
  type AccountCashFlows } from "../src/lib/berto-account-cash-flows";
import { archiveComparisonPeriods, buildComparisonHistory } from "../src/lib/berto-comparison-history";
import { cycleStatePatch } from "../src/lib/berto-demo-review";
import { isWhitelistedReadPath } from "../src/lib/broker/outbound-contract";

const start = "2026-10-01T00:00:00.000Z", end = "2026-10-03T00:00:00.000Z";
function evidence(): AccountCashFlows {
  return { source: "MT5_NATIVE_ACCOUNT_DEALS", accountId: "12345", currency: "USD", readOnly: true,
    clock: "AXI_SERVER_WALL_TO_UTC", movements: [], excludedTradeTickets: ["100"], exclusions: [],
    windows: [{ from: "2026-09-01T00:00:00.000Z", through: end, observedAt: end, complete: true,
      reason: "NATIVE_COUNT_VERIFIED_BOUNDED_WINDOW", returnedCount: 1, totalCount: 1 }] };
}
function movement(ticket: string, nativeType: number, profit: number, commission = 0) {
  const at = "2026-10-02T12:00:00.000Z", amount = profit + commission;
  const kind = nativeType === 2 ? profit >= 0 ? "DEPOSIT" : "WITHDRAWAL" :
    nativeType === 3 ? "CREDIT" : nativeType === 7 ? "COST" : "ADJUSTMENT";
  return { ticket, nativeType, profit, commission, fee: 0, swap: 0, at, currency: "USD",
    amount, balanceEffect: nativeType === 3 ? commission : amount,
    nativeTimeMsc: Date.parse(at) + axiOffsetMs(Date.parse(at)), kind } as AccountCashFlows["movements"][number];
}
function withMovements(): AccountCashFlows {
  const e = evidence();
  e.movements = [movement("1", 2, 1000), movement("2", 2, -1000), movement("3", 3, 200, -2),
    movement("4", 7, -5, -1), movement("5", 5, 3)];
  e.windows[0]!.returnedCount = e.windows[0]!.totalCount = 6;
  return e;
}
test("signed compensated flows, credit fees and external costs remain distinct from trade P&L", () => {
  assert.equal(isWhitelistedReadPath("berto/account-history"), true);
  assert.equal(isWhitelistedReadPath("berto/execute"), false);
  const e = qualifyAccountCashFlows(withMovements(), "12345", "USD", end)!;
  assert.ok(e);
  const f = periodCashFlows(e, "12345", "USD", start, end, -5);
  assert.equal(f.verified, true);
  assert.equal(f.deposits, 1000);
  assert.equal(f.withdrawals, -1000);
  assert.equal(f.credits, 200);
  assert.equal(f.otherBalanceEffects, -5);
  assert.equal(f.netBalanceEffects, -5);
  assert.equal(f.unexplainedBalanceChange, 0);
});
test("wrong account/currency, wrong signs/sums, duplicate tickets, forged clocks and truncated counts fail closed", () => {
  const e = withMovements();
  assert.equal(qualifyAccountCashFlows(e, "other", "USD", end), undefined);
  assert.equal(qualifyAccountCashFlows(e, "12345", "EUR", end), undefined);
  for (const change of [
    (n: AccountCashFlows) => { n.movements[0]!.amount = 999; },
    (n: AccountCashFlows) => { n.movements[1]!.kind = "DEPOSIT"; },
    (n: AccountCashFlows) => { n.movements[0]!.currency = "EUR"; },
    (n: AccountCashFlows) => { n.movements[0]!.at = "2026-10-02T12:00:00"; },
    (n: AccountCashFlows) => { n.movements[0]!.nativeTimeMsc += 1; },
    (n: AccountCashFlows) => { n.movements.push(n.movements[0]!); },
    (n: AccountCashFlows) => { n.windows[0]!.returnedCount = 1; },
    (n: AccountCashFlows) => { n.windows[0]!.reason = "UNVERIFIED"; },
  ]) {
    const n = structuredClone(e); change(n);
    assert.equal(qualifyAccountCashFlows(n, "12345", "USD", end), undefined);
  }
});
test("no evidence, a history gap, different currency and incomplete reads never clear CASH_FLOWS_UNVERIFIED", () => {
  for (const e of [undefined, evidence()]) {
    if (e) e.windows[0]!.from = "2026-10-02T00:00:00Z";
    assert.equal(periodCashFlows(e, "12345", "USD", start, end, 1000).verified, false);
  }
  const e = evidence();
  assert.equal(periodCashFlows(e, "12345", "EUR", start, end, 0).verified, false);
  e.windows[0]!.complete = false;
  assert.equal(periodCashFlows(e, "12345", "USD", start, end, 0).verified, false);
  assert.equal(periodCashFlows(undefined, "12345", "USD", start, end, 1000).deposits, 0);
  assert.equal(periodCashFlows(undefined, "12345", "USD", start, end, 1000).unexplainedBalanceChange, null);
});
test("durable unions retain old tickets beyond rolling history, do not bridge gaps or double count repeated reads", () => {
  const old = withMovements(), next = structuredClone(old);
  // PostgreSQL jsonb can change property order; equality must not depend on it.
  next.movements = next.movements.map(m => Object.fromEntries(Object.entries(m).reverse()) as typeof m);
  const merged = mergeAccountCashFlows(old, next);
  assert.equal(merged.movements.length, 5);
  assert.deepEqual(merged.exclusions, []);
  assert.equal(periodCashFlows(merged, "12345", "USD", start, end, -5).verified, true);
  const later = evidence();
  later.windows[0]!.from = end;
  later.windows[0]!.through = later.windows[0]!.observedAt = "2027-01-01T00:00:00Z";
  const recovered = mergeAccountCashFlows(JSON.parse(JSON.stringify(merged)), later);
  assert.equal(recovered.movements.length, 5);
  assert.equal(recovered.windows.length, 2);
  assert.equal(recovered.windows[0]!.returnedCount, 6, "The original native count proof is retained.");
  assert.equal(periodCashFlows(recovered, "12345", "USD", start, later.windows[0]!.through, -5).verified, true);
  later.windows[0]!.from = "2026-10-04T00:00:00Z";
  const gap = mergeAccountCashFlows(merged, later);
  assert.equal(periodCashFlows(gap, "12345", "USD", start, later.windows[0]!.through, -5).verified, false);
  const conflict = withMovements();
  conflict.movements[0] = movement("1", 2, 999);
  assert.equal(periodCashFlows(mergeAccountCashFlows(old, conflict), "12345", "USD", start, end, 0).verified, false);
  assert.ok(mergeAccountCashFlows(old, evidence()).exclusions.includes("MISSING_PREVIOUS_TICKET:1"));
});
test("failed later reads preserve proofs and independent cycle error patches cannot overwrite them", () => {
  const old = withMovements(), failed = evidence();
  failed.windows[0]!.complete = false;
  failed.windows[0]!.reason = "NATIVE_HISTORY_TRUNCATED";
  const merged = mergeAccountCashFlows(old, failed);
  assert.equal(merged.movements.length, 5);
  assert.equal(merged.windows.at(-1)!.reason, "NATIVE_HISTORY_TRUNCATED");
  assert.deepEqual(cycleStatePatch({ phase: "WAIT_DATA", accountCashFlows: old }), { phase: "WAIT_DATA" });
});
test("pause/restart archives accounting proof, API serialization keeps it, no cash becomes BERTO profit or capital", () => {
  const report: BertoDemoStatus = { enabled: false, liveEnabled: false, phase: "PAUSED", message: "", error: null,
    activatedAt: start, lastCycleAt: end, currency: "USD", closedTrades: 0, netProfit: null, orders: [] };
  const e = withMovements();
  const periods = archiveComparisonPeriods({ accountId: "12345", activatedAt: new Date(start), enabled: false,
    state: { phase: "PAUSED", periodStartedVerified: true, periodEndedAt: end, comparisonObservedAt: end,
      initialBalance: 10000, comparisonBalance: 9995, currency: "USD", accountCashFlows: e } });
  const history = buildComparisonHistory(report, JSON.parse(JSON.stringify(periods)), []);
  const p = history.periods[0]!;
  assert.ok(!p.issues.includes("CASH_FLOWS_UNVERIFIED"));
  assert.ok(!p.issues.includes("BALANCE_ADJUSTMENT"));
  assert.ok(p.issues.includes("ACCOUNT_MOVEMENTS_PRESENT"));
  assert.equal(p.metrics.netProfit, null, "No native closed fills means no invented trading P&L.");
  assert.equal(history.totals[0]!.capitalFromClosedTrades, 10000);
  const wire = GetBertoVariantsResponse.shape.main.shape.history.unwrap().parse(history);
  assert.deepEqual(wire.periods[0]!.cashFlows, p.cashFlows);
  const partial = buildComparisonHistory(report, [{ ...periods[0]!, accountCashFlows: undefined }], []);
  assert.ok(partial.periods[0]!.issues.includes("CASH_FLOWS_UNVERIFIED"));
  assert.ok(partial.periods[0]!.issues.includes("BALANCE_ADJUSTMENT"));
});
