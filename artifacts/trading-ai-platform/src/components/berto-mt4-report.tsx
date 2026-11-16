import React from "react";
import type { BertoMt4Execution } from "@workspace/api-client-react";
import type { Fmt, Tx } from "./berto-simulation-detail";

export function BertoMt4Report({ report, now, readFailed, tx, f }: {
  report?: BertoMt4Execution; now: number; readFailed: boolean; tx: Tx; f: Fmt;
}) {
  const age = now - Date.parse(report?.observedAt ?? "");
  const fresh = !readFailed && report?.status === "READY" && age >= -1000 && age <= 30_000;
  const reason = readFailed || report?.status === "READY" && !fresh
    ? "STALE" : report?.reason ?? "BRIDGE_UNAVAILABLE";
  return <section className="mb-3 rounded-md border border-primary/30 p-2" data-testid="berto10-mt4-demo">
    <p className="mono text-[11px] font-semibold text-primary">BERTO 10 · {tx("cmp.native")} Axi · MT4</p>
    <p className="mt-1 text-[10px] text-muted-foreground">{tx(`lab.mt4.${reason}`)}</p>
    {fresh && report && <>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-[10px]">
        <div><dt>{tx("lab.mt4.open")}</dt><dd className="mono">{report.openPositions}</dd></div>
        <div><dt>{tx("lab.mt4.closed")}</dt><dd className="mono">{report.closedTrades}</dd></div>
        <div className="col-span-2"><dt>{tx("lab.mt4.net")}</dt>
          <dd className="mono">{f.money(report.netProfit, report.currency)}</dd></div>
      </dl>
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
      <p className="mt-1 text-[10px] text-muted-foreground">{tx("lab.mt4.observed")}: {f.date(report.observedAt)}</p>
    </>}
    <p className="mt-2 text-[10px] text-muted-foreground">{tx("lab.mt4.scope")}</p>
  </section>;
}
