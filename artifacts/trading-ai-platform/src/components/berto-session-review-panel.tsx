import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { ScanSearch } from "lucide-react";
import { getGetBertoDemoExecutionQueryKey, useGetBertoDemoExecution, useReviewBertoDemoSession } from "@workspace/api-client-react";
import type { BertoDemoReview, BertoDemoStatus } from "@workspace/api-client-react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { BertoReviewFeedback, reviewFeedback } from "./berto-review-feedback";

function errText(e: unknown, fallback: string) {
  const o = e as { data?: { error?: unknown; message?: unknown } | null; message?: string } | null;
  const d = o?.data;
  if (d && typeof d.error === "string") return d.error;
  if (d && typeof d.message === "string") return d.message;
  return o?.message || fallback;
}

export function BertoSessionReviewPanel() {
  const { t, locale } = useI18n();
  const { user } = useUser();
  const qc = useQueryClient();
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const queryKey = [...getGetBertoDemoExecutionQueryKey(), user?.id];
  const q = useGetBertoDemoExecution({ query: { queryKey, enabled: !!user?.id, refetchInterval: 5000, retry: false } });
  const m = useReviewBertoDemoSession();
  const currentUser = useRef(user?.id);
  currentUser.current = user?.id;
  const [local, setLocal] = useState<{ owner: string; review: BertoDemoReview }>();
  const [msg, setMsg] = useState<string>();
  const [saved, setSaved] = useState(false);

  useEffect(() => { setLocal(undefined); setMsg(undefined); setSaved(false); m.reset(); }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const localReview = local?.owner === user?.id ? local?.review : undefined;
  const remote = q.data?.sessionReview;
  const r = !localReview || (remote && Date.parse(remote.reviewedAt) >= Date.parse(localReview.reviewedAt))
    ? remote : localReview;
  const fmt = (v: string | null | undefined) => !v || Number.isNaN(Date.parse(v)) ? "—" : new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "medium" }).format(new Date(v));
  const num = (v: number | null | undefined) => v === null || v === undefined || !Number.isFinite(v) ? "—" : new Intl.NumberFormat(loc, { maximumFractionDigits: 5 }).format(v);
  const feedback = reviewFeedback(q.data?.phase,
    msg ?? q.data?.error ?? (q.isError ? errText(q.error, t("bsr.error")) : undefined),
    q.isError || !!q.data?.error);
  useEffect(() => {
    if (feedback.waitKey && msg && !feedback.error) setMsg(undefined);
  }, [feedback.waitKey, feedback.error, msg]);

  const run = () => {
    if (m.isPending || !user?.id || feedback.waitKey) return;
    const uid = user.id;
    setMsg(undefined); setSaved(false);
    m.mutate(undefined, {
      onSuccess: (data) => {
        if (currentUser.current !== uid) return;
        setLocal({ owner: uid, review: data }); setSaved(true);
        qc.setQueryData<BertoDemoStatus>([...getGetBertoDemoExecutionQueryKey(), uid], (old) => old ? { ...old, sessionReview: data } : old);
        void qc.invalidateQueries({ queryKey: getGetBertoDemoExecutionQueryKey() });
      },
      onError: (e) => { if (currentUser.current === uid) setMsg(errText(e, t("bsr.error"))); },
    });
  };

  const valid = !!r && r.complete && r.parameterCompatible;
  const row = "flex justify-between gap-2";

  return (
    <section className="my-5 panel p-5 md:p-6" aria-labelledby="bsr-title" data-testid="panel-berto-session-review">
      <SectionLabel aside={<span className="flex items-center gap-2"><Badge tone="neutral">{t("bsr.badge")}</Badge>
        <InfoButton title={t("bsr.diagT")} testId="button-info-bsr-diag"><p>{t("bsr.diag1")}</p><p>{t("bsr.diag2")}</p><p>{t("bsr.diag3")}</p></InfoButton></span>}>
        <span id="bsr-title">{t("bsr.title")}</span>
      </SectionLabel>

      {!user?.id ? <p className="mt-4 rounded-md bg-secondary/25 p-3 text-xs text-muted-foreground" data-testid="status-bsr-signin">{t("bsr.signin")}</p> : <>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={run} disabled={m.isPending || !!feedback.waitKey} aria-busy={m.isPending} data-testid="button-bsr-run"
            className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-xs font-bold text-primary-foreground disabled:opacity-40">
            <ScanSearch size={14} aria-hidden="true" />{m.isPending ? t("bsr.running") : t("bsr.run")}
          </button>
          <InfoButton title={t("bsr.whyT")} testId="button-info-bsr-why"><p>{t("bsr.why1")}</p><p>{t("bsr.why2")}</p><p>{t("bsr.why3")}</p></InfoButton>
          {saved && !msg && <span className="text-xs text-muted-foreground" aria-live="polite" data-testid="text-bsr-saved">{t("bsr.saved")}</span>}
        </div>
        <BertoReviewFeedback waiting={feedback.waitKey ? t(feedback.waitKey) : undefined} error={feedback.error} />
        {q.isLoading && !r && <div className="skeleton mt-4 h-16" aria-busy="true" />}

        {!q.isLoading && !r && <p className="mt-4 rounded-md border border-dashed border-border bg-secondary/20 p-3 text-xs text-muted-foreground" data-testid="status-bsr-empty">{t("bsr.none")}</p>}

        {r && <div className="mt-4 space-y-3" aria-live="polite" data-testid="status-bsr-review">
          {!valid && <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-foreground" role="status" data-testid="text-bsr-invalid">{t("bsr.invalid")}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-md border border-border bg-background/35 p-3">
              <p className="eyebrow">{t("bsr.params")}</p>
              <div className="mt-2"><Badge tone={r.parameterCompatible ? "positive" : "negative"}>{r.parameterCompatible ? t("bsr.paramsOk") : t("bsr.paramsKo")}</Badge></div>
              <p className="mt-2 text-[11px] text-muted-foreground">{t("bsr.paramsNote")}</p>
              {r.parameterErrors.length > 0 && <ul className="mt-2 list-disc pl-4 text-xs text-destructive" data-testid="list-bsr-param-errors">{r.parameterErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
            </div>
            <div className="rounded-md border border-border bg-background/35 p-3">
              <p className="eyebrow">{t("bsr.history")} · {r.source}</p>
              <div className="mt-2"><Badge tone={r.complete ? "positive" : "amber"}>{r.complete ? t("bsr.complete") : t("bsr.incomplete")}</Badge></div>
              <dl className="mt-2 space-y-1 text-xs">
                <div className={row}><dt className="text-muted-foreground">{t("bsr.coverage")}</dt><dd className="mono" data-testid="text-bsr-coverage">{r.receivedCandles} / {r.expectedCandles}</dd></div>
                <div className={row}><dt className="text-muted-foreground">{t("bsr.range")}</dt><dd className="mono">{num(r.nativeLow)} / {num(r.nativeHigh)}</dd></div>
                <div className={row}><dt className="text-muted-foreground">{t("bsr.last")}</dt><dd className="mono">{fmt(r.lastNativeCandle)}</dd></div>
              </dl>
            </div>
          </div>
          <dl className="grid gap-2 rounded-md bg-secondary/25 p-3 text-xs sm:grid-cols-3">
            <div className={row}><dt className="text-muted-foreground">{t("bsr.session")}</dt><dd className="mono" data-testid="text-bsr-session">{r.sessionDate}</dd></div>
            <div className={row}><dt className="text-muted-foreground">{t("bsr.reviewed")}</dt><dd className="mono">{fmt(r.reviewedAt)}</dd></div>
            <div className={row}><dt className="text-muted-foreground">{t("bsr.direction")}</dt><dd className="mono">{r.direction || "—"}</dd></div>
          </dl>
          <div>
            <h3 className="eyebrow mb-2">{t("bsr.levels")}</h3>
            {r.levels.length === 0 ? <p className="text-xs text-muted-foreground">{t("bsr.noLevels")}</p> :
              <ul className="space-y-2">{r.levels.map((l, i) => {
                const det = !valid || l.detectedSignal === null ? { tone: "neutral" as const, k: "bsr.unknown" as const } : l.detectedSignal ? { tone: "positive" as const, k: "bsr.detected" as const } : { tone: "neutral" as const, k: "bsr.notDetected" as const };
                return <li key={`${l.price}-${i}`} className="rounded-md border border-border bg-background/35 p-3" data-testid={`row-bsr-level-${i}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="mono text-sm text-foreground">{num(l.price)}</span>
                    <span className="flex flex-wrap gap-1.5">
                      <Badge tone={det.tone}>{t(det.k)}</Badge>
                      {valid && l.discrepancy !== null && <Badge tone={l.discrepancy ? "amber" : "positive"}>{l.discrepancy ? t("bsr.discrepancy") : t("bsr.match")}</Badge>}
                    </span>
                  </div>
                  <p className="mono mt-1 text-[11px] text-muted-foreground">{t("bsr.touch")}: {fmt(l.firstTouchAt)} · {t("bsr.hist")}: {l.replayState} · {t("bsr.runtime")}: {l.runtimeState}</p>
                </li>;
              })}</ul>}
          </div>
        </div>}
      </>}
    </section>
  );
}
