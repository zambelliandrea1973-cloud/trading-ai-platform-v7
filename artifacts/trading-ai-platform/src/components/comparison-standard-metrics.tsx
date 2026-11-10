import type { Fmt, Tx } from "@/components/berto-simulation-detail";

type MetricCellProps = { k: string; v: string; cls?: string; testId?: string };

export function ComparisonMetricCell({ k, v, cls = "text-foreground", testId }: MetricCellProps) {
  return (
    <div className="min-w-0">
      <dt className="break-words text-[9px] uppercase tracking-wider text-muted-foreground" title={k}>{k}</dt>
      <dd className={`mono break-words text-[11px] sm:text-xs ${cls}`} title={v} data-testid={testId}>{v}</dd>
    </div>
  );
}

export function comparisonMetricTone(value: number | null) {
  return value == null ? "text-muted-foreground"
    : value < 0 ? "text-destructive"
      : value > 0 ? "text-positive" : "text-foreground";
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
  openPositions?: number;
  pendingPositions?: number;
  currency?: string | null;
  notStarted?: boolean;
  notStartedLabel?: string;
  tx: Tx;
  f: Fmt;
  testIdPrefix: string;
  testIdSuffix?: string | number;
};

export function ComparisonStandardMetrics({
  totalPnl, totalPct, openPnl, riskAtStop, equity, capital, closedTrades,
  currency, notStarted = false, notStartedLabel, tx, f, testIdPrefix, testIdSuffix, closedTradesLabel,
  openPositions, pendingPositions,
}: Props) {
  const na = tx("cmp.unavailable");
  const idle = notStartedLabel ?? na;
  const id = (field: string) => `${testIdPrefix}-${field}${testIdSuffix == null ? "" : `-${testIdSuffix}`}`;
  const riskPct = riskAtStop != null && capital != null && capital > 0
    ? riskAtStop / capital * 100 : null;
  const riskText = riskAtStop == null ? na
    : `${f.money(riskAtStop, currency)}${riskPct == null ? "" : ` · ${f.num(riskPct, "%")}`}`;

  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
      <ComparisonMetricCell k={tx("cmp.totalPnl")} v={notStarted ? idle : f.money(totalPnl, currency)}
        cls={notStarted ? "text-muted-foreground" : comparisonMetricTone(totalPnl)} testId={id("pnl")} />
      <ComparisonMetricCell k={tx("cmp.totalPct")} v={notStarted ? idle : f.num(totalPct, "%")}
        cls={notStarted ? "text-muted-foreground" : comparisonMetricTone(totalPct)} testId={id("pct")} />
      <ComparisonMetricCell k={tx("cmp.openPnl")} v={notStarted ? idle : f.money(openPnl, currency)}
        cls={notStarted ? "text-muted-foreground" : comparisonMetricTone(openPnl)} testId={id("open-pnl")} />
      <ComparisonMetricCell k={tx("cmp.riskAtStop")} v={notStarted ? idle : riskText}
        cls={!notStarted && riskAtStop != null && riskAtStop > 0 ? "text-orange-300" : "text-muted-foreground"}
        testId={id("risk")} />
      <ComparisonMetricCell k={tx("cmp.equity")} v={notStarted ? idle : f.money(equity, currency)} testId={id("equity")} />
      <ComparisonMetricCell k={tx("cmp.capital")} v={notStarted ? idle : f.money(capital, currency)} testId={id("capital")} />
      <ComparisonMetricCell k={closedTradesLabel ?? tx("cmp.trades")} v={notStarted ? idle : closedTrades == null ? na : String(closedTrades)} testId={id("trades")} />
      {openPositions !== undefined && <ComparisonMetricCell k={tx("botDetail.openPositions")}
        v={notStarted ? idle : String(openPositions)} testId={id("open-positions")} />}
      {pendingPositions !== undefined && <ComparisonMetricCell k={tx("botDetail.pendingPositions")}
        v={notStarted ? idle : String(pendingPositions)} testId={id("pending-positions")} />}
    </dl>
  );
}
