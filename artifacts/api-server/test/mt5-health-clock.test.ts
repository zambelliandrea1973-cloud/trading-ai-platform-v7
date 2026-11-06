import assert from "node:assert/strict";
import test from "node:test";
import { BridgeAuditStore } from "../src/lib/broker/audit-store";
import { BrokerUnavailableError } from "../src/lib/broker/contract";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";
import { OutboundReadTimeoutError } from "../src/lib/broker/outbound-store";
import { bertoReadRecovery } from "../src/lib/berto-transport-recovery";
import { Mt5HealthError, MT5_HEALTH_MESSAGES, classifyMt5HealthFailure, allowedMt5HealthDiagnostic } from "../src/lib/broker/mt5-health-diagnostic";
import { OutboundRequestError } from "../src/lib/broker/outbound-store";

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
  assert.equal(status.lastError, MT5_HEALTH_MESSAGES.HEALTH_UNAVAILABLE);
});

test("health read timeouts retain their cause for bounded recovery", async () => {
  const auditStore = new BridgeAuditStore({
    list: async () => [],
    append: async () => {},
    loadDataStatus: async () => undefined,
    saveDataStatus: async () => {},
  });
  const paths: string[] = [];
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "clock-recovery-fixture" },
    now: () => new Date(start),
    auditStore,
    outboundTransport: {
      async request(_deviceId, path) {
        paths.push(path);
        if (path === "account") {
          return { account: { externalAccountId: "account-42", balance: 1000, equity: 1000, currency: "USD" } };
        }
        if (path === "symbols?accountId=account-42") {
          return { accountId: "account-42", symbols: [{ symbol: "XAUUSD", brokerSymbol: "XAUUSD", timeframes: ["M1"] }] };
        }
        if (path === "health") throw new OutboundReadTimeoutError(path);
        assert.fail(`Unexpected outbound request: ${path}`);
      },
    },
  });

  const error = await adapter.getNativeCandles({
    accountId: "account-42", symbol: "XAUUSD", timeframe: "M1", count: 1,
  }).then(() => undefined, (caught: unknown) => caught);

  assert.ok(error instanceof BrokerUnavailableError);
  assert.ok(error instanceof Mt5HealthError);
  assert.equal(error.diagnostic, "READ_TIMEOUT");
  assert.equal(error.message, MT5_HEALTH_MESSAGES.READ_TIMEOUT);
  assert.deepEqual(paths, ["account", "symbols?accountId=account-42", "health"]);
  assert.deepEqual(bertoReadRecovery(error, 0), { attempts: 1, quick: true });
});

test("a genuinely future-dated MT5 heartbeat stays blocked and is not retried as a timeout", async () => {
  const auditStore = new BridgeAuditStore({
    list: async () => [],
    append: async () => {},
    loadDataStatus: async () => undefined,
    saveDataStatus: async () => {},
  });
  const paths: string[] = [];
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "clock-skew-fixture" },
    now: () => new Date(start),
    auditStore,
    outboundTransport: {
      async request(_deviceId, path) {
        paths.push(path);
        if (path === "account") {
          return { account: { externalAccountId: "account-42", balance: 1000, equity: 1000, currency: "USD" } };
        }
        if (path === "symbols?accountId=account-42") {
          return { accountId: "account-42", symbols: [{ symbol: "XAUUSD", brokerSymbol: "XAUUSD", timeframes: ["M1"] }] };
        }
        if (path === "health") {
          return {
            status: "healthy", bridgeRelease: "1.5.2", bridgeTimestampBasis: "AXI_SERVER_EPOCH",
            heartbeatAt: new Date(start + 5_001).toISOString(),
          };
        }
        assert.fail(`Unexpected outbound request: ${path}`);
      },
    },
  });

  const error = await adapter.getNativeCandles({
    accountId: "account-42", symbol: "XAUUSD", timeframe: "M1", count: 1,
  }).then(() => undefined, (caught: unknown) => caught);

  assert.ok(error instanceof BrokerUnavailableError);
  assert.ok(error instanceof Mt5HealthError);
  assert.equal(error.diagnostic, "CLOCK_SKEW");
  assert.equal(error.message, MT5_HEALTH_MESSAGES.CLOCK_SKEW);
  assert.deepEqual(paths, ["account", "symbols?accountId=account-42", "health"]);
  assert.deepEqual(bertoReadRecovery(error, 0), { attempts: 0, quick: false });
});

test("candle health diagnostics are allowlisted, private and block reads for every failure", async () => {
  const privateText = "private-account-9044 device-secret /Users/private/path token=never-publish";
  const valid = { status: "healthy", bridgeRelease: "1.5.2", bridgeTimestampBasis: "AXI_SERVER_EPOCH",
    heartbeatAt: new Date(start).toISOString() };
  for (const [code, reply] of [
    ["READ_TIMEOUT", new OutboundReadTimeoutError(`health?${privateText}`, true)],
    ["CLOCK_SKEW", { ...valid, heartbeatAt: new Date(start + 5_001).toISOString() }],
    ["HEARTBEAT_STALE", valid],
    ["PROTOCOL_INVALID", { ...valid, heartbeatAt: privateText }],
    ["PROTOCOL_INVALID", { ...valid, bridgeTimestampBasis: privateText }],
    ["PROTOCOL_INVALID", new OutboundRequestError(privateText, 400)],
    ["HEALTH_UNAVAILABLE", new OutboundRequestError(privateText, 503)],
    ["HEALTH_UNAVAILABLE", new Error(privateText)],
  ] as const) {
    const audits: unknown[] = [];
    let time = start;
    const adapter = new Mt5BridgeAdapter({
      env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: privateText },
      now: () => new Date(time),
      auditStore: new BridgeAuditStore({ list: async () => [], append: async event => {
        audits.push(event);
        // Outbound freshness is based on verified receipt, not the payload's
        // epoch. Expire that existing proof while its audit write is in flight.
        if (code === "HEARTBEAT_STALE" && event.event === "heartbeat.received") time += 30_001;
      },
        loadDataStatus: async () => undefined, saveDataStatus: async () => {} }),
      outboundTransport: { request: async (_device, path) => {
        if (path === "account") return { account: { externalAccountId: "fixture", balance: 1000, equity: 1000, currency: "USD" } };
        if (path.startsWith("symbols?")) return { accountId: "fixture", symbols: [
          { symbol: "XAUUSD", brokerSymbol: "XAUUSD", timeframes: ["M1"] },
        ] };
        assert.equal(path, "health", "neither rates nor any order may be sent without valid health proof");
        if (reply instanceof Error) throw reply;
        return { ...reply, message: privateText, accountId: privateText };
      } },
    });
    const error = await adapter.getNativeCandles({
      accountId: "fixture", symbol: "XAUUSD", timeframe: "M1", count: 1,
    }).then(() => undefined, (caught: unknown) => caught);
    assert.ok(error instanceof Mt5HealthError, `${code}: expected a safe, typed health failure`);
    assert.equal(error.diagnostic, code);
    assert.equal(error.message, MT5_HEALTH_MESSAGES[code]);
    assert.deepEqual(bertoReadRecovery(error, 0), code === "READ_TIMEOUT"
      ? { attempts: 1, quick: true } : { attempts: 0, quick: false });
    // Permit a second audited sample for the simulated slow audit write;
    // other cases keep their exact skew relative to the receipt clock.
    if (code === "HEARTBEAT_STALE") time += 1_001;
    const status = await adapter.getStatus();
    assert.equal(status.connected, false);
    assert.equal(status.executionEnabled, false);
    assert.equal(status.lastError, MT5_HEALTH_MESSAGES[code]);
    assert.ok(!JSON.stringify({ message: error.message, diagnostic: error.diagnostic, status, audits }).includes(privateText));
  }
});

test("diagnostic allowlist rejects arbitrary bridge fields and inherited property names", () => {
  for (const value of [undefined, null, {}, "token=private", "constructor", "toString", "__proto__"]) {
    assert.equal(allowedMt5HealthDiagnostic(value), null);
  }
  for (const code of Object.keys(MT5_HEALTH_MESSAGES)) assert.equal(allowedMt5HealthDiagnostic(code), code);
  const error = classifyMt5HealthFailure(new BrokerUnavailableError("private", new Error("timeout with private data")));
  assert.equal(error.diagnostic, "HEALTH_UNAVAILABLE", "text must never decide the diagnostic");
});
