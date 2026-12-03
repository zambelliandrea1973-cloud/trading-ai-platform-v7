import { useState } from "react";
import { getGetBertoSimulationSymbolsQueryKey, useGetBertoSimulationSymbols } from "@workspace/api-client-react";
import type { BertoSimulationPortfolio } from "@workspace/api-client-react";
import { Badge, Notice } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { BertoPnlTimeline } from "@/components/berto-pnl-timeline";

export type Tx = (k: string, fallback?: string) => string;
export type Fmt = { money: (v: number | null, cur?: string | null) => string; num: (v: number | null, suf?: string) => string; date: (v: string | null) => string };
export type ConfigInput = { initialCapital?: number; brokerSymbol?: string; commissionPerLot: number; slippagePoints: number };

export const needsSymbol = (p: BertoSimulationPortfolio) => !/US500|QQQ|SPX/i.test(`${p.strategyId} ${p.symbol}`) && /DAX|NASDAQ|GBPUSD|USDJPY|NAS|GER|DE40|USTEC/i.test(`${p.strategyId} ${p.symbol}`);
export const hasHistory = (p: BertoSimulationPortfolio) => p.closedTrades > 0 || p.trades.length > 0 || !!p.startedAt;

const field = "w-full min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground disabled:opacity-50";

export function SimulationDetail({ p, tx, f, pending, defaultCapital, onConfigure, mode = "full" }: {
  p: BertoSimulationPortfolio; tx: Tx; f: Fmt; pending: boolean; defaultCapital: number; onConfigure: (c: ConfigInput) => void;
  mode?: "full" | "configuration";
}) {
  const locked = hasHistory(p) || p.initialCapital != null;
  const symLocked = !!p.brokerSymbol;
  const editable = !p.enabled && p.positions.length === 0 && !pending;
  const [capital, setCapital] = useState(String(p.initialCapital ?? defaultCapital));
  const [commission, setCommission] = useState(String(p.commissionPerLot));
  const [slippage, setSlippage] = useState(String(p.slippagePoints));
  const [symbol, setSymbol] = useState(p.brokerSymbol ?? "");
  const [wantSymbols, setWantSymbols] = useState(false);
  const sym = useGetBertoSimulationSymbols({ query: { queryKey: getGetBertoSimulationSymbolsQueryKey(), enabled: wantSymbols, staleTime: 60000, retry: false } });
  const capN = Number(capital), comN = Number(commission), slN = Number(slippage);
  const valid = Number.isFinite(comN) && comN >= 0 && comN <= 10000 && Number.isFinite(slN) && slN >= 0 && slN <= 100 && (locked || (Number.isFinite(capN) && capN >= 1 && capN <= 10000000));
  const save = () => onConfigure({
    commissionPerLot: comN, slippagePoints: slN,
    ...(locked ? (p.initialCapital != null ? { initialCapital: p.initialCapital } : {}) : { initialCapital: capN }),
    ...(!symLocked && needsSymbol(p) && symbol ? { brokerSymbol: symbol } : {}),
  });
  const cur = p.currency;
  const risk = p.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk");

  return (
    <div className="min-w-0 space-y-4" data-testid={`panel-sim-detail-${p.strategyId}`}>
      {mode === "full" && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0 rounded-md border border-border bg-background/35 p-3 text-xs">
          <InfoButton label="?" title={`BERTO ${p.number} — ${tx("bsp.originalRules")}`} testId={`button-info-sim-rules-${p.number}`}>
            <p className="mono text-[11px] text-foreground">{p.riskPercent}% {risk}</p>
            {p.riskBasis === "LEVEL_GROUP" && <p className="text-primary">{tx("bsp.groupNote")}</p>}
            <p data-testid={`text-sim-rule-summary-${p.number}`}>{tx(`bsp.summary.${p.number}`, p.label)}</p>
            <ul className="list-disc space-y-1 pl-4">{p.rules.map((r, i) => <li key={i} className="break-words" data-testid={`text-sim-rule-${p.number}-${i}`}>{r}</li>)}</ul>
          </InfoButton>
        </div>
        <dl className="min-w-0 space-y-1 rounded-md border border-border bg-background/35 p-3 text-[11px]">
          {([[tx("bsp.symbol"), p.brokerSymbol ?? p.symbol], [tx("bsp.capital"), f.money(p.initialCapital, cur)], [tx("bsp.balance"), f.money(p.balance, cur)], [tx("bsp.equity"), f.money(p.equity, cur)], [tx("bsp.win"), f.num(p.winRate, "%")], [tx("bsp.avgR"), f.num(p.averageR, "R")], [tx("bsp.costs"), f.money(p.totalCosts, cur)], [tx("bsp.commission"), f.num(p.commissionPerLot)], [tx("bsp.slippage"), f.num(p.slippagePoints)], [tx("bsp.period"), `${f.date(p.startedAt)} · ${tx("bsp.paperPeriod")}`], [tx("bsp.lastCycle"), f.date(p.lastCycleAt)], [tx("ops.source"), `${p.terminal ?? tx("bsp.na")} · ${tx(`ops.sourceStatus.${p.sourceStatus ?? "UNVERIFIED"}`)}`]] as [string, string][]).map(([k, v]) => (
            <div key={k} className="flex min-w-0 justify-between gap-3"><dt className="shrink-0 text-muted-foreground">{k}</dt><dd className="mono min-w-0 break-words text-right text-foreground">{v}</dd></div>
          ))}
        </dl>
      </div>}

      <div className="min-w-0 rounded-md border border-border bg-background/35 p-3 text-[11px]" data-testid={`status-sim-source-${p.number}`}>
        <span className="text-muted-foreground">{tx("ops.source")}: </span>
        <span className="mono text-foreground">{p.terminal ?? tx("bsp.na")} · {tx(`ops.sourceStatus.${p.sourceStatus ?? "UNVERIFIED"}`)}</span>
        {p.sourceChangedAt && <p className="mt-1 text-muted-foreground">{tx("ops.sourceChangedAt")}: {f.date(p.sourceChangedAt)}</p>}
        {p.sourceStatus === "MIGRATION_REQUIRED" && <p className="mt-1 text-destructive">{tx("ops.assigned")}: <b className="mono">{p.terminal ?? tx("bsp.na")}</b> · {tx("ops.recorded")}: <b className="mono">{p.recordedTerminal ?? tx("bsp.na")}</b>. {tx("ops.mismatchFix")}</p>}
      </div>

      <div className="min-w-0 rounded-md border border-primary/30 bg-primary/5 p-3 text-xs" data-testid={`form-sim-config-${p.number}`}>
        <div className="flex items-center gap-2"><h4 className="eyebrow">{tx("bsp.config")}</h4><InfoButton title={tx("bsp.config")} testId={`button-info-sim-config-${p.number}`}><p>{tx("bsp.configInfo")}</p></InfoButton></div>
        {!editable && <p className="mt-2 text-[11px] text-muted-foreground">{tx("bsp.needPaused")}</p>}
        <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
          <label className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">{tx("bsp.capital")}{locked ? ` (${tx("bsp.locked")})` : ""}</span>
            <input type="number" min={1} step="any" inputMode="decimal" value={capital} onChange={(e) => setCapital(e.target.value)} disabled={!editable || locked} className={field} data-testid={`input-sim-capital-${p.number}`} /></label>
          <div className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">{tx("bsp.symbol")}{symLocked && needsSymbol(p) ? ` (${tx("bsp.locked")})` : ""}</span>
            {!needsSymbol(p) ? <p className="mono py-1.5 text-[11px] text-foreground">{p.brokerSymbol ?? p.symbol} · {tx("bsp.symbolAuto")}</p>
              : symLocked ? <p className="mono py-1.5 text-[11px] text-foreground">{p.brokerSymbol ?? tx("bsp.na")}</p>
              : !wantSymbols ? <button type="button" disabled={!editable} onClick={() => setWantSymbols(true)} className="w-full rounded-md border border-border px-2 py-1.5 text-xs font-semibold text-foreground hover:border-primary/50 disabled:opacity-40" data-testid={`button-sim-load-symbols-${p.number}`}>{tx("bsp.loadSymbols")}</button>
              : sym.isLoading ? <div className="skeleton h-8" aria-busy="true">{""}</div>
              : sym.isError ? <div className="space-y-1"><p className="text-[11px] text-destructive">{tx("bsp.symbolsError")}</p><button type="button" onClick={() => void sym.refetch()} className="rounded-md border border-border px-2 py-1 text-[11px] text-foreground" data-testid={`button-sim-symbols-retry-${p.number}`}>{tx("bsp.retry")}</button></div>
              : (sym.data?.symbols.length ?? 0) === 0 ? <p className="text-[11px] text-muted-foreground">{tx("bsp.symbolsEmpty")}</p>
              : <select value={symbol} onChange={(e) => setSymbol(e.target.value)} disabled={!editable} className={field} data-testid={`select-sim-symbol-${p.number}`}>
                  <option value="">{tx("bsp.symbolPick")}</option>
                  {sym.data?.symbols.map((s) => <option key={s.brokerSymbol} value={s.brokerSymbol}>{s.brokerSymbol}{s.description ? ` — ${s.description}` : ""}</option>)}
                </select>}
            {needsSymbol(p) && !p.brokerSymbol && <p className="text-[11px] text-primary">{tx("bsp.symbolNeeded")}</p>}
          </div>
          <label className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">{tx("bsp.commission")}</span>
            <input type="number" min={0} step="any" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} disabled={!editable} className={field} data-testid={`input-sim-commission-${p.number}`} /></label>
          <label className="min-w-0 space-y-1"><span className="block text-[11px] text-muted-foreground">{tx("bsp.slippage")}</span>
            <input type="number" min={0} max={100} step="any" inputMode="decimal" value={slippage} onChange={(e) => setSlippage(e.target.value)} disabled={!editable} className={field} data-testid={`input-sim-slippage-${p.number}`} /></label>
        </div>
        <button type="button" disabled={!editable || !valid} onClick={save} className="mt-3 rounded-md bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40" data-testid={`button-sim-save-${p.number}`}>{pending ? tx("bsp.working") : tx("bsp.save")}</button>
      </div>

      {mode === "full" && <div className="min-w-0">
        <h4 className="eyebrow mb-2">{tx("bsp.positions")}</h4>
        <p className="mb-2 text-[10px] text-muted-foreground">{tx("bsp.pnlUpdate")}</p>
        {p.positions.length === 0 ? <p className="text-[11px] text-muted-foreground">{tx("bsp.noPositions")}</p> : (
          <ul className="space-y-1.5">{p.positions.map((o) => (
            <li key={o.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-secondary/30 px-3 py-2 text-[11px]" data-testid={`row-sim-position-${p.number}-${o.id}`}>
              <span className="mono text-foreground">{o.side.toUpperCase()} {f.num(o.volume)} @ {f.num(o.entry)} · SL {f.num(o.stop)}{o.takeProfit != null ? ` · TP ${f.num(o.takeProfit)}` : ""}</span>
              <span className="flex items-center gap-2"><Badge tone={o.status === "OPEN" ? "teal" : "neutral"}>{o.status === "OPEN" ? tx("bsp.open") : tx("bsp.pending")}</Badge><span className="text-muted-foreground">{f.date(o.exitAt)}</span></span>
              {o.status === "OPEN" && <div className="basis-full"><BertoPnlTimeline history={o.pnlHistory} active f={f} tx={tx} /></div>}
            </li>))}</ul>
        )}
      </div>}

      {mode === "full" && <div className="min-w-0">
        <h4 className="eyebrow mb-2">{tx("bsp.history")} <span className="text-muted-foreground">({tx("bsp.paperPeriod")})</span></h4>
        {p.trades.length === 0 ? <p className="text-[11px] text-muted-foreground">{tx("bsp.noTrades")}</p> : (
          <div className="max-w-full overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[34rem] text-left text-[11px]" data-testid={`table-sim-trades-${p.number}`}>
              <tbody>{[...p.trades].reverse().slice(0, 40).map((tr) => (
                <tr key={tr.id} className="border-t border-border first:border-t-0" data-testid={`row-sim-trade-${p.number}-${tr.id}`}>
                  <td className="mono px-2 py-1.5 text-muted-foreground">{f.date(tr.closedAt)}</td>
                  <td className="mono px-2 py-1.5">{tr.side.toUpperCase()} {f.num(tr.volume)}</td>
                  <td className="mono px-2 py-1.5">{f.num(tr.entry)} → {f.num(tr.exit)}</td>
                  <td className={`mono px-2 py-1.5 text-right ${tr.netProfit >= 0 ? "text-positive" : "text-destructive"}`}>{f.money(tr.netProfit, cur)}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">
                    <span className="mono mr-1 text-[10px]" data-testid={`text-sim-trade-terminal-${tr.id}`}>[{!tr.dataTerminal || tr.dataTerminal === "LEGACY_UNVERIFIED" ? tx("ops.legacyUnverified") : tr.dataTerminal}]</span>
                    {tr.strategyVersion ? `v${tr.strategyVersion} · ${tr.strategyRule ?? "—"} · ` : ""}{tr.reason}
                    {tr.sourceEvidence && <span className="block text-[10px]">
                      {tr.sourceEvidence.terminal} {tr.sourceEvidence.environment} · {tr.sourceEvidence.marketSymbol} ·
                      {tr.sourceEvidence.qqqProvider} · {tr.sourceEvidence.quoteAt}
                    </span>}
                  </td>
                  {tr.pnlHistory && tr.pnlHistory.length > 0 && <td className="px-2 py-1.5"><details><summary className="cursor-pointer text-primary">{tx("bsp.pnlShow")}</summary><BertoPnlTimeline history={tr.pnlHistory} active={false} f={f} tx={tx} /></details></td>}
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </div>}
    </div>
  );
}
