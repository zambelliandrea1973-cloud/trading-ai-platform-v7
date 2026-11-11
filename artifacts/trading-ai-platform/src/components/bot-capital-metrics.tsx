import type { BotCapitalUsage } from "@workspace/api-client-react";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { InfoButton } from "./info-button";
import { useRef } from "react";
import { useObservationClock } from "@/hooks/use-observation-clock";
import { staleMetricClass } from "./bot-card-appearance";
import { staleNoteText, type StaleMark } from "./comparison-standard-metrics";
import { applyDisplayFreshness, type DisplayFreshnessState } from "@/lib/display-freshness";

export function usableCapitalMargin(report: BotCapitalUsage | undefined, now: number): number | null {
  if (!report || report.openPositions === null) return null;
  const at = Date.parse(report.observedAt ?? "");
  if (report.openPositions === 0 && report.reason === "FLAT" && report.margin === 0 &&
    Number.isFinite(at) && now - at >= -1000 && now - at <= 30_000) return 0;
  if (!Number.isFinite(at) || now - at < -1000 || now - at > 30_000 ||
    report.reason !== "MT5_ORDER_CALC_MARGIN" || report.margin === null ||
    !Number.isFinite(report.margin) || report.margin < 0 || !report.currency) return null;
  return report.margin;
}

export function capitalMarginText(value: number | null, capital: number | null | undefined,
  currency: string | null | undefined, f: Fmt, tx: Tx): string {
  if (value === null) return tx("capital.unavailable");
  return `${f.money(value, currency)}${capital != null && capital > 0
    ? ` · ${f.num(value / capital * 100, "%")}` : ""}`;
}

export function positionMarginValue(report: BotCapitalUsage | undefined, id: string, now: number): number | null {
  const at = Date.parse(report?.observedAt ?? "");
  if (!report?.currency || !Number.isFinite(at) || now - at < -1000 || now - at > 30_000) return null;
  const value = report.positions.find(p => p.id === id)?.margin;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Last verified capital evidence for one caller-scoped portfolio (presentation only). */
export type CapitalRetentionState = {
  scope: string;
  amount: { value: number; at: string | null; count: number | null; epoch: string } | null;
  count: { value: number; at: string | null } | null;
};
export type CapitalView = { value: number; at: string | null; stale: boolean } | null;

/**
 * Pure merge. Never invents a margin: a stale margin is shown only if it was verified
 * for the same scope, same position set (epoch) and same open-position count.
 * Counts are ledger facts: they go stale only on read failure or when the caller nulls them.
 */
export function mergeCapitalRetention(prev: CapitalRetentionState | null, input: {
  scope: string | null; amount: number | null; amountAt: string | null; epoch: string;
  count: number | null; countAt: string | null; readFailed?: boolean;
}): { state: CapitalRetentionState | null; amount: CapitalView; count: CapitalView } {
  if (!input.scope) {
    return { state: null,
      amount: input.amount == null ? null : { value: input.amount, at: input.amountAt, stale: false },
      count: input.count == null ? null : { value: input.count, at: input.countAt, stale: !!input.readFailed } };
  }
  const base = prev && prev.scope === input.scope ? prev : { scope: input.scope, amount: null, count: null };
  const state: CapitalRetentionState = { ...base };
  let count: CapitalView = null;
  if (input.count != null) {
    count = { value: input.count, at: input.countAt, stale: !!input.readFailed };
    if (!input.readFailed) state.count = { value: input.count, at: input.countAt };
  } else if (base.count) count = { value: base.count.value, at: base.count.at, stale: true };
  let amount: CapitalView = null;
  if (input.amount != null && !input.readFailed) {
    state.amount = { value: input.amount, at: input.amountAt, count: input.count, epoch: input.epoch };
    amount = { value: input.amount, at: input.amountAt, stale: false };
  } else {
    const old = base.amount;
    const contextCount = input.count ?? count?.value ?? null;
    if (input.amount != null && input.amountAt && Number.isFinite(Date.parse(input.amountAt))
      && (!old || !old.at || Date.parse(old.at) <= Date.parse(input.amountAt))) {
      // Cached report after a failed read: verified once, shown stale with its own time.
      state.amount = { value: input.amount, at: input.amountAt, count: input.count, epoch: input.epoch };
      amount = { value: input.amount, at: input.amountAt, stale: true };
    } else if (old && old.epoch === input.epoch && old.count != null && old.count === contextCount) {
      amount = { value: old.value, at: old.at, stale: true };
    } else if (old && (old.epoch !== input.epoch || (input.count != null && old.count !== input.count))) {
      state.amount = null;
    }
  }
  return { state, amount, count };
}

export function BotCapitalMetrics({ report, openPositions, capital, currency, mode = "PAPER", tx, f, testId,
  retainScope, readFailed = false, countStale, receivedAt }: {
  report?: BotCapitalUsage; openPositions: number | null; capital?: number | null;
  currency?: string | null; mode?: "PAPER" | "DEMO"; tx: Tx; f: Fmt; testId: string;
  /** Caller-built owner/bot/channel/reset scope; null disables retention. */
  retainScope?: string | null;
  /** The caller's report read failed; numbers are cached, not current. */
  readFailed?: boolean;
  /** Caller-retained count marker (e.g. Andrea10 rv) when the count is itself last-known. */
  countStale?: StaleMark;
  receivedAt?: number;
}) {
  const now = useObservationClock();
  const amountNow = report?.openPositions === openPositions ? usableCapitalMargin(report, now) : null;
  const at = Date.parse(report?.observedAt ?? "");
  const countNow = mode === "DEMO" && report &&
    (!Number.isFinite(at) || now - at > 30_000 || now - at < -1000) ? null : openPositions;
  const epoch = report ? report.positions.map((p) => p.id).sort().join("+") || `n${report.openPositions ?? "?"}` : "none";
  const ref = useRef<CapitalRetentionState | null>(null);
  const merged = mergeCapitalRetention(ref.current, {
    scope: retainScope ?? null, amount: amountNow, amountAt: report?.observedAt ?? null, epoch,
    count: countNow, countAt: mode === "DEMO" ? report?.observedAt ?? null : null, readFailed,
  });
  ref.current = merged.state;
  const displayRef = useRef<DisplayFreshnessState | null>(null);
  const display = applyDisplayFreshness(displayRef.current, retainScope ?? testId, {
    amount: merged.amount ?? undefined,
    count: merged.count ?? undefined,
  }, Math.max(now, Date.now()), { amount: epoch }, receivedAt);
  displayRef.current = display.state;
  const amount = display.view.amount;
  const count = display.view.count;
  const countMark: StaleMark | undefined = countStale
    ?? (count?.stale ? { at: count.at, value: count.value } : undefined);
  const countValue = count?.value ?? null;
  const marginText = capitalMarginText(amount?.value ?? null, report?.capital ?? capital, report?.currency ?? currency, f, tx);
  const amountMark: StaleMark | undefined = amount?.stale ? { at: amount.at, value: amount.value } : undefined;
  return <div className="mt-2 border-t border-border/60 pt-2" data-capital-metrics data-testid={testId}>
    <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
      <div><dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{tx("botDetail.openPositions")}</dt>
        <dd className="mono text-xs" data-testid={`${testId}-count`} data-stale={countMark ? "true" : undefined}>
          {countMark ? <span className={staleMetricClass(countValue, true)}>{countValue ?? tx("capital.unavailable")}</span>
            : countValue === null ? tx("capital.unavailable") : countValue}
          {countMark && countValue !== null && <span className="metric-stale-note">{staleNoteText(countMark, tx, f)}</span>}
          <span className="block text-[10px] text-muted-foreground" data-testid={`${testId}-position-state`}>
            {countValue == null ? tx("capital.positionUnknown")
              : countValue > 0 ? tx("capital.positionOpen") : tx("capital.positionFlat")}
          </span></dd></div>
      <div><dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{tx(mode === "PAPER" ? "capital.paper" : "capital.demo")}</dt>
        <dd className="mono break-words text-xs" data-testid={`${testId}-margin`} data-stale={amountMark ? "true" : undefined}>
          {amountMark ? <span className={staleMetricClass(amount?.value ?? null, true)}>{marginText}</span> : marginText}
          {amountMark && <span className="metric-stale-note">{staleNoteText(amountMark, tx, f)}</span>}</dd></div>
    </dl>
    <div className="mt-1 flex items-center justify-between gap-2 text-[9px] text-muted-foreground">
      <span>{amount == null ? tx(report?.reason === "BRIDGE_UPDATE_REQUIRED" ? "capital.bridgeUpdate" : "capital.noEvidence")
        : amount.stale ? tx("cmp.lastKnown")
          : report?.observedAt ? `${tx("capital.asOf")} ${f.date(report.observedAt)}` : tx("capital.flat")}</span>
      <InfoButton title={tx("capital.title")} testId={`${testId}-info`}><p>{tx("capital.explanation")}</p></InfoButton>
    </div>
  </div>;
}
