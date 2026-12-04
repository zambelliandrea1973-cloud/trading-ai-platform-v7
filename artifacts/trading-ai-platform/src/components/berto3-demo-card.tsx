import React, { useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetBertoVariantsQueryKey,
  useControlBertoVariant,
  useGetBertoVariants,
} from "@workspace/api-client-react";
import type { Berto3DemoSummary, BertoMarketSession, BertoVariantsStatus, controlBertoVariant } from "@workspace/api-client-react";
import { Badge } from "@/components/common";
import { ComparisonMarketLine } from "./comparison-market-line";
import { useI18n } from "@/lib/i18n";
import { bertoOutcomeKey, bertoOutcomeTone, isBertoReadRecovering } from "./berto-outcome";
import { InfoButton } from "./info-button";
import { ComparisonMetricCell as Cell, ComparisonStandardMetrics, type StaleMark } from "./comparison-standard-metrics";
import type { Fmt, Tx } from "./berto-simulation-detail";

type Action = Parameters<typeof controlBertoVariant>[1];
const STRATEGY = "BERTO_DAX_0910_DEMO" as const;

export function Berto3DemoMetrics({ demo, now, readFailed, tx, f }: {
  demo?: Berto3DemoSummary | null;
  now: number;
  readFailed: boolean;
  tx: Tx;
  f: Fmt;
}) {
  const report = demo?.report;
  const metrics = demo?.metrics;
  const position = report?.positionMetrics;
  const positionAge = now - Date.parse(position?.observedAt ?? "");
  const positionsFresh = !readFailed && position?.status === "READY" &&
    positionAge >= -1000 && positionAge <= 15_000 &&
    (!position.expiresAt || Date.parse(position.expiresAt) > now);
  const reportAt = report?.lastBrokerReadAt ?? report?.lastCycleAt ?? null;
  const reportAge = reportAt ? now - Date.parse(reportAt) : Number.POSITIVE_INFINITY;
  const reportFresh = !readFailed && Number.isFinite(reportAge) &&
    reportAge >= -1000 && reportAge <= 90_000;
  const stale: Partial<Record<"pnl" | "trades", StaleMark>> = {};
  if (!reportFresh && metrics?.netProfit != null) stale.pnl = { at: reportAt, value: metrics.netProfit };
  if (!reportFresh && metrics?.closedTrades != null) stale.trades = { at: reportAt, value: metrics.closedTrades };
  const unavailable = tx("cmp.unavailable");

  return <div data-testid="metrics-berto3-demo">
    <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-1.5">
      <Cell k={tx("botDetail.openPositions")}
        v={positionsFresh && position?.openPositions != null ? String(position.openPositions) : unavailable}
        testId="text-compare-berto-3-demo-open-positions" />
      <Cell k={tx("lab.mt4.margin")} v={unavailable} testId="text-compare-berto-3-demo-margin" />
    </dl>
    <ComparisonStandardMetrics
      totalPnl={metrics?.closedTrades ? metrics.netProfit : null}
      totalPct={null}
      openPnl={positionsFresh ? position?.openPnl ?? null : null}
      riskAtStop={null}
      equity={null}
      capital={null}
      closedTrades={metrics?.closedTrades ?? null}
      currency={report?.currency ?? position?.currency}
      showRiskAtStop={false}
      stale={stale}
      tx={tx}
      f={f}
      testIdPrefix="text-compare-berto-3-demo"
    />
  </div>;
}

export function Berto3DemoCard({ demo, now, readFailed, marketSessions = [] }: {
  demo?: Berto3DemoSummary | null;
  now: number;
  readFailed: boolean;
  marketSessions?: BertoMarketSession[];
}) {
  const { user } = useUser();
  const { locale, t } = useI18n();
  const qc = useQueryClient();
  const key = [...getGetBertoVariantsQueryKey(), user?.id];
  const query = useGetBertoVariants({ query: {
    queryKey: key, enabled: !!user?.id, refetchInterval: 10_000, retry: false,
  } });
  const control = useControlBertoVariant();
  const [deviceId, setDeviceId] = useState("");
  const [confirming, setConfirming] = useState<"start" | "stop" | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();
  const variant = query.data?.variants.find(item => item.strategyId === STRATEGY);
  const report = demo?.report ?? variant?.report;
  const copy = (name: string) => (t as unknown as (key: string) => string)(`b3demo.${name}`);
  const tx: Tx = (key, fallback) => (t as unknown as (key: string) => string)(key) || fallback || key;
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const f: Fmt = {
    date: value => value ? new Intl.DateTimeFormat(loc, {
      dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome",
    }).format(new Date(value)) : copy("notAvailable"),
    money: (value, currency) => value == null ? copy("notAvailable")
      : `${value.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`,
    num: (value, suffix = "") => value == null ? copy("notAvailable")
      : `${value.toLocaleString(loc, { maximumFractionDigits: 2 })}${suffix}`,
  };
  const date = (value?: string | null) => value
    ? new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "it-IT", {
      dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome",
    }).format(new Date(value)) : copy("notAvailable");
  const run = (action: Action) => {
    if (!user?.id) return;
    control.mutate({ variantId: STRATEGY, data: action }, {
      onSuccess: (status: BertoVariantsStatus) => {
        qc.setQueryData(key, status);
        void qc.invalidateQueries({ queryKey: key });
        setNotice({ ok: true, text: copy("updated") });
        setConfirming(null);
      },
      onError: error => {
        const result = error as { data?: { error?: string; message?: string }; message?: string };
        setNotice({ ok: false, text: result.data?.error ?? result.data?.message ?? result.message ?? copy("failed") });
        setConfirming(null);
      },
    });
  };
  const verify = () => {
    if (!user?.id || !deviceId) return;
    control.mutate({ variantId: STRATEGY, data: { action: "verify", deviceId } }, {
      onSuccess: (status: BertoVariantsStatus) => {
        qc.setQueryData(key, status);
        void qc.invalidateQueries({ queryKey: key });
        setNotice({ ok: true, text: copy("verified") });
      },
      onError: error => {
        const result = error as { data?: { error?: string; message?: string }; message?: string };
        setNotice({ ok: false, text: result.data?.error ?? result.data?.message ?? result.message ?? copy("failed") });
      },
    });
  };
  const canStart = !!variant && !variant.report.enabled &&
    ["READY_DEMO", "PAUSED"].includes(variant.report.phase) &&
    !!variant.connectionVerifiedAt && !!variant.deviceId;
  const tone = !report ? "neutral" : isBertoReadRecovering(report) ? "amber" :
    report.error ? "negative" : report.enabled ? "positive" : "neutral";

  const dot = tone === "positive" ? "bg-accent" : tone === "amber" ? "bg-primary" : tone === "negative" ? "bg-destructive" : "bg-muted-foreground/40";
  const stateText = tone === "positive" ? "text-positive" : tone === "amber" ? "text-amber" : tone === "negative" ? "text-destructive" : "text-foreground";
  const stateLabel = report ? copy(`phase.${report.phase}`) || report.phase
    : query.isError ? copy("loadFailed") : copy("loading");
  const dax = marketSessions.find(market => market.marketId === "DAX_XETRA");
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100";

  return (
    <li className="comparison-card flex min-w-0 flex-col rounded-lg border border-border p-2.5 sm:p-3"
      data-testid="card-compare-berto-3-demo" data-card-layout="standard">
      <div className="comparison-card-head flex items-start justify-between gap-1">
        <span className="min-w-0">
          <span className="mono block text-sm font-bold text-foreground">BERTO 3</span>
          <span className="block truncate text-[10px] text-muted-foreground">DAX · Axi DEMO · MT5</span>
        </span>
        <Badge tone="teal">{tx("cmp.native")}</Badge>
      </div>
      <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${query.isError && !report ? "text-destructive" : stateText}`}
        title={stateLabel} data-testid="status-berto-3-demo" role={query.isError && !report ? "alert" : undefined}>
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
        <span>{stateLabel}{report?.error ? ` · ${report.error}` : report?.message ? ` · ${report.message}` : ""}</span>
      </p>
      <div className="comparison-card-rules">
        <InfoButton title={copy("metricsTitle")} label={tx("info.label")} testId="button-info-berto-3-demo-metrics">
          <p>{copy("metricsScope")}</p>
          {report?.message && <p className="mt-2">{report.message}</p>}
          {report?.error && <p className="mt-2 text-destructive">{report.error}</p>}
        </InfoButton>
      </div>
      <div className="comparison-card-markets" data-testid="markets-berto-3-demo">
        <ComparisonMarketLine symbol="DAX" status={dax?.status ?? "UNKNOWN"} checkedAt={dax?.checkedAt}
          tx={tx} f={f} testId="status-market-berto-3-demo" />
      </div>
      <div className="comparison-card-body" data-testid="body-compare-berto-3-demo">
        <section className="comparison-channel rounded-md border border-border/70 bg-secondary/15 p-2" data-testid="panel-berto3-demo">
          <div className="comparison-channel-heading flex items-center justify-between gap-2">
            <p className="comparison-channel-title mono text-[11px] font-bold text-foreground">BERTO 3 · {tx("cmp.native")} Axi · MT5</p>
            <Badge tone={report?.enabled ? "amber" : "neutral"}>DEMO</Badge>
          </div>
          <dl className="mt-1 space-y-1 text-[10px]">
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{copy("account")}</dt><dd className="mono text-right text-foreground">{variant?.accountId ?? copy("notBound")}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{copy("verified")}</dt><dd className="mono text-right text-foreground">{date(variant?.connectionVerifiedAt)}</dd></div>
          </dl>
          <Berto3DemoMetrics demo={demo ?? (variant ? { report: variant.report, metrics: variant.metrics } : null)}
            now={now} readFailed={readFailed} tx={tx} f={f} />
          {report?.orders.slice(0, 1).map(order => (
            <div key={order.id} className="mt-1 flex items-center justify-between gap-2 text-[10px]">
              <span className="mono truncate">{copy("lastOrder")} · {order.brokerOrderId ?? order.id.slice(0, 8)}</span>
              <Badge tone={bertoOutcomeTone(order)}>{t(bertoOutcomeKey(order))}</Badge>
            </div>
          ))}
          {variant && !variant.connectionVerifiedAt && (
            <details className="mt-1 text-[10px]" data-testid="details-berto-3-verify">
              <summary className="cursor-pointer text-muted-foreground">{copy("selectDevice")}</summary>
              <div className="mt-1 flex gap-1.5">
                <select id="b3-demo-device" aria-label={copy("selectDevice")} value={deviceId} onChange={event => setDeviceId(event.target.value)}
                  disabled={control.isPending || variant.report.enabled}
                  className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-[11px] text-foreground"
                  data-testid="select-berto-3-device">
                  <option value="">{copy("chooseDevice")}</option>
                  {(query.data?.devices ?? []).map(device => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.displayName}{device.online ? "" : ` · ${copy("offline")}`}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={verify} disabled={!deviceId || control.isPending}
                  className="rounded border border-border px-2 py-1 text-[11px] font-semibold text-foreground disabled:opacity-40"
                  data-testid="button-berto-3-verify">{control.isPending ? copy("working") : copy("verify")}</button>
              </div>
            </details>
          )}
          {variant?.connectionVerifiedAt && report && !report.enabled && (
            <p className="mt-1 text-[10px] text-muted-foreground">{copy("ready")}</p>
          )}
          {notice && <p role="status" className={`mt-1 text-[10px] ${notice.ok ? "text-positive" : "text-destructive"}`}>{notice.text}</p>}
          <p className="mt-1 text-[10px] text-muted-foreground">{copy("lastUpdate")}: {date(report?.lastBrokerReadAt ?? report?.lastCycleAt)}</p>
        </section>
      </div>
      <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
        <button type="button" disabled={!canStart || control.isPending || !!variant?.report.enabled}
          onClick={() => setConfirming("start")}
          className={`${btn} bg-primary text-primary-foreground`}
          data-testid="button-berto-3-start">{copy("start")}</button>
        <button type="button" disabled={!variant?.report.enabled || control.isPending}
          onClick={() => setConfirming("stop")}
          className={`${btn} border border-destructive/50 text-destructive`}
          data-testid="button-berto-3-stop">{copy("stop")}</button>
      </div>
      {confirming && variant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="b3-demo-confirm-title" className="panel w-full max-w-md p-5 fade-up">
            <p id="b3-demo-confirm-title" className="display text-lg font-bold text-foreground">
              {confirming === "start" ? copy("confirmStartTitle") : copy("confirmStopTitle")}
            </p>
            <p className="mt-3 text-xs text-muted-foreground">
              {confirming === "start" ? copy("confirmStartBody") : copy("confirmStopBody")}
            </p>
            {confirming === "start" && <p className="mt-2 text-xs text-primary">{copy("startRisk")}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(null)}
                className="rounded border border-border px-3 py-1.5 text-xs font-semibold text-foreground"
                data-testid="button-berto-3-cancel">{copy("cancel")}</button>
              <button type="button" disabled={control.isPending}
                onClick={() => run({ action: confirming === "start" ? "start" : "stop" })}
                className="rounded bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40"
                data-testid="button-berto-3-confirm">{control.isPending ? copy("working") : copy("confirm")}</button>
            </div>
          </div>
        </div>
      )}
    </li>
  );
}
