import assert from "node:assert/strict";
import test from "node:test";
import { GetBertoSimulationsResponse } from "@workspace/api-zod";
import type { AccountSnapshot, NormalizedHistoryEntry } from "../src/lib/broker/contract";
import { readBertoMt4Report, unavailableMt4Report } from "../src/lib/berto-mt4-report";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const account: AccountSnapshot = {
  externalAccountId: "owned-demo", balance: 5000, equity: 5000, currency: "EUR",
  accountEnvironment: "DEMO", terminalType: "MT4", accountIdentityVerified: true,
  observedAt: new Date(NOW).toISOString(),
};
const trade: NormalizedHistoryEntry = {
  externalId: "ticket", symbol: "US500", side: "buy", volume: 1, openPrice: 7400,
  closePrice: 7410, openedAt: new Date(NOW - 120_000).toISOString(),
  closedAt: new Date(NOW - 60_000).toISOString(), status: "closed",
  magic: 260947, comment: "RS 7400 E11", profit: 10, commission: -2, swap: -1,
};
function reader(
  history = [trade],
  snapshot = account,
  options: { allComplete?: boolean; allTotal?: number } = {},
) {
  return {
    getAccountSnapshot: async () => snapshot,
    getPositions: async () => [{ ...trade, externalId: "open-ticket" }],
    getHistoryWithCoverage: async (from?: string, to?: string) => {
      const entries = from && to ? history.filter(row =>
        Date.parse(row.closedAt ?? "") >= Date.parse(from) &&
        Date.parse(row.closedAt ?? "") <= Date.parse(to)) : history;
      return {
        entries,
        complete: from ? true : options.allComplete ?? true,
        total: from ? entries.length : options.allTotal ?? entries.length,
      };
    },
  };
}
test("BERTO11 uses its own magic; neither MT4 bot inherits the other's trades", async () => {
  const history = [trade, { ...trade, externalId: "berto11", magic: 260948, profit: 30 }];
  const ten = await readBertoMt4Report("owned-demo", reader(history), () => NOW);
  const eleven = await readBertoMt4Report("owned-demo", reader(history), () => NOW, "BERTO_VARIANT_11_MT4");
  assert.equal(ten.closedTrades, 1);
  assert.equal(eleven.closedTrades, 1);
  assert.equal(ten.trades[0].ticket, "ticket");
  assert.equal(eleven.trades[0].ticket, "berto11");
  assert.equal(ten.netProfit, 7);
  assert.equal(eleven.netProfit, 27);
});
test("attributes only the existing EA, includes signed costs and survives API serialization", async () => {
  const report = await readBertoMt4Report("owned-demo", reader([
    trade, { ...trade, externalId: "manual", magic: 0, comment: "" },
    { ...trade, externalId: "other-ea", magic: 260926, comment: "BQ 7400" },
    { ...trade, externalId: "cancelled", status: "cancelled" },
  ]), () => NOW);
  assert.equal(report.status, "READY");
  assert.equal(report.openPositions, 1);
  assert.equal(report.closedTrades, 1);
  assert.equal(report.netProfit, 7);
  assert.deepEqual(GetBertoSimulationsResponse.shape.mt4Execution.parse(report), report);
});
test("fails closed on LIVE, wrong terminal, stale account, and other user's account", async () => {
  for (const snapshot of [
    { ...account, accountEnvironment: "REAL" as const },
    { ...account, terminalType: "MT5" as const },
    { ...account, externalAccountId: "someone-else" },
    { ...account, observedAt: new Date(NOW - 31_000).toISOString() },
    { ...account, observedAt: new Date(NOW + 5000).toISOString() },
    { ...account, accountIdentityVerified: false },
  ]) {
    const report = await readBertoMt4Report("owned-demo", reader([trade], snapshot), () => NOW);
    assert.deepEqual(report, unavailableMt4Report("IDENTITY_UNVERIFIED"));
  }
});
test("never substitutes account profit or zero for missing fees, swap or attribution", async () => {
  const costs = await readBertoMt4Report("owned-demo",
    reader([{ ...trade, commission: undefined }]), () => NOW);
  assert.equal(costs.reason, "COSTS_MISSING");
  assert.equal(costs.netProfit, null);
  assert.equal(costs.trades[0].netProfit, null);
  const identity = await readBertoMt4Report("owned-demo",
    reader([{ ...trade, magic: undefined }]), () => NOW);
  assert.deepEqual(identity, unavailableMt4Report("ATTRIBUTION_MISSING"));
});
test("detects account switches during reads and duplicate closed tickets", async () => {
  let calls = 0;
  const source = reader();
  source.getAccountSnapshot = async () => ++calls === 1 ? account : { ...account, externalAccountId: "switched" };
  assert.equal((await readBertoMt4Report("owned-demo", source, () => NOW)).status, "UNAVAILABLE");
  assert.equal((await readBertoMt4Report("owned-demo", reader([trade, trade]), () => NOW)).status, "UNAVAILABLE");
});
test("transport errors hide all data and never invoke any order method", async () => {
  const source = reader();
  source.getHistoryWithCoverage = async () => { throw new Error("private bridge payload"); };
  assert.deepEqual(await readBertoMt4Report("owned-demo", source, () => NOW),
    unavailableMt4Report("BRIDGE_UNAVAILABLE"));
});

test("verified calendar periods aggregate more than 100 attributed trades despite an incomplete lifetime read", async () => {
  const history = Array.from({ length: 150 }, (_, index) => ({
    ...trade,
    externalId: `monthly-${index}`,
    openedAt: new Date(Date.parse("2026-11-03T10:00:00Z") + index * 60_000).toISOString(),
    closedAt: new Date(Date.parse("2026-11-03T10:30:00Z") + index * 60_000).toISOString(),
    profit: 2,
    commission: 0,
    swap: 0,
  }));
  const report = await readBertoMt4Report("owned-demo",
    reader(history, account, { allComplete: false, allTotal: 6_100 }), () => NOW);
  assert.equal(report.status, "READY");
  assert.equal(report.reason, "HISTORY_INCOMPLETE");
  assert.equal(report.historyComplete, false);
  assert.equal(report.closedTrades, null);
  assert.equal(report.netProfit, null);
  assert.equal(report.trades.length, 100);
  assert.deepEqual(report.monthly, { complete: true, closedTrades: 150, netProfit: 300 });
  assert.deepEqual(report.yearly, { complete: true, closedTrades: 150, netProfit: 300 });
});

test("calendar-period aggregation uses Europe/Rome month and year starts", async () => {
  const history = [
    { ...trade, externalId: "before-year", closedAt: "2025-12-31T22:59:59.000Z", profit: 5 },
    { ...trade, externalId: "year-start", closedAt: "2025-12-31T23:00:00.000Z", profit: 7 },
    { ...trade, externalId: "before-month", closedAt: "2026-10-31T21:59:59.000Z", profit: 11 },
    { ...trade, externalId: "month-start", closedAt: "2026-10-31T23:00:00.000Z", profit: 13 },
  ];
  const report = await readBertoMt4Report("owned-demo", reader(history), () => NOW);
  assert.deepEqual(report.monthly, { complete: true, closedTrades: 1, netProfit: 10 });
  assert.deepEqual(report.yearly, { complete: true, closedTrades: 3, netProfit: 22 });
});

test("an unproven monthly window remains unavailable while a complete year is usable", async () => {
  const source = reader([trade]);
  const read = source.getHistoryWithCoverage;
  source.getHistoryWithCoverage = async (from, to) => {
    const result = await read(from, to);
    if (from?.startsWith("2026-10-31")) return { ...result, complete: false, total: 2 };
    return result;
  };
  const report = await readBertoMt4Report("owned-demo", source, () => NOW);
  assert.deepEqual(report.monthly, { complete: false, closedTrades: null, netProfit: null });
  assert.deepEqual(report.yearly, { complete: true, closedTrades: 1, netProfit: 7 });
});

test("a period above the MT4 history cap is not assigned a partial total", async () => {
  const source = reader([trade]);
  const read = source.getHistoryWithCoverage;
  source.getHistoryWithCoverage = async (from, to) => {
    const result = await read(from, to);
    return from ? { ...result, complete: false, total: 6_001 } : result;
  };
  const report = await readBertoMt4Report("owned-demo", source, () => NOW);
  assert.equal(report.monthly.complete, false);
  assert.equal(report.monthly.netProfit, null);
  assert.equal(report.yearly.complete, false);
  assert.equal(report.yearly.netProfit, null);
});
