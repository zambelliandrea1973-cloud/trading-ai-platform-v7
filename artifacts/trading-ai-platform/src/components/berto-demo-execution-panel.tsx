import { useEffect, useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetBertoDemoExecutionQueryKey,
  getGetStrategyOperationalStatusQueryKey,
  useControlBertoDemoExecution,
  useGetBertoDemoExecution,
} from "@workspace/api-client-react";
import type { BertoDemoStatus } from "@workspace/api-client-react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { bertoDemoStartPolicy } from "./berto-demo-start-policy";
import { Mt5HealthDiagnostic, mt5HealthDiagnosticKey } from "./mt5-health-diagnostic";
import { BertoOrderReason, bertoOutcomeKey, isBertoReadRecovering, bertoNeedsIntervention, bertoRequestNeedsIntervention } from "./berto-outcome";

const TERMINAL = ["CLOSED", "CANCELLED", "REJECTED", "EXPIRED"];
const unresolved = (s?: BertoDemoStatus) => !!s?.orders.some((o) => !TERMINAL.includes(o.status.toUpperCase()));
const idlePhase = (p: string) => p === "NOT_STARTED" || p === "PAUSED";

export function useBertoExecutionLock(): boolean {
  const { user } = useUser();
  const q = useGetBertoDemoExecution({ query: { queryKey: [...getGetBertoDemoExecutionQueryKey(), user?.id], enabled: !!user?.id, refetchInterval: 5000 } });
  const s = q.data;
  if (!user?.id) return true;
  if (!s || q.isError) return true;
  return s.enabled || !idlePhase(s.phase) || unresolved(s);
}

const dash = "—";
const num = (v: number | null | undefined, cur?: string | null) =>
  v === null || v === undefined || !Number.isFinite(v) ? dash : `${new Intl.NumberFormat("it-IT", { maximumFractionDigits: 5 }).format(v)}${cur ? " " + cur : ""}`;

function errText(e: unknown, fallback: string) {
  const o = e as { data?: { error?: unknown; message?: unknown } | null; message?: string } | null;
  const d = o?.data;
  if (d && typeof d.error === "string") return d.error;
  if (d && typeof d.message === "string") return d.message;
  return o?.message || fallback;
}

export function BertoDemoExecutionPanel() {
  const { t, locale } = useI18n();
  const { user } = useUser();
  const qc = useQueryClient();
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const queryKey = [...getGetBertoDemoExecutionQueryKey(), user?.id];
  const q = useGetBertoDemoExecution({ query: { queryKey, enabled: !!user?.id, refetchInterval: 5000, retry: false } });
  const ctl = useControlBertoDemoExecution();
  const [consent, setConsent] = useState(false);
  const [checked, setChecked] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [msg, setMsg] = useState<string>();

  useEffect(() => { setConsent(false); setChecked(false); setMsg(undefined); ctl.reset(); }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = q.data;
  const startPolicy = bertoDemoStartPolicy(s ? {
    enabled: s.enabled, phase: s.phase, unresolved: unresolved(s),
    queryError: q.isError, pending: ctl.isPending,
  } : undefined);
  useEffect(() => {
    if (!startPolicy.canStart) { setConsent(false); setChecked(false); }
  }, [startPolicy.canStart]);
  const fmt = (v: string | null | undefined) => {
    if (!v || Number.isNaN(new Date(v).getTime())) return t("bde.never");
    return new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "medium" }).format(new Date(v));
  };

  const run = (action: "start" | "stop") => {
    if (ctl.isPending) return;
    if (action === "start" && (!startPolicy.canStart || !consent || !checked)) return;
    setMsg(undefined);
    ctl.mutate({ data: { action } }, {
      onSuccess: (data) => {
        qc.setQueryData(queryKey, data);
        void qc.invalidateQueries({ queryKey: getGetBertoDemoExecutionQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetStrategyOperationalStatusQueryKey() });
        setConsent(false); setChecked(false);
      },
      onError: (e) => { setMsg(errText(e, t("bde.error"))); void qc.invalidateQueries({ queryKey: getGetBertoDemoExecutionQueryKey() }); },
    });
  };

  const phase = s?.phase ?? "";
  const up = phase.toUpperCase();
  let label = t("bde.sActive"); let tone: "positive" | "amber" | "negative" | "neutral" = "positive";
  if (s) {
    if (bertoNeedsIntervention(s)) { label = t("outcome.intervention"); tone = "negative"; }
    else if (up.includes("UNCERTAIN") || s.orders.some(o => o.status === "UNCERTAIN")) { label = t("outcome.UNCERTAIN"); tone = "amber"; }
    else if (isBertoReadRecovering(s)) { label = t("outcome.recovering"); tone = "amber"; }
    else if (s.error || up.includes("ERROR")) { label = t("outcome.recovering"); tone = "amber"; }
    else if (up.includes("PAUSING")) { label = t("bde.sPausing"); tone = "amber"; }
    else if (up.includes("RECONCIL")) { label = t("bde.sReconciling"); tone = "amber"; }
    else if (up === "PAUSED") { label = t("bde.sPaused"); tone = "neutral"; }
    else if (up === "NOT_STARTED") { label = t("bde.sNotStarted"); tone = "neutral"; }
    else if (up.includes("WAIT")) { label = t("bde.sWait"); tone = "amber"; }
  }
  const canResumeData = startPolicy.resume;
  const canStart = startPolicy.canStart;
  const canStop = !!s && (s.enabled || !idlePhase(up) || unresolved(s)) && !up.includes("PAUSING") && !ctl.isPending;
  const th = "px-2 py-1.5 text-left font-semibold";

  return (
    <section className="my-5 panel p-5 md:p-6" aria-labelledby="bde-title" data-testid="panel-berto-demo-execution">
      <SectionLabel aside={<span className="flex items-center gap-2"><Badge tone="teal">{t("cmp.native")}</Badge><Badge tone="neutral">BERTO 1 · MT5</Badge><InfoButton title={t("bde.title")} testId="button-info-bde"><p>{t("bde.sub")}</p><p>{t("bde.live")}</p><p>{t("bde.stopHelp")}</p></InfoButton></span>}><span id="bde-title">{t("bde.title")}</span></SectionLabel>

      {!user?.id && <p className="mt-4 rounded-md bg-secondary/25 p-3 text-xs text-muted-foreground" data-testid="status-bde-signin">{t("bde.signin")}</p>}
      {user?.id && q.isLoading && <div className="mt-4" aria-busy="true" data-testid="status-bde-loading"><p className="text-xs text-muted-foreground">{t("bde.loading")}</p><div className="skeleton mt-2 h-20" /></div>}
      {user?.id && q.isError && (
        <div className={`mt-4 rounded-md border p-3 ${bertoRequestNeedsIntervention(q.error) ? "border-destructive/40 bg-destructive/10" : "border-orange-400/40 bg-orange-400/10"}`} role="status" data-testid="status-bde-error">
          <p className="text-xs">{t(bertoRequestNeedsIntervention(q.error) ? "outcome.intervention" : "outcome.recovering")}</p>
          <p className="text-xs text-foreground">{errText(q.error, t("bde.error"))}</p>
          <button type="button" onClick={() => void q.refetch()} className="mt-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-bde-retry">{t("bde.retry")}</button>
        </div>
      )}

      {user?.id && s && (
        <div className="mt-4 space-y-4">
          <div className="rounded-md border border-border bg-secondary/25 p-3" aria-live="polite" data-testid="status-bde-state">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone={tone}>{label}</Badge>
              <span className="mono text-[11px] text-muted-foreground">{phase}</span>
            </div>
            {s.error && mt5HealthDiagnosticKey(s.healthDiagnostic) ? <Mt5HealthDiagnostic code={s.healthDiagnostic} /> : <>
              {s.message && <p className="mt-2 text-xs text-foreground" data-testid="text-bde-message">{s.message}</p>}
              {s.error && !isBertoReadRecovering(s) && <p className="mt-2 text-xs text-destructive" role="alert" data-testid="text-bde-api-error">{s.error}</p>}
              {isBertoReadRecovering(s) && <InfoButton title={t("outcome.recovering")} testId="button-info-bde-read-timeout"><p>{t("bde.readTimeoutHelp")}</p><p className="mono break-words">{s.error}</p></InfoButton>}
            </>}
            <p className="mt-2 text-[11px] text-muted-foreground">{t("bde.lastBrokerRead")}: {fmt(s.lastBrokerReadAt)}{s.failureAt ? ` · ${t("bde.lastFailure")}: ${fmt(s.failureAt)}` : ""}</p>
            <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
              <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t("bde.lastSync")}</dt><dd className="mono text-foreground" data-testid="text-bde-last-sync">{fmt(s.lastCycleAt)}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t("bde.activated")}</dt><dd className="mono text-foreground">{fmt(s.activatedAt)}</dd></div>
            </dl>
          </div>

          <div className="flex flex-wrap gap-2">
            {startPolicy.showStart && <button type="button" disabled={!canStart || consent} onClick={() => setConsent(true)} data-testid="button-bde-start" className="rounded-md bg-primary px-4 py-2 text-xs font-bold text-primary-foreground disabled:opacity-40">{ctl.isPending && ctl.variables?.data.action === "start" ? (canResumeData ? t("bde.resuming") : t("bde.starting")) : (canResumeData ? t("bde.resume") : t("bde.start"))}</button>}
            <button type="button" disabled={!canStop} onClick={() => run("stop")} data-testid="button-bde-stop" className="rounded-md border border-destructive/50 px-4 py-2 text-xs font-semibold text-foreground disabled:opacity-40">{ctl.isPending && ctl.variables?.data.action === "stop" ? t("bde.stopping") : t("bde.stop")}</button>
          </div>

          {up === "WAIT_DATA" && <p className="text-xs text-muted-foreground" role="status" data-testid="text-bde-resume-help">{t(startPolicy.recovering ? "bde.autoRecoveryHelp" : "bde.resumeHelp")}</p>}

          {consent && startPolicy.canStart && (
            <div className="rounded-md border border-primary/40 bg-primary/10 p-3" role="alertdialog" aria-labelledby="bde-consent-t" data-testid="dialog-bde-consent">
              <h3 id="bde-consent-t" className="eyebrow">{t("bde.consentT")}</h3>
              <label className="mt-2 flex items-start gap-2 text-xs text-foreground">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="checkbox-bde-consent" className="mt-0.5" />
                <span>{t("bde.consentB")}</span>
              </label>
              <div className="mt-3 flex gap-2">
                <button type="button" disabled={!checked || ctl.isPending} onClick={() => run("start")} data-testid="button-bde-confirm" className="rounded-md bg-primary px-4 py-2 text-xs font-bold text-primary-foreground disabled:opacity-40">{t("bde.confirm")}</button>
                <button type="button" disabled={ctl.isPending} onClick={() => { setConsent(false); setChecked(false); }} data-testid="button-bde-cancel" className="rounded-md border border-border px-4 py-2 text-xs font-semibold text-foreground disabled:opacity-40">{t("bde.cancel")}</button>
              </div>
            </div>
          )}
          {msg && <p className="text-xs text-destructive" role="alert" data-testid="text-bde-control-error">{msg}</p>}

          <div data-testid="panel-bde-report">
            <h3 className="eyebrow mb-2">{t("bde.report")}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="rounded-md border border-border bg-background/35 p-3"><p className="eyebrow">{t("bde.closed")}</p><p className="mono mt-1 text-sm text-foreground" data-testid="text-bde-closed">{s.closedTrades}</p></div>
              <div className="rounded-md border border-border bg-background/35 p-3"><p className="eyebrow">{t("bde.net")}</p><p className="mono mt-1 text-sm text-foreground" data-testid="text-bde-net">{num(s.netProfit, s.currency)}</p></div>
            </div>
            {s.orders.length === 0 ? (
              <p className="mt-3 rounded-md bg-secondary/25 p-3 text-xs text-muted-foreground" data-testid="status-bde-empty">{t("bde.noOrders")}</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {s.orders.map((o) => {
                  const isOpen = !!open[o.id];
                  return (
                    <li key={o.id} className="rounded-md border border-border bg-background/35 p-3" data-testid={`row-bde-order-${o.id}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="mono text-[11px] text-foreground">{o.level} · {t(bertoOutcomeKey(o))}</span>
                        <span className="mono text-[11px] text-muted-foreground">{t("bde.net")}: {num(o.netProfit, s.currency)}</span>
                        <button type="button" aria-expanded={isOpen} onClick={() => setOpen((p) => ({ ...p, [o.id]: !p[o.id] }))} data-testid={`button-bde-toggle-${o.id}`} className="rounded-md border border-border px-2 py-1 text-[11px] font-semibold text-foreground">{isOpen ? t("bde.hide") : t("bde.details")}</button>
                      </div>
                      <BertoOrderReason order={o} />
                      {isOpen && (
                        <div className="mt-2 overflow-x-auto" data-testid={`table-bde-fills-${o.id}`}>
                          <p className="mono mb-1 text-[11px] text-muted-foreground">{t("bde.broker")}: {o.brokerOrderId ?? dash} · {t("bde.pos")}: {o.positionId ?? dash} · {t("outcome.recordUpdatedAt")}: {fmt(o.updatedAt)}</p>
                          {o.fills.length === 0 ? <p className="text-xs text-muted-foreground">{t("bde.noFills")}</p> : (
                            <table className="w-full min-w-[640px] text-xs">
                              <thead className="bg-secondary/45 text-muted-foreground"><tr>{(["ticket", "entry", "price", "vol", "profit", "cost", "at"] as const).map((k) => <th key={k} className={th}>{t(`bde.${k}`)}</th>)}</tr></thead>
                              <tbody>
                                {o.fills.map((f) => (
                                  <tr key={f.ticket} className="mono border-t border-border">
                                    <td className="px-2 py-1.5">{f.ticket}</td><td className="px-2 py-1.5">{f.entry}</td><td className="px-2 py-1.5">{num(f.price)}</td><td className="px-2 py-1.5">{num(f.volume)}</td><td className="px-2 py-1.5">{num(f.profit)}</td><td className="px-2 py-1.5">{num(f.commission + f.swap + f.fee)}</td><td className="px-2 py-1.5">{fmt(f.at)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
