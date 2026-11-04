import { useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetAndrea9QueryKey, useGetAndrea9, useControlAndrea9, type Andrea9ControlInput, type BertoSimulationComparison } from "@workspace/api-client-react";
import { Badge, Notice } from "./common";
import { useI18n } from "@/lib/i18n";
import { InfoButton } from "@/components/info-button";
import { ComparisonExtraDialog } from "@/components/comparison-extra-dialog";
import { aggregateMarketStatus, BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus } from "@/components/berto-card-status";
import { ComparisonMetricCell, ComparisonStandardMetrics, comparisonMetricTone } from "@/components/comparison-standard-metrics";

export function Andrea9Panel({ selected = false, onSelect, marketSessions = [] }: {
  selected?: boolean;
  onSelect?: () => void;
  marketSessions?: BertoSimulationComparison["marketSessions"];
} = {}) {
  const { user } = useUser(), { t, locale } = useI18n(), qc = useQueryClient();
  const queryKey = [...getGetAndrea9QueryKey(), user?.id];
  const q = useGetAndrea9({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10000, retry: false } });
  const ctl = useControlAndrea9();
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const [error, setError] = useState<string>();
  const r = q.isError ? undefined : q.data;
  const language = locale === "it" ? "it-IT" : "en-GB";
  const number = (v: unknown, suffix = "") => typeof v === "number" && Number.isFinite(v)
    ? `${v.toLocaleString(language, { maximumFractionDigits: 2 })}${suffix}` : "—";
  const text = (v: unknown) => typeof v === "string" ? v : "—";
  const date = (v: string | null | undefined) => v ? new Date(v).toLocaleString(language, { timeZone: "Europe/Rome" }) : "—";
  const marketLine = (symbol: "US500" | "US100", number: 1 | 6, marketId: "US500" | "NASDAQ") => {
    const market = marketSessions.find((item) => item.number === number && item.marketId === marketId);
    const state = market?.status ?? "UNKNOWN";
    const badgeTone = state === "OPEN" ? "positive" : state === "CLOSED" ? "amber" : "neutral";
    const checkedAt = market?.checkedAt ? new Intl.DateTimeFormat(language, {
      hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome",
    }).format(new Date(market.checkedAt)) : null;
    return <div key={symbol} className="comparison-market-line mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 text-[10px]"
      data-testid={`status-market-andrea9-${symbol}`}>
      <span className="text-foreground" title={`${t("cmp.market")}: ${symbol}`}>{t("cmp.market")}: {symbol}</span>
      <Badge tone={badgeTone}>{t(`cmp.marketStatus.${state}`)}</Badge>
      <span className="col-span-2 text-muted-foreground">{checkedAt
        ? `${t("cmp.marketAsOf")} ${checkedAt}` : "\u00a0"}</span>
    </div>;
  };
  const stale = !!r?.enabled && (!r.lastCycleAt || Date.now() - Date.parse(r.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const hasPosition = !!r?.position;
  const a9MarketStatus = aggregateMarketStatus([
    marketSessions.find((item) => item.number === 1 && item.marketId === "US500")?.status,
    marketSessions.find((item) => item.number === 6 && item.marketId === "NASDAQ")?.status,
  ]);
  const stateInput = {
    phase: r?.phase === "WAIT_SIGNAL" ? "MONITORING" : r?.phase ?? "NOT_STARTED",
    enabled: r?.enabled ?? false, stale, hasOpen: hasPosition, marketStatus: a9MarketStatus,
  };
  const cardStatus = bertoCardStatus(stateInput);
  const markStale = !r?.lastMarkedAt || Date.now() - Date.parse(r.lastMarkedAt) > 90000;
  const statusLabel = !r ? "—" : t(bertoCardLabelKey(stateInput) as Parameters<typeof t>[0]);
  const params = draft ?? r?.params ?? {};
  const change = async (action: Andrea9ControlInput["action"]) => {
    setError(undefined);
    try {
      const result = await ctl.mutateAsync({ data: { action, ...(action === "configure" ? { params } : {}) } });
      qc.setQueryData(queryKey, result); setDraft(null);
      await qc.invalidateQueries({ queryKey: getGetAndrea9QueryKey() });
    } catch (e) {
      const err = e as { data?: { error?: string }; message?: string };
      setError(err.data?.error ?? err.message ?? t("a9.error"));
    }
  };
  const paramLabel: Record<string, string> = {
    emaPeriod: "EMA · H1/H4", zPeriod: "Z-score · H1", atrPeriod: "ATR · H1/H4",
    zThreshold: "± Z-score", stopAtr: "Stop × ATR", minRewardRisk: t("a9.reward"),
    maxH4SlopeAtr: t("a9.slope"), maxVolatilityRatio: t("a9.volatility"), maxSpreadAtr: t("a9.spread"),
    slippageAtr: t("a9.slippage"), commissionPerLot: t("a9.commission"), riskPercent: t("a9.risk"),
    maxAggregateRiskPercent: t("a9.aggregate"), maxDailyLossPercent: t("a9.daily"),
    correlationLimit: t("a9.correlation"), maxHoldingBars: t("a9.holding"),
  };
  const totalPnl = r?.equity != null ? r.equity - r.initialCapital : null;
  const totalPct = totalPnl != null && r?.initialCapital ? totalPnl / r.initialCapital * 100 : null;
  const openPnl = r ? (hasPosition ? r.openPnl : 0) : null;
  const positionRisk = r?.position && typeof r.position.riskAmount === "number" ? r.position.riskAmount : null;
  const riskAtStop = r ? (hasPosition ? positionRisk : 0) : null;
  const f = {
    money: (v: number | null, cur?: string | null) => v == null ? "—"
      : `${v.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur ?? r?.currency ?? "EUR"}`,
    num: (v: number | null, suffix = "") => v == null ? "—"
      : `${v.toLocaleString(language, { maximumFractionDigits: 2 })}${suffix ? ` ${suffix}` : ""}`,
    date,
  };
  const positionSide = text(r?.position?.side);
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:opacity-40";
  return <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${cardStatus.card} ${selected ? "ring-1 ring-foreground/40" : ""}`}
    data-session-state={cardStatus.state} data-selected={selected || undefined} data-testid="card-compare-andrea9" data-panel-testid="panel-andrea9">
    <div className="comparison-card-head flex items-start justify-between gap-1">
      <div className="min-w-0"><h3 className="mono text-sm font-bold text-foreground">Andrea9</h3><p className="truncate text-[10px] text-muted-foreground">{t("a9.subtitle")}</p></div>
      <Badge tone="teal">{t("cmp.virtual")}</Badge>
    </div>
    <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${cardStatus.text}`} title={statusLabel} data-testid="status-compare-andrea9">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cardStatus.dot}`} /><span>{statusLabel}</span>
    </p>
    <div className="comparison-card-rules">
      <InfoButton title={`${t("bsp.rules")} — Andrea9`} label={t("bsp.rules")} testId="button-info-andrea9-rules">
        <p>{t("a9.rules")}</p>
        <p className="mt-2 text-amber">{t("a9.research")}</p>
        <p className="mt-2">{t("a9.executionInfo")}</p>
      </InfoButton>
      <ComparisonExtraDialog title="Andrea9" testId="button-extra-andrea9">
        {r && <>
          <div className="border-b border-border/70 pb-3">
            <p className="mb-2 font-semibold text-foreground">{t("a9.details")}</p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <ComparisonMetricCell k={t("a9.closedPnl")} v={f.money(r.netProfit, r.currency)}
                cls={comparisonMetricTone(r.netProfit)} testId="text-andrea9-realized-pnl" />
              <ComparisonMetricCell k={t("a9.profitFactor")} v={number(r.profitFactor)} />
              <ComparisonMetricCell k={t("a9.expectancy")} v={number(r.expectancy, " EUR")} />
              <ComparisonMetricCell k={t("a9.drawdown")} v={number(r.maxDrawdownPct, "%")} />
              <ComparisonMetricCell k={t("a9.trades")} v={number(r.closedTrades)} />
              <ComparisonMetricCell k={t("a9.lastCheck")} v={date(r.lastCycleAt)} />
            </dl>
            <p className="mt-2 text-xs">{t("a9.equity")}: {markStale ? t("a9.markStale") : date(r.lastMarkedAt)}</p>
            {r.position && <p className="mt-2 text-xs" data-testid="andrea9-position">
              {text(r.position.symbol)} · {positionSide} · {number(r.position.volume)} {t("a9.lots")} ·
              {" "}{t("a9.entry")} {number(r.position.entry)} · SL {number(r.position.stop)} · TP {number(r.position.takeProfit)} ·
              {" "}{t("a9.riskAtStop")} {number(r.position.riskAmount, " EUR")}
            </p>}
            <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
              {["US500", "NASDAQ"].map(symbol => <Badge key={symbol} tone={r.brokerSymbols[symbol] ? "positive" : "amber"}>
                {symbol === "NASDAQ" ? "US100" : symbol}: {r.brokerSymbols[symbol] ?? t("a9.toVerify")}
              </Badge>)}
            </div>
            {r.reason && <p className="mt-2 text-xs" data-testid="andrea9-reason">{r.reason}</p>}
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-semibold text-foreground">{t("a9.parameters")}</summary>
            <p className="my-2 text-xs">{t("a9.parametersInfo")}</p>
            <div className="grid grid-cols-2 gap-2">
              {Object.entries(params).map(([key, value]) => <label className="text-xs" key={key}>{paramLabel[key] ?? key}
                <input type="number" step="any" className="mt-1 w-full rounded border border-border bg-background p-2"
                  value={value} disabled={r.enabled || !!r.position || ctl.isPending}
                  onChange={e => setDraft({ ...params, [key]: Number(e.target.value) })} data-testid={`andrea9-param-${key}`} />
              </label>)}
            </div>
            <button className="mt-2 rounded border border-border px-2 py-1.5 text-xs disabled:opacity-40"
              onClick={() => change("configure")} disabled={ctl.isPending || r.enabled || !!r.position || !draft}
              data-testid="andrea9-save">{t("a9.save")}</button>
          </details>
          <details>
            <summary className="cursor-pointer text-sm font-semibold text-foreground">{t("a9.journal")} · {r.events.length}</summary>
            <div className="mt-2 space-y-2">
              {r.events.length === 0 && <p className="text-xs">{t("a9.noEvents")}</p>}
              {r.events.map(e => <div className="rounded border border-border p-2 text-xs" key={e.id}>
                <span className="mono">{date(e.at)} · {e.symbol} · {e.type}</span>
                <p className="mt-1 break-words">{text(e.detail.reason ?? (e.type === "OPEN" ? "PAPER · SL / TP / MT5 risk verified" : undefined))}</p>
                {e.type === "CLOSE" && <p>{t("a9.closedPnl")}: {number(e.detail.netProfit, " EUR")} · {t("a9.costs")}: {number(e.detail.costs, " EUR")}</p>}
              </div>)}
            </div>
          </details>
        </>}
        {q.isLoading && !r && <p>{t("a9.loading")}</p>}
        {q.isError && <p className="text-destructive">{t("a9.error")}</p>}
        {error && <p className="text-destructive" role="alert">{error}</p>}
      </ComparisonExtraDialog>
    </div>
    <div className="comparison-card-markets">{marketLine("US500", 1, "US500")}{marketLine("US100", 6, "NASDAQ")}</div>
    <div className="comparison-card-body" data-testid="body-compare-andrea9">
    <ComparisonStandardMetrics totalPnl={totalPnl} totalPct={totalPct} openPnl={openPnl}
      riskAtStop={riskAtStop} equity={r?.equity ?? null} capital={r?.initialCapital ?? null}
      closedTrades={r?.closedTrades ?? null} currency={r?.currency} notStarted={r?.phase === "NOT_STARTED"}
      tx={t} f={f} testIdPrefix="text-andrea9" />
    {q.isError && <Notice tone="negative">{t("a9.error")}</Notice>}
    {q.isLoading && !r && <p className="mt-1 text-[10px] text-muted-foreground">{t("a9.loading")}</p>}
    {q.isError && <p className="mt-2 text-xs text-negative" role="alert">{t("a9.error")}</p>}
    {q.isLoading && !r && <p className="mt-2 text-xs text-muted-foreground">{t("a9.loading")}</p>}
    {error && <p className="mt-2 text-xs text-negative" role="alert">{error}</p>}
    </div>
    <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
      <button className={`${btn} bg-primary text-primary-foreground`} onClick={() => change("start")} disabled={ctl.isPending || !r || r.enabled} data-testid="andrea9-start">{t("a9.start")}</button>
      <button className={`${btn} border border-destructive/50 text-destructive`} onClick={() => change("pause")} disabled={ctl.isPending || !r?.enabled} data-testid="andrea9-pause">{t("a9.pause")}</button>
      <button className={`${btn} border border-border text-foreground`} onClick={onSelect} aria-pressed={selected} data-testid="button-compare-detail-andrea9">{t("cmp.detail")}</button>
    </div>
  </li>;
}
