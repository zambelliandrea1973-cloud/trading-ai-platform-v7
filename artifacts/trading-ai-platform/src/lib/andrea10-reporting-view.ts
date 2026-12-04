import type { Andrea10Report, BertoNativeAccountMetrics } from "@workspace/api-client-react";
import { isSourceCurrent, type MetricSample } from "./metric-retention";

/** Both DEMO surfaces use native proof, never the intent ledger as a position count. */
export function andrea10DemoView(report: Andrea10Report | undefined, now: number, readFailed = false) {
  const native = report?.nativeDemo;
  const current = !readFailed && native?.status === "READY" &&
    isSourceCurrent(native.observedAt, now, { maxAgeMs: 10_000 }) &&
    !!native.expiresAt && Date.parse(native.expiresAt) >= now;
  const active = report?.trades.filter(t => t.mode === "DEMO" &&
    ["OPEN", "SUBMITTING", "UNCERTAIN"].includes(t.status)) ?? [];
  const confirmedIds = current ? native.confirmedTradeIds : [];
  const submitting = current ? native.submitting : active.filter(t => t.status === "SUBMITTING").length;
  const uncertain = current ? native.uncertain : active.filter(t => t.status !== "SUBMITTING").length;
  return {
    current, submitting, uncertain,
    openPositions: current ? native.openPositions : null,
    positions: current ? active.filter(t => confirmedIds.includes(t.id)) : null,
    openProfit: current ? native.openProfit : null,
    stopRisk: current ? native.stopRisk : null,
    currency: current ? native.currency : null,
    observedAt: native?.observedAt ?? null,
    reason: readFailed || (!current && native?.status === "READY") ? null : native?.reason ?? null,
    labelKey: uncertain > 0 ? "a10.demo.uncertain" as const
      : submitting > 0 ? "a10.demo.submitting" as const : null,
  };
}

/** Static, recorded PAPER allocation is independent of quote/mark freshness. */
export function andrea10PaperCapital(report: Pick<Andrea10Report, "initialCapital"> | undefined,
  retained: number | null): number | null {
  return typeof report?.initialCapital === "number" && Number.isFinite(report.initialCapital) && report.initialCapital > 0
    ? report.initialCapital : retained;
}

/** Account-wide figures only. Never turn equity minus balance into ANDREA10 P&L. */
export function andrea10AccountSamples(account: BertoNativeAccountMetrics | null | undefined,
  now: number, readFailed: boolean): Record<string, MetricSample> | null {
  if (readFailed) return null;
  const current = account?.status === "READY" &&
    isSourceCurrent(account.observedAt, now, { maxAgeMs: 30_000 });
  return Object.fromEntries(["balance", "equity"].map(key => [key, {
    value: account?.[key as "balance" | "equity"] ?? null,
    at: account?.observedAt ?? null, epoch: null, current,
  }]));
}
