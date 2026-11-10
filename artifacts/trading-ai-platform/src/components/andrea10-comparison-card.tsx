import { useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAndrea10QueryKey, getGetAndrea10SimulationQueryKey,
  useControlAndrea10Simulation, useGetAndrea10, useGetAndrea10Simulation,
} from "@workspace/api-client-react";
import type { Andrea10Control } from "@workspace/api-client-react";
import { Link } from "wouter";
import { Badge } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { useObservationClock } from "@/hooks/use-observation-clock";
import { BotDataHealth } from "./bot-data-health";
import { BotCapitalMetrics } from "./bot-capital-metrics";
import { ComparisonMetricCell as Cell, ComparisonStandardMetrics } from "./comparison-standard-metrics";
import { BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus } from "./berto-card-status";
import { ANDREA10_INITIAL_COSTS, buildAndrea10Control, readAndrea10Costs } from "@/lib/andrea10-control";

type Pending = "SIMULATION" | "OFF";

export function apiErrorReason(e: unknown): string | undefined {
  const err = e as { data?: { error?: unknown; message?: unknown }; message?: unknown } | null;
  const v = err?.data?.error ?? err?.data?.message ?? err?.message;
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** LAB card: ANDREA10 PAPER channel only. Independent of the DEMO channel on /andrea10.
 * Never sends a command on mount or on read; commands only after explicit confirmation. */
export function Andrea10ComparisonCard() {
  const { user } = useUser();
  const { t, locale } = useI18n();
  const tx = (k: string, fb?: string) => (t as (key: string) => string)(k) ?? fb ?? k;
  const qc = useQueryClient();
  const now = useObservationClock();
  const simKey = [...getGetAndrea10SimulationQueryKey(), user?.id];
  const sim = useGetAndrea10Simulation({ query: { queryKey: simKey, enabled: !!user?.id, refetchInterval: 10_000, retry: false } });
  const demo = useGetAndrea10({ query: { queryKey: [...getGetAndrea10QueryKey(), user?.id], enabled: !!user?.id, refetchInterval: 15_000, retry: false } });
  const ctl = useControlAndrea10Simulation({ mutation: {
    onSettled: () => { void qc.invalidateQueries({ queryKey: getGetAndrea10SimulationQueryKey() }); },
  } });
  const [pending, setPending] = useState<Pending | null>(null);
  const [ack, setAck] = useState(false);
  const [commission, setCommission] = useState(String(ANDREA10_INITIAL_COSTS.commissionPerLot));
  const [slippage, setSlippage] = useState(String(ANDREA10_INITIAL_COSTS.slippagePoints));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Hide stale PAPER stats after a failed refresh; never present cached money as current.
  const r = sim.isError ? undefined : sim.data;
  const demoReport = demo.isError ? undefined : demo.data;
  const language = locale === "en" ? "en-GB" : "it-IT";
  const date = (v: string | null) => v ? new Date(v).toLocaleString(language, { timeZone: "Europe/Rome" }) : tx("a10.never");
  const f = {
    money: (v: number | null) => v == null ? t("a10.unavailable") : v.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    num: (v: number | null, suffix = "") => v == null ? t("a10.unavailable") : `${v.toLocaleString(language, { maximumFractionDigits: 2 })}${suffix ? ` ${suffix}` : ""}`,
    date,
  };
  const enabled = r?.mode === "SIMULATION";
  const openCount = r ? r.trades.filter(x => x.status === "OPEN").length : null;
  const hasOpen = (openCount ?? 0) > 0;
  const stale = enabled && (!r?.lastCycleAt || now - Date.parse(r.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const phase = !enabled && !hasOpen ? "NOT_STARTED" :
    r?.phase === "WAIT_SIGNAL" || r?.phase === "WAIT_NEXT_SIGNAL" ? "MONITORING" :
    r?.phase === "WAIT_SHARED_FEED" ? "WAIT_DATA" : r?.phase ?? "NOT_STARTED";
  const stateInput = { phase, enabled, stale, hasOpen, now,
    dataHealth: { lastVerifiedAt: r?.marketObservedAt ?? null, operationalPhase: phase,
      issueSince: null, cause: sim.isError ? t("a10.lab.readError") : null } };
  const status = bertoCardStatus(stateInput);
  const statusLabel = !r ? (sim.isError ? t("a10.lab.readError") : t("a10.loading")) : tx(bertoCardLabelKey(stateInput));
  const cap = r?.initialCapital ?? null;
  const eq = r?.equity ?? null;
  const totalPnl = eq != null && cap != null ? eq - cap : null;
  const totalPct = totalPnl != null && cap != null && cap > 0 ? totalPnl / cap * 100 : null;
  const notStarted = !!r && r.mode === "OFF" && r.closedTrades === 0 && !hasOpen && cap == null;
  const costs = readAndrea10Costs(commission, slippage);
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:opacity-40";

  const submit = () => {
    if (!pending || !ack) return;
    let data: Andrea10Control;
    try { data = buildAndrea10Control(pending, ack, false, commission, slippage); }
    catch { setMsg({ ok: false, text: t("a10.costsRequired") }); return; }
    setMsg(null);
    ctl.mutate({ data }, {
      onSuccess: (next) => { qc.setQueryData(simKey, next); setPending(null); setMsg({ ok: true, text: t("a10.success") }); },
      onError: (e) => { setMsg({ ok: false, text: apiErrorReason(e) ?? t("a10.mutError") }); },
    });
  };

  return <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${status.card}`}
    data-session-state={status.state} data-testid="card-andrea10-comparison">
    <div className="comparison-card-head flex items-start justify-between gap-1">
      <div className="min-w-0"><h3 className="mono text-sm font-bold text-foreground">ANDREA10</h3>
        <p className="truncate text-[10px] text-muted-foreground">{t("a10.overviewSub")}</p></div>
      <Badge tone="teal">{t("cmp.virtual")}</Badge>
    </div>
    <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${status.text}`} title={statusLabel} data-testid="status-compare-andrea10">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} />
      <span>{statusLabel}{r ? ` · ${r.reason}` : ""}</span>
    </p>
    <div className="comparison-card-rules">
      <InfoButton title={`${t("bsp.rules")} — ANDREA10`} label={t("bsp.rules")} testId="button-info-andrea10-comparison">
        <p>{t("a10.lab.channels")}</p>
        <p className="mt-2">{t("a10.lab.onePosition")}</p>
        <p className="mt-2">{t("a10.lab.noAuto")}</p>
        <p className="mt-2">{t("a10.offHelp")}</p>
        <p className="mt-2">{t("a10.liveOff")}</p>
      </InfoButton>
    </div>
    <div className="comparison-card-markets text-[10px]">
      <p className="text-foreground">{t("a10.lab.channel")}: <span className="mono">PAPER</span></p>
      <p className="mt-1 text-muted-foreground">{t("a10.lab.paperOnly")}</p>
      <p className="mt-1 flex items-center justify-between gap-1 text-muted-foreground" data-testid="status-andrea10-demo-independent">
        <span>{t("a10.lab.demoChannel")}</span>
        <Badge tone={demoReport?.mode === "DEMO" ? "amber" : "neutral"}>{demoReport ? t(`a10.mode.${demoReport.mode}` as Parameters<typeof t>[0]) : t("a10.unavailable")}</Badge>
      </p>
    </div>
    <div className="comparison-card-body" data-testid="body-compare-andrea10">
      <BotDataHealth input={stateInput} tx={tx} f={f} />
      <BotCapitalMetrics openPositions={openCount} capital={r ? cap : null} currency={null} tx={tx} f={f} testId="capital-andrea10" />
      {r ? <ComparisonStandardMetrics totalPnl={totalPnl} totalPct={totalPct} openPnl={r.openProfit ?? null}
        riskAtStop={r.stopRisk ?? null} equity={eq} capital={cap} closedTrades={r.closedTrades}
        notStarted={notStarted} notStartedLabel={t("bsp.notStarted")} tx={tx} f={f} testIdPrefix="text-andrea10" />
        : <div className="mt-2 space-y-2" aria-hidden={!sim.isError}>
          {sim.isError
            ? <p className="text-[11px] text-orange-300" role="status" data-testid="text-andrea10-lab-error">{apiErrorReason(sim.error) ?? t("a10.lab.readError")}</p>
            : [0, 1, 2].map(i => <div key={i} className="skeleton h-8" />)}
        </div>}
      {r && <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
        <Cell k={t("a10.netProfit")} v={f.money(r.netProfit)} testId="text-andrea10-net" />
        <Cell k={t("a10.winRate")} v={f.num(r.winRate, "%")} testId="text-andrea10-winrate" />
      </dl>}
      <p className="mt-2 text-[10px] text-muted-foreground">{t("a10.lab.noCurrency")}</p>
      <p className="mt-1 text-[10px] text-muted-foreground">{t("cmp.lastCycle")}: {r ? date(r.lastCycleAt) : t("a10.unavailable")}</p>
      {msg && <p role="status" className={`mt-2 text-[11px] ${msg.ok ? "text-positive" : "text-orange-300"}`} data-testid="text-andrea10-lab-message">{msg.text}</p>}
    </div>
    <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
      {enabled
        ? <button type="button" disabled={ctl.isPending || !r} onClick={() => { setPending("OFF"); setAck(false); setMsg(null); }}
            className={`${btn} border border-destructive/50 text-destructive`} data-testid="button-andrea10-lab-pause">{t("bsp.pause")}</button>
        : <button type="button" disabled={ctl.isPending || !r} onClick={() => { setPending("SIMULATION"); setAck(false); setMsg(null); }}
            className={`${btn} bg-primary text-primary-foreground`} data-testid="button-andrea10-lab-start">{t("bsp.start")}</button>}
      <Link href="/andrea10" className="flex min-h-8 flex-1 items-center justify-center rounded-md border border-accent/40 px-2 text-[11px] font-semibold text-accent no-underline" data-testid="link-andrea10-comparison-controls">{t("a10.lab.toDemo")}</Link>
    </div>

    {pending && <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4" role="dialog" aria-modal="true" aria-labelledby="a10-lab-confirm-title">
      <div className="panel w-full max-w-md p-5 fade-up">
        <h2 id="a10-lab-confirm-title" className="display text-lg font-bold text-foreground">{pending === "OFF" ? t("a10.lab.confirmPause") : t("a10.lab.confirmStart")}</h2>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{pending === "OFF" ? t("a10.lab.offHelp") : t("a10.lab.startHelp")}</p>
        {pending === "SIMULATION" && <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="text-xs"><span className="eyebrow">{t("a10.commission")}</span>
            <input type="number" inputMode="decimal" min={0} max={100} step="any" value={commission} onChange={e => setCommission(e.target.value)}
              className="mt-1 w-full rounded border border-input bg-background px-2 py-1.5 mono text-sm text-foreground" data-testid="input-andrea10-lab-commission" /></label>
          <label className="text-xs"><span className="eyebrow">{t("a10.slippage")}</span>
            <input type="number" inputMode="decimal" min={0} max={100} step="any" value={slippage} onChange={e => setSlippage(e.target.value)}
              className="mt-1 w-full rounded border border-input bg-background px-2 py-1.5 mono text-sm text-foreground" data-testid="input-andrea10-lab-slippage" /></label>
          <p className="col-span-2 text-[11px] text-primary">{costs.valid ? t("a10.initialCosts") : t("a10.costsInvalid")}</p>
        </div>}
        <label className="mt-4 flex items-start gap-2 text-xs text-foreground">
          <input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} className="mt-0.5 accent-[hsl(var(--primary))]" data-testid="checkbox-andrea10-lab-ack" />
          {t("a10.confirmCheck")}
        </label>
        {msg && !msg.ok && <p className="mt-3 rounded border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive" role="alert">{msg.text}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setPending(null)} className="rounded border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-andrea10-lab-cancel">{t("a10.cancel")}</button>
          <button type="button" onClick={submit} disabled={!ack || ctl.isPending || (pending === "SIMULATION" && !costs.valid)}
            className="rounded bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40" data-testid="button-andrea10-lab-confirm">
            {ctl.isPending ? t("a10.sending") : t("a10.confirm")}</button>
        </div>
      </div>
    </div>}
  </li>;
}
