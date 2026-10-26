import assert from "node:assert/strict";
import test from "node:test";
import { BridgeAuditStore } from "../src/lib/broker/audit-store";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";

const start = Date.parse("2026-10-26T15:36:14Z");

async function checkHealth(delayMs: number, skewMs = 0, fail = false) {
  let time = start;
  const auditStore = new BridgeAuditStore({
    list: async () => [],
    append: async () => {},
    loadDataStatus: async () => undefined,
    saveDataStatus: async () => {},
  });
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "isolated-clock-fixture" },
    now: () => new Date(time),
    auditStore,
    outboundTransport: {
      request: async (_device, path) => {
        assert.equal(path, "health");
        time += delayMs;
        if (fail) throw new Error("Health request timed out.");
        return {
          status: "healthy", bridgeRelease: "1.5.2",
          bridgeTimestampBasis: "AXI_SERVER_EPOCH",
          heartbeatAt: new Date(time + skewMs).toISOString(),
        };
      },
    },
  });
  return {
    status: await adapter.getStatus(),
    advance: (milliseconds: number) => { time += milliseconds; },
    isFresh: () => adapter.isHeartbeatFresh(),
  };
}

test("a slow reply with synchronized clocks is validated at receipt, not request start", async () => {
  for (const delay of [0, 8_000, 9_000]) {
    const { status } = await checkHealth(delay);
    assert.equal(status.connected, true);
    assert.equal(status.lastError, undefined);
    assert.equal(status.lastHealthCheckAt, new Date(start + delay).toISOString());
    assert.equal(status.lastHeartbeatAt, status.lastHealthCheckAt);
  }
});

test("response latency does not increase the five-second future-clock allowance", async () => {
  for (const delay of [0, 8_000]) {
    assert.equal((await checkHealth(delay, 5_000)).status.connected, true);
    for (const skew of [5_001, 3_600_000]) {
      const { status } = await checkHealth(delay, skew);
      assert.equal(status.connected, false);
      assert.match(status.lastError ?? "", /heartbeat is too far in the future/);
    }
  }
});

test("an outbound health proof still expires after its unchanged thirty-second lifetime", async () => {
  for (const delay of [0, 8_000]) {
    const { status, advance, isFresh } = await checkHealth(delay);
    assert.equal(status.connected, true);
    advance(30_000);
    assert.equal(isFresh(), true);
    advance(1);
    assert.equal(isFresh(), false);
  }
});

test("an unavailable health response remains disconnected, never a clock success", async () => {
  const { status } = await checkHealth(8_000, 0, true);
  assert.equal(status.connected, false);
  assert.equal(status.status, "disconnected");
  assert.match(status.lastError ?? "", /Outbound MT5 bridge request failed/);
});
