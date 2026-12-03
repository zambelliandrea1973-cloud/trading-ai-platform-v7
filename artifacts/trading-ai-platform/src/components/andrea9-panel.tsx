import { useState } from "react";
import { useObservationClock } from "@/hooks/use-observation-clock";
import { BotDataHealth } from "./bot-data-health";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetAndrea9QueryKey, useGetAndrea9, useControlAndrea9, useCheckAndrea9ResearchArchive,
  type Andrea9ArchiveCheckResponse, type BertoSimulationComparison } from "@workspace/api-client-react";
import { Badge, Notice } from "./common";
import { useI18n } from "@/lib/i18n";
import { InfoButton } from "@/components/info-button";
import { aggregateMarketStatus, BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus, unavailableBotReport } from "@/components/berto-card-status";
import { ComparisonStandardMetrics } from "@/components/comparison-standard-metrics";
import { ManualCloseButton } from "@/components/manual-close-button";
import { BotCapitalMetrics } from "./bot-capital-metrics";
import { BotRiskDisclosure } from "./bot-risk-disclosure";
import { Andrea9LearningInfo } from "./andrea9-learning-info";
import type { BotCapitalUsage } from "@workspace/api-client-react";
import { botCardAppearance, financialTone, linkTone } from "./bot-card-appearance";
import { staleFields } from "./comparison-standard-metrics";
import { useMetricRetentionGroup } from "@/hooks/use-metric-retention";
import { isSourceCurrent, metricValue, retentionScope } from "@/lib/metric-retention";
import { ComparisonMarketLine } from "./comparison-market-line";
import { OpenPositionMarket } from "./open-position-market";

export function Andrea9Panel({ selected = false, onSelect, marketSessions = [], capitalUsage }: {
  selected?: boolean;
  onSelect?: () => void;
  marketSessions?: BertoSimulationComparison["marketSessions"];
  capitalUsage?: BotCapitalUsage;
} = {}) {
  const { user } = useUser(), { t, locale } = useI18n(), qc = useQueryClient();
  const queryKey = [...getGetAndrea9QueryKey(), user?.id];
  const q = useGetAndrea9({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10000, retry: false } });
  const ctl = useControlAndrea9(), archiveCheck = useCheckAndrea9ResearchArchive();
  const [error, setError] = useState<string>();
  const [archiveResult, setArchiveResult] = useState<Andrea9ArchiveCheckResponse>();
  const [archiveError, setArchiveError] = useState<string>();
  const r = q.isError && q.data
    ? unavailableBotReport(q.data, t("botHealth.reportUnavailable")) : q.data;
  const now = useObservationClock();
  const language = locale === "it" ? "it-IT" : "en-GB";
  const date = (v: string | null | undefined) => v ? new Date(v).toLocaleString(language, { timeZone: "Europe/Rome" }) : "—";
  const marketLine = (symbol: "US500" | "US100", number: 1 | 6, marketId: "US500" | "NASDAQ") => {
    const market = marketSessions.find((item) => item.number === number && item.marketId === marketId);
    const state = market?.status ?? "UNKNOWN";
    const tx = (key: string, fallback?: string) => (t as (value: string) => string)(key) ?? fallback ?? key;
    return <ComparisonMarketLine key={symbol} symbol={symbol === "US100" ? "USTECH" : symbol}
      status={state} checkedAt={market?.checkedAt} tx={tx} f={f}
      testId={`status-market-andrea9-${symbol}`} />;
  };
  const stale = !!r?.enabled && (!r.lastCycleAt || Date.now() - Date.parse(r.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const hasPosition = !!r?.position;
  const a9MarketStatus = aggregateMarketStatus([
    marketSessions.find((item) => item.number === 1 && item.marketId === "US500")?.status,
    marketSessions.find((item) => item.number === 6 && item.marketId === "NASDAQ")?.status,
  ]);
  const stateInput = {
    dataHealth: r?.dataHealth, now,
    phase: r?.phase === "WAIT_SIGNAL" ? "MONITORING" : r?.phase ?? "NOT_STARTED",
    enabled: r?.enabled ?? false, stale, hasOpen: hasPosition, marketStatus: a9MarketStatus,
  };
  const cardStatus = bertoCardStatus(stateInput);
  const statusLabel = !r ? "—" : t(bertoCardLabelKey(stateInput) as Parameters<typeof t>[0]);
  const change = async (action: "start" | "pause" | "close") => {
    setError(undefined);
    try {
      const result = await ctl.mutateAsync({ data: { action } });
      qc.setQueryData(queryKey, result);
      await qc.invalidateQueries({ queryKey: getGetAndrea9QueryKey() });
    } catch (e) {
      const err = e as { data?: { error?: string }; message?: string };
      setError(err.data?.error ?? err.message ?? t("a9.error"));
    }
  };
  const checkArchive = async () => {
    setArchiveError(undefined);
    try { setArchiveResult(await archiveCheck.mutateAsync()); }
    catch { setArchiveError(t("a9.researchArchiveCheckError")); }
  };
  // Presentation-only retention of last verified marks (never used for trading).
  const pos = r?.position as Record<string, unknown> | null | undefined;
  const posEpoch = pos ? ["id", "symbol", "side", "entry", "openedAt"].map((k) => String(pos[k] ?? "?")).join("/") : "flat";
  const markAt = r?.dataHealth?.lastVerifiedAt ?? r?.lastMarkedAt ?? null;
  // No server portfolio/reset identity: memory-only retention for the current scope, never persisted.
  const a9Scope = r ? retentionScope(user?.id, "STATISTICAL_MEAN_REVERSION_V1", "PAPER", [r.initialCapital, r.currency]) : null;
  const markCurrent = !hasPosition ? !q.isError : isSourceCurrent(markAt, now, { blocked: q.isError || !!r?.dataHealth?.cause });
  const rv = useMetricRetentionGroup(user?.id, { a9: { scope: a9Scope, receivedAt: q.dataUpdatedAt, samples: {
    equity: { value: r?.equity, at: markAt, epoch: posEpoch, current: markCurrent },
    openPnl: { value: hasPosition ? r?.openPnl : null, at: markAt, epoch: posEpoch, current: markCurrent },
  } } }).a9 ?? {};
  const a9Equity = metricValue(rv, "equity");
  const totalPnl = a9Equity != null && r ? a9Equity - r.initialCapital : null;
  const totalPct = totalPnl != null && r?.initialCapital ? totalPnl / r.initialCapital * 100 : null;
  const openPnl = r ? (hasPosition ? metricValue(rv, "openPnl") : 0) : null;
  const look = botCardAppearance(
    financialTone({ totalPnl, noVerifiedTrades: !r || r.phase === "NOT_STARTED" || (r.closedTrades === 0 && !hasPosition) }),
    linkTone(stateInput, { readFailed: q.isError }));
  const positionRisk = r?.position && typeof r.position.riskAmount === "number" ? r.position.riskAmount : null;
  const riskAtStop = r ? (hasPosition ? positionRisk : 0) : null;
  const f = {
    money: (v: number | null, cur?: string | null) => v == null ? "—"
      : `${v.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur ?? r?.currency ?? "EUR"}`,
    num: (v: number | null, suffix = "") => v == null ? "—"
      : `${v.toLocaleString(language, { maximumFractionDigits: 2 })}${suffix ? ` ${suffix}` : ""}`,
    date,
  };
  const forecast = r?.diagnostics?.positionForecast && typeof r.diagnostics.positionForecast === "object"
    ? r.diagnostics.positionForecast as Record<string, unknown> : null;
  const forecastNumber = (key: string) => typeof forecast?.[key] === "number" && Number.isFinite(forecast[key])
    ? forecast[key] as number : null;
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100";
  return <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${look.className} ${selected ? "ring-1 ring-foreground/40" : ""}`}
    data-session-state={cardStatus.state} {...look.data} data-selected={selected || undefined} data-testid="card-compare-andrea9" data-panel-testid="panel-andrea9">
    <button type="button" onClick={onSelect} aria-pressed={selected}
      className={`comparison-card-head flex items-start justify-between gap-1 text-left ${selected ? "rounded-sm ring-1 ring-foreground/40" : ""}`}
      data-testid="button-compare-select-andrea9">
      <div className="min-w-0"><h3 className="mono text-sm font-bold uppercase text-foreground">ANDREA9</h3><p className="truncate text-[10px] text-muted-foreground">{t("a9.subtitle")}</p></div>
      <Badge tone="teal">{t("cmp.virtual")}</Badge>
    </button>
    <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${cardStatus.text}`} title={statusLabel} data-testid="status-compare-andrea9">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cardStatus.dot}`} /><span>{statusLabel}</span>
    </p>
    <div className="comparison-card-rules">
      <Andrea9LearningInfo diagnostics={r?.diagnostics} />
      {hasPosition && <InfoButton title={t("a9.forecast.title")} label={t("a9.forecast.button")}
        testId="button-info-andrea9-position-forecast">
        <p>{t("a9.forecast.disclaimer")}</p>
        {forecast?.status === "READY" ? <>
          <p><strong>{t("a9.forecast.analogCount")}:</strong> {f.num(forecastNumber("analogCount"))}
            {" · "}{t("a9.forecast.horizon")}: {f.num(forecastNumber("horizonBars"))} H1</p>
          <p><strong>{t("a9.forecast.stop")}:</strong> {f.num(forecastNumber("stopPct"), "%")}
            {" · "}<strong>{t("a9.forecast.target")}:</strong> {f.num(forecastNumber("targetPct"), "%")}
            {" · "}<strong>{t("a9.forecast.openAtHorizon")}:</strong> {f.num(forecastNumber("horizonPct"), "%")}</p>
          <p><strong>{t("a9.forecast.mean")}:</strong> {f.money(forecastNumber("meanNetProfit"), r?.currency)}
            {" · "}{t("a9.forecast.meanR")}: {f.num(forecastNumber("meanNetR"), "R")}</p>
          <p><strong>{t("a9.forecast.range")}:</strong> {f.money(forecastNumber("p10NetProfit"), r?.currency)}
            {" / "}{f.money(forecastNumber("medianNetProfit"), r?.currency)}
            {" / "}{f.money(forecastNumber("p90NetProfit"), r?.currency)}</p>
          <p><strong>{t("a9.forecast.meanMfe")}:</strong> {f.num(forecastNumber("meanMfeR"), "R")}
            {" · "}<strong>{t("a9.forecast.meanMae")}:</strong> {f.num(forecastNumber("meanMaeR"), "R")}
            {" · "}<strong>{t("a9.forecast.meanGiveback")}:</strong> {f.num(forecastNumber("meanGivebackR"), "R")}</p>
          <p><strong>{t("a9.forecast.period")}:</strong> {date(typeof forecast.lookbackStart === "string" ? forecast.lookbackStart : null)}
            {" – "}{date(typeof forecast.lookbackEnd === "string" ? forecast.lookbackEnd : null)}</p>
        </> : <p>{typeof forecast?.reason === "string" ? forecast.reason : t("a9.forecast.unavailable")}</p>}
        {typeof forecast?.generatedAt === "string" && <p>{t("a9.forecast.updated")}: {date(forecast.generatedAt)}</p>}
      </InfoButton>}
      <InfoButton title={`${t("bsp.rules")} — Andrea9`} label={t("bsp.rules")} testId="button-info-andrea9-rules">
        <p>{t("a9.rules")}</p>
        <p className="mt-2 text-amber">{t("a9.research")}</p>
        <p className="mt-2">{t("a9.executionInfo")}</p>
      </InfoButton>
      {r && <InfoButton title={t("a9.researchTitle")} testId="button-info-andrea9-research">
        <p className="font-semibold text-amber">{t(`a9.researchStatus.${r.research.status}` as Parameters<typeof t>[0])}</p>
        <p>{t(`a9.researchReason.${r.research.reason}` as Parameters<typeof t>[0])}</p>
        <p><strong>{t("a9.researchPeriod")}:</strong> {r.research.actualPeriodStart && r.research.actualPeriodEnd
          ? `${date(r.research.actualPeriodStart)} – ${date(r.research.actualPeriodEnd)}`
          : t("a9.researchNoPeriod")}</p>
        <p><strong>{t("a9.researchData")}:</strong> {r.research.verifiedCandles == null
          ? t("a9.researchNoDataset") : f.num(r.research.verifiedCandles)}</p>
        <div><strong>{t("a9.researchSnapshots")}:</strong>
          {r.research.recentFeedSnapshots.map((snapshot) => <p key={snapshot.strategySymbol} className="ml-2">
            {snapshot.strategySymbol} → {snapshot.verifiedBrokerSymbol ?? snapshot.requiredBrokerSymbol}
            {" · "}{t(`a9.researchSnapshotStatus.${snapshot.status}` as Parameters<typeof t>[0])}
            {snapshot.h1Candles != null && snapshot.h4Candles != null
              ? <> · H1 {f.num(snapshot.h1Candles)} ({date(snapshot.h1Start)} – {date(snapshot.h1End)})
                · H4 {f.num(snapshot.h4Candles)} ({date(snapshot.h4Start)} – {date(snapshot.h4End)})</>
              : null}
            {snapshot.observedAt ? <> · {t("a9.researchObservedAt")} {date(snapshot.observedAt)}</> : null}
          </p>)}
        </div>
        <p><strong>{t("a9.researchRequirements")}:</strong> {r.research.minimumHistoryYears} {t("a9.researchYears")},
          {" "}{r.research.nativeTimeframes.join(" / ")} · {t(`a9.researchSource.${r.research.source}` as Parameters<typeof t>[0])}</p>
        <div><strong>{t("a9.researchContracts")}:</strong>
          {r.research.contracts.map((contract) => <p key={contract.strategySymbol} className="ml-2">
            {contract.strategySymbol} → {contract.verifiedBrokerSymbol ?? `${contract.requiredBrokerSymbol} · ${t("a9.notVerified")}`}
          </p>)}
        </div>
        <p><strong>{t("a9.researchWalkForward")}:</strong> {t(`a9.researchStatus.${r.research.walkForward.status}` as Parameters<typeof t>[0])};
          {" "}{r.research.walkForward.trainingMonths}M train / {r.research.walkForward.testMonths}M test,
          {" "}{t("a9.researchPurge")} {r.research.walkForward.purgeHoldingBars} H1.</p>
        <p><strong>{t("a9.researchBaseline")}:</strong> {r.research.walkForward.baseline}</p>
        <p><strong>{t("a9.researchCosts")}:</strong> {t("a9.researchCostEstimate")} · €{f.num(r.research.costs.commissionPerLotPerSide)}/lot/{t("a9.researchSide")},
          {" "}{f.num(r.research.costs.slippageAtrPerSide)} ATR/{t("a9.researchSide")}, {r.research.costs.swapReserveDays} {t("a9.researchDays")} × {f.num(r.research.costs.negativeSwapUnitsPerDay)} {t("a9.researchUnitsPerDay")}.</p>
        <p><strong>{t("a9.researchMetrics")}:</strong> {t("a9.researchNotCalculated")}</p>
        <div className="space-y-2 rounded border border-border p-2">
          <p>{t("a9.researchArchiveCheckNote")}</p>
          <button type="button" onClick={checkArchive} disabled={archiveCheck.isPending}
            className="min-h-9 rounded border border-primary/50 px-3 py-1 text-xs font-semibold text-foreground disabled:opacity-50"
            data-testid="andrea9-research-archive-check">
            {archiveCheck.isPending ? t("a9.researchArchiveChecking") : t("a9.researchArchiveCheck")}
          </button>
          {archiveError && <p role="alert" className="text-negative">{archiveError}</p>}
          {archiveResult && <>
            <p><strong>{t("a9.researchArchiveStatus")}:</strong> {t(`a9.researchArchiveStatus.${archiveResult.status}` as Parameters<typeof t>[0])}</p>
            <p>{t("a9.researchArchiveRequested")}: {date(archiveResult.requestedFrom)} – {date(archiveResult.requestedTo)}</p>
            {archiveResult.series.map((series) => <p key={`${series.strategySymbol}-${series.timeframe}`}>
              {series.strategySymbol} → {series.verifiedBrokerSymbol ?? series.requiredBrokerSymbol} · {series.timeframe} · {t(`a9.researchArchiveSeries.${series.status}` as Parameters<typeof t>[0])}
              {series.candleCount != null
                ? <> · {f.num(series.candleCount)} · {date(series.actualStart)} – {date(series.actualEnd)}</>
                : null}
            </p>)}
          </>}
        </div>
        {r.research.limitations.map((limitation) => <p key={limitation}>• {t(`a9.researchLimitation.${limitation}` as Parameters<typeof t>[0])}</p>)}
      </InfoButton>}
    </div>
    <div className="comparison-card-markets">{marketLine("US500", 1, "US500")}{marketLine("US100", 6, "NASDAQ")}</div>
    <OpenPositionMarket testId="position-market-andrea9" lastKnown={q.isError}
      positions={r ? pos ? [{ symbol: typeof pos.symbol === "string" ? pos.symbol : null,
        side: typeof pos.side === "string" ? pos.side : null }] : [] : null} />
    <div className="comparison-card-body" data-testid="body-compare-andrea9">
      <BotDataHealth input={stateInput} tx={(key, fallback) => t(key as Parameters<typeof t>[0]) ?? fallback ?? key}
        f={{ ...f, date }} scope={a9Scope} receivedAt={q.dataUpdatedAt} />
    <BotCapitalMetrics report={capitalUsage} openPositions={r ? (hasPosition ? 1 : 0) : null}
      retainScope={a9Scope} readFailed={q.isError} receivedAt={q.dataUpdatedAt}
      capital={r?.initialCapital} currency={r?.currency} tx={(k, fb) => (t as (key: string) => string)(k) ?? fb ?? k}
      f={f} testId="capital-andrea9" />
    <ComparisonStandardMetrics totalPnl={totalPnl} totalPct={totalPct} openPnl={openPnl}
      riskAtStop={riskAtStop} equity={a9Equity} capital={r?.initialCapital ?? null}
      stale={staleFields(rv, { equity: "equity", "open-pnl": "openPnl" }, {
        pnl: { value: totalPnl, from: "equity" }, pct: { value: totalPct, from: "equity" } })}
      closedTrades={r?.closedTrades ?? null} currency={r?.currency} notStarted={r?.phase === "NOT_STARTED"}
      tx={t} f={f} testIdPrefix="text-andrea9" showRiskAtStop={false} />
    <BotRiskDisclosure riskAtStop={riskAtStop} capital={r?.initialCapital ?? null}
      currency={r?.currency} tx={t} f={f} testId="risk-controls-andrea9">
      <p className="text-[10px] text-muted-foreground">{t("a9.riskCap")}</p>
    </BotRiskDisclosure>
    <p className="mt-1 text-[10px] text-muted-foreground">{t("cmp.lastCycle")}: {f.date(r?.lastCycleAt ?? null)}</p>
    {q.isError && <Notice tone="amber">{t("a9.error")}</Notice>}
    {q.isLoading && !r && <p className="mt-1 text-[10px] text-muted-foreground">{t("a9.loading")}</p>}
    {error && <p className="mt-2 text-xs text-negative" role="alert">{error}</p>}
    </div>
    <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
      {hasPosition && <ManualCloseButton testId="andrea9-close-position" pending={ctl.isPending}
        closing={r?.phase === "CLOSING"} className={`${btn} border border-destructive/50 text-destructive`}
        actionLabel={t("bsp.closePosition")} closingLabel={t("bsp.closing")}
        title={t("bsp.closeDialogTitle")} description={t("bsp.closePaperBody")}
        confirmLabel={t("bsp.confirmClose")} cancelLabel={t("bsp.cancel")}
        onConfirm={() => { void change("close"); }} />}
      <button className={`${btn} bg-primary text-primary-foreground`} onClick={() => change("start")}
        disabled={ctl.isPending || !r || r.enabled || r.phase === "CLOSING"} data-testid="andrea9-start">{t("a9.start")}</button>
      <button className={`${btn} border border-destructive/50 text-destructive`} onClick={() => change("pause")} disabled={ctl.isPending || !r?.enabled} data-testid="andrea9-pause">{t("a9.pause")}</button>
      <button className={`${btn} border border-border text-foreground`} onClick={onSelect} aria-pressed={selected} data-testid="button-compare-detail-andrea9">{t("cmp.detail")}</button>
    </div>
  </li>;
}

export function Andrea9ParametersEditor() {
  const { user } = useUser();
  const { t } = useI18n();
  const qc = useQueryClient();
  const queryKey = [...getGetAndrea9QueryKey(), user?.id];
  const q = useGetAndrea9({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10000, retry: false } });
  const ctl = useControlAndrea9();
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const [error, setError] = useState<string>();
  const report = q.isError ? undefined : q.data;
  const params = draft ?? report?.params ?? {};
  const labels: Record<string, string> = {
    emaPeriod: "EMA · H1/H4", zPeriod: "Z-score · H1", atrPeriod: "ATR · H1/H4",
    zThreshold: "± Z-score", stopAtr: "Stop × ATR", minRewardRisk: t("a9.reward"),
    maxH4SlopeAtr: t("a9.slope"), maxVolatilityRatio: t("a9.volatility"),
    maxSpreadAtr: t("a9.spread"), slippageAtr: t("a9.slippage"),
    commissionPerLot: t("a9.commission"), riskPercent: t("a9.risk"),
    maxAggregateRiskPercent: t("a9.aggregate"), maxDailyLossPercent: t("a9.daily"),
    correlationLimit: t("a9.correlation"), maxHoldingBars: t("a9.holding"),
  };
  const save = async () => {
    if (!draft) return;
    setError(undefined);
    try {
      const result = await ctl.mutateAsync({ data: { action: "configure", params } });
      qc.setQueryData(queryKey, result);
      setDraft(null);
      await qc.invalidateQueries({ queryKey: getGetAndrea9QueryKey() });
    } catch (e) {
      const err = e as { data?: { error?: string }; message?: string };
      setError(err.data?.error ?? err.message ?? t("a9.error"));
    }
  };

  if (!report) {
    return <p className="text-[11px] text-muted-foreground" role="status">
      {q.isLoading ? t("a9.loading") : t("a9.error")}
    </p>;
  }

  const locked = report.enabled || !!report.position || ctl.isPending;
  return (
    <div className="space-y-3" data-testid="andrea9-detail-parameters">
      <InfoButton title={t("a9.parameters")} testId="button-info-andrea9-detail-parameters">
        <p>{t("a9.parametersInfo")}</p>
      </InfoButton>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {Object.entries(params).map(([key, value]) => (
          <label className="text-[11px] text-muted-foreground" key={key}>
            {labels[key] ?? key}
            <input type="number" step="any" className="mt-1 w-full rounded border border-border bg-background p-2 text-foreground"
              value={value} disabled={locked}
              onChange={(event) => setDraft({ ...params, [key]: Number(event.target.value) })}
              data-testid={`andrea9-param-${key}`} />
          </label>
        ))}
      </div>
      <button type="button" className="rounded border border-border px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
        onClick={() => void save()} disabled={locked || !draft} data-testid="andrea9-save">
        {t("a9.save")}
      </button>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}
