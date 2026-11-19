import React, { useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetBertoVariantsQueryKey,
  useControlBertoVariant,
  useGetBertoVariants,
} from "@workspace/api-client-react";
import type { Berto3DemoSummary, BertoVariantsStatus, controlBertoVariant } from "@workspace/api-client-react";
import { Badge, Notice } from "@/components/common";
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
    <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5 border-t border-border/60 pt-3">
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

export function Berto3DemoCard({ demo, now, readFailed }: {
  demo?: Berto3DemoSummary | null;
  now: number;
  readFailed: boolean;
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

  return (
    <li className="comparison-card flex min-w-0 flex-col rounded-lg border border-border p-2.5 sm:p-3"
      data-testid="card-compare-berto-3-demo">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="mono text-sm font-bold uppercase text-foreground">BERTO 3</p>
          <p className="truncate text-[10px] text-muted-foreground">DAX · Axi DEMO · MT5</p>
        </div>
        <Badge tone="amber">DEMO</Badge>
      </div>
      {query.isLoading && !variant && !report && <p className="mt-2 text-[11px] text-muted-foreground">{copy("loading")}</p>}
      {query.isError && <p role="alert" className="mt-2 break-words text-[11px] text-destructive">{copy("loadFailed")}</p>}
      {report && (
        <>
          <p className="mt-2 flex items-start gap-1.5 text-[11px] font-semibold text-foreground" data-testid="status-berto-3-demo">
            <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${tone === "positive" ? "bg-positive" : tone === "amber" ? "bg-primary" : tone === "negative" ? "bg-destructive" : "bg-muted-foreground/40"}`} />
            <span>{copy(`phase.${report.phase}`) || report.phase}</span>
          </p>
          {report.message && <p className="mt-1 text-[10px] text-muted-foreground">{report.message}</p>}
          {report.error && <p className="mt-1 break-words text-[10px] text-destructive">{report.error}</p>}
          <dl className="mt-2 space-y-1 text-[10px]">
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{copy("account")}</dt><dd className="mono text-right text-foreground">{variant?.accountId ?? copy("notBound")}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{copy("verified")}</dt><dd className="mono text-right text-foreground">{date(variant?.connectionVerifiedAt)}</dd></div>
          </dl>
          {report.orders.slice(0, 1).map(order => (
            <div key={order.id} className="mt-2 rounded border border-border/70 bg-secondary/20 p-2 text-[10px]">
              <div className="flex items-center justify-between gap-2">
                <span className="mono">{copy("lastOrder")} · {order.brokerOrderId ?? order.id.slice(0, 8)}</span>
                <Badge tone={bertoOutcomeTone(order)}>{t(bertoOutcomeKey(order))}</Badge>
              </div>
            </div>
          ))}
          {variant && !variant.connectionVerifiedAt && (
            <div className="mt-3 space-y-2">
              <label htmlFor="b3-demo-device" className="text-[10px] text-muted-foreground">{copy("selectDevice")}</label>
              <select id="b3-demo-device" value={deviceId} onChange={event => setDeviceId(event.target.value)}
                disabled={control.isPending || variant.report.enabled}
                className="w-full rounded border border-input bg-background px-2 py-1.5 text-xs text-foreground"
                data-testid="select-berto-3-device">
                <option value="">{copy("chooseDevice")}</option>
                {(query.data?.devices ?? []).map(device => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.displayName}{device.online ? "" : ` · ${copy("offline")}`}
                  </option>
                ))}
              </select>
              <button type="button" onClick={verify} disabled={!deviceId || control.isPending}
                className="w-full rounded border border-border px-2 py-1.5 text-[11px] font-semibold text-foreground disabled:opacity-40"
                data-testid="button-berto-3-verify">{control.isPending ? copy("working") : copy("verify")}</button>
            </div>
          )}
          {variant?.connectionVerifiedAt && !report.enabled && (
            <p className="mt-2 text-[10px] text-muted-foreground">{copy("ready")}</p>
          )}
          {variant && <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
            {!variant.report.enabled ? (
              <button type="button" disabled={!canStart || control.isPending}
                onClick={() => setConfirming("start")}
                className="rounded bg-primary px-2.5 py-1.5 text-[11px] font-bold text-primary-foreground disabled:opacity-40"
                data-testid="button-berto-3-start">{copy("start")}</button>
            ) : (
              <button type="button" disabled={control.isPending}
                onClick={() => setConfirming("stop")}
                className="rounded border border-destructive/50 px-2.5 py-1.5 text-[11px] font-semibold text-destructive disabled:opacity-40"
                data-testid="button-berto-3-stop">{copy("stop")}</button>
            )}
          </div>}
        </>
      )}
      <Berto3DemoMetrics demo={demo ?? (variant ? { report: variant.report, metrics: variant.metrics } : null)}
        now={now} readFailed={readFailed} tx={tx} f={f} />
      <div className="mt-2">
        <InfoButton title={copy("metricsTitle")} testId="button-info-berto-3-demo-metrics">
          <p>{copy("metricsScope")}</p>
        </InfoButton>
      </div>
      {report && <p className="mt-auto pt-3 text-[10px] text-muted-foreground">
        {copy("lastUpdate")}: {date(report.lastBrokerReadAt ?? report.lastCycleAt)}
      </p>}
      {confirming && variant && (
        <div role="alertdialog" aria-labelledby="b3-demo-confirm-title" className="mt-3 rounded border border-primary/50 bg-background p-2.5">
          <p id="b3-demo-confirm-title" className="text-[11px] font-bold text-foreground">
            {confirming === "start" ? copy("confirmStartTitle") : copy("confirmStopTitle")}
          </p>
          <p className="mt-1 text-[10px] text-muted-foreground">
            {confirming === "start" ? copy("confirmStartBody") : copy("confirmStopBody")}
          </p>
          {confirming === "start" && <p className="mt-1 text-[10px] text-primary">{copy("startRisk")}</p>}
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={control.isPending}
              onClick={() => run({ action: confirming === "start" ? "start" : "stop" })}
              className="rounded bg-primary px-2.5 py-1.5 text-[10px] font-bold text-primary-foreground disabled:opacity-40"
              data-testid="button-berto-3-confirm">{control.isPending ? copy("working") : copy("confirm")}</button>
            <button type="button" onClick={() => setConfirming(null)}
              className="rounded border border-border px-2.5 py-1.5 text-[10px] font-semibold text-foreground"
              data-testid="button-berto-3-cancel">{copy("cancel")}</button>
          </div>
        </div>
      )}
      {notice && <div className="mt-2"><Notice tone={notice.ok ? "teal" : "negative"}><span>{notice.text}</span></Notice></div>}
    </li>
  );
}
