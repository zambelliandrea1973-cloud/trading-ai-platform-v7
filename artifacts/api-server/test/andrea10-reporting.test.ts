import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { GetAndrea10Response } from "@workspace/api-zod";
import { digest, STRATEGY } from "../src/lib/andrea10/engine";
import { projectAndrea10Demo } from "../src/lib/andrea10/reporting";
import { reconcileIntent } from "../src/lib/andrea10/reconciliation";
import { createAndrea10Router } from "../src/routes/andrea10";

const now = Date.parse("2026-12-04T14:00:00Z"), at = new Date(now).toISOString();
const requestId = digest(["owner", "demo-account", STRATEGY, "signal", "DEMO"]);
const comment = `A10_${requestId.slice(0, 20)}`;
const trade = { id: "intent", mode: "DEMO", status: "UNCERTAIN", signalKey: "signal",
  detail: { brokerSymbol: "US500", symbol: "US500", volume: .1, side: "BUY" } };
const position = { ticket: "42", identifier: "42", symbol: "US500", type: 0,
  volume: .1, price_open: 6000, sl: 5990, tp: 6010, profit: 12.5, comment };
const native = { accountId: "demo-account", environment: "DEMO", observedAt: at,
  positions: [] as object[], orders: [] as object[], deals: [] as object[] };
const command = { status: "completed", responseStatusCode: 200, resultLate: false,
  createdAt: new Date(now - 100), completedAt: new Date(now), responseBody: native };
const input = { userId: "owner", accountId: "demo-account", currency: "EUR", bound: true,
  trades: [trade], command, now };
const project = (status: string, positions: object[] = []) => projectAndrea10Demo({
  ...input, trades: [{ ...trade, status }], command: { ...command, responseBody: { ...native, positions } },
});

test("empty native proof separates OPEN, SUBMITTING and UNCERTAIN; never proves closure", () => {
  for (const status of ["OPEN", "SUBMITTING", "UNCERTAIN"]) {
    const result = project(status);
    assert.equal(result.status, "READY");
    assert.equal(result.openPositions, 0);
    assert.equal(result.openProfit, 0, "zero is backed by an actual complete empty position read");
    assert.equal(result.stopRisk, null, "uncertain exposure must not receive invented zero risk");
    assert.equal(result.submitting, status === "SUBMITTING" ? 1 : 0);
    assert.equal(result.uncertain, status === "SUBMITTING" ? 0 : 1);
    assert.deepEqual(reconcileIntent(requestId, "US500", .1, native as never), { status: "UNCERTAIN" });
  }
  assert.equal(trade.status, "UNCERTAIN", "projection does not mutate the recorded trade");
});

test("native positions and money require positive intent attribution, not ledger OPEN", () => {
  for (const status of ["OPEN", "SUBMITTING", "UNCERTAIN"]) {
    const result = project(status, [position]);
    assert.equal(result.openPositions, 1);
    assert.equal(result.openProfit, 12.5);
    assert.equal(result.stopRisk, null, "legacy bridge does not supply native risk");
    assert.equal(result.uncertain, 0);
    assert.equal(result.submitting, 0);
    assert.deepEqual(result.confirmedTradeIds, ["intent"]);
    assert.equal(result.observedAt, at);
    assert.equal(result.expiresAt, new Date(now + 10_000).toISOString());
  }
  const risk = project("OPEN", [{ ...position, riskAtStop: 7.25 }]);
  assert.equal(risk.stopRisk, 7.25);
});

test("expired, future, malformed, failed and late replies never supply current numbers", () => {
  assert.equal(projectAndrea10Demo({ ...input, now: now + 10_000 }).status, "READY");
  const stale = projectAndrea10Demo({ ...input, now: now + 10_001 });
  assert.equal(stale.status, "STALE");
  assert.equal(stale.observedAt, at);
  assert.equal(stale.openPositions, null);
  for (const c of [null, { ...command, status: "failed" },
    { ...command, status: "queued" }, { ...command, responseStatusCode: 500 },
    { ...command, resultLate: true }, { ...command, completedAt: null },
    { ...command, responseBody: { ...native, positions: null } },
    { ...command, responseBody: { ...native, observedAt: new Date(now + 1001).toISOString() } },
    { ...command, responseBody: { ...native, observedAt: "invalid" } },
    { ...command, createdAt: new Date(now + 1001) }]) {
    const result = projectAndrea10Demo({ ...input, command: c });
    assert.equal(result.status, "UNAVAILABLE");
    assert.equal(result.openPositions, null);
    assert.equal(result.openProfit, null);
    assert.equal(result.stopRisk, null);
    assert.equal(result.uncertain, 1);
  }
});

test("account, owner, channel, PC and position-identity mismatches fail closed", () => {
  for (const patch of [{ accountId: "other-account" }, { userId: "other-owner" },
    { bound: false }, { trades: [{ ...trade, mode: "SIMULATION" }] }]) {
    const result = projectAndrea10Demo({ ...input, ...patch,
      command: { ...command, responseBody: { ...native, positions: [position] } } });
    assert.equal(result.status, "UNAVAILABLE");
    assert.equal(result.openProfit, null);
  }
  for (const p of [{ ...position, comment: "BERTO" }, { ...position, volume: .2 },
    { ...position, symbol: "USTECH" }, { ...position, type: 1 }])
    assert.equal(project("OPEN", [p]).status, "UNAVAILABLE");
  assert.equal(project("OPEN", [position, position]).status, "UNAVAILABLE");
  assert.equal(projectAndrea10Demo({ ...input, command: { ...command,
    responseBody: { ...native, environment: "LIVE" } } }).status, "UNAVAILABLE");
});

test("unverified currency never converts native profit or risk into account money", () => {
  const result = projectAndrea10Demo({ ...input, currency: null, command: { ...command,
    responseBody: { ...native, positions: [{ ...position, riskAtStop: 7.25 }] } } });
  assert.equal(result.openPositions, 1);
  assert.equal(result.openProfit, null);
  assert.equal(result.stopRisk, null);
  assert.equal(result.currency, null);
});

test("a pending native order remains uncertain even beside a confirmed position", () => {
  const result = projectAndrea10Demo({ ...input, command: { ...command, responseBody: {
    ...native, positions: [position], orders: [{ ticket: "99", symbol: "US500", comment }],
  } } });
  assert.equal(result.openPositions, 1);
  assert.equal(result.uncertain, 1);
  assert.equal(result.stopRisk, null);
});

test("real HTTP contract retains proof, uncertainty, scope and economics for every read state", async () => {
  const reports = [project("OPEN", [position]), project("SUBMITTING"), project("UNCERTAIN"),
    projectAndrea10Demo({ ...input, trades: [] }),
    projectAndrea10Demo({ ...input, now: now + 10_001 }),
    projectAndrea10Demo({ ...input, command: { ...command, responseStatusCode: 503 } })];
  for (const evidence of reports) {
    const payload = { botId: "ANDREA10", mode: "DEMO", phase: "RECONCILING",
      reason: "No resend", liveEnabled: false, demoAllowed: true, blockers: [], signals: [], trades: [],
      closedTrades: 0, netProfit: null, winRate: null, lastCycleAt: at, strategy: STRATEGY,
      validation: "DEMO only", nativeDemo: evidence, nativeAccountScope: "owner-account-device",
      nativeAccount: null, initialCapital: null, equity: null };
    const app = express();
    app.use(createAndrea10Router({
      owner: () => "owner", report: async () => payload as never,
      control: async () => { throw new Error("GET must not control a bot"); },
    }));
    const server = app.listen(0);
    await new Promise<void>(resolve => server.on("listening", resolve));
    try {
      const address = server.address(); assert.ok(address && typeof address !== "string");
      const response = await fetch(`http://127.0.0.1:${address.port}/andrea10`);
      assert.equal(response.status, 200);
      const result = GetAndrea10Response.parse(await response.json());
      assert.deepEqual(result.nativeDemo, evidence);
      assert.equal(result.initialCapital, null);
      assert.equal(result.equity, null);
      assert.equal(result.nativeAccountScope, "owner-account-device");
    } finally { server.close(); }
  }
});
