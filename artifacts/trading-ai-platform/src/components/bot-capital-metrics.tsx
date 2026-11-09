import type { BotCapitalUsage } from "@workspace/api-client-react";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { InfoButton } from "./info-button";
import { useObservationClock } from "@/hooks/use-observation-clock";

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

export function BotCapitalMetrics({ report, openPositions, capital, currency, mode = "PAPER", tx, f, testId }: {
  report?: BotCapitalUsage; openPositions: number | null; capital?: number | null;
  currency?: string | null; mode?: "PAPER" | "DEMO"; tx: Tx; f: Fmt; testId: string;
}) {
  const now = useObservationClock();
  const amount = report?.openPositions === openPositions ? usableCapitalMargin(report, now) : null;
  const at = Date.parse(report?.observedAt ?? "");
  const count = mode === "DEMO" && report &&
    (!Number.isFinite(at) || now - at > 30_000 || now - at < -1000) ? null : openPositions;
  return <div className="mt-2 border-t border-border/60 pt-2" data-capital-metrics data-testid={testId}>
    <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
      <div><dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{tx("botDetail.openPositions")}</dt>
        <dd className="mono text-xs" data-testid={`${testId}-count`}>{count === null ? tx("capital.unavailable") : count}</dd></div>
      <div><dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{tx(mode === "PAPER" ? "capital.paper" : "capital.demo")}</dt>
        <dd className="mono break-words text-xs" data-testid={`${testId}-margin`}>{capitalMarginText(amount, report?.capital ?? capital, report?.currency ?? currency, f, tx)}</dd></div>
    </dl>
    <div className="mt-1 flex items-center justify-between gap-2 text-[9px] text-muted-foreground">
      <span>{amount === null ? tx(report?.reason === "BRIDGE_UPDATE_REQUIRED" ? "capital.bridgeUpdate" : "capital.noEvidence")
        : report?.observedAt ? `${tx("capital.asOf")} ${f.date(report.observedAt)}` : tx("capital.flat")}</span>
      <InfoButton title={tx("capital.title")} testId={`${testId}-info`}><p>{tx("capital.explanation")}</p></InfoButton>
    </div>
  </div>;
}
