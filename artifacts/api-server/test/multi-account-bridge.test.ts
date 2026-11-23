import test from "node:test";
import assert from "node:assert/strict";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";
import { BridgeAuditStore } from "../src/lib/broker/audit-store";

test("bound adapter requires native identity in each financial response; legacy or wrong identity fails closed", async () => {
  const now = new Date();
  const identity = { externalAccountId: "12345", balance: 5000, equity: 5000,
    currency: "EUR", connected: true, identityVerified: true, terminalType: "MT5",
    accountEnvironment: "DEMO", observedAt: now.toISOString() };
  let envelope: Record<string, unknown> = {};
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "fixture" },
    expectedAccountId: "12345", now: () => now,
    outboundTransport: { request: async () => envelope },
    auditStore: new BridgeAuditStore({
      list: async () => [], append: async () => {},
      loadDataStatus: async () => undefined, saveDataStatus: async () => {},
    }),
  });
  for (const endpoint of ["positions", "history", "account"] as const) {
    const call = () => endpoint === "positions" ? adapter.getPositions()
      : endpoint === "history" ? adapter.getHistory() : adapter.getAccountSnapshot();
    envelope = { positions: [], history: [] };
    await assert.rejects(call(), /account/);
    envelope = { positions: [], history: [], account: { ...identity, externalAccountId: "different" } };
    await assert.rejects(call(), /selected MT5 DEMO account/);
    envelope = { positions: [], history: [], account: { ...identity, accountEnvironment: "LIVE" } };
    await assert.rejects(call());
    envelope = { positions: [], history: [], account: identity };
    const result = await call();
    if (endpoint !== "account") assert.deepEqual(result, []);
    else assert.equal((result as { externalAccountId: string }).externalAccountId, "12345");
  }
});
