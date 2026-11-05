import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetStrategyOperationalStatusQueryKey,
  useGetStrategyOperationalStatus,
  useSaveBertoSettings,
} from "@workspace/api-client-react";
import type { BertoSettingsInput, OperationalReadinessItem } from "@workspace/api-client-react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { useBertoExecutionLock } from "@/components/berto-demo-execution-panel";

type NumKey = Exclude<keyof BertoSettingsInput, "dataSource">;
const fields: { key: NumKey; step: string }[] = [
  { key: "riskPercent", step: "0.01" },
  { key: "fixedLots", step: "0.01" },
  { key: "maximumLots", step: "0.01" },
  { key: "stopPoints", step: "0.1" },
  { key: "trailingDistancePoints", step: "0.1" },
  { key: "maximumPreviousRangePct", step: "0.01" },
  { key: "maximumDistanceFromOpenPoints", step: "0.1" },
];
const sources = ["YAHOO", "STOOQ", "ALPHA_VANTAGE"] as const;
type Draft = Record<NumKey, string> & { dataSource: string };

const toDraft = (s: BertoSettingsInput): Draft => ({
  riskPercent: String(s.riskPercent), fixedLots: String(s.fixedLots), maximumLots: String(s.maximumLots),
  stopPoints: String(s.stopPoints), trailingDistancePoints: String(s.trailingDistancePoints),
  maximumPreviousRangePct: String(s.maximumPreviousRangePct),
  maximumDistanceFromOpenPoints: String(s.maximumDistanceFromOpenPoints), dataSource: s.dataSource,
});

function Clock({ iso, zone, locale, na, ahead, passed }: { iso: string | null; zone: string; locale: string; na: string; ahead: string; passed: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(id); }, []);
  if (!iso || Number.isNaN(new Date(iso).getTime())) return <span className="mono text-xs text-muted-foreground">{na}</span>;
  const at = new Date(iso).getTime();
  const diff = Math.abs(at - now) / 1000;
  const hms = `${Math.floor(diff / 3600)}h ${String(Math.floor((diff % 3600) / 60)).padStart(2, "0")}m ${String(Math.floor(diff % 60)).padStart(2, "0")}s`;
  const label = new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: "short", timeStyle: "medium" }).format(at);
  return <span className="mono text-xs text-foreground">{label} · <span className="text-muted-foreground">{at >= now ? `${ahead} ${hms}` : `${hms} ${passed}`}</span></span>;
}

function ReadinessList({ items, title, empty, id }: { items: OperationalReadinessItem[]; title: string; empty: string; id: string }) {
  return (
    <div data-testid={id}>
      <h3 className="eyebrow mb-2">{title}</h3>
      {items.length === 0 ? <p className="rounded-md bg-secondary/25 p-3 text-xs text-muted-foreground">{empty}</p> : (
        <ul className="space-y-2">
          {items.map((i) => (
            <li key={i.id} className="rounded-md border border-border bg-background/35 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="mono text-[11px] text-foreground">{i.id.replace(/_/g, " ")}</span>
                <Badge tone={i.state === "VERIFIED" ? "positive" : "amber"}>{i.state}</Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{i.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BertoOperationalPanel({ mode = "native" }: { mode?: "native" | "laboratory" }) {
  const lab = mode === "laboratory";
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const q = useGetStrategyOperationalStatus({
    query: { queryKey: getGetStrategyOperationalStatusQueryKey(), staleTime: 15_000, refetchInterval: 30_000 },
  });
  const save = useSaveBertoSettings();
  const execLocked = useBertoExecutionLock();
  const status = q.data;
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    if (status && !dirtyRef.current) setDraft(toDraft(status.settings));
  }, [status]);

  const problems = useMemo(() => {
    if (!draft) return [];
    const out: string[] = [];
    const n = (k: NumKey) => (draft[k].trim() === "" ? NaN : Number(draft[k]));
    const bad = (k: NumKey, ok: (v: number) => boolean) => { const v = n(k); if (!Number.isFinite(v) || !ok(v)) out.push(t(`bop.${k}`)); };
    bad("riskPercent", (v) => v >= 0 && v <= 2);
    bad("fixedLots", (v) => v > 0 && v <= 50);
    bad("maximumLots", (v) => v > 0 && v <= 50);
    bad("stopPoints", (v) => v > 0);
    bad("trailingDistancePoints", (v) => v >= 0);
    bad("maximumPreviousRangePct", (v) => v >= 0);
    bad("maximumDistanceFromOpenPoints", (v) => v >= 0);
    if (Number(draft.fixedLots) > Number(draft.maximumLots)) out.push(`${t("bop.fixedLots")} > ${t("bop.maximumLots")}`);
    return out;
  }, [draft, t]);

  const edit = (k: keyof Draft, v: string) => { dirtyRef.current = true; setDirty(true); setMsg(undefined); setDraft((d) => (d ? { ...d, [k]: v } : d)); };
  const reset = () => { dirtyRef.current = false; setDirty(false); setMsg(undefined); if (status) setDraft(toDraft(status.settings)); };

  const submit = () => {
    if (!draft || problems.length) return;
    const data = { ...Object.fromEntries(fields.map((f) => [f.key, Number(draft[f.key])])), dataSource: draft.dataSource } as unknown as BertoSettingsInput;
    save.mutate({ data }, {
      onSuccess: () => {
        dirtyRef.current = false; setDirty(false);
        setMsg({ ok: true, text: t("bop.saved") });
        void qc.invalidateQueries({ queryKey: getGetStrategyOperationalStatusQueryKey() });
      },
      onError: () => setMsg({ ok: false, text: t("bop.saveErr") }),
    });
  };

  const locked = !status || q.isError || save.isPending || execLocked;
  const na = t("bop.na");
  const fmt = (v: string | null) => (v ? new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" }).format(new Date(v)) : null);

  return (
    <section className="my-5 panel p-5 md:p-6" aria-labelledby="bop-title" data-testid={lab ? "panel-berto-validation-lab" : "panel-berto-operational"}>
      <SectionLabel aside={<span className="flex items-center gap-2"><Badge tone="amber">{lab ? "SIM" : "DEMO"}</Badge><InfoButton title={lab ? t("bop.labTitle") : t("bop.title")} testId={lab ? "button-info-bop-lab" : "button-info-bop"}>{lab ? <p>{t("bop.labInfo")}</p> : <><p>{t("bop.sub")}</p><p>{t("bop.flags")}</p></>}<p>{t("bop.notVerified")}</p><p>{t("bop.trialNote")} {t("bop.months")}.</p></InfoButton></span>}><span id="bop-title">{lab ? t("bop.labTitle") : t("bop.title")}</span></SectionLabel>

      {q.isLoading && <div className="mt-4 space-y-2" data-testid="status-bop-loading" aria-busy="true"><p className="text-xs text-muted-foreground">{t("bop.loading")}</p><div className="skeleton h-24" /></div>}
      {q.isError && (
        <div className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3" role="alert" data-testid="status-bop-error">
          <p className="text-xs text-foreground">{t("bop.error")}</p>
          <button type="button" onClick={() => void q.refetch()} className="mt-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary/50" data-testid="button-bop-retry">{t("bop.retry")}</button>
        </div>
      )}

      {status && draft && (
        <div className={lab ? "mt-5 grid gap-5" : "mt-5 grid gap-5 xl:grid-cols-[1.3fr_1fr]"}>
          {!lab && <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit(); }} aria-label={t("bop.settings")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="eyebrow">{t("bop.settings")}</h3>
              <span className="text-[11px] text-muted-foreground" data-testid="text-bop-updated">
                {dirty ? <span className="text-amber">{t("bop.dirty")}</span> : status.settingsUpdatedAt ? `${t("bop.updated")}: ${fmt(status.settingsUpdatedAt)}` : t("bop.never")}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map((f) => (
                <div key={f.key} className="block rounded-md border border-border bg-secondary/25 p-3">
                  <div className="flex items-center justify-between gap-2"><label htmlFor={`bop-f-${f.key}`} className="text-xs font-semibold text-foreground">{t(`bop.${f.key}`)}</label><InfoButton title={t(`bop.${f.key}`)} testId={`button-info-bop-field-${f.key}`}><p>{t(`bop.${f.key}H` as "bop.riskPercentH")}</p></InfoButton></div>
                  <input id={`bop-f-${f.key}`} type="number" inputMode="decimal" step={f.step} min={0} value={draft[f.key]} disabled={locked}
                    onChange={(e) => edit(f.key, e.target.value)} data-testid={`input-bop-${f.key}`}
                    className="mono mt-2 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground disabled:opacity-50" />
                </div>
              ))}
              <div className="block rounded-md border border-border bg-secondary/25 p-3">
                <div className="flex items-center justify-between gap-2"><label htmlFor="bop-f-dataSource" className="text-xs font-semibold text-foreground">{t("bop.dataSource")}</label><InfoButton title={t("bop.dataSource")} testId="button-info-bop-field-dataSource"><p>{t("bop.dataSourceH")}</p></InfoButton></div>
                <select id="bop-f-dataSource" value={draft.dataSource} disabled={locked} onChange={(e) => edit("dataSource", e.target.value)} data-testid="select-bop-dataSource"
                  className="mono mt-2 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground disabled:opacity-50">
                  {sources.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
                </select>
              </div>
            </div>
            {execLocked && <p className="text-xs text-amber" role="status" data-testid="text-bop-exec-locked">{t("bde.locked")}</p>}
            {problems.length > 0 && <p className="text-xs text-destructive" role="alert" data-testid="text-bop-invalid">{t("bop.invalid")}{problems.join(", ")}</p>}
            {msg && <p className={`text-xs ${msg.ok ? "text-positive" : "text-destructive"}`} role="status" data-testid="text-bop-message">{msg.text}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={locked || problems.length > 0 || !dirty} data-testid="button-bop-save"
                className="rounded-md bg-primary px-4 py-2 text-xs font-bold text-primary-foreground disabled:opacity-40">{save.isPending ? t("bop.saving") : t("bop.save")}</button>
              <button type="button" disabled={!dirty || save.isPending} onClick={reset} data-testid="button-bop-reset"
                className="rounded-md border border-border px-4 py-2 text-xs font-semibold text-foreground disabled:opacity-40">{t("bop.discard")}</button>
            </div>
          </form>}

          <div className="space-y-4">
            {!lab && <div className="rounded-md border border-border bg-secondary/25 p-3" data-testid="panel-bop-session">
              <div className="flex items-center justify-between"><h3 className="eyebrow">{t("bop.session")}</h3><Badge tone="amber">{status.session.kind.replace("_", " ")}</Badge></div>
              <p className="mono mt-2 text-[11px] text-muted-foreground">{status.session.date}</p>
              {([["open", status.session.openAt], ["exit", status.session.forcedExitAt]] as const).map(([k, iso]) => (
                <div key={k} className="mt-3">
                  <p className="text-xs font-semibold text-foreground">{t(`bop.${k}`)}</p>
                  <p className="mt-1"><span className="eyebrow mr-2">{t("bop.rome")}</span><Clock iso={iso} zone="Europe/Rome" locale={loc} na={na} ahead={t("bop.countdown")} passed={t("bop.passed")} /></p>
                  <p className="mt-1"><span className="eyebrow mr-2">{t("bop.ny")}</span><Clock iso={iso} zone="America/New_York" locale={loc} na={na} ahead={t("bop.countdown")} passed={t("bop.passed")} /></p>
                </div>
              ))}
            </div>}
            {lab && <div className="rounded-md border border-border bg-secondary/25 p-3" data-testid="panel-bop-trial">
              <div className="flex items-center justify-between"><h3 className="eyebrow">{t("bop.trial")}</h3>
                <Badge tone={status.trial.durationSatisfied ? "positive" : "amber"}>{status.trial.durationSatisfied ? t("bop.durOk") : t("bop.durNo")}</Badge></div>
              <dl className="mt-2 space-y-1 text-xs">
                <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t("bop.started")}</dt><dd className="mono text-foreground">{fmt(status.trial.startedAt) ?? t("bop.notStarted")}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t("bop.review")}</dt><dd className="mono text-foreground">{fmt(status.trial.earliestReviewAt) ?? na}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t("bop.trades")}</dt><dd className="mono text-foreground" data-testid="text-bop-trades">{status.trial.verifiedClosedTrades}</dd></div>
              </dl>
              <p className="mt-2 text-[11px] text-muted-foreground">{t("bop.liveAuth")}</p>
            </div>}
          </div>

          {lab && <div className="grid gap-4 md:grid-cols-2 xl:col-span-2">
            <ReadinessList id="list-bop-berto" title={t("bop.berto")} items={status.readiness} empty={t("bop.empty")} />
            <ReadinessList id="list-bop-five" title={t("bop.five")} items={status.fiveBrainsReadiness} empty={t("bop.empty")} />
          </div>}

          <div className="rounded-md border border-border bg-secondary/25 p-3 xl:col-span-2" data-testid="panel-bop-window-metrics">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="eyebrow">{t("bop.windowMetricsTitle")}</h3>
              {status.windowMetrics && <span className="mono text-[11px] text-muted-foreground">
                {t("bop.windowMetricsMeasured")}: {fmt(status.windowMetrics.measuredAt)}
              </span>}
            </div>
            {status.windowMetrics ? (
              <>
                <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  {([
                    ["bop.windowAttempted", status.windowMetrics.attempted],
                    ["bop.windowEvaluated", status.windowMetrics.evaluated],
                    ["bop.windowWaiting", status.windowMetrics.waitingForData],
                    ["bop.windowFailed", status.windowMetrics.evaluationFailed],
                    ["bop.windowUnresolved", status.windowMetrics.unresolved],
                    ["bop.windowDisabled", status.windowMetrics.disabled],
                    ["bop.windowUnclassified", status.windowMetrics.unclassified],
                  ] as const).map(([label, value]) => (
                    <div key={label} className="rounded-md border border-border bg-background/35 p-2">
                      <dt className="text-muted-foreground">{t(label)}</dt>
                      <dd className="mono mt-1 text-base font-semibold text-foreground">{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
                  {t("bop.windowMetricsScope")}
                </p>
                {status.windowMetrics.attempted === 0 && (
                  <p className="mt-2 text-xs text-muted-foreground">{t("bop.windowMetricsEmpty")}</p>
                )}
              </>
            ) : (
              <p className="mt-2 text-xs text-amber" role="status">{t("bop.windowMetricsUnavailable")}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
