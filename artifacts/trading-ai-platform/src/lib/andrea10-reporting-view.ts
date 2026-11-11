import type { Andrea10Report, BertoNativeAccountMetrics } from "@workspace/api-client-react";
import { isSourceCurrent, type MetricSample } from "./metric-retention";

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
