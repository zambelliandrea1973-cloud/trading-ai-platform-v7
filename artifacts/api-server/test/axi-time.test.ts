import assert from "node:assert/strict";
import { test } from "node:test";
import { axiTimestamp, romeTimestamp, axiServerTimestampToUtc, axiServerWallTimestamp } from "../src/lib/broker/axi-time";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";
import { verifyNativeReads } from "../src/lib/broker/read-verification";

test("Axi and Italy use independent event-date IANA daylight saving rules", () => {
  const cases = [
    ["2026-01-15T10:00:00.000Z", "12:00:00.000+02:00", "11:00:00.000+01:00"],
    ["2026-03-07T10:00:00.000Z", "12:00:00.000+02:00", "11:00:00.000+01:00"],
    ["2026-03-08T10:00:00.000Z", "13:00:00.000+03:00", "11:00:00.000+01:00"],
    ["2026-03-29T10:00:00.000Z", "13:00:00.000+03:00", "12:00:00.000+02:00"],
    ["2026-10-06T10:03:00.000Z", "13:03:00.000+03:00", "12:03:00.000+02:00"],
    ["2026-10-25T10:00:00.000Z", "13:00:00.000+03:00", "11:00:00.000+01:00"],
    ["2026-11-01T10:00:00.000Z", "12:00:00.000+02:00", "11:00:00.000+01:00"],
    ["2027-03-15T10:00:00.000Z", "13:00:00.000+03:00", "11:00:00.000+01:00"],
  ];
  for (const [utc, axi, rome] of cases) {
    assert.equal(axiTimestamp(utc!).slice(11), axi);
    assert.equal(romeTimestamp(utc!).slice(11), rome);
    const encodedWall = axiTimestamp(utc!).slice(0, 23) + "Z";
    assert.equal(axiServerTimestampToUtc(encodedWall), utc);
    assert.equal(Date.parse(axiTimestamp(utc!)), Date.parse(utc!));
    assert.equal(Date.parse(romeTimestamp(utc!)), Date.parse(utc!));
  }
});

test("transition instants and invalid/ambiguous wall times fail safely", () => {
  assert.equal(axiTimestamp("2026-03-08T06:59:00.000Z"), "2026-03-08T08:59:00.000+02:00");
  assert.equal(axiTimestamp("2026-03-08T07:00:00.000Z"), "2026-03-08T10:00:00.000+03:00");
  assert.equal(axiTimestamp("2026-11-01T05:59:00.000Z"), "2026-11-01T08:59:00.000+03:00");
  assert.equal(axiTimestamp("2026-11-01T06:00:00.000Z"), "2026-11-01T08:00:00.000+02:00");
  assert.throws(() => axiServerTimestampToUtc("2026-03-08T09:30:00.000Z"), /nonexistent/);
  assert.throws(() => axiServerTimestampToUtc("2026-11-01T08:30:00.000Z"), /ambiguous/);
  assert.throws(() => axiServerTimestampToUtc("bad"), /Invalid/);
  assert.equal(romeTimestamp("2026-03-29T00:59:00.000Z"), "2026-03-29T01:59:00.000+01:00");
  assert.equal(romeTimestamp("2026-03-29T01:00:00.000Z"), "2026-03-29T03:00:00.000+02:00");
  assert.equal(romeTimestamp("2026-10-25T00:59:00.000Z"), "2026-10-25T02:59:00.000+02:00");
  assert.equal(romeTimestamp("2026-10-25T01:00:00.000Z"), "2026-10-25T02:00:00.000+01:00");
});

test("legacy Axi H1/H4 range boundaries map back exactly through both DST seasons", () => {
  for (const utc of [
    "2026-03-06T16:00:00.000Z",
    "2026-03-13T16:00:00.000Z",
    "2026-10-30T16:00:00.000Z",
    "2026-11-06T16:00:00.000Z",
  ]) {
    assert.equal(axiServerTimestampToUtc(axiServerWallTimestamp(utc)), utc);
  }
  assert.throws(() => axiServerWallTimestamp("2026-11-01T06:00:00.000Z"), /ambiguous/);
});

function terminal(now: Date, utcBasis = false, future = false, release = "1.0.0",
  timestampBasis?: "UTC" | "AXI_SERVER_EPOCH") {
  const paths: string[] = [];
  const account = { externalAccountId: "test-account", balance: 1000, equity: 1000,
    currency: "USD", terminalType: "MT5", accountEnvironment: "DEMO", identityVerified: true,
    connected: true, observedAt: now.toISOString() };
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "test-device" },
    now: () => now,
    outboundTransport: { request: async (_device, path) => {
      paths.push(path);
      if (path === "health") return { status: "healthy", bridgeVersion: release,
        ...(release !== "1.0.0" ? { bridgeRelease: release, bridgeProtocol: 1,
          bridgeCapabilities: ["readonly-v1", "outbound-pairing-v1", "closed-m1-window-v1", "axi-server-epoch-v1"] } : {}),
        ...(timestampBasis ? { bridgeTimestampBasis: timestampBasis } : {}),
        heartbeatAt: now.toISOString() };
      if (path === "account") return { account };
      if (path.startsWith("symbols")) return { accountId: "test-account",
        symbols: [{ symbol: "US500", brokerSymbol: "US500", timeframes: ["M1"] }] };
      if (path.startsWith("rates")) {
        const count = Number(new URLSearchParams(path.split("?")[1]).get("count"));
        const end = now.getTime() - 90_000;
        const candles = Array.from({ length: count }, (_, i) => {
          const utc = new Date(Math.floor(end / 60_000) * 60_000 - (count - 1 - i) * 60_000
            + (future ? 600_000 : 0)).toISOString();
          return { timestamp: utcBasis ? utc : axiTimestamp(utc).slice(0, 23) + "Z",
            open: 100, high: 102, low: 99, close: 101, tickVolume: 20 };
        });
        return { accountId: "test-account", normalizedSymbol: "US500", brokerSymbol: "US500",
          timeframe: "M1", provenance: { source: "mt5-terminal", dataType: "native-rates",
            ...(utcBasis ? { timestampBasis: "UTC" } : {}) }, candles };
      }
      throw new Error("Unexpected read endpoint");
    } },
  });
  return { adapter, paths };
}

test("realistic legacy Axi count read is normalized once and report displays Axi plus Rome", async () => {
  const now = new Date("2026-10-06T10:04:37.645Z");
  const { adapter, paths } = terminal(now);
  const report = await verifyNativeReads("test-device", adapter, () => now);
  assert.equal(report.reason, "verified");
  assert.equal(report.candleCount, 20);
  assert.equal(report.clockAligned, true);
  assert.equal(report.latestCandleAt, "2026-10-06T10:03:00.000Z");
  assert.equal(report.latestCandleAxiAt, "2026-10-06T13:03:00.000+03:00");
  assert.equal(report.latestCandleRomeAt, "2026-10-06T12:03:00.000+02:00");
  assert.equal(paths.some(path => /orders/.test(path)), false);
});

test("explicit canonical UTC is not converted twice; future native data cannot pass", async () => {
  const now = new Date("2026-10-06T10:04:37.645Z");
  const canonical = await verifyNativeReads("test-device", terminal(now, true).adapter, () => now);
  assert.equal(canonical.latestCandleAt, "2026-10-06T10:03:00.000Z");
  for (const utcBasis of [false, true]) {
    const failed = await verifyNativeReads("test-device", terminal(now, utcBasis, true).adapter, () => now);
    assert.equal(failed.candlesVerified, false);
    assert.equal(failed.clockAligned, false);
  }
});

test("1.1.0 retains Axi count and UTC range handling, with or without the explicit clock basis", async () => {
  const now = new Date("2026-10-06T10:04:37.645Z");
  for (const basis of [undefined, "AXI_SERVER_EPOCH"] as const) {
    const { adapter, paths } = terminal(now, false, false, "1.1.0", basis);
    const report = await verifyNativeReads("test-device", adapter, () => now);
    assert.equal(report.reason, "verified");
    assert.equal(report.latestCandleAt, "2026-10-06T10:03:00.000Z");
    const candles = await adapter.getNativeCandles({ accountId: "test-account", symbol: "US500",
      timeframe: "M1", from: "2026-10-06T10:00:00.000Z", to: "2026-10-06T10:03:00.000Z" });
    assert.equal(candles.length, 4);
    assert.equal(candles[0]?.timestamp, "2026-10-06T10:00:00.000Z");
    assert.equal(candles.at(-1)?.timestamp, "2026-10-06T10:03:00.000Z");
    assert.ok(paths.filter(path => path.startsWith("rates")).every(path => !path.includes("from=")));
  }
});

test("explicit UTC basis overrides the historical release fallback", async () => {
  const now = new Date("2026-10-06T10:04:37.645Z");
  const { adapter } = terminal(now, true, false, "1.1.0", "UTC");
  const report = await verifyNativeReads("test-device", adapter, () => now);
  assert.equal(report.reason, "verified");
  assert.equal(report.latestCandleAt, "2026-10-06T10:03:00.000Z");
});

test("legacy M1 UTC ranges use bounded native count reads, not the broken Windows range clock", async () => {
  const { adapter, paths } = terminal(new Date("2026-10-06T10:04:37.645Z"));
  const candles = await adapter.getNativeCandles({ accountId: "test-account", symbol: "US500",
    timeframe: "M1", from: "2026-10-06T10:00:00.000Z", to: "2026-10-06T10:02:00.000Z" });
  assert.deepEqual(candles.map(c => c.timestamp), [
    "2026-10-06T10:00:00.000Z", "2026-10-06T10:01:00.000Z", "2026-10-06T10:02:00.000Z",
  ]);
  assert.ok(paths.find(p => p.startsWith("rates"))?.includes("count=7"));
  assert.ok(!paths.find(p => p.startsWith("rates"))?.includes("from="));
  await assert.rejects(adapter.getNativeCandles({ accountId: "test-account", symbol: "US500",
    timeframe: "M1", from: "2025-01-01T10:00:00.000Z", to: "2025-01-01T10:02:00.000Z" }), /bounded/);
});

test("verified Axi range reader supports the first single closed opening candle", async () => {
  const { adapter } = terminal(new Date("2026-10-06T10:04:37.645Z"));
  const candles = await adapter.getNativeCandles({ accountId: "test-account", symbol: "US500",
    timeframe: "M1", from: "2026-10-06T10:03:00.000Z", to: "2026-10-06T10:03:00.000Z" });
  assert.equal(candles.length, 1);
  assert.equal(candles[0]?.timestamp, "2026-10-06T10:03:00.000Z");
  const canonical = terminal(new Date("2026-10-06T10:04:37.645Z"), true, false, "1.1.0", "UTC");
  await assert.rejects(canonical.adapter.getNativeCandles({ accountId: "test-account", symbol: "US500",
    timeframe: "M1", from: "2026-10-06T10:03:00.000Z", to: "2026-10-06T10:03:00.000Z" }),
    /from must be earlier/);
});

test("a missing final native candle remains a blocking coverage error", async () => {
  // At this minute rollover the terminal's last closed candle is 10:02;
  // requesting 10:03 must never return partial history as complete.
  const { adapter } = terminal(new Date("2026-10-06T10:04:01.382Z"));
  await assert.rejects(adapter.getNativeCandles({ accountId: "test-account", symbol: "US500",
    timeframe: "M1", from: "2026-10-06T10:00:00.000Z", to: "2026-10-06T10:03:00.000Z" }),
    /does not prove both UTC range boundaries/);
});
