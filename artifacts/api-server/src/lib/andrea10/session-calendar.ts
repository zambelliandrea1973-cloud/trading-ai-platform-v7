import { getAxiTradingStatus } from "../axi-trading-hours";

/** Rechecked against the Axi cash-index schedule, 2026-11-10.
 * Ordinary hours only. Never infer a CFD holiday from an exchange holiday.
 * The account's documented exceptional sessions prevail over this fallback.
 */
export const AXI_CALENDAR_SOURCE = "https://www.axi.com/int/digital-product-schedule?category=indices&subcategory=index_cash";
export type VerifiedClosure = {
  from: number; to: number; source: string; verifiedAt: string;
};
export function validateClosures(closures: VerifiedClosure[]) {
  for (const c of closures) {
    if (!Number.isFinite(c.from) || !Number.isFinite(c.to) || c.to <= c.from ||
      c.to - c.from > 14 * 86400000 || !/^https:\/\//.test(c.source) ||
      !Number.isFinite(Date.parse(c.verifiedAt))) throw new Error("INVALID_EXCEPTIONAL_SESSION_EVIDENCE");
  }
}
export function isClosedInterval(symbol: string, from: number, to: number, closures: VerifiedClosure[] = []) {
  if (!["US500", "NASDAQ"].includes(symbol) || !Number.isFinite(from) ||
    !Number.isFinite(to) || to <= from || to - from > 14 * 86400000) return false;
  validateClosures(closures);
  // Test each minute's portion, not just the endpoints: a partial H1 with
  // even one trading minute still requires an actual candle.
  for (let t = from; t < to;) {
    const end = Math.min(to, (Math.floor(t / 60000) + 1) * 60000);
    const explicit = closures.some(c => c.from <= t && c.to >= end);
    if (!explicit && getAxiTradingStatus(symbol, new Date(t)) !== "CLOSED") return false;
    t = end;
  }
  return true;
}
export function explainH1Gap(symbol: string, previous: number, next: number, closures: VerifiedClosure[] = []) {
  const hour = 3600000;
  if (next - previous === hour) return "CONTIGUOUS";
  if (next <= previous || (next - previous) % hour !== 0) return "INVALID_ORDER";
  return isClosedInterval(symbol, previous + hour, next, closures)
    ? "SCHEDULED_CLOSURE" : "MISSING_OPEN_H1_OR_UNVERIFIED_EXCEPTION";
}
