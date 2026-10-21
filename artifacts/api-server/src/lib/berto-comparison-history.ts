import type { BertoDemoStatus, BertoVariantHistory, BertoCommonComparison, BertoComparisonPeriod } from "@workspace/api-zod";
import { bertoVariantMetrics } from "./berto-variant-metrics";
import { periodCashFlows, type AccountCashFlows } from "./berto-account-cash-flows";

type Order = BertoDemoStatus["orders"][number];
export type ComparisonPeriod = {
  id: string; accountId: string; startedAt: string; endedAt: string | null;
  currency: string | null; initialCapital: number | null; riskPercent: number | null;
  settingsHash: string | null; coverageVerified: boolean; finalBalance: number | null;
  accountCashFlows?: AccountCashFlows;
};
export type ComparisonBook = {
  comparisonPeriods?: ComparisonPeriod[]; initialBalance?: number; currency?: string;
  riskPercent?: number; settingsHash?: string; periodStartedVerified?: boolean;
  periodEndedAt?: string; comparisonBalance?: number; comparisonObservedAt?: string;
  accountCashFlows?: AccountCashFlows;
};
const numeric = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const validTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const exit = (o: Order) => Math.max(...o.fills.map(f => Date.parse(f.at)));
export function completeNativeOrder(o: Order) {
  if (o.status !== "CLOSED" || !numeric(o.netProfit) || !o.fills.length ||
    o.fills.some(f => ![0, 1, 3].includes(f.entry) || !validTime(f.at) || f.volume <= 0 ||
      ![f.volume, f.profit, f.commission, f.swap, f.fee].every(numeric)) ||
    new Set(o.fills.map(f => f.ticket)).size !== o.fills.length) return false;
  const volume = o.fills.reduce((s, f) => s + (f.entry === 0 ? f.volume : -f.volume), 0);
  const net = o.fills.reduce((s, f) => s + f.profit + f.commission + f.swap + f.fee, 0);
  return o.fills.some(f => f.entry === 0) && Math.abs(volume) < 1e-8 && Math.abs(net - o.netProfit) < 1e-6;
}
export function currentComparisonPeriod(run: {
  accountId: string; activatedAt: Date; enabled: boolean; state: unknown;
}): ComparisonPeriod {
  const b = run.state as ComparisonBook;
  return { id: run.activatedAt.toISOString(), accountId: run.accountId, startedAt: run.activatedAt.toISOString(),
    endedAt: validTime(b.periodEndedAt) ? b.periodEndedAt : validTime(b.comparisonObservedAt) ? b.comparisonObservedAt : null,
    currency: b.currency ?? null, initialCapital: numeric(b.initialBalance) && b.initialBalance > 0 ? b.initialBalance : null,
    riskPercent: numeric(b.riskPercent) ? b.riskPercent : null, settingsHash: b.settingsHash ?? null,
    coverageVerified: b.periodStartedVerified === true && validTime(b.comparisonObservedAt) &&
      (run.enabled || validTime(b.periodEndedAt)),
    finalBalance: numeric(b.comparisonBalance) ? b.comparisonBalance : null,
    ...(b.accountCashFlows ? { accountCashFlows: b.accountCashFlows } : {}) };
}
/** Called inside the start transaction, before replacing the current book. Never archives a mere READY_DEMO binding. */
export function archiveComparisonPeriods(run: Parameters<typeof currentComparisonPeriod>[0] | undefined) {
  if (!run) return [];
  const book = run.state as ComparisonBook & { phase?: string };
  const previous = book.comparisonPeriods ?? [];
  if (book.phase === "READY_DEMO" && !book.periodStartedVerified) return previous;
  const period = currentComparisonPeriod(run);
  return [...previous.filter(p => p.id !== period.id), period];
}
function metrics(report: BertoDemoStatus, orders: Order[], capital: number | null) {
  return bertoVariantMetrics({ ...report, activatedAt: "1970-01-01T00:00:00Z", orders: orders.filter(completeNativeOrder) }, capital);
}
export function buildComparisonHistory(report: BertoDemoStatus, periods: ComparisonPeriod[],
  orders: (Order & { accountId: string })[]): BertoVariantHistory {
  const ticketOwners = new Map<string, Set<string>>();
  for (const o of orders) for (const fill of o.fills) {
    const key = `${o.accountId}:${fill.ticket}`;
    const owners = ticketOwners.get(key) ?? new Set<string>();
    owners.add(o.id); ticketOwners.set(key, owners);
  }
  const duplicated = new Set([...ticketOwners.values()].filter(ids => ids.size > 1).flatMap(ids => [...ids]));
  const qualified = orders.filter(o => !duplicated.has(o.id));
  const ordered = [...new Map(periods.map(p => [p.id, p])).values()]
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const owner = (o: typeof orders[number]) => {
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (Date.parse(o.createdAt) >= Date.parse(ordered[i]!.startedAt)) return ordered[i];
    }
    return undefined;
  };
  const assigned = new Set<string>();
  const result: BertoComparisonPeriod[] = ordered.map((p, index) => {
    const selected = orders.filter(o => o.accountId === p.accountId && owner(o)?.id === p.id);
    selected.forEach(o => assigned.add(o.id));
    const m = metrics(report, selected.filter(o => !duplicated.has(o.id)), p.initialCapital);
    const incomplete = selected.some(o => !["REJECTED", "CANCELLED", "EXPIRED"].includes(o.status) &&
      (!completeNativeOrder(o) || !p.endedAt || exit(o) > Date.parse(p.endedAt)));
    const adjustment = p.initialCapital !== null && p.finalBalance !== null && !incomplete
      ? Number((p.finalBalance - p.initialCapital - (m.netProfit ?? 0)).toFixed(8)) : null;
    const cashFlows = periodCashFlows(p.accountCashFlows, p.accountId, p.currency, p.startedAt, p.endedAt, adjustment);
    const issues = cashFlows.verified ? [] : ["CASH_FLOWS_UNVERIFIED"];
    if (!p.coverageVerified || !p.endedAt) issues.push("COVERAGE_UNKNOWN");
    if (p.initialCapital === null) issues.push("CAPITAL_UNKNOWN");
    if (!p.currency) issues.push("CURRENCY_UNKNOWN");
    if (incomplete) issues.push("INCOMPLETE_FILLS");
    if (selected.some(o => duplicated.has(o.id))) issues.push("DUPLICATE_FILLS");
    if (Math.abs(cashFlows.unexplainedBalanceChange ?? adjustment ?? 0) > .01) issues.push("BALANCE_ADJUSTMENT");
    if (cashFlows.evidence?.movements.some(m => Date.parse(m.at) > Date.parse(p.startedAt) &&
      (!p.endedAt || Date.parse(m.at) <= Date.parse(p.endedAt)))) issues.push("ACCOUNT_MOVEMENTS_PRESENT");
    const previous = ordered[index - 1];
    const capitalChange = previous?.coverageVerified && previous.endedAt &&
      previous.accountId === p.accountId && previous.currency === p.currency &&
      previous.finalBalance !== null && p.initialCapital !== null
      ? Number((p.initialCapital - previous.finalBalance).toFixed(8)) : null;
    if (capitalChange !== null && Math.abs(capitalChange) > .01) issues.push("CAPITAL_CHANGE");
    return { ...p, cashFlows, balanceAdjustment: adjustment, capitalChange, issues, metrics: m,
      nativeOrderIds: selected.map(o => o.id),
      nativeDealTickets: [...new Set(selected.flatMap(o => o.fills.map(f => f.ticket)))] };
  });
  // Old orders remain verifiable evidence, not invented activation dates or reconstructed deposits.
  for (const accountId of new Set(orders.filter(o => !assigned.has(o.id)).map(o => o.accountId))) {
    const legacy = orders.filter(o => o.accountId === accountId && !assigned.has(o.id));
    if (!legacy.length) continue;
    const dates = legacy.map(o => o.createdAt).sort();
    result.push({ id: `legacy:${accountId}`, accountId, startedAt: dates[0]!, endedAt: null, currency: null,
      initialCapital: null, riskPercent: null, settingsHash: null, coverageVerified: false, balanceAdjustment: null, capitalChange: null,
      issues: ["LEGACY_UNKNOWN", "CAPITAL_UNKNOWN", "CURRENCY_UNKNOWN", "COVERAGE_UNKNOWN", "CASH_FLOWS_UNVERIFIED"],
      metrics: metrics(report, legacy.filter(o => !duplicated.has(o.id)), null),
      nativeOrderIds: legacy.map(o => o.id), nativeDealTickets: [...new Set(legacy.flatMap(o => o.fills.map(f => f.ticket)))] });
  }
  result.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  // Unknown denominations must never be added together as though they were one currency.
  const totals = [...new Set(result.map(p => p.currency).filter((c): c is string => !!c))].map(currency => {
    const group = result.filter(p => p.currency === currency);
    const ids = new Set(group.map(p => p.id));
    const native = qualified.filter(o => {
      const p = owner(o)?.accountId === o.accountId ? owner(o) : undefined;
      return ids.has(p?.id ?? `legacy:${o.accountId}`);
    });
    const draws = group.map(p => p.metrics.maxDrawdownPct).filter(numeric);
    const totalMetrics = metrics(report, native, null);
    const referenceCapital = new Set(group.map(p => p.accountId)).size === 1
      ? group[0]?.initialCapital ?? null : null;
    const unknownClosedResult = group.some(p => p.issues.includes("DUPLICATE_FILLS")) || orders.some(o =>
      o.status === "CLOSED" && !completeNativeOrder(o) && group.some(p => owner(o)?.id === p.id && o.accountId === p.accountId));
    return { currency, periodCount: group.length, metrics: totalMetrics, referenceCapital,
      capitalFromClosedTrades: referenceCapital !== null && !unknownClosedResult
        ? referenceCapital + (totalMetrics.netProfit ?? 0) : null,
      worstPeriodDrawdownPct: draws.length ? Math.max(...draws) : null };
  });
  return { periods: result, totals };
}
/** Whole UTC activation days only, same currency, separate accounts. Activation is not proof of uninterrupted quotes.
 * Returns remain closed-fill estimates; no claim of time-weighted broker performance without account cash-flow history.
 */
export function commonComparison(strategyId: string, a: BertoVariantHistory, b: BertoVariantHistory,
  reportA: BertoDemoStatus, reportB: BertoDemoStatus,
  ordersA: (Order & { accountId: string })[], ordersB: (Order & { accountId: string })[]): BertoCommonComparison {
  const eligible = (p: BertoComparisonPeriod) => p.coverageVerified && p.endedAt && p.currency && p.initialCapital !== null &&
    !p.issues.some(i => ["BALANCE_ADJUSTMENT", "INCOMPLETE_FILLS", "DUPLICATE_FILLS", "LEGACY_UNKNOWN",
      "CASH_FLOWS_UNVERIFIED", "ACCOUNT_MOVEMENTS_PRESENT"].includes(i));
  const days: BertoCommonComparison["days"] = [];
  let sameAccount = false, currencyMismatch = false;
  for (const pa of a.periods.filter(eligible)) for (const pb of b.periods.filter(eligible)) {
    if (pa.accountId === pb.accountId) { sameAccount = true; continue; }
    if (pa.currency !== pb.currency) { currencyMismatch = true; continue; }
    const start = Math.ceil(Math.max(Date.parse(pa.startedAt), Date.parse(pb.startedAt)) / 86400000) * 86400000;
    const end = Math.min(Date.parse(pa.endedAt!), Date.parse(pb.endedAt!));
    for (let time = start; time + 86400000 <= end; time += 86400000) {
      const dayMetrics = (p: BertoComparisonPeriod, report: BertoDemoStatus, all: typeof ordersA) => {
        const periodOrders = all.filter(o => o.accountId === p.accountId && Date.parse(o.createdAt) >= Date.parse(p.startedAt) &&
          Date.parse(o.createdAt) < Date.parse(p.endedAt!));
        // A position spanning midnight is not silently allocated to just its exit day.
        if (periodOrders.some(o => ["PENDING", "OPEN", "SUBMITTING", "UNCERTAIN"].includes(o.status) &&
          Date.parse(o.createdAt) < time + 86400000) ||
          periodOrders.some(o => completeNativeOrder(o) && Date.parse(o.createdAt) < time + 86400000 &&
            exit(o) >= time && (Date.parse(o.createdAt) < time || exit(o) >= time + 86400000))) return null;
        const prior = periodOrders.filter(o => completeNativeOrder(o) && exit(o) < time)
          .reduce((s, o) => s + o.netProfit!, 0);
        const base = p.initialCapital! + prior;
        if (base <= 0) return null;
        const selected = periodOrders.filter(o => Date.parse(o.createdAt) >= time && exit(o) < time + 86400000);
        return metrics(report, selected, base);
      };
      const main = dayMetrics(pa, reportA, ordersA), variant = dayMetrics(pb, reportB, ordersB);
      if (main && variant) days.push({ date: new Date(time).toISOString().slice(0, 10), main, variant });
    }
  }
  return { strategyId, state: days.length ? "COMMON_DAYS_WITH_LIMITS" : sameAccount ? "SAME_ACCOUNT" :
    currencyMismatch ? "CURRENCY_MISMATCH" : "NO_COMMON_DAYS", days: days.sort((x, y) => x.date.localeCompare(y.date)) };
}
