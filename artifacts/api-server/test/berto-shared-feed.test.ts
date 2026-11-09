import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSimulationFrames, createSharedBertoFeed, resolveSharedSymbol } from "../src/lib/berto-shared-feed";
import { createNativeMarketCopies } from "../src/lib/broker/native-market-copies";

const now = Date.parse("2026-10-21T13:40:03Z");
const ctx = { deviceId: "existing-pc", accountId: "fixture-demo", currency: "EUR",
  strategyId: "BERTO_VARIANT_2", symbol: "US500", brokerSymbol: null };
function fixture(options: { modern?: boolean; frames?: string[]; symbol?: string; account?: string;
  failInventory?: boolean; failQuote?: boolean; error?: string; clock?: () => number;
  waitMarket?: () => Promise<void> } = {}) {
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
      if (path.startsWith("simulation/market-data")) await options.waitMarket?.();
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
  const feed = createSharedBertoFeed(reader, options.clock ?? (() => now));
  return { feed, paths, state, reader };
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
  const snapshot = await feed.snapshot({ ...ctx, strategyId: "BERTO_STRADDLE_QQQ" });
  assertSimulationFrames(snapshot, "BERTO_VARIANT_2", "US500");
  assert.throws(() => assertSimulationFrames(snapshot, "BERTO_STRADDLE_QQQ", "US500"), /nativi M5, D1/);
  assert.equal(paths.filter(p => p.includes(":rates?")).length, 1,
    "access to available M1 is identical, even when this method also needs missing frames");
});
test("configured native frames are read without dropping the latest already-closed bar", async () => {
  const { feed } = fixture({ frames: ["M1", "M5", "D1"] });
  const s = await feed.snapshot({ ...ctx, strategyId: "BERTO_STRADDLE_QQQ" }) as any;
  assert.equal(s.bars.m5.length, 30); assert.equal(s.bars.d1.length, 70); assert.equal(s.closedBars, true);
});
test("BERTO 10 requires shared native H1; it never reconstructs it from M1", async () => {
  const missing = await fixture().feed.snapshot({ ...ctx, strategyId: "BERTO_VARIANT_10" });
  assert.throws(() => assertSimulationFrames(missing, "BERTO_VARIANT_10", "US500"), /nativi H1/);
  const { feed, paths } = fixture({ frames: ["M1", "H1"] });
  const snapshot = await feed.snapshot({ ...ctx, strategyId: "BERTO_VARIANT_10" }) as any;
  assertSimulationFrames(snapshot, "BERTO_VARIANT_10", "US500");
  assert.equal(snapshot.bars.h1.length, 500);
  await feed.snapshot(ctx);
  assert.equal(paths.filter(path => path.includes("timeframe=H1")).length, 1);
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
test("modern same-bridge input is requested by asset, never by strategy identity", async () => {
  const { feed, paths } = fixture({ modern: true });
  assert.deepEqual(await feed.snapshot(ctx), { actualModernPayload: true });
  assert(paths.some(p => p.includes("symbol=US500")));
  assert(paths.every(p => !p.includes("strategyId=")));
});
test("all methods on the same asset get identical complete data with independent copies", async () => {
  const { feed, paths } = fixture({ frames: ["M1", "M5", "M15", "D1"] });
  const [first, second, third] = await Promise.all(
    ["BERTO_VARIANT_2", "BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ"].map(strategyId =>
      feed.snapshot({ ...ctx, strategyId }))) as any[];
  assert.deepEqual(first, second);
  assert.deepEqual(second, third);
  assert.equal(paths.filter(p => p.includes(":rates?")).length, 4);
  assert.equal(paths.filter(p => p.endsWith(":berto/state")).length, 1);
  first.bars.m1[0].close = -100;
  assert.equal(second.bars.m1[0].close, 7001);
});
test("a slow common read remains single-flight even after its normal cache TTL", async () => {
  let clock = now, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { feed, paths } = fixture({ modern: true, clock: () => clock, waitMarket: () => gate });
  const first = feed.snapshot(ctx);
  await new Promise(resolve => setImmediate(resolve));
  clock += 3000;
  const second = feed.snapshot({ ...ctx, strategyId: "BERTO_STRADDLE_QQQ" });
  await new Promise(resolve => setImmediate(resolve));
  release();
  assert.deepEqual(await first, await second);
  assert.equal(paths.filter(p => p.includes(":simulation/market-data?")).length, 1);
});
for (const waitingEndpoint of ["simulation/inventory", "simulation/market-data"]) {
  test(`a new broadcast is immediately readable after ${waitingEndpoint} reported WAIT_SHARED_FEED`, async () => {
    let clock = now, available = false, marketReads = 0;
    const fresh = { observedAt: new Date(now + 100).toISOString(), quoteTime: (now + 100) / 1000 };
    const feed = createSharedBertoFeed(async (_device, path) => {
      if (!available && path.startsWith(waitingEndpoint)) {
        throw new Error("WAIT_SHARED_FEED: attendo il primo aggiornamento comune verificato.");
      }
      if (path === "simulation/inventory") return {
        accountId: ctx.accountId, environment: "DEMO", symbols: [{ brokerSymbol: "US500" }],
      };
      assert(path.startsWith("simulation/market-data?"), "a common wait must never trigger legacy terminal reads");
      marketReads++;
      return fresh;
    }, () => clock);
    await assert.rejects(feed.snapshot(ctx), /WAIT_SHARED_FEED/);
    available = true;
    clock += 100;
    const recovered = await Promise.all([
      feed.snapshot(ctx), feed.snapshot({ ...ctx, strategyId: "BERTO_FADE_QQQ" }),
    ]);
    assert.deepEqual(recovered, [fresh, fresh]);
    assert.equal(marketReads, 1, "concurrent consumers still share the pending read");
    assert.equal(clock - now, 100, "recovery must not wait out a fresh tick's lifetime");
  });
}
test("paper readers copy native quotes already received, without another native request", async () => {
  const { reader, paths, state } = fixture();
  const copies = createNativeMarketCopies(() => now);
  copies.capture(ctx.deviceId, { ...state, strategyId: "BERTO_GOLDEN_SETUP" });
  const feed = createSharedBertoFeed(reader, () => now, copies.read);
  await feed.snapshot(ctx);
  assert.equal(paths.filter(p => p.endsWith(":berto/state")).length, 0);
});
test("passive native copies expire in one second and preserve account and original clocks", () => {
  let clock = now;
  const { state } = fixture();
  const copies = createNativeMarketCopies(() => clock);
  copies.capture(ctx.deviceId, { ...state, strategyId: "BERTO_GOLDEN_SETUP", positions: ["not shared"] });
  const first = copies.read(ctx.deviceId, ctx.accountId, "EUR")!;
  assert.equal(first.observedAt, state.observedAt);
  assert.equal(first.positions, undefined);
  assert.equal(copies.read(ctx.deviceId, "other-account", "EUR"), undefined);
  assert.equal(copies.read("other-pc", ctx.accountId, "EUR"), undefined);
  assert.equal(copies.read(ctx.deviceId, ctx.accountId, "USD"), undefined);
  (first.quote as any).bid = -1;
  assert.deepEqual(copies.read(ctx.deviceId, ctx.accountId, "EUR")!.quote, {
    bid: state.quote.bid, ask: state.quote.ask, time: state.quote.time,
  });
  clock += 1001;
  assert.equal(copies.read(ctx.deviceId, ctx.accountId, "EUR"), undefined);
});
test("automatic selection requires exactly one verified native alias", () => {
  assert.equal(resolveSharedSymbol([{ brokerSymbol: "GER40", description: "" }], "DAX").brokerSymbol, "GER40");
  assert.throws(() => resolveSharedSymbol([{ brokerSymbol: "GER40", description: "" },
    { brokerSymbol: "DAX", description: "" }], "DAX"), /più simboli/);
  assert.throws(() => resolveSharedSymbol([{ brokerSymbol: "GBPUSD.unverified", description: "" }], "GBPUSD"), /non espone/);
});

test("owner-approved Nasdaq cash alias does not select the futures contract", () => {
  const rows = [
    { brokerSymbol: "USTECH", description: "US Tech 100 Index Cash CFD" },
    { brokerSymbol: "NAS100.fs", description: "NASDAQ 100 E-mini Futures derived CFD" },
  ];
  assert.equal(resolveSharedSymbol(rows, "NASDAQ").brokerSymbol, "USTECH");
  assert.throws(() => resolveSharedSymbol(rows.slice(1), "NASDAQ"), /non espone/);
  assert.throws(() => resolveSharedSymbol([...rows,
    { brokerSymbol: "NAS100", description: "Another native cash contract" }], "NASDAQ"), /più simboli/);
  assert.equal(resolveSharedSymbol(rows, "NASDAQ", "NAS100.fs").brokerSymbol, "NAS100.fs");
});
