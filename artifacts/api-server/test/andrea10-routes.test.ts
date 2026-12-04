import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { GetAndrea10Response } from "@workspace/api-zod";
import { createAndrea10Router } from "../src/routes/andrea10";
import { ANDREA10_DEMO_EXPERIMENT_APPROVED, control, paperService } from "../src/lib/andrea10/service";
// Load the real client helper through tsx at runtime without pulling the web
// package and its DOM-only declarations into the server's TypeScript project.
const { buildAndrea10Control, readAndrea10Costs, ANDREA10_INITIAL_COSTS } = await import(
  new URL("../../trading-ai-platform/src/lib/andrea10-control.ts", import.meta.url).href
);

const empty = { botId: "ANDREA10", mode: "OFF", phase: "OFF", reason: "OFF",
  liveEnabled: false, demoAllowed: true, blockers: [], signals: [], trades: [], closedTrades: 0,
  netProfit: null, winRate: null, lastCycleAt: null, strategy: "H1_BREAKOUT_20_1R_V1", validation: "NOT_VALIDATED",
  initialCapital: null, balance: null, openProfit: null, equity: null, stopRisk: null, marketObservedAt: null,
  nativeAccount: null, nativeAccountScope: null, nativeDemo: null, berto11Learning: null };
test("HTTP response contract preserves separate PAPER capital and verified DEMO account evidence", () => {
  const paper = GetAndrea10Response.parse({ ...empty, initialCapital: 5000, balance: 5000,
    nativeAccount: null, nativeAccountScope: null });
  assert.equal(paper.initialCapital, 5000);
  const demo = GetAndrea10Response.parse({ ...empty, mode: "DEMO", nativeAccountScope: "account-fingerprint",
    nativeAccount: { status: "READY", reason: null, currency: "EUR", observedAt: "2026-11-11T16:00:00Z",
      balance: 5100, equity: 5150, margin: 10, freeMargin: 5140, strategyOpenPnl: null, strategyObservedAt: null } });
  assert.equal(demo.nativeAccount?.balance, 5100);
  assert.equal(demo.nativeAccount?.equity, 5150);
  assert.equal(demo.nativeAccountScope, "account-fingerprint");
  assert.equal(demo.initialCapital, null);
  assert.equal(demo.netProfit, null);
});
test("approved experiment still rejects missing confirmation or costs before DB/network writes", async () => {
  assert.equal(ANDREA10_DEMO_EXPERIMENT_APPROVED, true);
  await assert.rejects(control("no-execution", { mode: "DEMO", commissionPerLot: 1, slippagePoints: .1 }), /DEMO bloccato/);
  await assert.rejects(control("no-execution", { mode: "DEMO", confirmDemo: true }), /commissioni/);
  await assert.rejects(control("no-execution", { mode: "DEMO", confirmDemo: true, commissionPerLot: NaN, slippagePoints: .1 }), /commissioni/);
  await assert.rejects(paperService.control("no-execution", {
    mode: "DEMO", confirmDemo: true, commissionPerLot: 5, slippagePoints: 2,
  }), /simulazione non può/);
});
test("read-only HTTP reports expose broker account values and recorded PAPER allocation independently", async () => {
  const app = express();
  const account = { status: "READY" as const, reason: null, currency: "EUR",
    observedAt: "2026-11-11T16:00:00Z", balance: 5100, equity: 5150,
    margin: 10, freeMargin: 5140, strategyOpenPnl: null, strategyObservedAt: null };
  const noControl = async () => { throw new Error("A report must not invoke controls"); };
  type Report = Awaited<ReturnType<typeof control>>;
  app.use(createAndrea10Router({
    owner: () => "owner", control: noControl,
    report: async () => ({ ...empty, mode: "DEMO", nativeAccount: account, nativeAccountScope: "scope" } as Report),
  }, { ...paperService, control: noControl,
    report: async () => ({ ...empty, mode: "SIMULATION", initialCapital: 5000, balance: 5000 } as Report) }));
  const server = app.listen(0);
  await new Promise<void>(resolve => server.on("listening", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    const root = `http://127.0.0.1:${address.port}/andrea10`;
    const demo = GetAndrea10Response.parse(await (await fetch(root)).json());
    const paper = GetAndrea10Response.parse(await (await fetch(`${root}/simulation`)).json());
    assert.equal(demo.nativeAccount?.balance, 5100);
    assert.equal(demo.nativeAccount?.equity, 5150);
    assert.equal(demo.initialCapital, null);
    assert.equal(demo.netProfit, null);
    assert.equal(paper.initialCapital, 5000);
    assert.equal(paper.nativeAccount, null);
  } finally { server.close(); }
});
test("PAPER and DEMO HTTP controls and readbacks are independent, never start on GET", async () => {
  const app = express(); app.use(express.json());
  type Report = Awaited<ReturnType<typeof control>>;
  let brokerMode = "DEMO", paperMode = "OFF", brokerWrites = 0, paperWrites = 0;
  const broker = {
    owner: () => "owner",
    report: async () => ({ ...empty, mode: brokerMode } as Report),
    control: async () => { brokerWrites++; throw new Error("Unexpected DEMO mutation"); },
  };
  app.use(createAndrea10Router(broker, {
    ...paperService,
    report: async () => ({ ...empty, mode: paperMode } as Report),
    control: async (_user, input) => { paperWrites++; paperMode = input.mode;
      return { ...empty, mode: paperMode } as Report; },
  }));
  const server = app.listen(0);
  await new Promise<void>(resolve => server.on("listening", resolve));
  const addr = server.address(); assert.ok(addr && typeof addr !== "string");
  const base = `http://127.0.0.1:${addr.port}/andrea10`;
  const get = async (path: string) => (await (await fetch(path)).json()) as { mode: string };
  const post = (data: object) => fetch(`${base}/simulation`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  try {
    assert.equal((await get(base)).mode, "DEMO");
    assert.equal((await get(`${base}/simulation`)).mode, "OFF");
    assert.equal(paperWrites + brokerWrites, 0);
    assert.equal((await post({ mode: "SIMULATION", commissionPerLot: 5, slippagePoints: 2 })).status, 200);
    assert.equal((await get(`${base}/simulation`)).mode, "SIMULATION");
    assert.equal((await get(base)).mode, "DEMO");
    assert.equal((await post({ mode: "OFF" })).status, 200);
    assert.equal((await get(`${base}/simulation`)).mode, "OFF");
    assert.equal((await get(base)).mode, "DEMO");
    for (const mode of ["DEMO", "LIVE"]) {
      assert.equal((await post({ mode, confirmDemo: true })).status, 400);
    }
    assert.equal(paperWrites, 2);
    assert.equal(brokerWrites, 0);
  } finally { server.close(); }
});
test("actual UI command includes explicit DEMO costs, and OFF remains available with blank costs", () => {
  assert.deepEqual(buildAndrea10Control("DEMO", true, true, "1.5", "0.25"),
    { mode: "DEMO", confirmDemo: true, commissionPerLot: 1.5, slippagePoints: .25 });
  assert.deepEqual(buildAndrea10Control("SIMULATION", true, false, "0", "0"),
    { mode: "SIMULATION", commissionPerLot: 0, slippagePoints: 0 });
  assert.deepEqual(buildAndrea10Control("OFF", true, false, "", ""), { mode: "OFF" });
  for (const [c, s] of [["", "1"], ["1", " "], ["-1", "1"], ["Infinity", "1"], ["1", "101"]]) {
    assert.throws(() => buildAndrea10Control("DEMO", true, true, c!, s!), /COST_MODEL/);
  }
  assert.throws(() => buildAndrea10Control("DEMO", false, true, "1", "1"), /CONFIRMATION/);
  assert.throws(() => buildAndrea10Control("DEMO", true, false, "1", "1"), /NOT_RELEASED/);
});
test("initial experiment reserves unlock the form, not the authorization or risk checks", () => {
  assert.deepEqual(ANDREA10_INITIAL_COSTS, { commissionPerLot: 5, slippagePoints: 2 });
  const c = String(ANDREA10_INITIAL_COSTS.commissionPerLot);
  const s = String(ANDREA10_INITIAL_COSTS.slippagePoints);
  assert.equal(readAndrea10Costs(c, s).valid, true);
  assert.equal(readAndrea10Costs("", s).invalidField, "commission");
  assert.equal(readAndrea10Costs(c, "").invalidField, "slippage");
  assert.equal(readAndrea10Costs("NaN", s).valid, false);
  assert.equal(readAndrea10Costs(c, "101").valid, false);
  assert.throws(() => buildAndrea10Control("DEMO", false, true, c, s), /CONFIRMATION/);
  assert.throws(() => buildAndrea10Control("DEMO", true, false, c, s), /NOT_RELEASED/);
  assert.deepEqual(buildAndrea10Control("DEMO", true, true, c, s),
    { mode: "DEMO", confirmDemo: true, commissionPerLot: 5, slippagePoints: 2 });
});
test("HTTP defaults OFF, strips no safety fields and rejects LIVE or injected account/approval", async () => {
  const app = express(); app.use(express.json());
  let mutations = 0;
  app.use(createAndrea10Router({ owner: () => "owner", report: async user => {
    assert.equal(user, "owner"); return empty as Awaited<ReturnType<typeof import("../src/lib/andrea10/service").report>>;
  }, control: async (_user, input) => {
    assert.deepEqual(input, { mode: "DEMO", confirmDemo: true, commissionPerLot: 1.5, slippagePoints: .25 });
    mutations++; return empty as Awaited<ReturnType<typeof import("../src/lib/andrea10/service").report>>;
  } }));
  const server = app.listen(0);
  await new Promise<void>(resolve => server.on("listening", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/andrea10`;
  try {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const json = await response.json() as { mode: string; netProfit: number | null };
    assert.equal(json.mode, "OFF"); assert.equal(json.netProfit, null);
    assert.equal(mutations, 0);
    const command = buildAndrea10Control("DEMO", true, true, "1.5", "0.25");
    assert.equal((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command) })).status, 200);
    assert.equal(mutations, 1, "only the explicit test command reaches the inert stub");
    for (const body of [{ mode: "LIVE" }, { mode: "DEMO", accountId: "foreign" },
      { mode: "SIMULATION", risk_authorized: true }]) {
      assert.equal((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) })).status, 400);
    }
    assert.equal(mutations, 1, "invalid requests cannot reach control after the one inert explicit test request");
  } finally { server.close(); }
});
