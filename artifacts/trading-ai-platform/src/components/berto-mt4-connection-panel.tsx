import React from "react";
import { useEffect, useRef, useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { Cable, RefreshCw } from "lucide-react";
import {
  getGetBertoMt4ConnectionQueryKey,
  useCheckBertoMt4Connection,
  useGetBertoMt4Connection,
  type BertoMt4Execution,
} from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";
import { Badge, Notice } from "@/components/common";
import { BertoVerificationCard } from "./berto-verification-card";
import { isBridgeEvidenceFresh, mt4NativeReadEvidence } from "@/lib/bridge-evidence";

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
  checkSucceeded = false,
  error,
  onCheck,
  t,
  formatDate,
  formatMoney,
  nativeOnly = false,
  compact = false,
}: {
  report?: BertoMt4Execution;
  now: number;
  loading: boolean;
  checking: boolean;
  checkSucceeded?: boolean;
  error?: boolean;
  onCheck: () => void;
  t: Translate;
  formatDate: (value: string | null) => string;
  formatMoney: (value: number | null, currency: string | null) => string;
  nativeOnly?: boolean;
  compact?: boolean;
}) {
  const state = getBertoMt4ConnectionViewState(report, now, loading, !!error, t);
  const info = <p>{t("mt4conn.scope")}</p>;
  const button = <button type="button" onClick={onCheck} disabled={checking || loading}
    aria-busy={checking} data-testid="button-mt4-connection-check"
    className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-xs font-bold text-primary-foreground disabled:opacity-40">
    {checking ? <RefreshCw size={14} className="animate-spin" aria-hidden="true" /> :
      <Cable size={14} aria-hidden="true" />}
    {checking ? t("mt4conn.running") : t("mt4conn.run")}
  </button>;
  const metric = (label: string, value: React.ReactNode, testId?: string) => (
    <div className="rounded-md border border-border bg-background/35 p-3">
      <dt className="eyebrow">{label}</dt>
      <dd className="mono mt-2 text-sm text-foreground" data-testid={testId}>{value}</dd>
    </div>
  );
  const ready = state.showReport && report?.status === "READY";

  if (compact || nativeOnly) {
    const diagnostics = report?.diagnostics;
    const evidence = mt4NativeReadEvidence(diagnostics, now);
    const marketStatus = evidence.market === "VERIFIED" && !evidence.candles
      ? "NOT_CHECKED" : evidence.market;
    const statusTone = (value: string) => value === "VERIFIED" ? "positive"
      : value === "UNAVAILABLE" ? "negative" : "amber";
    const checkedAt = diagnostics?.checkedAt ?? state.observedAt;
    const statusRow = (label: string, value: string, group: "account" | "market", testId: string) => <div className="flex items-center justify-between gap-3 text-xs" data-testid={testId}>
      <span>{label}</span><Badge tone={statusTone(value)}>{value === "VERIFIED" ? t("mt5Read.passed") : value === "NOT_CHECKED" ? t("mt5Read.notVerified") : t(`bridgeEvidence.${group}.${value}`)}</Badge>
    </div>;
    return <div className="mt-4 rounded-md border border-border p-4" data-testid="mt4-read-verification">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold text-foreground">{t("mt4conn.nativeTitle")}</p>
        <button type="button" onClick={onCheck} disabled={checking || loading}
          aria-busy={checking} data-testid="button-mt4-connection-check"
          className="inline-flex items-center gap-2 rounded-md border border-primary/40 px-3 py-2 text-xs font-semibold text-primary disabled:opacity-50">
          <RefreshCw size={14} className={checking ? "animate-spin" : ""} aria-hidden="true" />
          {t(checking ? "mt4Read.running" : "mt4Read.run")}
        </button>
      </div>
      {loading && <p className="mt-3 text-xs text-muted-foreground">{t("mt5Read.loading")}</p>}
      {error && <p role="alert" className="mt-3 text-xs text-destructive">{t("mt4conn.error")}</p>}
      {!loading && !error && !report && <p className="mt-3 text-xs text-muted-foreground">{t("mt4Read.empty")}</p>}
      {report && !error && <div className="mt-4 space-y-3" data-testid="mt4-native-read-report">
        <div className="space-y-3">
          {statusRow(t("mt4Read.account"), evidence.account, "account", "mt4-account-status")}
          {statusRow(t("mt4Read.candles"), marketStatus, "market", "mt4-candles-status")}
        </div>
        <p className="text-xs text-muted-foreground">{t("bridgeEvidence.candleAt")}: {formatDate(diagnostics?.latestCandleAt ?? null)}</p>
        <p className="text-xs text-muted-foreground">{t("mt5Read.checkedAt")}: {formatDate(checkedAt)}</p>
        {!evidence.current && diagnostics && <p role="status" className="text-xs text-amber-400">{t("bridgeEvidence.expired")}</p>}
        {checkSucceeded && !checking && (!diagnostics || evidence.current) && <p role="status" className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs text-foreground" data-testid="text-mt4-check-complete">{t("mt4conn.checkComplete")}</p>}
        {state.reasonText && !diagnostics && <p className="text-xs text-muted-foreground">{state.reasonText}</p>}
        <details className="rounded-md border border-border p-3" data-testid="mt4-read-details">
          <summary className="cursor-pointer text-xs font-semibold">{t("mt5Read.details")}</summary>
          <div className="mt-3 space-y-3">
            {diagnostics && <>
              <p className="text-xs text-muted-foreground">{t("bridgeEvidence.mapping")}: {t(`bridgeEvidence.mapping.${diagnostics.mapping}`)}</p>
              <p className="text-xs text-muted-foreground">{t("bridgeEvidence.bridge")}: {t(`bridgeEvidence.bridge.${evidence.bridge}`)}</p>
              <p className="text-xs text-muted-foreground">{t("bridgeEvidence.heartbeat")}: {formatDate(diagnostics.heartbeatAt)}</p>
              <p className="text-xs text-muted-foreground">{t("bridgeEvidence.accountAt")}: {formatDate(diagnostics.accountObservedAt)}</p>
              <p className="text-xs text-muted-foreground">{t("bridgeEvidence.quoteAt")}: {formatDate(diagnostics.quoteAt)}</p>
              <p className="text-xs text-muted-foreground">{t("bridgeEvidence.source")}: {diagnostics.source} · US500 · {diagnostics.brokerSymbol ?? "—"}</p>
            </>}
            <Notice>{t("mt4conn.scope")}</Notice>
          </div>
        </details>
      </div>}
      {checkSucceeded && !checking && !error && !report && <p role="status" className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-3 text-xs text-foreground" data-testid="text-mt4-check-complete">{t("mt4conn.checkComplete")}</p>}
    </div>;
  }

  return <BertoVerificationCard
    title={t(nativeOnly ? "mt4conn.nativeTitle" : "mt4conn.title")}
    titleId="mt4conn-title"
    bot={nativeOnly ? "MT4 · AXI DEMO" : "BERTO 10 / 11 · MT4"}
    status={state.stateLabel}
    tone={state.tone}
    description={error ? undefined : state.reasonText ?? (compact ? undefined : t("mt4conn.scope"))}
    checkedAt={formatDate(state.observedAt)}
    infoTitle={t("mt4conn.title")}
    infoTestId="button-info-mt4-connection"
    info={info}
    action={button}
    helper={compact ? undefined : <p>{t("mt4conn.scope")}</p>}
    testId="panel-mt4-connection-check"
    statusTestId="status-mt4-connection"
    descriptionTestId={state.reasonText ? "text-mt4-connection-reason" : undefined}
    checkedAtTestId="text-mt4-connection-observed"
  >
    {report?.diagnostics && !error && (() => {
      const d = report.diagnostics;
      const current = isBridgeEvidenceFresh(d.checkedAt, now, 30_000);
      const key = (group: string, value: string) => t(`bridgeEvidence.${group}.${value}`);
      const bridge = current ? d.bridge : "UNKNOWN";
      const account = current ? d.account : "NOT_CHECKED";
      const market = current && isBridgeEvidenceFresh(d.quoteAt, now, 10_000) ? d.market : "NOT_CHECKED";
      if (compact) return <dl className="grid gap-2 text-xs sm:grid-cols-2" data-testid="mt4-source-diagnostics">
        {metric(t("bridgeEvidence.account"), key("account", account))}
        {metric(t("bridgeEvidence.accountAt"), formatDate(d.accountObservedAt))}
        {metric(t("bridgeEvidence.market"), key("market", market))}
        {metric(t("bridgeEvidence.candleAt"), formatDate(d.latestCandleAt))}
      </dl>;
      return <dl className="grid gap-2 text-xs sm:grid-cols-2" data-testid="mt4-source-diagnostics">
        {metric(t("bridgeEvidence.mapping"), key("mapping", d.mapping))}
        {metric(t("bridgeEvidence.bridge"), key("bridge", bridge))}
        {metric(t("bridgeEvidence.heartbeat"), formatDate(d.heartbeatAt))}
        {metric(t("bridgeEvidence.account"), key("account", account))}
        {metric(t("bridgeEvidence.accountAt"), formatDate(d.accountObservedAt))}
        {metric(t("bridgeEvidence.market"), key("market", market))}
        {metric(t("bridgeEvidence.quoteAt"), formatDate(d.quoteAt))}
        {metric(t("bridgeEvidence.candleAt"), formatDate(d.latestCandleAt))}
        {metric(t("bridgeEvidence.source"), `mt4-terminal · US500 · ${d.brokerSymbol ?? "—"}`)}
      </dl>;
    })()}
    {!compact && <p className="text-xs text-muted-foreground">{t(nativeOnly ? "bridgeEvidence.nativeDistinction" : "bridgeEvidence.distinction")}</p>}
    {!report && loading && <div className="skeleton h-16" aria-busy="true" />}
    {!loading && !report && !error && (
      <p className="rounded-md border border-dashed border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
        {t("mt4conn.signin")}
      </p>
    )}
    {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs"
      role="alert" data-testid="text-mt4-connection-error">{t("mt4conn.error")}</p>}
    {!compact && (report || loading) && <p className="text-xs font-semibold text-muted-foreground">{t('mt4conn.reportScope')}</p>}
    {!compact && (report || loading) && <dl className="grid gap-2 text-xs sm:grid-cols-2">
      {metric(t("mt4conn.open"), ready && report ? report.openPositions : "—", "text-mt4-connection-open")}
      {metric(t("mt4conn.closed"), ready && report ? report.closedTrades : "—", "text-mt4-connection-closed")}
      {metric(t("lab.mt4.net"), ready && report ? formatMoney(report.netProfit, report.currency) : "—", "text-mt4-connection-net")}
      {metric(t("mt4conn.platform"), "Axi DEMO · MT4")}
    </dl>}
    {checkSucceeded && !checking && !error && <p role="status" className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs text-foreground" data-testid="text-mt4-check-complete">
      {t("mt4conn.checkComplete")}
    </p>}
  </BertoVerificationCard>;
}

export function BertoMt4ConnectionPanel({ nativeOnly = false, compact = false }: { nativeOnly?: boolean; compact?: boolean } = {}) {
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
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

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
    nativeOnly={nativeOnly}
    compact={compact}
    report={query.data}
    now={now}
    loading={query.isLoading}
    checking={check.isPending}
    checkSucceeded={check.isSuccess}
    error={query.isError || check.isError}
    onCheck={runCheck}
    t={t}
    formatDate={formatDate}
    formatMoney={formatMoney}
  />;
}
