import test from "node:test";
import assert from "node:assert/strict";
import { backtestPortfolio, type Dataset } from "../src/lib/andrea10/backtest";
import { explainH1Gap, isClosedInterval } from "../src/lib/andrea10/session-calendar";
import { historicalFinancing } from "../src/lib/andrea10/historical-financing";
import { scan, HOUR, type Position } from "../src/lib/andrea10/engine";

// All prices below are SYNTHETIC fixtures for code assertions, not Axi history
// and never evidence of profitability.
const base = Date.UTC(2026, 10, 9), at = base + 21 * HOUR + 1000;
const contract = { pointValue: 1, minimumLot: .01, maximumLot: 10, lotStep: .01 };
const costs = { commissionPerLot: 1, slippagePoints: .1 };
const make = (symbol: "US500" | "NASDAQ"): Dataset => ({
  source: "AXI_MT5_EXECUTABLE_HISTORY", currency: "EUR", symbol,
  brokerSymbol: symbol === "US500" ? "US500" : "USTECH", costs,
  provenance: { historyId: "SYNTHETIC_TEST_ONLY", costEvidenceId: "TEST_ONLY", timestampBasis: "UTC" },
  bars: Array.from({ length: 21 }, (_, i) => ({ at: base + i * HOUR,
    open: 100, low: 99, high: i === 20 ? 103 : 101, close: i === 20 ? 102 : 100 })),
  quotes: [
    { bid: 102, ask: 102.2, at, contract }, { bid: 110, ask: 110.2, at: at + 1000, contract },
    { bid: symbol === "US500" ? 100 : 102, ask: symbol === "US500" ? 100.2 : 102.2, at: at + 2000, contract },
    { bid: 95, ask: 95.2, at: at + 3000, contract },
  ],
});
test("ordinary Axi weekend and NY daily closure are not H1 feed gaps, including DST", () => {
  assert.equal(explainH1Gap("US500", Date.parse("2026-11-06T21:00Z"), Date.parse("2026-11-08T23:00Z")), "SCHEDULED_CLOSURE");
  assert.equal(explainH1Gap("NASDAQ", Date.parse("2026-10-30T20:00Z"), Date.parse("2026-11-01T23:00Z")), "SCHEDULED_CLOSURE");
  assert.equal(explainH1Gap("US500", Date.parse("2026-11-09T21:00Z"), Date.parse("2026-11-09T23:00Z")), "SCHEDULED_CLOSURE");
  assert.equal(isClosedInterval("NASDAQ", Date.parse("2026-11-09T21:00Z"), Date.parse("2026-11-09T22:00Z")), false,
    "a 15 minute break never explains a whole missing H1");
});
test("scanner uses 20 actual closed bars across a weekend, without fabricated candles", () => {
  const bars = [];
  for (let t = Date.parse("2026-11-06T04:00Z"); t <= Date.parse("2026-11-09T03:00Z"); t += HOUR) {
    if (!isClosedInterval("US500", t, t + HOUR))
      bars.push({ at: t, open: 100, low: 99, high: 101, close: 100 });
  }
  const last = bars.at(-1)!;
  last.high = 103; last.close = 102;
  assert.equal(scan("US500", bars, last.at + HOUR + 1000, last.at + HOUR + 1000).signal?.side, "BUY");
});
test("open-session loss, duplicate, and undocumented holiday remain blocking", () => {
  const data = make("US500"), bars = data.bars.filter((_, i) => i !== 10);
  bars.unshift({ ...data.bars[0]!, at: base - HOUR });
  assert.equal(scan("US500", bars, at, at).reason, "H1_MISSING_OPEN_OR_UNVERIFIED_EXCEPTION");
  const duplicate = [...data.bars]; duplicate[10] = { ...duplicate[9]! };
  assert.equal(scan("US500", duplicate, at, at).reason, "H1_GAP_OR_DUPLICATE");
  assert.equal(explainH1Gap("US500", base, base + 2 * HOUR), "MISSING_OPEN_H1_OR_UNVERIFIED_EXCEPTION");
  assert.equal(explainH1Gap("US500", base, base + 2 * HOUR, [{
    from: base + HOUR, to: base + 2 * HOUR,
    source: "https://www.axi.com/verified-account-notice", verifiedAt: "2026-11-10T00:00:00Z",
  }]), "SCHEDULED_CLOSURE");
});
test("portfolio has one capital/slot, deterministic tie priority, and both instruments over time", () => {
  const result = backtestPortfolio([make("NASDAQ"), make("US500")], at + 1500);
  assert.equal(result.inSample.closedTrades, 1);
  assert.equal(result.inSample.trades[0]!.symbol, "US500");
  assert.equal(result.outOfSample.closedTrades, 1);
  assert.equal(result.outOfSample.trades[0]!.symbol, "NASDAQ");
  assert.equal(result.inSample.maximumConcurrentPositions, 1);
  assert.equal(result.outOfSample.maximumConcurrentPositions, 1);
  assert.notEqual(result.inSample.expectancyNet, null);
  assert.equal(result.outOfSample.stability.assessment, "INSUFFICIENT_SAMPLE");
  assert.equal(result.monteCarloUsed, false);
  assert.equal(result.mode, "SINGLE_POSITION_PORTFOLIO");
  assert.throws(() => backtestPortfolio([make("US500")], at + 1500), /BOTH/);
});
test("missing executable ticks cannot be bridged by OHLC or a static spread", () => {
  const us = make("US500");
  us.quotes[3]!.at += 12000;
  assert.throws(() => backtestPortfolio([us, make("NASDAQ")], at + 1500), /QUOTE_COVERAGE/);
});
test("out-of-sample does not force-close or inherit an in-sample position", () => {
  const us = make("US500"), nas = make("NASDAQ");
  us.quotes[1]!.bid = 103; us.quotes[1]!.ask = 103.2;
  const result = backtestPortfolio([us, nas], at + 1500);
  assert.equal(result.inSample.closedTrades, 0);
  assert.equal(result.inSample.openPosition, true);
  assert.equal(result.inSample.netProfit, null);
  assert.equal(result.outOfSample.trades[0]?.symbol, "NASDAQ");
});
test("historical financing uses documented per-day signed EUR costs including actual triple", () => {
  const data = make("US500"), roll = Date.parse("2026-11-11T22:00:00Z");
  const p: Position = { id: "fixture", symbol: "US500", brokerSymbol: "US500", side: "BUY",
    entry: 102, stop: 99, target: 105, volume: 2, value: 1, ...costs, riskAmount: 10,
    openedAt: "2026-11-11T21:59:59Z", lastQuoteAt: roll - 1000, signalKey: "fixture" };
  assert.equal(historicalFinancing(p, roll - 1, data), 0);
  assert.throws(() => historicalFinancing(p, roll, data), /OVERNIGHT/);
  data.financing = { from: roll - HOUR, to: roll + HOUR, evidenceId: "TEST_ONLY",
    events: [{ at: roll, buyPerLot: 6, sellPerLot: -3, evidenceId: "TEST_TRIPLE_ALREADY_APPLIED" }] };
  assert.equal(historicalFinancing(p, roll, data), 12);
  assert.equal(historicalFinancing({ ...p, side: "SELL" }, roll, data), -6);
  assert.throws(() => historicalFinancing(p, roll + 2 * HOUR, data), /OVERNIGHT|COVERAGE/);
});
test("cost changes at exit and no losses keep profit factor explicitly unavailable", () => {
  const us = make("US500"), nas = make("NASDAQ");
  const first = backtestPortfolio([us, nas], at + 1500);
  us.quotes[1]!.costs = { ...costs, commissionPerLot: 2 };
  const second = backtestPortfolio([us, nas], at + 1500);
  assert.ok(second.inSample.expectancyNet! < first.inSample.expectancyNet!);
  assert.equal(second.inSample.profitFactor, null);
  assert.equal(second.inSample.profitFactorUnavailableReason, "NO_LOSING_TRADES");
  assert.ok(second.inSample.maxDrawdown >= 0);
});

test("portfolio carries one position across actual NY rollover and charges documented financing once", () => {
  const start = Date.parse("2026-11-11T21:00:01Z"), reopen = Date.parse("2026-11-11T23:00:00Z");
  const datasets = [make("US500"), make("NASDAQ")];
  for (const d of datasets) {
    d.bars = d.bars.map(b => ({ ...b, at: b.at + 2 * 86400000 }));
    d.quotes = [];
    for (let t = start; t <= Date.parse("2026-11-11T21:58:51Z"); t += 10000)
      d.quotes.push({ at: t, bid: 102, ask: 102.2, contract });
    d.quotes.push(...[0, 2000, 3000].map(offset => ({
      at: reopen + offset, bid: 110, ask: 110.2, contract,
    })));
    d.financing = { from: start - HOUR, to: reopen + HOUR, evidenceId: "SYNTHETIC_TEST_ONLY",
      events: [{ at: Date.parse("2026-11-11T22:00:00Z"), buyPerLot: 6, sellPerLot: 3, evidenceId: "TEST_WEDNESDAY_COST" }] };
  }
  const result = backtestPortfolio(datasets, reopen + 1500);
  assert.equal(result.inSample.closedTrades, 1);
  assert.ok(result.inSample.trades[0]!.closedAt.startsWith("2026-11-11T23:00:00"));
  const first = result.inSample.netProfit!;
  for (const d of datasets) d.financing!.events[0]!.buyPerLot = 0; // explicit documented zero in a separate test model.
  assert.ok(backtestPortfolio(datasets, reopen + 1500).inSample.netProfit! > first);
  delete datasets[0]!.financing;
  assert.throws(() => backtestPortfolio(datasets, reopen + 1500), /OVERNIGHT/);
});
