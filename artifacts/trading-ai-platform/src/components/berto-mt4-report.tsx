import React from "react";
import type { ReactNode } from "react";
import type { BertoMt4Execution } from "@workspace/api-client-react";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { Badge } from "@/components/common";
import { InfoButton } from "./info-button";
import { ComparisonMetricCell as Cell, ComparisonStandardMetrics } from "./comparison-standard-metrics";

/**
 * BERTO 10 native MT4 card content. Same section order as every comparison card:
 * head / state / info / markets / body (channel) / actions.
 * External MT4 bot: read-only report, no commands are offered here.
 */
export function BertoMt4Report({ report, now, readFailed, tx, f, markets }: {
  report?: BertoMt4Execution; now: number; readFailed: boolean; tx: Tx; f: Fmt; markets?: ReactNode;
}) {
  const age = now - Date.parse(report?.observedAt ?? "");
  const fresh = !readFailed && report?.status === "READY" && age >= -1000 && age <= 30_000;
  const reason = readFailed || report?.status === "READY" && !fresh
    ? "STALE" : report?.reason ?? "BRIDGE_UNAVAILABLE";
  const currency = fresh ? report?.currency : null;
  const stateText = fresh ? "text-positive" : "text-amber";
  const dot = fresh ? "bg-accent" : "bg-primary";
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold";
  return <section className="flex min-w-0 flex-1 flex-col" data-testid="berto10-mt4-demo" data-card-layout="standard">
    <header className="comparison-card-head flex items-start justify-between gap-1">
      <span className="min-w-0">
        <span className="mono block text-sm font-bold text-foreground">BERTO 10</span>
        <span className="block truncate text-[10px] text-muted-foreground">US500 · Axi DEMO · MT4</span>
      </span>
      <Badge tone="teal">{tx("cmp.native")}</Badge>
    </header>
    <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${stateText}`}
      title={tx(`lab.mt4.${reason}`)} data-testid="status-compare-berto-10-mt4">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <span>{tx(`lab.mt4.${reason}`)}</span>
    </p>
    <div className="comparison-card-rules">
      <InfoButton title={`${tx("info.label")} — BERTO 10 MT4`} label={tx("info.label")} testId="button-info-berto-10-mt4">
        <p>{tx("lab.mt4.scope")}</p>
        <p className="mt-2">{tx("lab.mt4.metricsScope")}</p>
        <p className="mt-2">{tx("lab.mt4.limited")}</p>
      </InfoButton>
    </div>
    <div className="comparison-card-markets" data-testid="markets-berto-10-mt4">{markets}</div>
    <div className="comparison-card-body" data-testid="body-compare-berto-10-mt4">
      <section className="comparison-channel rounded-md border border-border/70 bg-secondary/15 p-2" data-testid="panel-berto10-mt4">
        <div className="comparison-channel-heading flex items-center justify-between gap-2">
          <p className="comparison-channel-title mono text-[11px] font-bold text-foreground">BERTO 10 · {tx("cmp.native")} Axi · MT4</p>
        </div>
        <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1.5" data-testid="capital-berto-10-mt4">
          <Cell k={tx("lab.mt4.open")} v={fresh && report?.openPositions != null ? String(report.openPositions) : tx("cmp.unavailable")}
            testId="text-compare-mt4-open-positions" />
          <Cell k={tx("lab.mt4.margin")} v={tx("cmp.unavailable")} testId="text-compare-mt4-margin" />
        </dl>
        <ComparisonStandardMetrics totalPnl={null} totalPct={null} openPnl={null}
          riskAtStop={null} equity={null} capital={null}
          closedTrades={fresh ? report?.closedTrades ?? null : null}
          closedTradesLabel={tx("lab.mt4.closed")} currency={currency} showRiskAtStop={false}
          tx={tx} f={f} testIdPrefix="text-compare-mt4" />
        <dl className="mt-1 grid grid-cols-2 gap-x-2">
          <Cell k={tx("lab.mt4.net")} v={f.money(fresh ? report?.netProfit ?? null : null, currency)}
            testId="text-compare-mt4-returned-net" />
        </dl>
        <p className="mt-1 text-[10px] text-muted-foreground" data-testid="text-compare-mt4-coverage">{tx("lab.mt4.limited")}</p>
        {fresh && report && report.trades.length > 0 && <details className="mt-1 text-[10px]">
          <summary className="cursor-pointer text-muted-foreground">{tx("lab.mt4.history")}</summary>
          <div className="mt-1 max-h-48 overflow-auto">
            {report.trades.map(trade => <div key={trade.ticket} className="border-t border-border py-1">
              <p className="mono">#{trade.ticket} · {trade.symbol} · {trade.side.toUpperCase()} · {trade.volume}</p>
              <p>{f.date(trade.closedAt)} · {trade.openPrice} → {trade.closePrice}</p>
              <p>{f.money(trade.netProfit, report.currency)}</p>
            </div>)}
          </div>
        </details>}
        <p className="mt-1 text-[10px] text-muted-foreground">{tx("lab.mt4.observed")}: {f.date(report?.observedAt ?? null)}</p>
      </section>
    </div>
    <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
      <span className={`${btn} flex items-center justify-center border border-border bg-secondary text-center text-muted-foreground`}
        data-testid="text-berto-10-mt4-no-commands">{tx("cmp.axiReadOnly")}</span>
    </div>
  </section>;
}
