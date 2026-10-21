import type { BertoAccountCashFlows, BertoPeriodCashFlows } from "@workspace/api-zod";
import { axiServerTimestampToUtc } from "./broker/axi-time";

export type AccountCashFlows = BertoAccountCashFlows;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const utc = (v: unknown): v is string => typeof v === "string" &&
  /(Z|\+00:00)$/.test(v) && Number.isFinite(Date.parse(v));
const close = (a: number, b: number) => Math.abs(a - b) < 1e-7;
const round = (v: number) => Number(v.toFixed(8));

/** An optional old bridge is not an empty, verified account history. */
export function qualifyAccountCashFlows(value: unknown, accountId: string, currency: string,
  observedAt: string): AccountCashFlows | undefined {
  const e = value as AccountCashFlows;
  try {
    if (!e || e.source !== "MT5_NATIVE_ACCOUNT_DEALS" || e.readOnly !== true ||
      e.accountId !== accountId || e.currency !== currency || !currency ||
      e.clock !== "AXI_SERVER_WALL_TO_UTC" || !Array.isArray(e.movements) ||
      !Array.isArray(e.windows) || e.windows.length !== 1 || !Array.isArray(e.exclusions) ||
      !Array.isArray(e.excludedTradeTickets) || e.exclusions.some(x => typeof x !== "string") ||
      e.excludedTradeTickets.some(x => !/^[1-9]\d*$/.test(x))) return undefined;
    const w = e.windows[0]!;
    if (!utc(w.from) || !utc(w.through) || !utc(w.observedAt) || typeof w.complete !== "boolean" ||
      typeof w.reason !== "string" || Date.parse(w.from) >= Date.parse(w.through) ||
      ![w.totalCount, w.returnedCount].every(n => n === null || Number.isSafeInteger(n) && n >= 0) ||
      Date.parse(w.through) > Date.parse(w.observedAt) ||
      Math.abs(Date.parse(w.observedAt) - Date.parse(observedAt)) > 1000) return undefined;
    if (w.complete && (w.reason !== "NATIVE_COUNT_VERIFIED_BOUNDED_WINDOW" || e.exclusions.length ||
      !Number.isSafeInteger(w.totalCount) || w.totalCount! < 0 || w.totalCount !== w.returnedCount ||
      w.totalCount! < e.movements.length + e.excludedTradeTickets.length)) return undefined;
    const seen = new Set(e.excludedTradeTickets);
    if (seen.size !== e.excludedTradeTickets.length) return undefined;
    for (const m of e.movements) {
      const kind = m.nativeType === 2 ? (m.profit >= 0 ? "DEPOSIT" : "WITHDRAWAL") :
        m.nativeType === 3 ? "CREDIT" : [4, 7, 8, 9, 10, 11, 17].includes(m.nativeType) ? "COST" : "ADJUSTMENT";
      if (!/^[1-9]\d*$/.test(m.ticket) || seen.has(m.ticket) || m.currency !== currency ||
        !Number.isInteger(m.nativeType) || m.nativeType < 2 || m.nativeType > 17 || m.kind !== kind ||
        ![m.profit, m.commission, m.swap, m.fee, m.amount, m.balanceEffect, m.nativeTimeMsc].every(finite) ||
        !utc(m.at) || Date.parse(m.at) <= Date.parse(w.from) || Date.parse(m.at) > Date.parse(w.through) ||
        Date.parse(axiServerTimestampToUtc(new Date(m.nativeTimeMsc).toISOString())) !== Date.parse(m.at) ||
        !close(m.amount, m.profit + m.commission + m.swap + m.fee) ||
        !close(m.balanceEffect, m.nativeType === 3 ? m.commission + m.swap + m.fee : m.amount)) return undefined;
      seen.add(m.ticket);
    }
    return structuredClone(e);
  } catch { return undefined; }
}

/** Durable union of bounded native reads, not a rolling 90-day replacement. */
export function mergeAccountCashFlows(old: AccountCashFlows | undefined, next: AccountCashFlows): AccountCashFlows {
  if (!old || old.accountId !== next.accountId || old.currency !== next.currency) return next;
  const exclusions = new Set([...old.exclusions, ...next.exclusions]);
  const movements = new Map(old.movements.map(m => [m.ticket, m]));
  const trades = new Set([...old.excludedTradeTickets, ...next.excludedTradeTickets]);
  for (const m of next.movements) {
    const previous = movements.get(m.ticket);
    if (previous && (Object.keys(previous) as (keyof typeof previous)[]).some(k => previous[k] !== m[k]) || trades.has(m.ticket))
      exclusions.add(`CONFLICTING_TICKET:${m.ticket}`);
    else movements.set(m.ticket, m);
  }
  // A previously seen movement disappearing from a complete overlapping read
  // is not silently accepted as a zero-flow correction.
  for (const m of old.movements) {
    if (next.windows.some(w => w.complete && Date.parse(w.from) < Date.parse(m.at) &&
      Date.parse(m.at) <= Date.parse(w.through)) && !next.movements.some(n => n.ticket === m.ticket))
      exclusions.add(`MISSING_PREVIOUS_TICKET:${m.ticket}`);
  }
  const complete = [...old.windows, ...next.windows].filter(w => w.complete)
    .sort((a, b) => Date.parse(a.from) - Date.parse(b.from) || Date.parse(b.through) - Date.parse(a.through));
  const windows: AccountCashFlows["windows"] = [];
  for (const w of complete) {
    const last = windows.at(-1);
    if (last && Date.parse(w.through) <= Date.parse(last.through)) continue;
    const previous = windows.at(-2);
    // Retain a minimal overlapping chain of actual reads, including their
    // original counts and clocks. Never fabricate a combined native count.
    if (previous && Date.parse(w.from) <= Date.parse(previous.through))
      windows[windows.length - 1] = { ...w };
    else windows.push({ ...w });
  }
  // Keep the latest failed attempt explicit, without erasing older proofs.
  windows.push(...next.windows.filter(w => !w.complete));
  return { ...next, windows, movements: [...movements.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    excludedTradeTickets: [...trades], exclusions: [...exclusions] };
}

export function periodCashFlows(e: AccountCashFlows | undefined, accountId: string, currency: string | null,
  from: string, through: string | null, balanceAdjustment: number | null): BertoPeriodCashFlows {
  const compatible = !!e && e.accountId === accountId && !!currency && e.currency === currency;
  const movements = compatible && through ? e.movements.filter(m =>
    Date.parse(m.at) > Date.parse(from) && Date.parse(m.at) <= Date.parse(through)) : [];
  let cursor = Date.parse(from);
  if (compatible) for (const w of e.windows.filter(w => w.complete).sort((a, b) => Date.parse(a.from) - Date.parse(b.from))) {
    if (Date.parse(w.from) <= cursor) cursor = Math.max(cursor, Date.parse(w.through));
  }
  const verified = compatible && !!through && cursor >= Date.parse(through) && !e.exclusions.length;
  const sum = (kind: string) => round(movements.filter(m => m.kind === kind).reduce((s, m) => s + m.amount, 0));
  const net = round(movements.reduce((s, m) => s + m.balanceEffect, 0));
  return { verified, ...(e ? { evidence: e } : {}), deposits: sum("DEPOSIT"), withdrawals: sum("WITHDRAWAL"),
    credits: round(movements.filter(m => m.kind === "CREDIT").reduce((s, m) => s + m.profit, 0)),
    otherBalanceEffects: round(sum("COST") + sum("ADJUSTMENT") +
      movements.filter(m => m.kind === "CREDIT").reduce((s, m) => s + m.balanceEffect, 0)), netBalanceEffects: net,
    unexplainedBalanceChange: verified && balanceAdjustment !== null ? round(balanceAdjustment - net) : null };
}
