import { atr, DEFAULT_ANDREA9, type Bar } from "../src/lib/andrea9-engine";
import { axiOffsetMs } from "../src/lib/broker/axi-time";

export const at = Date.parse("2026-10-30T13:00:01Z");
export function bars(count: number, duration: number, end = at): Bar[] {
  const boundary = Math.floor(end / duration) * duration;
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + Math.sin(i / 2) * .1;
    return { timestamp: new Date(boundary - (count - i) * duration).toISOString(),
      open: close, close, low: close - .15, high: close + .15 };
  });
}
export function reentry() {
  const h1 = bars(500, 3600000);
  for (const [index, price] of [[498, 97], [499, 98]] as const) {
    h1[index] = { ...h1[index]!, open: price, close: price, high: price + .15, low: price - .15 };
  }
  return { h1, h4: bars(300, 14400000) };
}
const epoch = (time: number) => (time + axiOffsetMs(time)) / 1000;
export function nativeSnapshot(symbol = "US500", now = at) {
  const { h1, h4 } = reentry(), value = atr(h1, 14);
  const bid = 98, ask = 98.02, slip = value * DEFAULT_ANDREA9.slippageAtr, volume = 10;
  const check = (buy: boolean) => {
    const entry = (buy ? ask : bid) + (buy ? slip : -slip);
    return { ready: true, entry, stop: entry + (buy ? -1 : 1) * value * 1.5,
      volume, riskAmount: (value * 1.5 + slip * 2) * volume, margin: 100, lossAtStop: value * 1.5 * volume, swapPerLotPerDay: 0 };
  };
  const wire = (items: Bar[]) => items.map(({ timestamp, ...b }) => ({ ...b, time: epoch(Date.parse(timestamp)) }));
  return { accountId: "test-account", environment: "DEMO", readOnly: true, currency: "EUR",
    source: "MT5_NATIVE_STATISTICAL_V1", brokerSymbol: symbol, bid, ask, quoteTime: epoch(now - 1000),
    observedAt: new Date(now).toISOString(), pointValue: 1, atr: value, minimumLot: .1, maximumLot: 100, lotStep: .1,
    riskBudget: 25, accountEquity: 5000, accountBalance: 5000, freeMargin: 4000,
    nativeRisk: 0, nativeProtected: true, exposureSymbols: [], riskChecks: { buy: check(true), sell: check(false) },
    bars: { m1: wire(bars(20, 60000, now)), h1: wire(h1), h4: wire(h4) } };
}
