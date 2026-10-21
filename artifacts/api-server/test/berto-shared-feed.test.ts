import assert from "node:assert/strict";
import { test } from "node:test";
import { createSharedBertoFeed, resolveSharedSymbol } from "../src/lib/berto-shared-feed";

const now = Date.parse("2026-10-21T13:40:03Z");
const ctx = { deviceId: "existing-pc", accountId: "fixture-demo", currency: "EUR",
  strategyId: "BERTO_VARIANT_2", symbol: "US500", brokerSymbol: null };
function fixture(options: { modern?: boolean; frames?: string[]; symbol?: string; account?: string;
  failInventory?: boolean; failQuote?: boolean; error?: string } = {}) {
  const paths: string[] = [];
  const brokerSymbol = options.symbol ?? "US500.cash";
  const state = { accountId: options.account ?? ctx.accountId, environment: "DEMO", currency: "EUR",
    observedAt: new Date(now).toISOString(), brokerSymbol,
    quote: { bid: 7000, ask: 7001, time: (now + 3 * 3600000) / 1000 },
    contract: { minimumLot: .1, maximumLot: 100, lotStep: .1, pointValuePerLot: .89 } };
  const reader = async (device: string, path: string) => {
    paths.push(`${device}:${path}`);
    assert.doesNotMatch(path, /execute|place|cancel|close|protect|pair|config/i);
    if (path.startsWith("simulation/")) {
      if (options.modern) return path === "simulation/inventory"
        ? { accountId: ctx.accountId, environment: "DEMO", symbols: [{ brokerSymbol, description: "native" }] }
        : { actualModernPayload: true };
      throw new Error(options.error ?? "Bridge read endpoint returned HTTP 403.");
    }
    if (path.startsWith("symbols?")) {
      if (options.failInventory) throw new Error("Inventory unavailable");
      return { accountId: ctx.accountId, symbols: [
        { symbol: "US500", brokerSymbol, timeframes: options.frames ?? ["M1"] },
      ] };
    }
    if (path === "berto/state") {
      if (options.failQuote) throw new Error("Quote unavailable");
      return state;
    }
    if (path.startsWith("rates?")) {
      const p = new URLSearchParams(path.slice(6));
      return { accountId: ctx.accountId, normalizedSymbol: p.get("normalizedSymbol"),
        brokerSymbol, timeframe: p.get("timeframe"),
        provenance: { source: "mt5-terminal", dataType: "native-rates" },
        candles: Array.from({ length: Number(p.get("count")) }, (_, i) => ({
          timestamp: new Date(now - (Number(p.get("count")) - i) * 60000 + 3 * 3600000).toISOString(),
          open: 7000, high: 7002, low: 6999, close: 7001,
        })) };
    }
    throw new Error(`Unexpected request: ${path}`);
  };
  const feed = createSharedBertoFeed(reader, () => now);
  return { feed, paths, state };
}
test("legacy client reuses native BERTO account, monetary contract and native M1 without installation or orders", async () => {
  const { feed, paths } = fixture();
  const s = await feed.snapshot(ctx) as any;
  assert.equal(s.accountId, ctx.accountId); assert.equal(s.currency, "EUR");
  assert.equal(s.brokerSymbol, "US500.cash"); assert.equal(s.pointValue, .89);
  assert.equal(s.closedBars, true); assert.equal(s.bars.m1.length, 2000);
  assert.equal(s.bars.d1.length, 0); assert.equal(s.readOnly, true);
  assert.equal(paths.filter(p => p.includes("simulation/")).length, 1,
    "one unsupported inventory probe, not seven repeated rejected requests");
  assert(paths.every(p => p.startsWith(`${ctx.deviceId}:`)));
});
test("same US500 history is shared by independent breakout and fade rules", async () => {
  const { feed, paths } = fixture();
  await Promise.all([feed.snapshot(ctx), feed.snapshot({ ...ctx, strategyId: "BERTO_FADE_QQQ" })]);
  assert.equal(paths.filter(p => p.includes(":rates?")).length, 1);
  assert.equal(paths.filter(p => p.includes(":symbols?")).length, 1);
});
test("missing broker D1/M5 never become synthetic candles or borrowed strategy settings", async () => {
  const { feed, paths } = fixture();
  await assert.rejects(feed.snapshot({ ...ctx, strategyId: "BERTO_STRADDLE_QQQ" }), /native M5, D1/);
  assert.equal(paths.filter(p => p.includes(":rates?")).length, 0);
});
test("configured native frames are read without dropping the latest already-closed bar", async () => {
  const { feed } = fixture({ frames: ["M1", "M5", "D1"] });
  const s = await feed.snapshot({ ...ctx, strategyId: "BERTO_STRADDLE_QQQ" }) as any;
  assert.equal(s.bars.m5.length, 30); assert.equal(s.bars.d1.length, 70); assert.equal(s.closedBars, true);
});
test("missing DAX is identified rather than replaced by US500 or fuzzy symbol guesses", async () => {
  const { feed } = fixture();
  await assert.rejects(feed.snapshot({ ...ctx, symbol: "DAX", strategyId: "BERTO_DAX_0910" }), /WAIT_MAPPING.*DAX/);
});
test("an explicit non-US500 mapping cannot reuse the US500 monetary contract", async () => {
  const { feed } = fixture({ symbol: "DAX" });
  await assert.rejects(feed.snapshot({ ...ctx, symbol: "DAX", strategyId: "BERTO_DAX_0910", brokerSymbol: "DAX" }),
    /valore monetario del contratto/);
});
test("native account mismatches stop all use of the borrowed data", async () => {
  const { feed } = fixture({ account: "other-demo" });
  await assert.rejects(feed.snapshot(ctx), /Contratto e prezzo.*non verificati/);
});
test("an exact saved symbol cannot silently switch to the native instrument", async () => {
  const { feed } = fixture();
  await assert.rejects(feed.snapshot({ ...ctx, brokerSymbol: "US500.wrong" }), /WAIT_MAPPING/);
});
test("network timeout is not treated as protocol incompatibility", async () => {
  const { feed, paths } = fixture({ error: "Outbound bridge command expired." });
  await assert.rejects(feed.snapshot(ctx), /expired/);
  assert.equal(paths.length, 1);
});
test("unsupported capability and history caches are isolated by PC/account", async () => {
  const { feed, paths } = fixture();
  await feed.snapshot(ctx);
  await feed.snapshot({ ...ctx, deviceId: "other-pc" });
  assert.equal(paths.filter(p => p.includes(":simulation/inventory")).length, 2);
  assert.equal(paths.filter(p => p.includes(":rates?")).length, 2);
});
test("failed inventory checks are briefly cached, not retried by every portfolio", async () => {
  const { feed, paths } = fixture({ failInventory: true });
  for (let i = 0; i < 3; i++) await assert.rejects(feed.snapshot(ctx), /Inventory unavailable/);
  assert.equal(paths.filter(p => p.includes(":symbols?")).length, 1);
});
test("native contract and latest quote are retained without manufacturing missing metadata", async () => {
  const { feed, state } = fixture();
  state.contract.pointValuePerLot = NaN;
  await assert.rejects(feed.snapshot(ctx), /Contratto e prezzo/);
});
test("modern same-bridge input remains available and receives the actual strategy ID", async () => {
  const { feed, paths } = fixture({ modern: true });
  assert.deepEqual(await feed.snapshot(ctx), { actualModernPayload: true });
  assert(paths.some(p => p.includes("strategyId=BERTO_VARIANT_2")));
  assert(!paths.some(p => p.includes("BERTO_STRADDLE_QQQ")));
});
test("automatic selection requires exactly one verified native alias", () => {
  assert.equal(resolveSharedSymbol([{ brokerSymbol: "GER40", description: "" }], "DAX").brokerSymbol, "GER40");
  assert.throws(() => resolveSharedSymbol([{ brokerSymbol: "GER40", description: "" },
    { brokerSymbol: "DAX", description: "" }], "DAX"), /più simboli/);
  assert.throws(() => resolveSharedSymbol([{ brokerSymbol: "GBPUSD.unverified", description: "" }], "GBPUSD"), /non espone/);
});
