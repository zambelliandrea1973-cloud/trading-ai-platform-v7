import { z } from "zod";
import { axiServerTimestampToUtc } from "../broker/axi-time";
import { freshQuote, type Bar } from "./engine";

const pos = z.number().positive().finite();
const rawBar = z.object({ time: pos, open: pos, high: pos, low: pos, close: pos });
const schema = z.object({
  source: z.literal("MT5_NATIVE_STATISTICAL_V1"), readOnly: z.literal(true), environment: z.literal("DEMO"),
  accountId: z.string(), currency: z.literal("EUR"), brokerSymbol: z.string(),
  observedAt: z.string(), quoteTime: pos, bid: pos, ask: pos, pointValue: pos,
  minimumLot: pos, maximumLot: pos, lotStep: pos, accountEquity: pos, accountBalance: pos,
  bars: z.object({ h1: z.array(rawBar) }),
});
export function market(raw: unknown, accountId: string, brokerSymbol: string, now: number) {
  const s = schema.parse(raw);
  if (s.accountId !== accountId || s.brokerSymbol !== brokerSymbol) throw new Error("WAIT_ACCOUNT_IDENTITY");
  const at = Date.parse(axiServerTimestampToUtc(new Date(s.quoteTime * 1000).toISOString()));
  const observed = Date.parse(s.observedAt);
  const quote = { bid: s.bid, ask: s.ask, at };
  if (!freshQuote(quote, now) || !Number.isFinite(observed) || now - observed > 15000 || observed > now + 1000)
    throw new Error("WAIT_FRESH_SHARED_DATA");
  const bars: Bar[] = s.bars.h1.map(b => ({
    at: Date.parse(axiServerTimestampToUtc(new Date(b.time * 1000).toISOString())),
    open: b.open, high: b.high, low: b.low, close: b.close,
  }));
  return { quote, bars, contract: { pointValue: s.pointValue, minimumLot: s.minimumLot,
    maximumLot: s.maximumLot, lotStep: s.lotStep }, equity: Math.min(s.accountEquity, s.accountBalance) };
}
