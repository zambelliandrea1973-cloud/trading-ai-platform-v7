import assert from "node:assert/strict";
import test from "node:test";
import { axiServerTimestampToUtc, axiServerWallTimestamp } from "../src/lib/broker/axi-time";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";

test("legacy outbound Axi H1/H4 ranges encode server wall time and validate UTC coverage", async () => {
  const accountId = "demo-account";
  const from = "2026-11-06T12:00:00.000Z";
  const to = "2026-11-06T14:30:00.000Z";
  const now = new Date("2026-11-06T16:30:00.000Z");
  const paths: string[] = [];
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "paired-device" },
    now: () => now,
    outboundTransport: { request: async (_device, path) => {
      paths.push(path);
      if (path === "health") return { status: "healthy", bridgeVersion: "1.1.0",
        bridgeTimestampBasis: "AXI_SERVER_EPOCH", heartbeatAt: now.toISOString() };
      if (path === "account") return { account: { externalAccountId: accountId, balance: 5000, equity: 5000,
        currency: "EUR", terminalType: "MT5", accountEnvironment: "DEMO", identityVerified: true,
        connected: true, observedAt: now.toISOString() } };
      if (path.startsWith("symbols?")) return { accountId,
        symbols: [{ symbol: "US500", brokerSymbol: "US500", timeframes: ["H1", "H4"] }] };
      assert.ok(path.startsWith("rates?"));
      const params = new URLSearchParams(path.split("?")[1]);
      const timeframe = params.get("timeframe")!;
      assert.equal(params.get("from"), axiServerWallTimestamp(from));
      assert.equal(params.get("to"), axiServerWallTimestamp(to));
      assert.equal(axiServerTimestampToUtc(params.get("from")!), from);
      assert.equal(axiServerTimestampToUtc(params.get("to")!), to);
      assert.equal(params.get("count"), null);
      const duration = timeframe === "H1" ? 3_600_000 : 14_400_000;
      const candleTimes = timeframe === "H1"
        ? [from, "2026-11-06T13:00:00.000Z", "2026-11-06T14:00:00.000Z"]
        : [from];
      return { accountId, normalizedSymbol: "US500", brokerSymbol: "US500", timeframe,
        provenance: { source: "mt5-terminal", dataType: "native-rates" },
        candles: candleTimes.map((timestamp) => {
          assert.ok(Date.parse(timestamp) + duration <= now.getTime());
          return { timestamp: axiServerWallTimestamp(timestamp), open: 100, high: 102,
            low: 99, close: 101, tickVolume: 20 };
        }) };
    } },
  });

  for (const timeframe of ["H1", "H4"] as const) {
    const candles = await adapter.getNativeCandles({ accountId, symbol: "US500", timeframe, from, to });
    assert.ok(candles.length > 0);
    assert.equal(candles[0]?.timestamp, from);
    assert.equal(candles.at(-1)?.timestamp, timeframe === "H1" ? "2026-11-06T14:00:00.000Z" : from);
  }
  assert.equal(paths.filter((path) => path.startsWith("rates?")).length, 2);
  assert.equal(paths.some((path) => /orders|positions/.test(path)), false);
});

test("legacy H1/H4 history range rejects an incomplete selector", async () => {
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "paired-device" },
    outboundTransport: { request: async () => { throw new Error("No transport calls expected"); } },
  });
  await assert.rejects(adapter.getNativeCandles({ accountId: "demo-account", symbol: "US500",
    timeframe: "H1", from: "2026-11-06T12:00:00.000Z" } as never),
  /Specify either count or both from and to/);
});
