import { useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetAndrea9QueryKey, useGetAndrea9, useControlAndrea9, type Andrea9ControlInput } from "@workspace/api-client-react";
import { Badge, Metric, Notice } from "./common";
import { useI18n } from "@/lib/i18n";

export function Andrea9Panel() {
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
  const stale = !!r?.enabled && (!r.lastCycleAt || Date.now() - Date.parse(r.lastCycleAt) > 90000);
  const markStale = !r?.lastMarkedAt || Date.now() - Date.parse(r.lastMarkedAt) > 90000;
  const phaseLabel = (phase: string) => phase === "POSITION_OPEN"
    ? t("bsp.fiveBrainsPaperOpen")
    : phase === "WAIT_SIGNAL"
      ? t("bsp.fiveBrainsPaperWaitSignal")
      : phase.startsWith("WAIT_")
        ? t("bsp.fiveBrainsPaperWaitData")
        : phase.replace(/_/g, " ");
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
  return <li className="flex min-w-0 flex-col rounded-lg border border-primary/30 bg-primary/5 p-2.5 sm:p-3" data-testid="card-compare-andrea9" data-panel-testid="panel-andrea9">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-lg font-semibold">Andrea9</h3><p className="text-xs text-muted-foreground">{t("a9.subtitle")}</p></div>
      <div className="flex flex-wrap gap-2"><Badge tone="neutral">PAPER · Axi DEMO</Badge>
        <Badge tone={r?.enabled ? "positive" : "neutral"}>{!r ? "—" : r.enabled ? t("a9.active") : t("a9.paused")}</Badge>
        <Badge tone={stale ? "amber" : r?.phase === "POSITION_OPEN" ? "positive" : "neutral"}>{stale ? t("a9.stale") : r ? phaseLabel(r.phase) : "—"}</Badge></div>
    </div>
    <details className="my-3 text-xs"><summary className="cursor-pointer text-primary">Info · {t("a9.rulesTitle")}</summary>
      <p className="mt-2 leading-relaxed text-muted-foreground">{t("a9.rules")}</p>
      <p className="mt-2 text-amber">{t("a9.research")}</p>
    </details>
    {q.isError ? <Notice tone="negative">{t("a9.error")}</Notice> : q.isLoading ? <p>{t("a9.loading")}</p> : r && <>
      <p className="mb-3 break-words text-xs text-muted-foreground" data-testid="andrea9-reason">{r.reason ?? t("a9.notStarted")}</p>
      <div className="flex flex-wrap gap-2 text-xs">
        {["US500", "NASDAQ"].map(symbol => <Badge key={symbol} tone={r.brokerSymbols[symbol] ? "positive" : "amber"}>
          {symbol === "NASDAQ" ? "US100" : symbol}: {r.brokerSymbols[symbol] ?? t("a9.toVerify")}
        </Badge>)}
      </div>
      <div className="my-4 grid grid-cols-2 gap-2">
        <Metric label={t("a9.balance")} value={number(r.balance, " EUR")} />
        <Metric label={t("a9.equity")} value={number(r.equity, " EUR")} detail={markStale ? t("a9.markStale") : date(r.lastMarkedAt)} />
        <Metric label={t("a9.closedPnl")} value={number(r.netProfit, " EUR")} />
        <Metric label={t("a9.openPnl")} value={number(r.openPnl, " EUR")} detail={markStale ? t("a9.markStale") : undefined} />
        <Metric label={t("a9.trades")} value={number(r.closedTrades)} />
        <Metric label="Profit factor" value={number(r.profitFactor)} />
        <Metric label={t("a9.expectancy")} value={number(r.expectancy, " EUR")} />
        <Metric label="Drawdown" value={number(r.maxDrawdownPct, "%")} />
      </div>
      {r.position && <div className="mb-4 rounded border border-border p-3 text-xs" data-testid="andrea9-position">
        {text(r.position.symbol)} · {text(r.position.side)} · {number(r.position.volume)} {t("a9.lots")} ·
        {" "}{t("a9.entry")} {number(r.position.entry)} · SL {number(r.position.stop)} · TP {number(r.position.takeProfit)}
        {" · "}{t("a9.riskAtStop")} {number(r.position.riskAmount, " EUR")}
      </div>}
      <p className="mb-3 text-[11px] text-muted-foreground">{t("a9.lastCheck")}: {date(r.lastCycleAt)} · {t("a9.fixedCapital")}</p>
      <div className="flex gap-2">
        <button className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-40" onClick={() => change("start")} disabled={ctl.isPending || r.enabled} data-testid="andrea9-start">{t("a9.start")}</button>
        <button className="rounded border border-border px-3 py-2 text-sm disabled:opacity-40" onClick={() => change("pause")} disabled={ctl.isPending || !r.enabled} data-testid="andrea9-pause">{t("a9.pause")}</button>
      </div>
      <details className="mt-4">
        <summary className="cursor-pointer text-sm">{t("a9.parameters")}</summary>
        <p className="my-2 text-xs text-muted-foreground">{t("a9.parametersInfo")}</p>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(params).map(([key, value]) => <label className="text-xs" key={key}>{paramLabel[key] ?? key}
            <input type="number" step="any" className="mt-1 w-full rounded border border-border bg-background p-2"
              value={value} disabled={r.enabled || !!r.position || ctl.isPending}
              onChange={e => setDraft({ ...params, [key]: Number(e.target.value) })} data-testid={`andrea9-param-${key}`} />
          </label>)}
        </div>
        <button className="mt-3 rounded border border-border px-3 py-2 text-sm disabled:opacity-40" onClick={() => change("configure")} disabled={ctl.isPending || r.enabled || !!r.position || !draft} data-testid="andrea9-save">{t("a9.save")}</button>
      </details>
      <details className="mt-4">
        <summary className="cursor-pointer text-sm">{t("a9.journal")} · {r.events.length}</summary>
        <div className="mt-2 max-h-96 space-y-2 overflow-y-auto">
          {r.events.length === 0 && <p className="text-xs text-muted-foreground">{t("a9.noEvents")}</p>}
          {r.events.map(e => <div className="rounded border border-border p-2 text-xs" key={e.id}>
            <span className="mono">{date(e.at)} · {e.symbol} · {e.type}</span>
            <p className="mt-1 break-words">{text(e.detail.reason ?? (e.type === "OPEN" ? "PAPER · SL / TP / MT5 risk verified" : undefined))}</p>
            {e.type === "CLOSE" && <p>{t("a9.closedPnl")}: {number(e.detail.netProfit, " EUR")} · {t("a9.costs")}: {number(e.detail.costs, " EUR")}</p>}
          </div>)}
        </div>
      </details>
    </>}
    {error && <p className="mt-3 text-sm text-negative" role="alert">{error}</p>}
  </li>;
}
