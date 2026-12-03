import { useObservationClock } from "@/hooks/use-observation-clock";
import { useState } from "react";
import { useUser } from "@clerk/react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAndrea9QueryKey,
  getGetAndrea10SimulationQueryKey,
  getGetBertoDemoExecutionQueryKey,
  getGetBertoSimulationsQueryKey,
  getGetStrategyOperationalStatusQueryKey,
  useControlBertoDemoExecution,
  useControlBertoSimulation,
  useGetAndrea9,
  useGetAndrea10Simulation,
  useGetBertoSimulations,
  useGetStrategyOperationalStatus,
} from "@workspace/api-client-react";
import type { BertoSimulationComparison, BertoSimulationControlInput, BertoSimulationPortfolio, BertoSimulationTrade } from "@workspace/api-client-react";
import { Badge, Notice, SectionLabel } from "@/components/common";
import { isBertoReadRecovering, bertoNeedsIntervention, bertoRequestNeedsIntervention } from "./berto-outcome";
import { InfoButton } from "@/components/info-button";
import { Mt5HealthDiagnostic, mt5HealthDiagnosticKey } from "./mt5-health-diagnostic";
import { useI18n } from "@/lib/i18n";
import { BertoComparisonGrid } from "@/components/berto-comparison-grid";
import { SimulationRefreshStatus } from "@/components/simulation-refresh-status";
import { Andrea9Panel, Andrea9ParametersEditor } from "@/components/andrea9-panel";
import { Andrea10ComparisonCard } from "@/components/andrea10-comparison-card";
import { Berto3DemoCard } from "@/components/berto3-demo-card";
import { BotOperationsPanel } from "@/components/bot-operations-panel";
import { BotDetailPanel } from "@/components/bot-detail-panel";
import {
  buildAndrea10Detail,
  buildAndrea9Detail,
  buildBertoSimulationDetail,
  buildFiveBrainsDetail,
  buildNativeBertoDetail,
} from "@/components/bot-detail-model";
import { SimulationDetail, needsSymbol, type ConfigInput, type Fmt, type Tx } from "@/components/berto-simulation-detail";
import { BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus, unavailableBotReport } from "@/components/berto-card-status";

type FiveBrainsGridData = {
  state: string;
  reason?: string;
  cycleAt?: string;
  symbol?: string;
  decision?: string;
  score: number | null;
  baselineDecision?: string;
  baselineScore: number | null;
  learningApplied: boolean | null;
  learningPhase?: string;
  sampleSize: number | null;
  minimumSampleSize: number | null;
  winRatePct: number | null;
  berto1Closed: number | null;
  berto2to10Closed: number | null;
  riskChecks?: unknown;
  runtime?: Record<string, unknown>;
  paper?: {
    enabled: boolean;
    phase: string;
    reason?: string;
    initialCapital: number | null;
    currency: string | null;
    balance: number | null;
    equity: number | null;
    openPnl: number | null;
    netProfit: number | null;
    netReturnPct: number | null;
    maxDrawdownPct: number | null;
    closedTrades: number | null;
    winRatePct: number | null;
    riskAtStop: number | null;
    lastCycleAt: string | null;
    position: null | {
      symbol?: string;
      side?: "buy" | "sell";
      entry: number | null;
      stop: number | null;
      volume: number | null;
      riskAmount: number | null;
      openPnl: number | null;
    };
    trades?: BertoSimulationTrade[];
  };
};

function errText(e: unknown) {
  const err = e as { status?: number; message?: string; data?: unknown } | null;
  const data = err?.data as { error?: string; message?: string } | string | null | undefined;
  const detail = typeof data === "string" ? data : data?.error ?? data?.message;
  return [err?.status ? `HTTP ${err.status}` : null, detail ?? err?.message ?? String(e)].filter(Boolean).join(" · ");
}

export function BertoSimulationsPanel() {
  const { user } = useUser();
  const { locale, t } = useI18n();
  const raw = t as unknown as (k: string) => string | undefined;
  const tx: Tx = (k, fb) => raw(k) ?? fb ?? k;
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const f: Fmt = {
    date: (v) => (v ? new Intl.DateTimeFormat(loc, { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome" }).format(new Date(v)) : tx("bsp.na")),
    money: (v, cur) => (v == null ? tx("bsp.na") : `${v.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${cur ? ` ${cur}` : ""}`),
    num: (v, suf = "") => (v == null ? tx("bsp.na") : `${v.toLocaleString(loc, { maximumFractionDigits: 2 })}${suf}`),
  };
  const qc = useQueryClient();
  const queryKey = [...getGetBertoSimulationsQueryKey(), user?.id];
  const nativeDemoQueryKey = [...getGetBertoDemoExecutionQueryKey(), user?.id];
  const q = useGetBertoSimulations({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10000 } });
  const andreaQueryKey = [...getGetAndrea9QueryKey(), user?.id];
  const andreaQuery = useGetAndrea9({ query: {
    queryKey: andreaQueryKey, enabled: !!user?.id, refetchInterval: 10000, retry: false,
  } });
  const ctl = useControlBertoSimulation();
  const nativeCtl = useControlBertoDemoExecution();
  const [sel, setSel] = useState<string>();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const andrea10SimulationQuery = useGetAndrea10Simulation({ query: {
    queryKey: [...getGetAndrea10SimulationQueryKey(), user?.id],
    enabled: !!user?.id && sel === "ANDREA10_PAPER",
    refetchInterval: 10_000,
    retry: false,
  } });

  const reportUnavailable = tx("botHealth.reportUnavailable");
  const s = q.isError && q.data ? {
    ...q.data, native: unavailableBotReport(q.data.native, reportUnavailable),
    simulations: q.data.simulations.map(item => unavailableBotReport(item, reportUnavailable)),
    fiveBrains: q.data.fiveBrains ? unavailableBotReport(q.data.fiveBrains, reportUnavailable) : q.data.fiveBrains,
  } : q.data;
  const andreaReport = andreaQuery.isError && andreaQuery.data
    ? unavailableBotReport(andreaQuery.data, reportUnavailable) : andreaQuery.data;
  const paper = s?.fiveBrains;
  const runtime = paper?.runtime;
  const proposal = (runtime?.entryProposal ?? runtime?.proposal) as Record<string, unknown> | undefined;
  const adaptive = runtime?.adaptiveLearning as Record<string, unknown> | undefined;
  const learning = runtime?.bertoLearning as Record<string, unknown> | undefined;
  const sourceSummary = learning?.sourceSummary as Record<string, { closedTrades?: number }> | undefined;
  const numeric = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
  const text = (v: unknown) => typeof v === "string" ? v : undefined;
  const fiveBrains: FiveBrainsGridData = {
    // Shared PAPER reporting must not fall back to the independently authorized legacy evaluator.
    state: paper?.phase ?? "NOT_STARTED", reason: text(runtime?.reason) ?? paper?.reason ?? undefined,
    cycleAt: paper?.lastCycleAt ?? undefined, symbol: "US500 / USTECH",
    decision: text(proposal?.decision), score: numeric(proposal?.finalScore),
    baselineDecision: text((runtime?.proposal as Record<string, unknown> | undefined)?.decision) ?? text(learning?.baselineDecision),
    baselineScore: numeric((runtime?.proposal as Record<string, unknown> | undefined)?.finalScore) ?? numeric(learning?.baselineScore),
    learningApplied: adaptive ? adaptive.phase === "EXPLORING" || adaptive.phase === "VALIDATED"
      : typeof learning?.applied === "boolean" ? learning.applied : null,
    learningPhase: text(adaptive?.phase),
    sampleSize: numeric(adaptive?.sourceObservations) ?? numeric(learning?.sampleSize),
    minimumSampleSize: adaptive ? 0 : numeric(learning?.minimumSampleSize),
    winRatePct: numeric(adaptive?.sourceWinRatePct) ?? numeric(learning?.winRatePct),
    berto1Closed: numeric(adaptive?.sourceDemo) ?? numeric(sourceSummary?.BERTO_1_DEMO?.closedTrades),
    berto2to10Closed: numeric(adaptive?.sourcePaper) ?? numeric(sourceSummary?.BERTO_2_10_PAPER?.closedTrades),
    riskChecks: runtime?.riskChecks,
    runtime,
    paper: paper ? { ...paper, reason: paper.reason ?? undefined } : undefined,
  };
  const sims = [...(s?.simulations ?? [])].sort((a, b) => a.number - b.number);
  const mainPaper = sims.find((x) => x.strategyId === "BERTO_GOLDEN_SETUP_PAPER");
  const selectedBotId = sel ?? sims[0]?.strategyId;
  const p = sims.find((x) => x.strategyId === selectedBotId);
  const nativeSettingsQuery = useGetStrategyOperationalStatus({ query: {
    queryKey: [...getGetStrategyOperationalStatusQueryKey(), user?.id],
    enabled: !!user?.id && selectedBotId === "BERTO_GOLDEN_SETUP",
    staleTime: 15_000, retry: false,
  } });
  const name = (n: number) => tx(`bsp.name.${n}`, "");
  const phase = (v: string, marketStatus?: string) => v === "WAIT_SESSION"
    ? tx(bertoCardLabelKey({ phase: v, enabled: true, stale: false, marketStatus }))
    : tx(`bvp.phase.${v}`, v);

  const send = (strategyId: string, data: BertoSimulationControlInput) => {
    setMsg(undefined);
    ctl.mutate({ strategyId, data }, {
      onSuccess: (r: BertoSimulationComparison) => {
        qc.setQueryData(queryKey, r);
        void qc.invalidateQueries({ queryKey });
        setMsg({ ok: true, text: tx("bsp.updated") }); setConfirm(null);
      },
      onError: (e) => { setMsg({ ok: false, text: `${tx("bsp.errPrefix")}: ${errText(e)}` }); setConfirm(null); },
    });
  };
  const closeBot = (strategyId: string) => {
    if (strategyId !== "BERTO_GOLDEN_SETUP") {
      send(strategyId, { action: "close" });
      return;
    }
    nativeCtl.mutate({ data: { action: "stop" } }, {
      onSuccess: (result) => {
        qc.setQueryData(nativeDemoQueryKey, result);
        void qc.invalidateQueries({ queryKey: nativeDemoQueryKey });
        void qc.invalidateQueries({ queryKey });
        void qc.invalidateQueries({ queryKey: getGetStrategyOperationalStatusQueryKey() });
        setMsg({ ok: true, text: tx("bsp.updated") });
      },
      onError: (error) => setMsg({ ok: false, text: `${tx("bsp.errPrefix")}: ${errText(error)}` }),
    });
  };
  const configure = (c: ConfigInput) => p && send(p.strategyId, { action: "configure", ...c });
  const startable = (x: BertoSimulationPortfolio) => !x.enabled && x.phase !== "CLOSING" &&
    !(needsSymbol(x) && !x.brokerSymbol);
  const confirmTargets = confirm === "ALL" ? sims : sims.filter((x) => x.strategyId === confirm);
  const warns = (xs: BertoSimulationPortfolio[]) => [
    xs.some((x) => /USDJPY/i.test(x.strategyId + x.symbol)) && tx("bsp.warnUsdjpy"),
    xs.some((x) => /FADE/i.test(x.strategyId)) && tx("bsp.warnFade"),
    xs.some((x) => /STRADDLE/i.test(x.strategyId)) && tx("bsp.warnStraddle"),
  ].filter(Boolean) as string[];

  const nm = s?.nativeMetrics;
  const savedCaps = [...new Set(sims.map((x) => x.initialCapital).filter((v): v is number => v != null))];
  const capMismatch = savedCaps.length > 1;
  const commonCap = savedCaps[0] ?? s?.capitalDefault;
  const riskTxt = (x: BertoSimulationPortfolio) => `${x.riskPercent}% ${x.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk")}`;
  const openPnl = (x: BertoSimulationPortfolio) => x.equity != null && x.balance != null ? x.equity - x.balance : null;
  const totalPnl = (x: BertoSimulationPortfolio) => x.equity != null && x.initialCapital != null ? x.equity - x.initialCapital : null;
  const totalReturn = (x: BertoSimulationPortfolio) => x.equity != null && x.initialCapital != null && x.initialCapital > 0
    ? (x.equity - x.initialCapital) / x.initialCapital * 100 : null;
  const simStatusInput = (x: BertoSimulationPortfolio) => ({
    dataHealth: x.dataHealth, now: Date.now(),
    phase: x.phase,
    enabled: x.enabled,
    stale: x.enabled && (!x.lastCycleAt || Date.now() - new Date(x.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS),
    hasOpen: x.positions.some(position => position.status === "OPEN"),
    hasPending: x.positions.some(position => position.status === "PENDING"),
    marketStatus: s?.marketSessions.find((session) => session.number === x.number)?.status,
  });
  const now = useObservationClock();
  const detailModel = !selectedBotId || !s ? null
    : selectedBotId === "ANDREA10_PAPER"
      ? andrea10SimulationQuery.data ? buildAndrea10Detail(andrea10SimulationQuery.data, tx, f) : null
    : selectedBotId === "BERTO_GOLDEN_SETUP" ? buildNativeBertoDetail(s, tx, f, now,
      nativeSettingsQuery.data?.settings, nativeSettingsQuery.isLoading, nativeSettingsQuery.isError,
      nativeSettingsQuery.data?.settingsUpdatedAt)
          : selectedBotId === "FIVE_BRAINS_PAPER" ? buildFiveBrainsDetail(s.fiveBrains, tx, f, now, s.marketSessions)
        : selectedBotId === "STATISTICAL_MEAN_REVERSION_V1"
        ? andreaReport ? buildAndrea9Detail(andreaReport, tx, f, now, s.marketSessions) : null
          : p ? buildBertoSimulationDetail(p, tx, f, now, s.marketSessions.find((session) => session.number === p.number)) : null;
  const detailLoading = !!selectedBotId && (
    (!s && q.isLoading) ||
    (selectedBotId === "ANDREA10_PAPER" && !andrea10SimulationQuery.data && andrea10SimulationQuery.isLoading) ||
    (selectedBotId === "STATISTICAL_MEAN_REVERSION_V1" && !andreaQuery.data && andreaQuery.isLoading)
  );
  const detailUnavailable = !!selectedBotId && (
    (!s && q.isError) ||
    (selectedBotId === "ANDREA10_PAPER" && andrea10SimulationQuery.isError && !andrea10SimulationQuery.data) ||
    (selectedBotId === "STATISTICAL_MEAN_REVERSION_V1" && andreaQuery.isError && !andreaQuery.data)
  );
  const selectBot = (id: string) => {
    setSel(id);
    document.getElementById("bsp-detail")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const tradeState = (x: BertoSimulationPortfolio) => tx(bertoCardLabelKey(simStatusInput(x)));
  const nativeStatusInput = s ? {
    dataHealth: s.native.dataHealth, now,
    phase: s.native.phase,
    enabled: s.native.enabled,
    stale: s.native.enabled && (!s.native.lastCycleAt ||
      Date.now() - new Date(s.native.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS),
    error: bertoNeedsIntervention(s.native),
    hasOpen: s.native.orders.some((order) => order.status.toUpperCase() === "OPEN"),
    marketStatus: s.marketSessions.find((session) => session.number === 1)?.status,
  } : null;
  const btn = "rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-40";

  const confirmBox = s && confirm && (
    <div role="alertdialog" aria-labelledby="bsp-confirm" className="rounded-md border border-primary/50 bg-background p-3" data-testid="dialog-sim-start">
      <p id="bsp-confirm" className="text-xs font-bold text-foreground">{tx("bsp.confirmTitle")}</p>
      <p className="mt-1 text-[11px] text-foreground">{confirm === "ALL" ? `${tx("bsp.confirmAll")}: ` : ""}{confirmTargets.map((x) => `BERTO ${x.number} ${name(x.number)} (${riskTxt(x)})`).join(", ")}</p>
      {confirm === "ALL" && <p className="mono mt-1 text-[11px] text-foreground">{tx("bsp.capitalAll")}: {f.money(commonCap ?? null, s.currency)}</p>}
      <p className="mt-1 text-[11px] text-muted-foreground">{tx("bsp.confirmBody")}</p>
      {warns(confirmTargets).map((w) => <p key={w} className="mt-1 text-[11px] text-primary">{w}</p>)}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={ctl.isPending || confirmTargets.length === 0} onClick={() => confirm !== "ALL" && send(confirm, { action: "start" })} className={`${btn} bg-primary text-primary-foreground`} data-testid="button-sim-start-confirm">{ctl.isPending ? tx("bsp.working") : tx("bsp.confirm")}</button>
        <button type="button" onClick={() => setConfirm(null)} className={`${btn} border border-border text-foreground`} data-testid="button-sim-start-cancel">{tx("bsp.cancel")}</button>
      </div>
    </div>
  );

  return (
    <section className="my-5 panel min-w-0 max-w-full overflow-hidden break-words p-4 md:p-6" aria-labelledby="bsp-title" data-testid="panel-berto-simulations">
      <SectionLabel aside={<span className="flex flex-wrap items-center justify-end gap-2"><Badge tone="teal">{tx("bsp.paper")}</Badge><InfoButton title={tx("bsp.title")} testId="button-info-berto-simulations"><p>{tx("bsp.info")}</p></InfoButton></span>}>
        <span id="bsp-title">{tx("bsp.title")}</span>
      </SectionLabel>
      <p className="text-xs text-muted-foreground">{tx("bsp.sub")}</p>

      {q.isLoading && <div className="mt-4 space-y-2" aria-busy="true" data-testid="status-sims-loading"><p className="text-xs text-muted-foreground">{tx("bsp.loading")}</p><div className="skeleton h-24" /><div className="skeleton h-40" /></div>}
      {q.isError && (
        <div className="mt-4" role="alert" data-testid="status-sims-error">
          <Notice tone={bertoRequestNeedsIntervention(q.error) ? "negative" : "amber"}><span>{tx(bertoRequestNeedsIntervention(q.error) ? "outcome.intervention" : "outcome.recovering")} <span className="mono">{errText(q.error)}</span></span></Notice>
          <button type="button" onClick={() => void q.refetch()} className={`${btn} mt-2 border border-border text-foreground`} data-testid="button-sims-retry">{tx("bsp.retry")}</button>
        </div>
      )}

      <div className="mt-4"><BotOperationsPanel channel="PAPER" /></div>
      {s && (
        <div className="mt-4 min-w-0 space-y-5">
          <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-secondary/25 p-3 text-xs" data-testid="status-sim-source">
            <span className="text-muted-foreground">{tx("bsp.source")}:</span>
            <span className="mono min-w-0 break-all text-foreground">{s.sourceDevice ?? tx("bsp.noSource")}</span>
            <Badge tone={s.sourceOnline ? "positive" : "negative"}>{s.sourceOnline ? tx("bsp.sourceOnline") : tx("bsp.sourceOffline")}</Badge>
            <InfoButton title={tx("bsp.sharedAccess")} testId="button-info-shared-market-access">
              <p>{tx("bsp.sharedAccessInfo")}</p>
            </InfoButton>
            <span className="ml-auto flex items-center gap-1"><span className="text-muted-foreground">{tx("bsp.limits")}</span><InfoButton title={tx("bsp.limits")} testId="button-info-sim-limits"><p>{tx("bsp.limitsInfo")}</p></InfoButton></span>
          </div>
          <div className="rounded-md border border-border bg-background/45 p-3 text-[11px]" data-testid="panel-bot-platform-map">
            <p className="mb-2 font-semibold text-foreground">{tx("lab.channel.mapTitle")}</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th scope="col" className="px-2 py-1.5 font-medium">{tx("lab.channel.mapBot")}</th>
                    <th scope="col" className="px-2 py-1.5 font-medium">{tx("lab.channel.mapExecution")}</th>
                    <th scope="col" className="px-2 py-1.5 font-medium">{tx("lab.channel.mapSimulation")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["BERTO 1", "mt5Native", "mt5Orders", "paperFeed"] as const,
                    ["BERTO 2", "paperOnly", "mt5Data", "paperFeed"] as const,
                    ["BERTO 3", "berto3Demo", "mt5Orders", "berto3DemoFeed"] as const,
                    ...Array.from({ length: 6 }, (_, index) => [`BERTO ${index + 4}`, "paperOnly", "mt5Data", "paperFeed"] as const),
                    ["BERTO 10", "mt4External", "mt4OrdersMt5Data", "paperFeed"] as const,
                    ["BERTO 11", "paperOnly", "mt4Data", "paperFeedMt4"] as const,
                    ["5 Brains", "paperOnly", "mt5Data", "paperFeed"] as const,
                    ["ANDREA9", "paperOnly", "mt5Data", "paperFeed"] as const,
                    ["ANDREA10", "mt5Native", "mt5Orders", "paperFeed"] as const,
                  ].map(([bot, execution, platform, simulation]) => (
                    <tr key={bot} className="border-b border-border/60 last:border-0" data-testid={`row-platform-${bot.toLowerCase().replaceAll(" ", "-")}`}>
                      <th scope="row" className="px-2 py-1.5 font-semibold text-foreground">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="whitespace-nowrap">{bot}</span>
                          {(() => { const n = /^BERTO (10|11)$/.exec(bot); const term = n ? sims.find((x) => x.number === Number(n[1]))?.terminal : undefined;
                            return term ? <Badge tone="neutral">{`${term} · ${tx("ops.dataSource")}`}</Badge> : <Badge tone="neutral">{tx(`lab.channel.platform.${platform}`)}</Badge>; })()}
                        </span>
                      </th>
              <td className="px-2 py-1.5 text-muted-foreground">{tx(`lab.channel.execution.${execution}`)}</td>
                      <td className="px-2 py-1.5 text-muted-foreground">{tx(`lab.channel.${simulation}`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground">{tx("lab.channel.mapNote")}</p>
          </div>
          <div className="min-w-0 space-y-2" data-testid="section-live-compare">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="eyebrow">{tx("cmp.title")}</h3>
              <InfoButton title={tx("cmp.infoTitle")} testId="button-info-live-compare">
                <p>{tx("cmp.info")}</p>
                <p className="mt-2">{tx("cmp.legendBackground")}</p>
                <p className="mt-2">{tx("cmp.legendBorder")}</p>
                <p className="mt-2">{tx("cmp.legendPulse")}</p>
              </InfoButton>
              <InfoButton title={tx("cmp.legendTitle")} label={tx("cmp.legendButton")} testId="button-info-comparison-legend">
                <p>{tx("cmp.legendIntro")}</p>
                <p><Badge tone="positive">{tx("cmp.legendGreenLabel")}</Badge> {tx("cmp.legendGreen")}</p>
                <p><Badge tone="amber">{tx("cmp.legendOrangeLabel")}</Badge> {tx("cmp.legendOrange")}</p>
                <p><Badge tone="negative">{tx("cmp.legendRedLabel")}</Badge> {tx("cmp.legendRed")}</p>
                <p><Badge tone="neutral">{tx("cmp.legendGrayLabel")}</Badge> {tx("cmp.legendGray")}</p>
                <p>{tx("cmp.legendMarket")}</p>
                <p className="font-semibold text-foreground">{tx("cmp.legendCardTitle")}</p>
                <p>{tx("cmp.legendBackground")}</p>
                <p>{tx("cmp.legendBorder")}</p>
                <p>{tx("cmp.legendPulse")}</p>
                <div className="space-y-1.5 border-t border-border pt-3">
                  <h4 className="font-semibold text-foreground">{tx("cmp.legendStatesTitle")}</h4>
                  <p><strong className="text-foreground">{tx("bvp.phase.WAIT_DATA")}:</strong> {tx("cmp.legendWaitData")}</p>
                  <p><strong className="text-foreground">{tx("bsp.waitSignal")}:</strong> {tx("cmp.legendWaitSignal")}</p>
                  <p><strong className="text-foreground">{tx("cmp.waitMarketSession")}:</strong> {tx("cmp.legendMarketSession")}</p>
                  <p><strong className="text-foreground">{tx("cmp.methodWindow")}:</strong> {tx("cmp.legendMethodWindow")}</p>
                  <p><strong className="text-foreground">{tx("bvp.phase.WAIT_FIRST_CANDLE")}:</strong> {tx("cmp.legendWaitFirstCandle")}</p>
                  <p><strong className="text-foreground">{tx("bvp.phase.WAIT_QUOTE")}:</strong> {tx("cmp.legendWaitQuote")}</p>
                  <p><strong className="text-foreground">{tx("bvp.phase.WAIT_MAPPING")}:</strong> {tx("cmp.legendWaitMapping")}</p>
                  <p><strong className="text-foreground">{tx("bsp.waitExecution")}:</strong> {tx("cmp.legendPending")}</p>
                  <p><strong className="text-foreground">{tx("bsp.tradeActive")}:</strong> {tx("cmp.legendOpen")}</p>
                  <p><strong className="text-foreground">{tx("cmp.legendClosedTitle")}:</strong> {tx("cmp.legendClosed")}</p>
                </div>
                <div className="space-y-1.5 border-t border-border pt-3">
                  <h4 className="font-semibold text-foreground">{tx("cmp.legendCapitalTitle")}</h4>
                  <p>{tx("cmp.legendCapital")}</p>
                  <p>{tx("cmp.legendRisk")}</p>
                </div>
              </InfoButton>
              <InfoButton title={tx("cmp.market")} testId="button-info-comparison-market"><p>{tx("cmp.marketInfo")}</p></InfoButton>
              <span className="ml-auto flex flex-wrap gap-2">
                <span className="self-center text-[11px] text-muted-foreground" data-testid="text-sim-start-per-bot">{tx("ops.startPerBot")}</span>
                <button type="button" disabled={ctl.isPending || !sims.some((x) => x.enabled)} onClick={() => send("ALL", { action: "pause" })} className={`${btn} border border-border text-foreground`} data-testid="button-sim-pause-all">{tx("bsp.pauseAll")}</button>
              </span>
            </div>
            <SimulationRefreshStatus
              label={tx("cmp.lastRefresh")}
              updatedAt={q.dataUpdatedAt ? new Intl.DateTimeFormat(loc, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Rome" }).format(q.dataUpdatedAt) : tx("bsp.na")}
              refreshing={q.isFetching ? tx("cmp.refreshing") : undefined}
              error={q.isError ? tx("cmp.refreshError") : undefined}
              note={tx("cmp.pollNote")}
            />
            {capMismatch && <Notice><span>{tx("bsp.capitalMismatch")}</span></Notice>}
            {confirmBox}
            {msg && <p role="status" className={`text-xs ${msg.ok ? "text-positive" : "text-destructive"}`} data-testid="text-sim-message">{msg.text}</p>}
            <BertoComparisonGrid ownerId={user?.id ?? null} readFailed={q.isError} receivedAt={q.dataUpdatedAt} s={s} sims={sims} mainPaper={mainPaper} fiveBrains={fiveBrains} tx={tx} f={f} selected={selectedBotId}
              pending={ctl.isPending || nativeCtl.isPending} now={now} startable={startable}
              extraCards={<><Berto3DemoCard demo={s.berto3Demo} now={now} readFailed={q.isError} /><Andrea10ComparisonCard marketSessions={s.marketSessions} selected={selectedBotId === "ANDREA10_PAPER"}
                  onSelect={() => selectBot("ANDREA10_PAPER")} />
                <Andrea9Panel selected={selectedBotId === "STATISTICAL_MEAN_REVERSION_V1"}
                  capitalUsage={s.capitalUsage?.find(u => u.strategyId === "STATISTICAL_MEAN_REVERSION_V1")}
                  marketSessions={s.marketSessions}
                  onSelect={() => selectBot("STATISTICAL_MEAN_REVERSION_V1")} /></>}
              onSelect={selectBot}
              onStart={(id) => id === "FIVE_BRAINS_PAPER" ? send(id, { action: "start" }) : setConfirm(id)}
              onPause={(id) => send(id, { action: "pause" })} onClose={closeBot} />
            <p className="text-[10px] text-muted-foreground">{tx("cmp.footnote")}</p>
          </div>

          <details className="rounded-md border border-border bg-secondary/15 px-3 py-2" data-testid="disclosure-sim-full-metrics">
            <summary className="cursor-pointer text-xs font-semibold text-foreground">{tx("cmp.fullMetrics")}</summary>
            <div className="mt-3 space-y-4">
          {s.warnings.length > 0 && (
            <div className="min-w-0 rounded-md border border-primary/25 bg-primary/5 p-3 text-[11px]" data-testid="list-sim-warnings">
              <div className="flex items-center gap-2"><span className="font-semibold text-primary">{tx("bsp.warnings")}</span><InfoButton title={tx("bsp.technical")} testId="button-info-sim-warning-codes"><p className="mono break-words">{s.warnings.join(", ")}</p></InfoButton></div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">{[...new Set(s.warnings.map((w) => tx(`bsp.warn.${w}`, tx("bsp.warn.unknown"))))].map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}
          <div className="min-w-0 rounded-md border border-accent/30 bg-accent/5 p-3" data-testid="card-native-berto1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs font-bold text-foreground"><span className="mono">BERTO 1</span><span className="font-normal text-muted-foreground">{name(1)}</span><Badge tone="teal">{tx("bsp.native")}</Badge><InfoButton title={tx("bsp.nativeTitle")} testId="button-info-native-berto1"><p>{tx("bsp.nativeInfo")}</p>{s.native.message && <p className="mono mt-2 break-words">{s.native.message}</p>}</InfoButton></span>
              <Link href="/axi-demo" className="text-[11px] font-semibold text-primary" data-testid="link-sim-axi-controls">{tx("bsp.toAxi")}</Link>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-4">
              {([[tx("bsp.state"), nativeStatusInput ? tx(bertoCardLabelKey(nativeStatusInput)) : phase(s.native.phase)], [tx("bsp.trades"), String(nm?.closedTrades ?? 0)], [tx("bsp.nativeRealizedPnl"), f.money(nm?.netProfit ?? null, s.native.currency)], [tx("bsp.nativeRealizedReturn"), f.num(nm?.netReturnPct ?? null, "%")], [tx("bsp.dd"), f.num(nm?.maxDrawdownPct ?? null, "%")], [tx("bsp.pf"), f.num(nm?.profitFactor ?? null)], [tx("bsp.costs"), f.money(nm?.totalCosts ?? null, s.native.currency)], [tx("bsp.period"), nm?.from ? `${f.date(nm.from)} · ${tx("bsp.nativePeriod")}` : tx("bsp.na")]] as [string, string][]).map(([k, v]) => (
                <div key={k} className="min-w-0"><dt className="text-muted-foreground">{k}</dt><dd className="mono break-words text-foreground">{v}</dd></div>
              ))}
            </dl>
            <p className="mt-2 text-[11px] text-muted-foreground">{tx("bsp.nativeDemo")}</p>
            {s.native.error && (mt5HealthDiagnosticKey(s.native.healthDiagnostic)
              ? <Mt5HealthDiagnostic code={s.native.healthDiagnostic} />
              : <div className={`mt-2 flex items-center gap-2 text-[11px] ${isBertoReadRecovering(s.native) ? "text-amber" : "text-destructive"}`} data-testid="text-native-error"><span>{tx(isBertoReadRecovering(s.native) ? "outcome.recovering" : "bvp2.failure")}</span><InfoButton title={tx("bsp.technical")} testId="button-info-native-error"><p className="mono break-words">{s.native.error}</p></InfoButton></div>)}
          </div>

          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h3 className="eyebrow">{tx("bsp.compare")}</h3><InfoButton title={tx("bsp.compare")} testId="button-info-sim-compare"><p>{tx("bsp.compareInfo")}</p></InfoButton>
            </div>
            <div className="max-w-full overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[52rem] text-left text-[11px]" data-testid="table-sim-compare">
                <thead className="bg-secondary/45 text-muted-foreground"><tr>
                  {["bsp.method", "bsp.state", "bsp.risk", "bsp.trades", "bsp.openPnl", "bsp.profit", "bsp.ret", "bsp.dd", "bsp.win", "bsp.pf", "bsp.avgR", "bsp.costs", "bsp.currency"].map((k) => <th key={k} className="px-2 py-2 font-semibold">{tx(k)}</th>)}
                </tr></thead>
                <tbody>
                  {sims.map((x) => (
                    <tr key={x.strategyId} onClick={() => setSel(x.strategyId)} className={`cursor-pointer border-t border-border hover:bg-secondary/30 ${x === p ? "bg-primary/5" : ""}`} data-testid={`row-sim-compare-${x.number}`}>
                      <td className="px-2 py-2"><span className="mono font-bold text-foreground">BERTO {x.number}</span> <span className="text-muted-foreground">{name(x.number) || x.label}</span><span className="mono block text-[10px] text-muted-foreground">{x.brokerSymbol ?? x.symbol}{x.terminal ? ` · ${x.terminal}` : ""}{x.sourceStatus === "MIGRATION_REQUIRED" ? ` · ${tx("ops.sourceStatus.MIGRATION_REQUIRED")}` : ""}</span></td>
                      <td className="px-2 py-2"><Badge tone={bertoCardStatus(simStatusInput(x)).badgeTone}>{tradeState(x)}</Badge></td>
                      <td className="mono px-2 py-2">{riskTxt(x)}</td>
                      <td className="mono px-2 py-2">{x.closedTrades}</td>
                      <td className={`mono px-2 py-2 ${(openPnl(x) ?? 0) < 0 ? "text-destructive" : "text-positive"}`}>{f.money(openPnl(x), x.currency)}</td>
                      <td className={`mono px-2 py-2 ${(totalPnl(x) ?? 0) < 0 ? "text-destructive" : "text-positive"}`}>{f.money(totalPnl(x), x.currency)}</td>
                      <td className="mono px-2 py-2">{f.num(totalReturn(x), "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.maxDrawdownPct, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.winRate, "%")}</td>
                      <td className="mono px-2 py-2">{f.num(x.profitFactor)}</td>
                      <td className="mono px-2 py-2">{f.num(x.averageR)}</td>
                      <td className="mono px-2 py-2">{f.money(x.totalCosts)}</td>
                      <td className="mono px-2 py-2">{x.currency ?? s.currency ?? tx("bsp.na")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground" data-testid="text-sim-no-winner">{tx("bsp.noWinner")} {tx("bsp.paper")}: {tx("bsp.paperPeriod")} · {tx("bsp.native")}: {tx("bsp.nativePeriod")}.</p>
          </div>

            </div>
          </details>

          {selectedBotId && (
            <div id="bsp-detail" className="min-w-0 scroll-mt-4 space-y-3 border-t border-border pt-4">
              <label className="sr-only" htmlFor="bsp-method">{tx("bsp.method")}</label>
              <select id="bsp-method" value={selectedBotId} onChange={(e) => setSel(e.target.value)} className="w-full min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm font-semibold text-foreground sm:hidden" data-testid="select-sim-method">
                <option value="BERTO_GOLDEN_SETUP">BERTO 1 — {name(1)}</option>
                <option value="ANDREA10_PAPER">ANDREA10 — PAPER</option>
                <option value="STATISTICAL_MEAN_REVERSION_V1">ANDREA9</option>
                <option value="FIVE_BRAINS_PAPER">{tx("bsp.fiveBrainsTitle")}</option>
                {sims.map((x) => <option key={x.strategyId} value={x.strategyId}>BERTO {x.number} — {name(x.number) || x.label}</option>)}
              </select>
              <BotDetailPanel model={detailModel} tx={tx} f={f} loading={detailLoading}
                capitalUsage={s.capitalUsage?.find(u => u.strategyId === selectedBotId)}
                unavailable={detailUnavailable} testIdPrefix="selected-bot-detail"
                historyOwnerId={user?.id}
                parametersContent={selectedBotId === "STATISTICAL_MEAN_REVERSION_V1"
                  ? <Andrea9ParametersEditor /> : undefined} />
              {p && <SimulationDetail key={p.strategyId} p={p} tx={tx} f={f} pending={ctl.isPending}
                defaultCapital={p.strategyId === "BERTO_VARIANT_10" || p.strategyId === "BERTO_VARIANT_11" ? 10_000 : s.capitalDefault}
                onConfigure={configure} mode="configuration" />}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
