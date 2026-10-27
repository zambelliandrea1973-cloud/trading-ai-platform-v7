import { useState } from "react";
import { useUser } from "@clerk/react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetBertoSimulationsQueryKey, useControlBertoSimulation, useGetBertoSimulations } from "@workspace/api-client-react";
import type { BertoSimulationComparison, BertoSimulationControlInput, BertoSimulationPortfolio } from "@workspace/api-client-react";
import { Badge, Notice, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { BertoComparisonGrid } from "@/components/berto-comparison-grid";
import { SimulationRefreshStatus } from "@/components/simulation-refresh-status";
import { SimulationDetail, hasHistory, needsSymbol, type ConfigInput, type Fmt, type Tx } from "@/components/berto-simulation-detail";

function errText(e: unknown) {
  const err = e as { status?: number; message?: string; data?: unknown } | null;
  const data = err?.data as { error?: string; message?: string } | string | null | undefined;
  const detail = typeof data === "string" ? data : data?.error ?? data?.message;
  return [err?.status ? `HTTP ${err.status}` : null, detail ?? err?.message ?? String(e)].filter(Boolean).join(" · ");
}

export function BertoSimulationsPanel() {
  const { user } = useUser();
  const { locale, t } = useI18n();
  const raw = t as unknown as (k: string) => string | undefined;
  const tx: Tx = (k, fb) => raw(k) ?? fb ?? k;
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const f: Fmt = {
    date: (v) => (v ? new Intl.DateTimeFormat(loc, { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome" }).format(new Date(v)) : tx("bsp.na")),
    money: (v, cur) => (v == null ? tx("bsp.na") : `${v.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cur ? ` ${cur}` : ""}`),
    num: (v, suf = "") => (v == null ? tx("bsp.na") : `${v.toLocaleString(loc, { maximumFractionDigits: 2 })}${suf}`),
  };
  const qc = useQueryClient();
  const queryKey = [...getGetBertoSimulationsQueryKey(), user?.id];
  const q = useGetBertoSimulations({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10000 } });
  const ctl = useControlBertoSimulation();
  const [sel, setSel] = useState<string>();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();

  const s = q.data;
  const sims = [...(s?.simulations ?? [])].sort((a, b) => a.number - b.number);
  const p = sims.find((x) => x.strategyId === sel) ?? sims[0];
  const name = (n: number) => tx(`bsp.name.${n}`, "");
  const phase = (v: string) => tx(`bvp.phase.${v}`, v);

  const send = (strategyId: string, data: BertoSimulationControlInput) => {
    setMsg(undefined);
    ctl.mutate({ strategyId, data }, {
      onSuccess: (r: BertoSimulationComparison) => {
        qc.setQueryData(queryKey, r);
        void qc.invalidateQueries({ queryKey });
        setMsg({ ok: true, text: tx("bsp.updated") }); setConfirm(null);
      },
      onError: (e) => { setMsg({ ok: false, text: `${tx("bsp.errPrefix")}: ${errText(e)}` }); setConfirm(null); },
    });
  };
  const configure = (c: ConfigInput) => p && send(p.strategyId, { action: "configure", ...c });
  const startable = (x: BertoSimulationPortfolio) => !x.enabled && !(needsSymbol(x) && !x.brokerSymbol);
  const confirmTargets = confirm === "ALL" ? sims : sims.filter((x) => x.strategyId === confirm);
  const warns = (xs: BertoSimulationPortfolio[]) => [
    xs.some((x) => /USDJPY/i.test(x.strategyId + x.symbol)) && tx("bsp.warnUsdjpy"),
    xs.some((x) => /FADE/i.test(x.strategyId)) && tx("bsp.warnFade"),
    xs.some((x) => /STRADDLE/i.test(x.strategyId)) && tx("bsp.warnStraddle"),
  ].filter(Boolean) as string[];

  const nm = s?.nativeMetrics;
  const savedCaps = [...new Set(sims.map((x) => x.initialCapital).filter((v): v is number => v != null))];
  const capMismatch = savedCaps.length > 1;
  const commonCap = savedCaps[0] ?? s?.capitalDefault;
  const riskTxt = (x: BertoSimulationPortfolio) => `${x.riskPercent}% ${x.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk")}`;
  const openPnl = (x: BertoSimulationPortfolio) => x.equity != null && x.balance != null ? x.equity - x.balance : null;
  const totalPnl = (x: BertoSimulationPortfolio) => x.equity != null && x.initialCapital != null ? x.equity - x.initialCapital : null;
  const totalReturn = (x: BertoSimulationPortfolio) => x.equity != null && x.initialCapital != null && x.initialCapital > 0
    ? (x.equity - x.initialCapital) / x.initialCapital * 100 : null;
  const tradeState = (x: BertoSimulationPortfolio) => {
    if (x.positions.some(position => position.status === "OPEN")) return tx("bsp.tradeActive");
    if (!x.enabled) return x.phase === "NOT_STARTED" ? tx("bsp.notStarted") : tx("bsp.paused");
    if (x.positions.some(position => position.status === "PENDING")) return tx("bsp.waitExecution");
    if (["WAIT_MAPPING", "WAIT_DATA", "WAIT_QUOTE", "WAIT_SESSION", "WAIT_FIRST_CANDLE"].includes(x.phase)) return phase(x.phase);
    return tx("bsp.waitSignal");
  };
  const btn = "rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-40";

  const confirmBox = s && confirm && (
    <div role="alertdialog" aria-labelledby="bsp-confirm" className="rounded-md border border-primary/50 bg-background p-3" data-testid="dialog-sim-start">
      <p id="bsp-confirm" className="text-xs font-bold text-foreground">{tx("bsp.confirmTitle")}</p>
      <p className="mt-1 text-[11px] text-foreground">{confirm === "ALL" ? `${tx("bsp.confirmAll")}: ` : ""}{confirmTargets.map((x) => `BERTO ${x.number} ${name(x.number)} (${riskTxt(x)})`).join(", ")}</p>
      {confirm === "ALL" && <p className="mono mt-1 text-[11px] text-foreground">{tx("bsp.capitalAll")}: {f.money(commonCap ?? null, s.currency)}</p>}
      <p className="mt-1 text-[11px] text-muted-foreground">{tx("bsp.confirmBody")}</p>
      {warns(confirmTargets).map((w) => <p key={w} className="mt-1 text-[11px] text-primary">{w}</p>)}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={ctl.isPending || confirmTargets.length === 0} onClick={() => send(confirm, confirm === "ALL" ? { action: "start", ...(commonCap != null ? { initialCapital: commonCap } : {}) } : { action: "start" })} className={`${btn} bg-primary text-primary-foreground`} data-testid="button-sim-start-confirm">{ctl.isPending ? tx("bsp.working") : tx("bsp.confirm")}</button>
        <button type="button" onClick={() => setConfirm(null)} className={`${btn} border border-border text-foreground`} data-testid="button-sim-start-cancel">{tx("bsp.cancel")}</button>
      </div>
    </div>
  );

  return (
    <section className="my-5 panel min-w-0 max-w-full overflow-hidden break-words p-4 md:p-6" aria-labelledby="bsp-title" data-testid="panel-berto-simulations">
      <SectionLabel aside={<span className="flex flex-wrap items-center justify-end gap-2"><Badge tone="teal">{tx("bsp.paper")}</Badge><InfoButton title={tx("bsp.title")} testId="button-info-berto-simulations"><p>{tx("bsp.info")}</p></InfoButton></span>}>
        <span id="bsp-title">{tx("bsp.title")}</span>
      </SectionLabel>
      <p className="text-xs text-muted-foreground">{tx("bsp.sub")}</p>

      {q.isLoading && <div className="mt-4 space-y-2" aria-busy="true" data-testid="status-sims-loading"><p className="text-xs text-muted-foreground">{tx("bsp.loading")}</p><div className="skeleton h-24" /><div className="skeleton h-40" /></div>}
      {q.isError && (
        <div className="mt-4" role="alert" data-testid="status-sims-error">
          <Notice tone="negative"><span>{tx("bsp.error")} <span className="mono">{errText(q.error)}</span></span></Notice>
          <button type="button" onClick={() => void q.refetch()} className={`${btn} mt-2 border border-border text-foreground`} data-testid="button-sims-retry">{tx("bsp.retry")}</button>
        </div>
      )}

      {s && (
        <div className="mt-4 min-w-0 space-y-5">
          <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-secondary/25 p-3 text-xs" data-testid="status-sim-source">
            <span className="text-muted-foreground">{tx("bsp.source")}:</span>
            <span className="mono min-w-0 break-all text-foreground">{s.sourceDevice ?? tx("bsp.noSource")}</span>
            <Badge tone={s.sourceOnline ? "positive" : "negative"}>{s.sourceOnline ? tx("bsp.sourceOnline") : tx("bsp.sourceOffline")}</Badge>
            <InfoButton title={tx("bsp.sharedAccess")} testId="button-info-shared-market-access">
              <p>{tx("bsp.sharedAccessInfo")}</p>
            </InfoButton>
            <span className="ml-auto flex items-center gap-1"><span className="text-muted-foreground">{tx("bsp.limits")}</span><InfoButton title={tx("bsp.limits")} testId="button-info-sim-limits"><p>{tx("bsp.limitsInfo")}</p></InfoButton></span>
          </div>
          <div className="min-w-0 space-y-2" data-testid="section-live-compare">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="eyebrow">{tx("cmp.title")}</h3>
              <InfoButton title={tx("cmp.title")} testId="button-info-live-compare"><p>{tx("cmp.info")}</p><p>{tx("cmp.statusColors")}</p><p>{tx("cmp.marketInfo")}</p></InfoButton>
              <span className="ml-auto flex flex-wrap gap-2">
                <button type="button" disabled={ctl.isPending || capMismatch || !sims.some(x => !x.enabled)} onClick={() => setConfirm("ALL")} className={`${btn} bg-primary text-primary-foreground`} data-testid="button-sim-start-all">{tx("bsp.startAll")}</button>
                <button type="button" disabled={ctl.isPending || !sims.some((x) => x.enabled)} onClick={() => send("ALL", { action: "pause" })} className={`${btn} border border-border text-foreground`} data-testid="button-sim-pause-all">{tx("bsp.pauseAll")}</button>
              </span>
            </div>
            <SimulationRefreshStatus
              label={tx("cmp.lastRefresh")}
              updatedAt={q.dataUpdatedAt ? new Intl.DateTimeFormat(loc, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Rome" }).format(q.dataUpdatedAt) : tx("bsp.na")}
              refreshing={q.isFetching ? tx("cmp.refreshing") : undefined}
              error={q.isError ? tx("cmp.refreshError") : undefined}
              note={tx("cmp.pollNote")}
            />
            {capMismatch && <Notice><span>{tx("bsp.capitalMismatch")}</span></Notice>}
            {confirmBox}
            {msg && <p role="status" className={`text-xs ${msg.ok ? "text-positive" : "text-destructive"}`} data-testid="text-sim-message">{msg.text}</p>}
            <BertoComparisonGrid s={s} sims={sims} tx={tx} f={f} selected={p?.strategyId} pending={ctl.isPending} now={Date.now()} startable={startable}
              onSelect={(id) => { setSel(id); document.getElementById("bsp-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}
              onStart={(id) => setConfirm(id)} onPause={(id) => send(id, { action: "pause" })} />
            <p className="text-[10px] text-muted-foreground">{tx("cmp.footnote")}</p>
          </div>

          <details className="rounded-md border border-border bg-secondary/15 px-3 py-2" data-testid="disclosure-sim-full-metrics">
            <summary className="cursor-pointer text-xs font-semibold text-foreground">{tx("cmp.fullMetrics")}</summary>
            <div className="mt-3 space-y-4">
          {s.warnings.length > 0 && (
            <div className="min-w-0 rounded-md border border-primary/25 bg-primary/5 p-3 text-[11px]" data-testid="list-sim-warnings">
              <div className="flex items-center gap-2"><span className="font-semibold text-primary">{tx("bsp.warnings")}</span><InfoButton title={tx("bsp.technical")} testId="button-info-sim-warning-codes"><p className="mono break-words">{s.warnings.join(", ")}</p></InfoButton></div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">{[...new Set(s.warnings.map((w) => tx(`bsp.warn.${w}`, tx("bsp.warn.unknown"))))].map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
          <div className="min-w-0 rounded-md border border-accent/30 bg-accent/5 p-3" data-testid="card-native-berto1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs font-bold text-foreground"><span className="mono">BERTO 1</span><span className="font-normal text-muted-foreground">{name(1)}</span><Badge tone="positive">{tx("bsp.native")}</Badge><InfoButton title={tx("bsp.nativeTitle")} testId="button-info-native-berto1"><p>{tx("bsp.nativeInfo")}</p>{s.native.message && <p className="mono mt-2 break-words">{s.native.message}</p>}</InfoButton></span>
              <Link href="/axi-demo" className="text-[11px] font-semibold text-primary" data-testid="link-sim-axi-controls">{tx("bsp.toAxi")}</Link>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-4">
              {([[tx("bsp.state"), phase(s.native.phase)], [tx("bsp.trades"), String(nm?.closedTrades ?? 0)], [tx("bsp.nativeRealizedPnl"), f.money(nm?.netProfit ?? null, s.native.currency)], [tx("bsp.nativeRealizedReturn"), f.num(nm?.netReturnPct ?? null, "%")], [tx("bsp.dd"), f.num(nm?.maxDrawdownPct ?? null, "%")], [tx("bsp.pf"), f.num(nm?.profitFactor ?? null)], [tx("bsp.costs"), f.money(nm?.totalCosts ?? null, s.native.currency)], [tx("bsp.period"), nm?.from ? `${f.date(nm.from)} · ${tx("bsp.nativePeriod")}` : tx("bsp.na")]] as [string, string][]).map(([k, v]) => (
                <div key={k} className="min-w-0"><dt className="text-muted-foreground">{k}</dt><dd className="mono break-words text-foreground">{v}</dd></div>
              ))}
            </dl>
            <p className="mt-2 text-[11px] text-muted-foreground">{tx("bsp.nativeDemo")}</p>
            {s.native.error && <div className="mt-2 flex items-center gap-2 text-[11px] text-destructive" data-testid="text-native-error"><span>{tx("bvp2.failure")}</span><InfoButton title={tx("bsp.technical")} testId="button-info-native-error"><p className="mono break-words">{s.native.error}</p></InfoButton></div>}
          </div>

          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h3 className="eyebrow">{tx("bsp.compare")}</h3><InfoButton title={tx("bsp.compare")} testId="button-info-sim-compare"><p>{tx("bsp.compareInfo")}</p></InfoButton>
            </div>
            <div className="max-w-full overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[52rem] text-left text-[11px]" data-testid="table-sim-compare">
                <thead className="bg-secondary/45 text-muted-foreground"><tr>
                  {["bsp.method", "bsp.state", "bsp.risk", "bsp.trades", "bsp.openPnl", "bsp.profit", "bsp.ret", "bsp.dd", "bsp.win", "bsp.pf", "bsp.avgR", "bsp.costs", "bsp.currency"].map((k) => <th key={k} className="px-2 py-2 font-semibold">{tx(k)}</th>)}
                </tr></thead>
                <tbody>
                  {sims.map((x) => (
                    <tr key={x.strategyId} onClick={() => setSel(x.strategyId)} className={`cursor-pointer border-t border-border hover:bg-secondary/30 ${x === p ? "bg-primary/5" : ""}`} data-testid={`row-sim-compare-${x.number}`}>
                      <td className="px-2 py-2"><span className="mono font-bold text-foreground">BERTO {x.number}</span> <span className="text-muted-foreground">{name(x.number) || x.label}</span><span className="mono block text-[10px] text-muted-foreground">{x.brokerSymbol ?? x.symbol}</span></td>
                      <td className="px-2 py-2"><Badge tone={x.positions.some(position => position.status === "OPEN") ? "positive" : x.enabled ? "amber" : "neutral"}>{tradeState(x)}</Badge></td>
                      <td className="mono px-2 py-2">{riskTxt(x)}</td>
                      <td className="mono px-2 py-2">{x.closedTrades}</td>
                      <td className={`mono px-2 py-2 ${(openPnl(x) ?? 0) < 0 ? "text-destructive" : "text-positive"}`}>{f.money(openPnl(x), x.currency)}</td>
                      <td className={`mono px-2 py-2 ${(totalPnl(x) ?? 0) < 0 ? "text-destructive" : "text-positive"}`}>{f.money(totalPnl(x), x.currency)}</td>
                      <td className="mono px-2 py-2">{f.num(totalReturn(x), "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.maxDrawdownPct, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.winRate, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.profitFactor)}</td>
                      <td className="mono px-2 py-2">{f.num(x.averageR)}</td>
                      <td className="mono px-2 py-2">{f.money(x.totalCosts)}</td>
                      <td className="mono px-2 py-2">{x.currency ?? s.currency ?? tx("bsp.na")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground" data-testid="text-sim-no-winner">{tx("bsp.noWinner")} {tx("bsp.paper")}: {tx("bsp.paperPeriod")} · {tx("bsp.native")}: {tx("bsp.nativePeriod")}.</p>
          </div>

            </div>
          </details>

          {p && (
            <div id="bsp-detail" className="min-w-0 scroll-mt-4 space-y-3 border-t border-border pt-4">
              <label className="sr-only" htmlFor="bsp-method">{tx("bsp.method")}</label>
              <select id="bsp-method" value={p.strategyId} onChange={(e) => setSel(e.target.value)} className="w-full min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm font-semibold text-foreground sm:hidden" data-testid="select-sim-method">
                {sims.map((x) => <option key={x.strategyId} value={x.strategyId}>BERTO {x.number} — {name(x.number) || x.label}</option>)}
              </select>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-foreground"><span className="mono">BERTO {p.number}</span> <span className="font-normal text-muted-foreground">{name(p.number) || p.label}</span></h3>
                <Badge tone="teal">{tx("bsp.paper")}</Badge>
                <Badge tone={p.enabled && p.phase === "MONITORING" ? "positive" : p.reason ? "amber" : "neutral"}>{phase(p.phase)}</Badge>
                {p.reason && <InfoButton title={tx("bsp.technical")} testId={`button-info-sim-reason-${p.number}`}><p className="mono break-words">{p.reason}</p></InfoButton>}
                <span className="ml-auto flex flex-wrap gap-2">
                  {!p.enabled && <button type="button" disabled={ctl.isPending || !startable(p)} onClick={() => setConfirm(p.strategyId)} className={`${btn} bg-primary text-primary-foreground`} data-testid={`button-sim-start-${p.number}`}>{tx("bsp.start")}</button>}
                  {p.enabled && <button type="button" disabled={ctl.isPending} onClick={() => send(p.strategyId, { action: "pause" })} className={`${btn} border border-destructive/50 text-destructive`} data-testid={`button-sim-pause-${p.number}`}>{ctl.isPending ? tx("bsp.working") : tx("bsp.pause")}</button>}
                </span>
              </div>
              {p.reason && <p className="text-[11px] text-muted-foreground">{tx("bsp.reason")}: {tx(`bsp.reason.${p.reason}`, phase(p.phase))}</p>}
              {p.enabled && <p className="text-[11px] text-muted-foreground">{tx("bsp.pauseNote")}</p>}
              {hasHistory(p) && <p className="text-[11px] text-muted-foreground">{tx("bsp.paperPeriod")}: {f.date(p.startedAt)}</p>}
              <SimulationDetail key={p.strategyId} p={p} tx={tx} f={f} pending={ctl.isPending} defaultCapital={s.capitalDefault} onConfigure={configure} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
