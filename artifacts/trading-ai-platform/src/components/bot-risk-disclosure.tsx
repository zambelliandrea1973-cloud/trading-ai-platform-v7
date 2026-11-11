import type { ReactNode } from "react";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { ComparisonMetricCell } from "./comparison-standard-metrics";
import type { StaleMark } from "./comparison-standard-metrics";

/** Keeps risk-only information out of the comparison summary until requested. */
export function BotRiskDisclosure({ riskAtStop, capital, currency, tx, f, stale, children, testId }: {
  riskAtStop: number | null;
  capital: number | null;
  currency?: string | null;
  tx: Tx;
  f: Fmt;
  stale?: StaleMark;
  children?: ReactNode;
  testId: string;
}) {
  const riskPct = riskAtStop != null && capital != null && capital > 0
    ? riskAtStop / capital * 100 : null;
  const riskText = riskAtStop == null ? tx("cmp.unavailable")
    : `${f.money(riskAtStop, currency)}${riskPct == null ? "" : ` · ${f.num(riskPct, "%")}`}`;

  return <details className="mt-2 rounded-md border border-border/70 px-2 py-1.5" data-testid={testId}>
    <summary className="cursor-pointer text-[10px] font-semibold text-foreground">{tx("bsp.riskControlsTitle")}</summary>
    <div className="mt-2 space-y-2">
      <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5">
        <ComparisonMetricCell k={tx("cmp.riskAtStop")} v={riskText}
          cls={riskAtStop != null && riskAtStop > 0 ? "text-orange-300" : "text-muted-foreground"}
          stale={stale} tx={tx} f={f} />
      </dl>
      {children}
    </div>
  </details>;
}
