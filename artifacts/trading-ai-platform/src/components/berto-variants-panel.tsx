import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetBertoVariantsQueryKey,
  useControlBertoVariant,
  useGetBertoVariants,
} from "@workspace/api-client-react";
import type { BertoVariantInfo, BertoVariantsStatus, controlBertoVariant } from "@workspace/api-client-react";
import { Badge, Notice, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { BertoHistoryComparison } from "@/components/berto-history-comparison";
import { bertoMayShareDemo } from "@/lib/native-demo-sharing";
import { BertoOrderReason, bertoOutcomeKey, bertoOutcomeTone, isBertoReadRecovering, bertoRequestNeedsIntervention } from "./berto-outcome";

type VariantId = Parameters<typeof controlBertoVariant>[0];
const DEFAULT_ID: VariantId = "BERTO_VARIANT_2";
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

export function BertoVariantsPanel({ commandsOnly = false }: { commandsOnly?: boolean } = {}) {
  const { user } = useUser();
  const owner = useRef(user?.id);
  owner.current = user?.id;
  const { locale, t } = useI18n();
  const c = Object.fromEntries(COPY_KEYS.map((k) => [k, t(`bvp.${k}`)])) as Copy;
  const variantLabel = t("bvp.variant");
  const phaseLabel = (phase: string) => isPhase(phase) ? t(`bvp.phase.${phase}`) : phase;
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const qc = useQueryClient();
  const queryKey = [...getGetBertoVariantsQueryKey(), user?.id];
  const q = useGetBertoVariants({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10000, retry: false } });
  const ctl = useControlBertoVariant();
  const [selId, setSelId] = useState<VariantId>(DEFAULT_ID);
  const [deviceId, setDeviceId] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  useEffect(() => { setConfirming(false); setDeviceId(""); setMsg(undefined); }, [user?.id]);

  const date = (v: string | null) => (v ? new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" }).format(new Date(v)) : c.na);
  const money = (v: number | null, cur: string | null) => (v == null ? c.na : `${v.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cur ? ` ${cur}` : ""}`);
  const num = (v: number | null, suf = "") => (v == null ? c.na : `${v.toLocaleString(loc, { maximumFractionDigits: 2 })}${suf}`);

  const run = (action: "verify" | "start" | "stop") => {
    if (!user?.id || (action !== "stop" && q.isError)) return;
    const requestedBy = user.id;
    setMsg(undefined);
    const target = selId;
    ctl.mutate(
      { variantId: target, data: action === "verify" ? { action, deviceId } : { action } },
      {
        onSuccess: (s: BertoVariantsStatus) => {
          if (owner.current !== requestedBy) return;
          qc.setQueryData(queryKey, s);
          void qc.invalidateQueries({ queryKey });
          setMsg({ ok: true, text: c.updated });
          setConfirming(false);
        },
        onError: (e) => { if (owner.current === requestedBy) { setMsg({ ok: false, text: `${c.errPrefix}: ${errText(e).text}` }); setConfirming(false); } },
      },
    );
  };

  const qErr = q.isError ? errText(q.error) : null;
  const s = q.data;
  const all = s ? [s.main, ...s.variants] : [];
  const numOf = (b: BertoVariantInfo) => b.methodNumber ?? (all.indexOf(b) + 1);
  const ordered = [...all].sort((a, b) => numOf(a) - numOf(b));
  const v = s?.variants.find((x) => x.strategyId === selId);
  const others = all.filter((x) => x !== v && x.report.enabled);
  const conflicts = v ? others.filter(o => !bertoMayShareDemo(v, o)) : others;
  const sameAccount = !!(v?.accountId && conflicts.some((o) => o.accountId === v.accountId));
  const sameDevice = !!(v?.deviceId && conflicts.some((o) => o.deviceId === v.deviceId));
  const sid = v?.strategyId ?? "";
  const riskWarns = [sid.includes("USDJPY") && t("bvp2.warnUsdjpy"), sid.includes("FADE") && t("bvp2.warnFade"), sid.includes("STRADDLE") && t("bvp2.warnStraddle")].filter(Boolean) as string[];
  const isGuide = !!v && v.strategyId !== "BERTO_VARIANT_2";
  const pick = (id: string) => { setSelId(id as VariantId); setDeviceId(""); setConfirming(false); setMsg(undefined); };
  const startablePhase = v?.report.phase === "READY_DEMO" || v?.report.phase === "PAUSED";
  const canStart = !!(v && !q.isError && !v.report.enabled && startablePhase && v.deviceId && v.connectionVerifiedAt && !sameAccount && !sameDevice && !ctl.isPending);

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
                <Badge tone={bertoOutcomeTone(o)}>{t(bertoOutcomeKey(o))}</Badge>
              </div>
              <p className="mt-1 text-muted-foreground">{o.fills.length} {c.fills} · {money(o.netProfit, b.report.currency)}</p>
              <BertoOrderReason order={o} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <section className="my-5 panel min-w-0 max-w-full break-words p-5 md:p-6" aria-labelledby="bvp-title" data-testid="panel-berto-variants">
      <SectionLabel aside={<span className="flex min-w-0 flex-wrap items-center justify-end gap-2"><Badge tone="amber">DEMO</Badge><Badge tone="neutral">{c.live}</Badge><InfoButton title={t("bvp2.title")} testId="button-info-berto-variants"><p>{t("bvp2.info")}</p></InfoButton></span>}>
        <span id="bvp-title">{t("bvp2.title")}</span>
      </SectionLabel>
      <p className="mt-2 text-xs text-muted-foreground">{t("bvp2.sub")}</p>

      {q.isLoading && <div className="mt-4 space-y-2" aria-busy="true" data-testid="status-variants-loading"><p className="text-xs text-muted-foreground">{c.loading}</p><div className="skeleton h-28" /></div>}
      {qErr && (
        <div className="mt-4" role="alert" data-testid="status-variants-error">
          <Notice tone={bertoRequestNeedsIntervention(q.error) ? "negative" : "amber"}><span>{qErr.status === 403 ? c.forbidden : t("outcome.recovering")} <span className="mono">{qErr.text}</span></span></Notice>
          <button type="button" onClick={() => void q.refetch()} className="mt-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary/50" data-testid="button-variants-retry">{c.retry}</button>
        </div>
      )}

      {s && (
        <div className="mt-5 space-y-4">
          <div role="tablist" aria-label={t("bvp2.choose")} className="flex flex-wrap gap-2" data-testid="tabs-variant-methods">
            {ordered.map((b) => {
              const isMain = b === s.main;
              const active = !isMain && b.strategyId === selId;
              return (
                <button key={b.strategyId} type="button" role="tab" aria-selected={active} disabled={isMain} title={isMain ? t("bvp2.mainCtl") : b.label}
                  onClick={() => pick(b.strategyId)} data-testid={`tab-variant-${b.strategyId}`}
                  className={`flex min-w-0 items-center gap-2 rounded-md border px-3 py-1.5 text-xs transition-colors ${active ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:border-primary/50"} ${isMain ? "cursor-default opacity-70" : ""}`}>
                  <span className="mono font-bold">{numOf(b)}</span>
                  <span className="truncate font-semibold">{b.symbol ?? b.label}</span>
                  <span className={`h-1.5 w-1.5 rounded-full ${isBertoReadRecovering(b.report) ? "bg-primary" : b.report.error ? "bg-destructive" : b.report.enabled ? "bg-positive" : "bg-muted-foreground/40"}`} aria-hidden="true" />
                </button>
              );
            })}
          </div>
          {!commandsOnly && <div>
            <div className="mb-2 flex items-center gap-2"><h3 className="eyebrow">{t("bvp2.compareTitle")}</h3><InfoButton title={t("bvp2.compareTitle")} testId="button-info-variant-compare"><p>{t("bvp2.compareInfo")}</p></InfoButton></div>
            <div className="max-w-full overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[56rem] text-left text-[11px]" data-testid="table-variant-compare">
                <thead className="bg-secondary/45 text-muted-foreground"><tr>
                  {[t("bvp2.method"), t("bvp2.status"), c.risk, c.closed, c.net, c.ret, c.dd, c.pf, c.costs, c.period, c.currency].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}
                </tr></thead>
                <tbody>
                  {ordered.map((b) => {
                    const cur = b.report.currency; const m = b.metrics;
                    return (
                      <tr key={b.strategyId} className={`border-t border-border ${b.strategyId === selId ? "bg-primary/5" : ""}`} data-testid={`row-variant-compare-${b.strategyId}`}>
                        <td className="px-2 py-2"><span className="mono font-bold text-foreground">{numOf(b)}</span> <span className="text-foreground">{b.label}</span>{b.symbol && <span className="mono block text-[10px] text-muted-foreground">{b.symbol}</span>}</td>
                        <td className="px-2 py-2"><Badge tone={isBertoReadRecovering(b.report) ? "amber" : b.report.error ? "negative" : b.report.enabled ? "positive" : "neutral"}>{isBertoReadRecovering(b.report) ? t("outcome.recovering") : phaseLabel(b.report.phase)}</Badge></td>
                        <td className="mono px-2 py-2">{b.settings.riskPercent}%{b.riskBasis === "LEVEL_GROUP" && <span className="block text-[10px] text-muted-foreground">{t("bvp2.basis.LEVEL_GROUP")}</span>}</td>
                        <td className="mono px-2 py-2">{m.closedTrades}</td>
                        <td className="mono px-2 py-2">{money(m.netProfit, null)}</td>
                        <td className="mono px-2 py-2">{num(m.netReturnPct, "%")}</td>
                        <td className="mono px-2 py-2">{num(m.maxDrawdownPct, "%")}</td>
                        <td className="mono px-2 py-2">{num(m.profitFactor)}</td>
                        <td className="mono px-2 py-2">{money(m.totalCosts, null)}</td>
                        <td className="mono px-2 py-2 text-[10px]">{m.from || m.to ? `${date(m.from)} → ${date(m.to)}` : c.na}</td>
                        <td className="mono px-2 py-2">{cur ?? c.na}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground" data-testid="text-variant-period-note">{t("bvp2.periodNote")} {c.noVerdict} ({t(`bvp.verdict.${s.verdict}`)}) · {s.minimumClosedTradesForReview} {c.minTrades}.</p>
          </div>}
        {!commandsOnly && <BertoHistoryComparison status={s} />}
        <div className={commandsOnly ? "min-w-0" : "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]"}>
          {!commandsOnly && <div className="min-w-0 space-y-4">
            {!v && <Notice tone="amber"><span>{t("bvp2.noVariant")}</span></Notice>}
            {v && (
              <div className="min-w-0 rounded-md border border-border bg-background/35 p-3 text-xs" data-testid="panel-variant-guide">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="eyebrow">{t("bvp2.rules")}</h3>{v.guideVersion && <span className="mono text-[10px] text-muted-foreground">{t("bvp2.guide")} {v.guideVersion}</span>}</div>
                <dl className="mt-2 space-y-1 text-[11px]">
                  {([[t("bvp2.symbol"), v.symbol], [c.risk, `${v.settings.riskPercent}%${v.riskBasis ? ` · ${t(`bvp2.basis.${v.riskBasis}`)}` : ""}`], [t("bvp2.stopRule"), v.stopRule], [t("bvp2.trailRule"), v.trailingRule], [t("bvp2.exitRule"), v.exitRule]] as [string, string | undefined][]).map(([k, val]) => (
                    <div key={k} className="flex min-w-0 justify-between gap-3"><dt className="shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 break-words text-right text-foreground">{val ?? c.na}</dd></div>
                  ))}
                </dl>
                {v.riskBasis === "LEVEL_GROUP" && <p className="mt-2 text-[11px] text-primary">{t("bvp2.groupNote")}</p>}
                {!!v.guideRules?.length && <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-muted-foreground">{v.guideRules.map((r, i) => <li key={i} data-testid={`text-variant-rule-${i}`}>{r}</li>)}</ul>}
              </div>
            )}
            {isGuide ? <p className="text-[11px] text-muted-foreground">{t("bvp2.guideOnly")}</p> : <>
            <h3 className="eyebrow">{t("bvp2.breakoutSettings")}</h3>
            <div className="min-w-0 max-w-full rounded-md border border-border">
              <table className="w-full table-fixed break-words text-left text-xs" data-testid="table-variant-settings">
                <thead className="bg-secondary/45 text-muted-foreground">
                  <tr><th className="w-[40%] px-2 py-2 sm:px-3">{c.compare}</th><th className="px-2 py-2 sm:px-3">{c.main} <span className="block text-[10px]">({s.main.settingsLocked ? c.locked : c.editable})</span></th><th className="px-2 py-2 sm:px-3">{v ? `${numOf(v)} · ${v.label}` : variantLabel} <span className="block text-[10px]">({v?.settingsLocked ? c.locked : c.editable})</span></th></tr>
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
            </>}

            <div>
              <div className="mb-2 flex items-center gap-2"><h3 className="eyebrow">{c.metrics}</h3><InfoButton title={c.metrics} testId="button-info-variant-metrics"><p>{c.metricsInfo}</p></InfoButton></div>
              <div className="grid gap-3 md:grid-cols-2">
                {[s.main, ...(v ? [v] : [])].map((b, i) => (
                  <div key={b.strategyId} className="min-w-0 rounded-md border border-border bg-background/35 p-3" data-testid={`card-variant-metrics-${b.strategyId}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold text-foreground">{numOf(b)} · {i === 0 ? c.main : b.label}</span><Badge tone={b.report.enabled ? "positive" : "neutral"}>{phaseLabel(b.report.phase)}</Badge></div>
                    <dl className="mt-2 space-y-1 text-[11px]">
                      {metricRows(b).map(([k, val]) => <div key={k} className="flex min-w-0 justify-between gap-2"><dt className="min-w-0 text-muted-foreground">{k}</dt><dd className={`mono min-w-0 max-w-[60%] text-right ${val === c.na ? "text-muted-foreground italic" : "text-foreground"}`}>{val}</dd></div>)}
                    </dl>
                    <Orders b={b} id={b.strategyId} />
                  </div>
                ))}
              </div>
            </div>
          </div>}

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
                       <select id="bvp-device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} disabled={q.isError || ctl.isPending || v.report.enabled} data-testid="select-variant-device" className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground">
                        <option value="">{c.choose}</option>
                        {s.devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.displayName}{d.online ? "" : ` (${c.offline})`}</option>)}
                      </select>
                       <button type="button" disabled={q.isError || !deviceId || ctl.isPending || v.report.enabled} onClick={() => run("verify")} data-testid="button-variant-verify" className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary/50 disabled:opacity-40">{ctl.isPending ? c.working : c.verify}</button>
                    </div>
                  )}
                </li>
                <li className="rounded-md border border-border bg-background/40 p-3">
                  <div className="flex justify-between"><span className="font-semibold text-foreground">{c.s3}</span><Badge tone={v.report.enabled ? "positive" : "neutral"}>{v.report.enabled ? c.enabled : c.disabled}</Badge></div>
                  <p className="mt-1 text-[11px] text-muted-foreground">{c.phase}: <span className="mono">{phaseLabel(v.report.phase)}</span>{v.report.activatedAt ? ` · ${c.activated} ${date(v.report.activatedAt)}` : ""}</p>
                  {v.report.message && <div className="mt-1 flex min-w-0 items-start gap-2 text-[11px] text-muted-foreground"><p className="min-w-0 flex-1">{isPhase(v.report.phase) ? t(`bvp.message.${v.report.phase}`) : v.report.message}</p><InfoButton title={t("bvp.technicalInfo")} testId="button-info-variant-native-message"><p className="break-words">{v.report.message}</p></InfoButton></div>}
                  {v.report.error && <div className={`mt-1 flex items-start gap-2 text-[11px] ${isBertoReadRecovering(v.report) ? "text-amber" : "text-destructive"}`} data-testid="text-variant-native-error"><span className="font-semibold">{t(isBertoReadRecovering(v.report) ? "outcome.recovering" : "bvp2.failure")}</span><InfoButton title={t("bsp.technical")} testId="variant-failure-info"><p className="break-words">{v.report.error}</p></InfoButton></div>}
                  {sameAccount && <div className="mt-2"><Notice tone="negative"><span>{t("bvp2.conflictAccount")}: {others.filter((o) => o.accountId === v.accountId).map((o) => `${numOf(o)} ${o.label}`).join(", ")}</span></Notice></div>}
                  {sameDevice && <div className="mt-2"><Notice tone="negative"><span>{t("bvp2.conflictDevice")}: {others.filter((o) => o.deviceId === v.deviceId).map((o) => `${numOf(o)} ${o.label}`).join(", ")}</span></Notice></div>}
                  {!v.connectionVerifiedAt && <p className="mt-2 text-[11px] text-muted-foreground">{c.startNeed}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!v.report.enabled && <button type="button" disabled={!canStart} onClick={() => setConfirming(true)} data-testid="button-variant-start" className="rounded-md bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40">{c.start}</button>}
                    {(v.deviceId || v.report.enabled) && <button type="button" disabled={ctl.isPending} onClick={() => run("stop")} data-testid="button-variant-pause" className="rounded-md border border-destructive/50 px-3 py-1.5 text-xs font-semibold text-destructive disabled:opacity-40">{ctl.isPending ? c.working : t("bvp2.stop")}</button>}
                  </div>
                </li>
              </ol>
              {confirming && (
                <div role="alertdialog" aria-labelledby="bvp-confirm" className="rounded-md border border-primary/50 bg-background p-3" data-testid="dialog-variant-start">
                  <p id="bvp-confirm" className="text-xs font-bold text-foreground">{c.confirmTitle}</p>
                  <p className="mt-1 text-[11px] text-foreground"><span className="mono font-bold">{numOf(v)}</span> {v.label}{v.symbol ? ` · ${v.symbol}` : ""} · {c.risk} {v.settings.riskPercent}%{v.riskBasis ? ` ${t(`bvp2.basis.${v.riskBasis}`)}` : ""}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">{t("bvp2.confirmBody")}</p>
                  {riskWarns.map((w) => <p key={w} className="mt-1 text-[11px] text-destructive">{w}</p>)}
                  <p className="mt-1 text-[11px] text-muted-foreground">{t("bvp2.stopAvail")}</p>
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
        </div>
      )}
    </section>
  );
}
