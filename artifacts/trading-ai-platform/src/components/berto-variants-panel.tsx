import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetBertoVariantsQueryKey,
  useControlBertoVariant,
  useGetBertoVariants,
} from "@workspace/api-client-react";
import type { BertoVariantInfo, BertoVariantsStatus } from "@workspace/api-client-react";
import { Badge, Notice, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";

const VARIANT_ID = "BERTO_VARIANT_2" as const;
const PHASES = ["NOT_STARTED", "READY_DEMO", "WAIT_DATA", "WAIT_QUOTE", "WAIT_SESSION",
  "WAIT_FIRST_CANDLE", "MONITORING", "PAUSING", "RECONCILING", "PAUSED"] as const;
function isPhase(phase: string): phase is typeof PHASES[number] {
  return (PHASES as readonly string[]).includes(phase);
}

const COPY_KEYS = ["title","sub","info","loading","error","retry","forbidden","compare","main","locked","editable","risk","stop","trail","tp","none","maxLots","range","dist","src","sizingTitle","sizing","riskWarn","metrics","metricsInfo","closed","init","fin","net","ret","dd","cl","pf","costs","period","currency","na","noVerdict","minTrades","setup","steps","s1","s2","s3","readyNote","device","choose","offline","noDevices","verify","verifyInfo","bound","account","verifiedAt","notBound","start","pause","working","sameAccount","startNeed","confirmTitle","confirmBody","confirm","cancel","phase","enabled","disabled","activated","orders","noOrders","fills","level","ticket","updated","errPrefix","live","tpLevel","sameDevice"] as const;
type Copy = Record<(typeof COPY_KEYS)[number], string>;

function errText(e: unknown): { status?: number; text: string } {
  const err = e as { status?: number; message?: string; data?: unknown } | null;
  const data = err?.data as { error?: string; message?: string } | string | null | undefined;
  const detail = typeof data === "string" ? data : data?.error ?? data?.message;
  return { status: err?.status, text: [err?.status ? `HTTP ${err.status}` : null, detail ?? err?.message ?? String(e)].filter(Boolean).join(" · ") };
}

export function BertoVariantsPanel() {
  const { locale, t } = useI18n();
  const c = Object.fromEntries(COPY_KEYS.map((k) => [k, t(`bvp.${k}`)])) as Copy;
  const variantLabel = t("bvp.variant");
  const phaseLabel = (phase: string) => isPhase(phase) ? t(`bvp.phase.${phase}`) : phase;
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const qc = useQueryClient();
  const q = useGetBertoVariants({ query: { queryKey: getGetBertoVariantsQueryKey(), refetchInterval: 15000 } });
  const ctl = useControlBertoVariant();
  const [deviceId, setDeviceId] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();

  const date = (v: string | null) => (v ? new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" }).format(new Date(v)) : c.na);
  const money = (v: number | null, cur: string | null) => (v == null ? c.na : `${v.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cur ? ` ${cur}` : ""}`);
  const num = (v: number | null, suf = "") => (v == null ? c.na : `${v.toLocaleString(loc, { maximumFractionDigits: 2 })}${suf}`);

  const run = (action: "verify" | "start" | "stop") => {
    setMsg(undefined);
    ctl.mutate(
      { variantId: VARIANT_ID, data: action === "verify" ? { action, deviceId } : { action } },
      {
        onSuccess: (s: BertoVariantsStatus) => {
          qc.setQueryData(getGetBertoVariantsQueryKey(), s);
          void qc.invalidateQueries({ queryKey: getGetBertoVariantsQueryKey() });
          setMsg({ ok: true, text: c.updated });
          setConfirming(false);
        },
        onError: (e) => { setMsg({ ok: false, text: `${c.errPrefix}: ${errText(e).text}` }); setConfirming(false); },
      },
    );
  };

  const qErr = q.isError ? errText(q.error) : null;
  const s = q.data;
  const v = s?.variants.find((x) => x.strategyId === VARIANT_ID) ?? s?.variants[0];
  const sameAccount = !!(v?.accountId && s?.main.accountId && v.accountId === s.main.accountId && s.main.report.enabled);
  const sameDevice = !!(v?.deviceId && s?.main.deviceId && v.deviceId === s.main.deviceId && s.main.report.enabled);
  const startablePhase = v?.report.phase === "READY_DEMO" || v?.report.phase === "PAUSED";
  const canStart = !!(v && !v.report.enabled && startablePhase && v.deviceId && v.connectionVerifiedAt && !sameAccount && !sameDevice && !ctl.isPending);

  const settingRows = (m: BertoVariantInfo, x?: BertoVariantInfo): [string, string, string][] => [
    [c.risk, `${m.settings.riskPercent}%`, x ? `${x.settings.riskPercent}%` : c.na],
    [c.stop, String(m.settings.stopPoints), x ? String(x.settings.stopPoints) : c.na],
    [c.trail, String(m.settings.trailingDistancePoints), x ? String(x.settings.trailingDistancePoints) : c.na],
    [c.tp, m.settings.trailingDistancePoints === 0 ? c.tpLevel : c.none, x ? (x.settings.trailingDistancePoints === 0 ? c.tpLevel : c.none) : c.na],
    [c.maxLots, String(m.settings.maximumLots), x ? String(x.settings.maximumLots) : c.na],
    [c.range, String(m.settings.maximumPreviousRangePct), x ? String(x.settings.maximumPreviousRangePct) : c.na],
    [c.dist, String(m.settings.maximumDistanceFromOpenPoints), x ? String(x.settings.maximumDistanceFromOpenPoints) : c.na],
    [c.src, m.settings.dataSource, x ? x.settings.dataSource : c.na],
  ];

  const metricRows = (b: BertoVariantInfo): [string, string][] => {
    const cur = b.report.currency;
    const m = b.metrics;
    return [
      [c.closed, String(m.closedTrades)],
      [c.init, money(m.initialCapital, cur)],
      [c.fin, money(m.finalCapital, cur)],
      [c.net, money(m.netProfit, cur)],
      [c.ret, num(m.netReturnPct, "%")],
      [c.dd, num(m.maxDrawdownPct, "%")],
      [c.cl, num(m.maxConsecutiveLosses)],
      [c.pf, num(m.profitFactor)],
      [c.costs, money(m.totalCosts, cur)],
      [c.period, m.from || m.to ? `${date(m.from)} → ${date(m.to)}` : c.na],
      [c.currency, cur ?? c.na],
    ];
  };

  const Orders = ({ b, id }: { b: BertoVariantInfo; id: string }) => (
    <div className="mt-3">
      <h4 className="eyebrow mb-2">{c.orders}</h4>
      {b.report.orders.length === 0 ? <p className="text-xs text-muted-foreground">{c.noOrders}</p> : (
        <ul className="space-y-1.5">
          {b.report.orders.slice(0, 8).map((o) => (
            <li key={o.id} className="rounded-md bg-secondary/30 px-3 py-2 text-[11px]" data-testid={`row-variant-order-${id}-${o.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="mono text-foreground">{c.level} {o.level} · {c.ticket} {o.brokerOrderId ?? c.na}</span>
                <Badge tone={o.error ? "negative" : "neutral"}>{o.status}</Badge>
              </div>
              <p className="mt-1 text-muted-foreground">{date(o.createdAt)} · {o.fills.length} {c.fills} · {money(o.netProfit, b.report.currency)}</p>
              {o.error && <p className="mt-1 text-destructive">{o.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <section className="my-5 panel min-w-0 max-w-full break-words p-5 md:p-6" aria-labelledby="bvp-title" data-testid="panel-berto-variants">
      <SectionLabel aside={<span className="flex min-w-0 flex-wrap items-center justify-end gap-2"><Badge tone="amber">DEMO</Badge><Badge tone="neutral">{c.live}</Badge><InfoButton title={c.title} testId="button-info-berto-variants"><p>{c.info}</p></InfoButton></span>}>
        <span id="bvp-title">{c.title}</span>
      </SectionLabel>
      <p className="mt-2 text-xs text-muted-foreground">{c.sub}</p>

      {q.isLoading && <div className="mt-4 space-y-2" aria-busy="true" data-testid="status-variants-loading"><p className="text-xs text-muted-foreground">{c.loading}</p><div className="skeleton h-28" /></div>}
      {qErr && (
        <div className="mt-4" role="alert" data-testid="status-variants-error">
          <Notice tone="negative"><span>{qErr.status === 403 ? c.forbidden : c.error} <span className="mono">{qErr.text}</span></span></Notice>
          <button type="button" onClick={() => void q.refetch()} className="mt-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary/50" data-testid="button-variants-retry">{c.retry}</button>
        </div>
      )}

      {s && (
        <div className="mt-5 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <div className="min-w-0 max-w-full rounded-md border border-border">
              <table className="w-full table-fixed break-words text-left text-xs" data-testid="table-variant-settings">
                <thead className="bg-secondary/45 text-muted-foreground">
                  <tr><th className="w-[40%] px-2 py-2 sm:px-3">{c.compare}</th><th className="px-2 py-2 sm:px-3">{c.main} <span className="block text-[10px]">({s.main.settingsLocked ? c.locked : c.editable})</span></th><th className="px-2 py-2 sm:px-3">{variantLabel} <span className="block text-[10px]">({v?.settingsLocked ? c.locked : c.editable})</span></th></tr>
                </thead>
                <tbody>
                  {settingRows(s.main, v).map(([k, a, b]) => (
                     <tr key={k} className="border-t border-border"><td className="px-2 py-2 font-semibold text-foreground sm:px-3">{k}</td><td className="mono px-2 py-2 sm:px-3">{a}</td><td className={`mono px-2 py-2 sm:px-3 ${a !== b ? "text-primary" : ""}`}>{b}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex min-w-0 flex-wrap items-start gap-2 rounded-md border border-border bg-secondary/25 p-3 text-xs">
              <span className="font-semibold text-foreground">{c.sizingTitle}</span>
              <InfoButton title={c.sizingTitle} testId="button-info-variant-sizing"><p>{c.sizing}</p></InfoButton>
              <span className="min-w-0 flex-[1_1_12rem] text-muted-foreground">{c.riskWarn}</span>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2"><h3 className="eyebrow">{c.metrics}</h3><InfoButton title={c.metrics} testId="button-info-variant-metrics"><p>{c.metricsInfo}</p></InfoButton></div>
              <div className="grid gap-3 md:grid-cols-2">
                {[s.main, ...(v ? [v] : [])].map((b, i) => (
                  <div key={b.strategyId} className="min-w-0 rounded-md border border-border bg-background/35 p-3" data-testid={`card-variant-metrics-${b.strategyId}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold text-foreground">{i === 0 ? c.main : variantLabel}</span><Badge tone={b.report.enabled ? "positive" : "neutral"}>{phaseLabel(b.report.phase)}</Badge></div>
                    <dl className="mt-2 space-y-1 text-[11px]">
                      {metricRows(b).map(([k, val]) => <div key={k} className="flex min-w-0 justify-between gap-2"><dt className="min-w-0 text-muted-foreground">{k}</dt><dd className={`mono min-w-0 max-w-[60%] text-right ${val === c.na ? "text-muted-foreground italic" : "text-foreground"}`}>{val}</dd></div>)}
                    </dl>
                    <Orders b={b} id={b.strategyId} />
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground" data-testid="text-variant-verdict">{c.noVerdict} ({t(`bvp.verdict.${s.verdict}`)}) · {s.minimumClosedTradesForReview} {c.minTrades}.</p>
            </div>
          </div>

          <div className="min-w-0 space-y-3 rounded-md border border-primary/30 bg-primary/5 p-4 [&_dd]:min-w-0 [&_dd]:break-words [&_dd]:text-right" data-testid="panel-variant-setup">
            <div className="flex items-center justify-between"><h3 className="eyebrow">{c.setup}</h3><Badge tone="amber">{s.executionMode.replace("_", " ")}</Badge></div>
            <p className="text-[11px] text-muted-foreground">{c.readyNote}</p>
            {!v ? <p className="text-xs text-muted-foreground">{c.na}</p> : <>
              <ol className="space-y-3 text-xs">
                <li className="rounded-md border border-border bg-background/40 p-3"><div className="flex justify-between"><span className="font-semibold text-foreground">{c.s1}</span><Badge tone="positive">OK</Badge></div></li>
                <li className="rounded-md border border-border bg-background/40 p-3">
                  <div className="flex items-center justify-between gap-2"><span className="font-semibold text-foreground">{c.s2}</span><span className="flex items-center gap-1"><Badge tone={v.connectionVerifiedAt ? "positive" : "amber"}>{v.connectionVerifiedAt ? "OK" : "—"}</Badge><InfoButton title={c.verify} testId="button-info-variant-verify"><p>{c.verifyInfo}</p></InfoButton></span></div>
                  {v.deviceId ? (
                    <dl className="mt-2 space-y-1 text-[11px]">
                      <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{c.bound}</dt><dd className="mono text-foreground">{v.displayName ?? v.deviceId}</dd></div>
                      <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{c.account}</dt><dd className="mono text-foreground">{v.accountId ?? c.na}</dd></div>
                      <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{c.verifiedAt}</dt><dd className="mono text-foreground">{date(v.connectionVerifiedAt)}</dd></div>
                    </dl>
                  ) : <p className="mt-2 text-[11px] text-muted-foreground">{c.notBound}</p>}
                  {s.devices.length === 0 ? <p className="mt-2 text-[11px] text-muted-foreground">{c.noDevices}</p> : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <label htmlFor="bvp-device" className="sr-only">{c.device}</label>
                      <select id="bvp-device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} disabled={ctl.isPending || v.report.enabled} data-testid="select-variant-device" className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground">
                        <option value="">{c.choose}</option>
                        {s.devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.displayName}{d.online ? "" : ` (${c.offline})`}</option>)}
                      </select>
                      <button type="button" disabled={!deviceId || ctl.isPending || v.report.enabled} onClick={() => run("verify")} data-testid="button-variant-verify" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary/50 disabled:opacity-40">{ctl.isPending ? c.working : c.verify}</button>
                    </div>
                  )}
                </li>
                <li className="rounded-md border border-border bg-background/40 p-3">
                  <div className="flex justify-between"><span className="font-semibold text-foreground">{c.s3}</span><Badge tone={v.report.enabled ? "positive" : "neutral"}>{v.report.enabled ? c.enabled : c.disabled}</Badge></div>
                  <p className="mt-1 text-[11px] text-muted-foreground">{c.phase}: <span className="mono">{phaseLabel(v.report.phase)}</span>{v.report.activatedAt ? ` · ${c.activated} ${date(v.report.activatedAt)}` : ""}</p>
                  {v.report.message && <div className="mt-1 flex min-w-0 items-start gap-2 text-[11px] text-muted-foreground"><p className="min-w-0 flex-1">{isPhase(v.report.phase) ? t(`bvp.message.${v.report.phase}`) : v.report.message}</p><InfoButton title={t("bvp.technicalInfo")} testId="button-info-variant-native-message"><p className="break-words">{v.report.message}</p></InfoButton></div>}
                  {v.report.error && <p className="mt-1 text-[11px] text-destructive">{v.report.error}</p>}
                  {sameAccount && <div className="mt-2"><Notice tone="negative"><span>{c.sameAccount}</span></Notice></div>}
                  {sameDevice && <div className="mt-2"><Notice tone="negative"><span>{c.sameDevice}</span></Notice></div>}
                  {!v.connectionVerifiedAt && <p className="mt-2 text-[11px] text-muted-foreground">{c.startNeed}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!v.report.enabled && <button type="button" disabled={!canStart} onClick={() => setConfirming(true)} data-testid="button-variant-start" className="rounded-md bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40">{c.start}</button>}
                    {v.deviceId && <button type="button" disabled={ctl.isPending} onClick={() => run("stop")} data-testid="button-variant-pause" className="rounded-md border border-destructive/50 px-3 py-1.5 text-xs font-semibold text-destructive disabled:opacity-40">{ctl.isPending ? c.working : c.pause}</button>}
                  </div>
                </li>
              </ol>
              {confirming && (
                <div role="alertdialog" aria-labelledby="bvp-confirm" className="rounded-md border border-primary/50 bg-background p-3" data-testid="dialog-variant-start">
                  <p id="bvp-confirm" className="text-xs font-bold text-foreground">{c.confirmTitle}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">{c.confirmBody}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={!canStart || ctl.isPending} onClick={() => run("start")} data-testid="button-variant-start-confirm" className="rounded-md bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40">{ctl.isPending ? c.working : c.confirm}</button>
                    <button type="button" onClick={() => setConfirming(false)} data-testid="button-variant-start-cancel" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground">{c.cancel}</button>
                  </div>
                </div>
              )}
            </>}
            {msg && <p role="status" className={`text-xs ${msg.ok ? "text-positive" : "text-destructive"}`} data-testid="text-variant-message">{msg.text}</p>}
          </div>
        </div>
      )}
    </section>
  );
}
