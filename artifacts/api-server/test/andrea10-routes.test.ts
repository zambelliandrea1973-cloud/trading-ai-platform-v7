import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createAndrea10Router } from "../src/routes/andrea10";
import { ANDREA10_DEMO_VALIDATED, control } from "../src/lib/andrea10/service";

const empty = { botId: "ANDREA10", mode: "OFF", phase: "OFF", reason: "OFF",
  liveEnabled: false, demoAllowed: false, blockers: [], signals: [], trades: [], closedTrades: 0,
  netProfit: null, winRate: null, lastCycleAt: null, strategy: "H1_BREAKOUT_20_1R_V1", validation: "NOT_VALIDATED" };
test("real DEMO control is blocked before any DB/network write, even with caller confirmation", async () => {
  assert.equal(ANDREA10_DEMO_VALIDATED, false);
  await assert.rejects(control("no-execution", { mode: "DEMO", confirmDemo: true }), /DEMO bloccato/);
});
test("HTTP defaults OFF, strips no safety fields and rejects LIVE or injected account/approval", async () => {
  const app = express(); app.use(express.json());
  let mutations = 0;
  app.use(createAndrea10Router({ owner: () => "owner", report: async user => {
    assert.equal(user, "owner"); return empty as Awaited<ReturnType<typeof import("../src/lib/andrea10/service").report>>;
  }, control: async (_user, _input) => { mutations++; return empty as Awaited<ReturnType<typeof import("../src/lib/andrea10/service").report>>; } }));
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
    for (const body of [{ mode: "LIVE" }, { mode: "DEMO", accountId: "foreign" },
      { mode: "SIMULATION", risk_authorized: true }]) {
      assert.equal((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) })).status, 400);
    }
    assert.equal(mutations, 0);
  } finally { server.close(); }
});
