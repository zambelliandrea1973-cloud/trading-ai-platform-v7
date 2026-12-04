import { z } from "zod";
const finite = z.number().finite();
const dealSchema = z.object({ ticket: z.union([z.string(), finite]), position_id: z.union([z.string(), finite]),
  entry: finite, volume: z.number().positive(), profit: finite, commission: finite, swap: finite,
  fee: finite, time: z.number().positive(), comment: z.string() });
export const nativeStateSchema = z.object({
  accountId: z.string(), environment: z.literal("DEMO"), observedAt: z.string(),
  positions: z.array(z.object({ ticket: z.union([z.string(), finite]), identifier: z.union([z.string(), finite]),
    symbol: z.string(), type: finite, volume: z.number().positive(), price_open: z.number().positive(),
    sl: z.number().positive(), tp: z.number().positive(), profit: finite, comment: z.string(),
    riskAtStop: finite.nonnegative().nullable().optional() })),
  orders: z.array(z.object({ ticket: z.union([z.string(), finite]), symbol: z.string(), comment: z.string() })),
  deals: z.array(dealSchema),
});
export type NativeState = z.infer<typeof nativeStateSchema>;

/** Absence of a position alone never proves closure or justifies a second send. */
export function reconcileIntent(requestId: string, symbol: string, expectedVolume: number, native: NativeState) {
  const tag = `A10_${requestId.slice(0, 20)}`;
  const entries = native.deals.filter(d => d.comment === tag && d.entry === 0);
  const positions = native.positions.filter(p => p.comment === tag && p.symbol === symbol);
  const pending = native.orders.filter(o => o.comment === tag && o.symbol === symbol);
  if (native.positions.length > 1 || positions.length > 1 || pending.length) return { status: "UNCERTAIN" as const };
  if (positions.length === 1) {
    const p = positions[0]!;
    if (Math.abs(p.volume - expectedVolume) > 1e-8) return { status: "UNCERTAIN" as const };
    return { status: "OPEN" as const, positionId: String(p.ticket), entry: p.price_open, stop: p.sl, target: p.tp };
  }
  if (!entries.length) return { status: "UNCERTAIN" as const };
  const ids = new Set(entries.map(d => String(d.position_id)));
  const timeline = native.deals.filter(d => ids.has(String(d.position_id)));
  if (new Set(timeline.map(d => String(d.ticket))).size !== timeline.length ||
    timeline.some(d => d.entry !== 0 && d.entry !== 1 && d.entry !== 3)) return { status: "UNCERTAIN" as const };
  const opening = timeline.filter(d => d.entry === 0);
  // A different bot or manual entry into the same net position invalidates attribution.
  if (opening.some(d => d.comment !== tag)) return { status: "UNCERTAIN" as const };
  const opened = opening.reduce((n, d) => n + d.volume, 0);
  const exits = timeline.filter(d => d.entry === 1 || d.entry === 3);
  const closed = exits.reduce((n, d) => n + d.volume, 0);
  if (Math.abs(opened - expectedVolume) > 1e-8 || Math.abs(opened - closed) > 1e-8 ||
    !exits.length || Math.min(...exits.map(d => d.time)) < Math.min(...opening.map(d => d.time)))
    return { status: "UNCERTAIN" as const };
  return { status: "CLOSED" as const,
    netProfit: timeline.reduce((n, d) => n + d.profit + d.commission + d.swap + d.fee, 0),
    closedAt: new Date(Math.max(...exits.map(d => d.time)) * 1000).toISOString() };
}
