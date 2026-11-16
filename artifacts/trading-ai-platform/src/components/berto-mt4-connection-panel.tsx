import React from "react";
import { useEffect, useRef } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { Cable, RefreshCw } from "lucide-react";
import {
  getGetBertoMt4ConnectionQueryKey,
  useCheckBertoMt4Connection,
  useGetBertoMt4Connection,
  type BertoMt4Execution,
} from "@workspace/api-client-react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";

type Translate = (key: string) => string;

export function getBertoMt4ConnectionViewState(
  report: BertoMt4Execution | undefined,
  now: number,
  loading: boolean,
  error: boolean,
  t: Translate,
) {
  const observedMs = report?.observedAt ? Date.parse(report.observedAt) : NaN;
  const age = now - observedMs;
  const fresh = Number.isFinite(observedMs) && age >= -1_000 && age <= 30_000;
  const verified = report?.status === "READY" && fresh;
  const stale = report?.status === "READY" && !fresh;
  const tone: "negative" | "positive" | "neutral" | "amber" =
    error ? "negative" : verified ? "positive" : loading ? "neutral" : "amber";
  const stateLabel = loading
    ? t("axi.sLoading")
    : error
      ? t("mt4conn.error")
      : verified
        ? t("mt4conn.connected")
        : stale
          ? t("lab.mt4.STALE")
          : t("mt4conn.unverified");
  const reasonText = stale
    ? t("lab.mt4.STALE")
    : report?.status === "READY"
      ? t(report.reason === "COSTS_MISSING" ? "lab.mt4.COSTS_MISSING" : "lab.mt4.VERIFIED")
      : report?.reason
        ? t(`lab.mt4.${report.reason}`)
        : undefined;

  return {
    fresh,
    verified,
    stale,
    tone,
    stateLabel,
    reasonText,
    observedAt: Number.isFinite(observedMs) ? report?.observedAt ?? null : null,
    showReport: verified && !error && report?.status === "READY",
  };
}

export function BertoMt4ConnectionStatus({
  report,
  now,
  loading,
  checking,
  error,
  onCheck,
  t,
  formatDate,
  formatMoney,
}: {
  report?: BertoMt4Execution;
  now: number;
  loading: boolean;
  checking: boolean;
  error?: boolean;
  onCheck: () => void;
  t: Translate;
  formatDate: (value: string | null) => string;
  formatMoney: (value: number | null, currency: string | null) => string;
}) {
  const state = getBertoMt4ConnectionViewState(report, now, loading, !!error, t);
  const row = "flex justify-between gap-2";

  return (
    <section className="my-5 panel p-5 md:p-6" aria-labelledby="mt4conn-title"
      data-testid="panel-mt4-connection-check">
      <SectionLabel aside={<span className="flex items-center gap-2">
        <Badge tone="teal">{t("cmp.native")}</Badge>
        <Badge tone="neutral">BERTO 10 · MT4</Badge>
        <InfoButton title={t("mt4conn.title")} testId="button-info-mt4-connection">
          <p>{t("mt4conn.scope")}</p>
        </InfoButton>
      </span>}>
        <span id="mt4conn-title">{t("mt4conn.title")}</span>
      </SectionLabel>
      {!report && loading && <div className="skeleton mt-4 h-16" aria-busy="true" />}
      {!loading && !report && !error && (
        <p className="mt-4 rounded-md border border-dashed border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
          {t("mt4conn.signin")}
        </p>
      )}
      {error && <p className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs"
        role="alert" data-testid="text-mt4-connection-error">{t("mt4conn.error")}</p>}
      {(report || loading) && (
        <div className="mt-4 rounded-md border border-border bg-secondary/25 p-3" aria-live="polite"
          data-testid="status-mt4-connection">
          <Badge tone={state.tone}>{state.stateLabel}</Badge>
          {state.reasonText && <p className="mt-2 text-xs text-muted-foreground" data-testid="text-mt4-connection-reason">{state.reasonText}</p>}
          <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
            <div className={row}>
              <dt className="text-muted-foreground">{t("mt4conn.observed")}</dt>
              <dd className="mono text-right" data-testid="text-mt4-connection-observed">
                {formatDate(state.observedAt)}
              </dd>
            </div>
            <div className={row}>
              <dt className="text-muted-foreground">{t("mt4conn.open")}</dt>
              <dd className="mono" data-testid="text-mt4-connection-open">{state.showReport && report?.status === "READY" ? report.openPositions : "—"}</dd>
            </div>
            <div className={row}>
              <dt className="text-muted-foreground">{t("mt4conn.closed")}</dt>
              <dd className="mono" data-testid="text-mt4-connection-closed">{state.showReport && report?.status === "READY" ? report.closedTrades : "—"}</dd>
            </div>
            <div className={row}>
              <dt className="text-muted-foreground">{t("lab.mt4.net")}</dt>
              <dd className="mono text-right" data-testid="text-mt4-connection-net">
                {state.showReport && report?.status === "READY" ? formatMoney(report.netProfit, report.currency) : "—"}
              </dd>
            </div>
          </dl>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={onCheck} disabled={checking || loading}
          aria-busy={checking} data-testid="button-mt4-connection-check"
          className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-xs font-bold text-primary-foreground disabled:opacity-40">
          {checking ? <RefreshCw size={14} className="animate-spin" aria-hidden="true" /> :
            <Cable size={14} aria-hidden="true" />}
          {checking ? t("mt4conn.running") : t("mt4conn.run")}
        </button>
        <p className="text-[11px] text-muted-foreground">{t("mt4conn.scope")}</p>
      </div>
    </section>
  );
}

export function BertoMt4ConnectionPanel() {
  const { t, locale } = useI18n();
  const { user } = useUser();
  const queryClient = useQueryClient();
  const key = [...getGetBertoMt4ConnectionQueryKey(), user?.id];
  const query = useGetBertoMt4Connection({
    query: { queryKey: key, enabled: !!user?.id, refetchInterval: 30_000, staleTime: 0, retry: false },
  });
  const check = useCheckBertoMt4Connection();
  const owner = useRef(user?.id);
  owner.current = user?.id;

  useEffect(() => { check.reset(); }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const formatDate = (value: string | null) => {
    if (!value || !Number.isFinite(Date.parse(value))) return "—";
    return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "it-IT",
      { dateStyle: "medium", timeStyle: "medium" }).format(new Date(value));
  };
  const formatMoney = (value: number | null, currency: string | null) => {
    if (value === null || !Number.isFinite(value)) return "—";
    const amount = new Intl.NumberFormat(locale === "en" ? "en-GB" : "it-IT",
      { maximumFractionDigits: 2 }).format(value);
    return currency ? `${amount} ${currency}` : amount;
  };
  const runCheck = () => {
    if (!user?.id || check.isPending) return;
    const requestedBy = user.id;
    check.mutate(undefined, {
      onSuccess: report => {
        if (owner.current === requestedBy) queryClient.setQueryData(key, report);
      },
    });
  };

  return <BertoMt4ConnectionStatus
    report={query.data}
    now={Date.now()}
    loading={query.isLoading}
    checking={check.isPending}
    error={query.isError || check.isError}
    onCheck={runCheck}
    t={t}
    formatDate={formatDate}
    formatMoney={formatMoney}
  />;
}
