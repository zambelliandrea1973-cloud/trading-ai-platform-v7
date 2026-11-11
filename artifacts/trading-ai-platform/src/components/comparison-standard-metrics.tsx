import React from "react";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import type { RetentionView } from "@/lib/metric-retention";
import { staleMetricClass } from "./bot-card-appearance";

/** Retained (noncurrent) marker for a cell: explicit label plus its original source time. */
export type StaleMark = { at: string | null; value: number | null };

type MetricCellProps = { k: string; v: string; cls?: string; testId?: string; stale?: StaleMark; tx?: Tx; f?: Fmt };

export function staleNoteText(mark: StaleMark, tx: Tx, f: Fmt): string {
  return mark.at && Number.isFinite(Date.parse(mark.at))
    ? `${tx("cmp.lastKnown")} · ${f.date(mark.at)}` : tx("cmp.lastKnownNoTime");
}

export function ComparisonMetricCell({ k, v, cls = "text-foreground", testId, stale, tx, f }: MetricCellProps) {
  const pulse = stale ? staleMetricClass(stale.value, true) : "";
  const note = stale && tx && f ? staleNoteText(stale, tx, f) : null;
  return (
    <div className="min-w-0">
      <dt className="break-words text-[9px] uppercase tracking-wider text-muted-foreground" title={k}>{k}</dt>
      <dd className={`mono break-words text-[11px] sm:text-xs ${stale ? "" : cls}`} title={note ? `${v} · ${note}` : v}
        data-testid={testId} data-stale={stale ? "true" : undefined}>
        {stale ? <span className={pulse}>{v}</span> : v}
        {note && <span className="metric-stale-note" data-testid={testId ? `${testId}-stale` : undefined}>{note}</span>}
      </dd>
    </div>
  );
}

export function comparisonMetricTone(value: number | null) {
  return value == null ? "text-muted-foreground"
    : value < 0 ? "text-destructive"
      : value > 0 ? "text-positive" : "text-foreground";
}

export type StandardField = "pnl" | "pct" | "open-pnl" | "risk" | "equity" | "capital" | "trades";

/** Maps retention view keys to standard fields for stale marking. */
export function staleFields(view: RetentionView, map: Partial<Record<StandardField, string>>,
  derived: Partial<Record<StandardField, { value: number | null; from: string }>> = {}): Partial<Record<StandardField, StaleMark>> {
  const out: Partial<Record<StandardField, StaleMark>> = {};
  for (const [field, key] of Object.entries(map) as Array<[StandardField, string]>) {
    const m = view[key];
    if (m?.stale) out[field] = { at: m.at, value: m.value };
  }
  for (const [field, d] of Object.entries(derived) as Array<[StandardField, { value: number | null; from: string }]>) {
    const m = view[d.from];
    if (m?.stale && d.value != null) out[field] = { at: m.at, value: d.value };
  }
  return out;
}

type Props = {
  totalPnl: number | null;
  totalPct: number | null;
  openPnl: number | null;
  riskAtStop: number | null;
  equity: number | null;
  capital: number | null;
  closedTrades: number | null;
  closedTradesLabel?: string;
  capitalLabel?: string;
  equityLabel?: string;
  showRiskAtStop?: boolean;
  openPositions?: number;
  pendingPositions?: number;
  currency?: string | null;
  notStarted?: boolean;
  notStartedLabel?: string;
  stale?: Partial<Record<StandardField, StaleMark>>;
  tx: Tx;
  f: Fmt;
  testIdPrefix: string;
  testIdSuffix?: string | number;
};

export function ComparisonStandardMetrics({
  totalPnl, totalPct, openPnl, riskAtStop, equity, capital, closedTrades,
  currency, notStarted = false, notStartedLabel, tx, f, testIdPrefix, testIdSuffix, closedTradesLabel,
  showRiskAtStop = true,
  openPositions, pendingPositions, stale = {}, capitalLabel, equityLabel,
}: Props) {
  const na = tx("cmp.unavailable");
  const idle = notStartedLabel ?? na;
  const id = (field: string) => `${testIdPrefix}-${field}${testIdSuffix == null ? "" : `-${testIdSuffix}`}`;
  const riskPct = riskAtStop != null && capital != null && capital > 0
    ? riskAtStop / capital * 100 : null;
  const riskText = riskAtStop == null ? na
    : `${f.money(riskAtStop, currency)}${riskPct == null ? "" : ` · ${f.num(riskPct, "%")}`}`;
  const s = (field: StandardField) => notStarted ? undefined : stale[field];

  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
      <ComparisonMetricCell k={tx("cmp.totalPnl")} v={notStarted ? idle : f.money(totalPnl, currency)}
        cls={notStarted ? "text-muted-foreground" : comparisonMetricTone(totalPnl)} testId={id("pnl")} stale={s("pnl")} tx={tx} f={f} />
      <ComparisonMetricCell k={tx("cmp.totalPct")} v={notStarted ? idle : f.num(totalPct, "%")}
        cls={notStarted ? "text-muted-foreground" : comparisonMetricTone(totalPct)} testId={id("pct")} stale={s("pct")} tx={tx} f={f} />
      <ComparisonMetricCell k={tx("cmp.openPnl")} v={notStarted ? idle : f.money(openPnl, currency)}
        cls={notStarted ? "text-muted-foreground" : comparisonMetricTone(openPnl)} testId={id("open-pnl")} stale={s("open-pnl")} tx={tx} f={f} />
      {showRiskAtStop && <ComparisonMetricCell k={tx("cmp.riskAtStop")} v={notStarted ? idle : riskText}
        cls={!notStarted && riskAtStop != null && riskAtStop > 0 ? "text-orange-300" : "text-muted-foreground"}
        testId={id("risk")} stale={s("risk")} tx={tx} f={f} />}
      <ComparisonMetricCell k={equityLabel ?? tx("cmp.equity")} v={notStarted ? idle : f.money(equity, currency)} testId={id("equity")} stale={s("equity")} tx={tx} f={f} />
      <ComparisonMetricCell k={capitalLabel ?? tx("cmp.capital")} v={notStarted ? idle : f.money(capital, currency)} testId={id("capital")} stale={s("capital")} tx={tx} f={f} />
      <ComparisonMetricCell k={closedTradesLabel ?? tx("cmp.trades")} v={notStarted ? idle : closedTrades == null ? na : String(closedTrades)} testId={id("trades")} stale={s("trades")} tx={tx} f={f} />
      {openPositions !== undefined && <ComparisonMetricCell k={tx("botDetail.openPositions")}
        v={notStarted ? idle : String(openPositions)} testId={id("open-positions")} />}
      {pendingPositions !== undefined && <ComparisonMetricCell k={tx("botDetail.pendingPositions")}
        v={notStarted ? idle : String(pendingPositions)} testId={id("pending-positions")} />}
    </dl>
  );
}
