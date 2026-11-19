import React from "react";
import type { BertoMt4Execution } from "@workspace/api-client-react";
import type { Fmt, Tx } from "./berto-simulation-detail";
import { ComparisonMetricCell as Cell, ComparisonStandardMetrics } from "./comparison-standard-metrics";

export function BertoMt4Report({ report, now, readFailed, tx, f }: {
  report?: BertoMt4Execution; now: number; readFailed: boolean; tx: Tx; f: Fmt;
}) {
  const age = now - Date.parse(report?.observedAt ?? "");
  const fresh = !readFailed && report?.status === "READY" && age >= -1000 && age <= 30_000;
  const reason = readFailed || report?.status === "READY" && !fresh
    ? "STALE" : report?.reason ?? "BRIDGE_UNAVAILABLE";
  const currency = fresh ? report?.currency : null;
  return <section className="flex h-full min-w-0 flex-col" data-testid="berto10-mt4-demo">
    <header className="comparison-card-head flex items-start justify-between gap-1">
      <div className="min-w-0">
        <h3 className="mono text-sm font-bold uppercase text-foreground">BERTO 10</h3>
        <p className="text-[10px] text-muted-foreground">US500 · Axi DEMO · MT4</p>
      </div>
      <span className="rounded border border-primary/30 px-1.5 py-0.5 text-[9px] font-semibold text-primary">
        {tx("cmp.native")}
      </span>
    </header>
    <p className={`comparison-card-state mt-1.5 text-[11px] font-semibold ${fresh ? "text-positive" : "text-amber-400"}`}
      data-testid="status-compare-berto-10-mt4">{tx(`lab.mt4.${reason}`)}</p>
    <details className="comparison-card-rules mt-2 text-[10px] text-muted-foreground">
      <summary className="cursor-pointer">{tx("info.label")}</summary>
      <p className="mt-2">{tx("lab.mt4.scope")}</p>
      <p className="mt-2">{tx("lab.mt4.metricsScope")}</p>
    </details>
    <dl className="mt-3 grid grid-cols-2 gap-x-2 gap-y-1.5 border-t border-border/60 pt-3">
      <Cell k={tx("lab.mt4.open")} v={fresh && report?.openPositions != null ? String(report.openPositions) : tx("cmp.unavailable")}
        testId="text-compare-mt4-open-positions" />
      <Cell k={tx("lab.mt4.margin")} v={tx("cmp.unavailable")} testId="text-compare-mt4-margin" />
    </dl>
    <ComparisonStandardMetrics totalPnl={null} totalPct={null} openPnl={null}
      riskAtStop={null} equity={null} capital={null}
      closedTrades={fresh ? report?.closedTrades ?? null : null}
      closedTradesLabel={tx("lab.mt4.closed")} currency={currency} showRiskAtStop={false}
      tx={tx} f={f} testIdPrefix="text-compare-mt4" />
    <dl className="mt-3 border-t border-border/60 pt-3">
      <Cell k={tx("lab.mt4.net")} v={f.money(fresh ? report?.netProfit ?? null : null, currency)}
        testId="text-compare-mt4-returned-net" />
    </dl>
    <p className="mt-2 text-[10px] text-muted-foreground" data-testid="text-compare-mt4-coverage">{tx("lab.mt4.limited")}</p>
    {fresh && report && <>
      <details className="mt-2 text-[10px]">
        <summary className="cursor-pointer">{tx("lab.mt4.history")}</summary>
        <div className="mt-1 max-h-64 overflow-auto">
          {report.trades.map(trade => <div key={trade.ticket} className="border-t border-border py-1">
            <p className="mono">#{trade.ticket} · {trade.symbol} · {trade.side.toUpperCase()} · {trade.volume}</p>
            <p>{f.date(trade.closedAt)} · {trade.openPrice} → {trade.closePrice}</p>
            <p>{f.money(trade.netProfit, report.currency)}</p>
          </div>)}
        </div>
      </details>
    </>}
    <p className="mt-auto pt-3 text-[10px] text-muted-foreground">{tx("lab.mt4.observed")}: {f.date(report?.observedAt ?? null)}</p>
  </section>;
}
