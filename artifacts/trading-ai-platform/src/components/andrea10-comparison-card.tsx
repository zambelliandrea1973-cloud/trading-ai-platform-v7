import { useRef, useState } from "react";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAndrea10QueryKey, getGetAndrea10SimulationQueryKey,
  useControlAndrea10Simulation, useGetAndrea10, useGetAndrea10Simulation,
} from "@workspace/api-client-react";
import type { Andrea10Control } from "@workspace/api-client-react";
import type { BertoMarketSession } from "@workspace/api-client-react";
import { Link } from "wouter";
import { Badge } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { useObservationClock } from "@/hooks/use-observation-clock";
import { BotDataHealth } from "./bot-data-health";
import { BotCapitalMetrics } from "./bot-capital-metrics";
import { BotRiskDisclosure } from "./bot-risk-disclosure";
import { ComparisonMetricCell as Cell, ComparisonStandardMetrics, staleFields } from "./comparison-standard-metrics";
import { botCardAppearance, financialTone, linkTone } from "./bot-card-appearance";
import { useMetricRetentionGroup } from "@/hooks/use-metric-retention";
import { isSourceCurrent, metricValue, retentionScope } from "@/lib/metric-retention";
import { aggregateMarketStatus, BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus } from "./berto-card-status";
import { ANDREA10_INITIAL_COSTS, buildAndrea10Control, buildAndrea10PaperControl, readAndrea10Costs } from "@/lib/andrea10-control";
import { ComparisonMarketLine } from "./comparison-market-line";
import { OpenPositionMarket } from "./open-position-market";
import { andrea10AccountSamples, andrea10PaperCapital } from "@/lib/andrea10-reporting-view";

type Pending = "OFF";

export function apiErrorReason(e: unknown): string | undefined {
  const err = e as { data?: { error?: unknown; message?: unknown }; message?: unknown } | null;
  const v = err?.data?.error ?? err?.data?.message ?? err?.message;
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** LAB card: ANDREA10 PAPER channel only. Independent of the DEMO channel on /andrea10.
 * PAPER starts are direct; the separate broker DEMO controls remain explicitly confirmed. */
export function Andrea10ComparisonCard({ onSelect, selected = false, marketSessions = [] }: {
  onSelect: () => void;
  selected?: boolean;
  marketSessions?: BertoMarketSession[];
}) {
  const { user } = useUser();
  const { t, locale } = useI18n();
  const tx = (k: string, fb?: string) => (t as (key: string) => string)(k) ?? fb ?? k;
  const qc = useQueryClient();
  const now = useObservationClock();
  const simKey = [...getGetAndrea10SimulationQueryKey(), user?.id];
  const sim = useGetAndrea10Simulation({ query: { queryKey: simKey, enabled: !!user?.id, refetchInterval: 10_000, retry: false } });
  const demo = useGetAndrea10({ query: { queryKey: [...getGetAndrea10QueryKey(), user?.id], enabled: !!user?.id, refetchInterval: 15_000, retry: false } });
  const ctl = useControlAndrea10Simulation({ mutation: {
    onSettled: () => { void qc.invalidateQueries({ queryKey: getGetAndrea10SimulationQueryKey() }); },
  } });
  const [pending, setPending] = useState<Pending | null>(null);
  const [ack, setAck] = useState(false);
  const [commission, setCommission] = useState(String(ANDREA10_INITIAL_COSTS.commissionPerLot));
  const [slippage, setSlippage] = useState(String(ANDREA10_INITIAL_COSTS.slippagePoints));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Never present cached money as current: on a failed refresh the report is dropped and only
  // individually retained metrics are shown, explicitly labelled as last known with their source time.
  const r = sim.isError ? undefined : sim.data;
  const demoReport = demo.isError ? undefined : demo.data;
  const language = locale === "en" ? "en-GB" : "it-IT";
  const date = (v: string | null) => v ? new Date(v).toLocaleString(language, { timeZone: "Europe/Rome" }) : tx("a10.never");
  const f = {
    money: (v: number | null) => v == null ? t("a10.unavailable") : v.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    num: (v: number | null, suffix = "") => v == null ? t("a10.unavailable") : `${v.toLocaleString(language, { maximumFractionDigits: 2 })}${suffix ? ` ${suffix}` : ""}`,
    date,
  };
  const enabled = r?.mode === "SIMULATION";
  const openCount = r ? r.trades.filter(x => x.status === "OPEN").length : null;
  const hasOpen = (openCount ?? 0) > 0;
  const stale = enabled && (!r?.lastCycleAt || now - Date.parse(r.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const phase = !enabled && !hasOpen ? "NOT_STARTED" :
    r?.phase === "WAIT_SIGNAL" || r?.phase === "WAIT_NEXT_SIGNAL" ? "MONITORING" :
    r?.phase === "WAIT_SHARED_FEED" ? "WAIT_DATA" : r?.phase ?? "NOT_STARTED";
  const stateInput = { phase, enabled, stale, hasOpen, now,
    dataHealth: { lastVerifiedAt: r?.marketObservedAt ?? null, operationalPhase: phase,
      issueSince: null, cause: sim.isError ? t("a10.lab.readError") : null } };
  const paperStatus = bertoCardStatus(stateInput);
  const demoOpenTrades = demoReport?.trades.filter(trade => trade.mode === "DEMO" &&
    ["OPEN", "SUBMITTING", "UNCERTAIN"].includes(trade.status.toUpperCase())) ?? null;
  const demoOpenCount = demoOpenTrades?.length ?? null;
  const demoClosedCount = demoReport?.closedTrades ?? null;
  const demoNotStarted = demoReport?.mode === "OFF" && demoClosedCount === 0 && (demoOpenCount ?? 0) === 0;
  const demoObservedAt = demoReport?.marketObservedAt ?? demoReport?.lastCycleAt ?? null;
  const demoEnabled = demoReport?.mode === "DEMO";
  const demoPhase = demoReport?.phase === "WAIT_SIGNAL" || demoReport?.phase === "WAIT_NEXT_SIGNAL"
    ? "MONITORING" : demoReport?.phase ?? "NOT_STARTED";
  const demoMarketStatus = aggregateMarketStatus([
    marketSessions.find(market => market.marketId === "US500")?.status,
    marketSessions.find(market => market.marketId === "NASDAQ")?.status,
  ]);
  const demoStateInput = {
    phase: demoPhase, enabled: demoEnabled, stale: demoEnabled &&
      (!demoObservedAt || now - Date.parse(demoObservedAt) > BERTO_STATUS_STALE_MS),
    hasOpen: (demoOpenCount ?? 0) > 0,
    hasPending: !!demoReport?.trades.some(trade => ["PENDING", "SUBMITTING", "UNCERTAIN"]
      .includes(trade.status.toUpperCase())),
    marketStatus: demoMarketStatus, now,
    dataHealth: { lastVerifiedAt: demoObservedAt, operationalPhase: demoPhase, issueSince: null,
      cause: demo.isError ? apiErrorReason(demo.error) ?? t("a10.lab.readError") : null },
  };
  const demoStatus = bertoCardStatus(demoStateInput);
  const demoOpenIds = demoOpenTrades ? demoOpenTrades.map(trade => trade.id).sort().join("+") || "flat" : null;
  const demoLastScope = useRef<string | null>(null);
  const liveDemoScope = demoReport ? retentionScope(user?.id, "ANDREA10", "DEMO", ["DEMO"]) : null;
  if (liveDemoScope) demoLastScope.current = liveDemoScope;
  if (demoLastScope.current && user?.id && !demoLastScope.current.startsWith(`${user.id}|`)) demoLastScope.current = null;
  const demoScope = liveDemoScope ?? (demo.isError ? demoLastScope.current : null);
  const demoRetained = useMetricRetentionGroup(user?.id, {
    a10demo: { scope: demoScope, receivedAt: demo.dataUpdatedAt, samples: !demoReport ? null : {
      openCount: { value: demoOpenCount, at: demoReport.marketObservedAt ?? demoReport.lastCycleAt, epoch: demoOpenIds },
    } },
  }).a10demo ?? {};
  const demoPositionCount = metricValue(demoRetained, "openCount");
  const demoCountStale = demoRetained.openCount?.stale
    ? { at: demoRetained.openCount.at, value: demoRetained.openCount.value } : undefined;
  const statusLabel = !demoReport
    ? (demo.isError ? apiErrorReason(demo.error) ?? t("a10.lab.readError") : t("a10.loading"))
    : tx(bertoCardLabelKey(demoStateInput));
  const paperStatusLabel = !r
    ? (sim.isError ? t("a10.lab.readError") : t("a10.loading"))
    : tx(bertoCardLabelKey(stateInput));
  // The server nulls equity/openProfit when its mark is older than 10 s; retain per field in the UI only.
  const openIds = r ? r.trades.filter(x => x.status === "OPEN").map(x => x.id).sort().join("+") || "flat" : null;
  // No server portfolio/reset identity: memory-only. The last scope is kept in a ref so a read
  // failure keeps showing this mounted card's own portfolio, never a persisted one.
  const lastScope = useRef<string | null>(null);
  const liveScope = r ? retentionScope(user?.id, "ANDREA10", "PAPER", [r.initialCapital ?? null]) : null;
  if (liveScope) lastScope.current = liveScope;
  if (lastScope.current && user?.id && !lastScope.current.startsWith(`${user.id}|`)) lastScope.current = null;
  const a10Scope = liveScope ?? (sim.isError ? lastScope.current : null);
  const markAt = r?.marketObservedAt ?? null;
  const markCurrent = openIds === "flat" || isSourceCurrent(markAt, now, { blocked: sim.isError });
  const rv = useMetricRetentionGroup(user?.id, { a10: { scope: a10Scope, receivedAt: sim.dataUpdatedAt, samples: !r ? null : {
    equity: { value: r.equity, at: markAt, epoch: openIds, current: markCurrent },
    openProfit: { value: r.openProfit, at: markAt, epoch: openIds, current: markCurrent },
    stopRisk: { value: r.stopRisk, at: markAt, epoch: openIds },
    capital: { value: r.initialCapital, at: null, epoch: null },
    closedTrades: { value: r.closedTrades, at: r.lastCycleAt, epoch: null },
    netProfit: { value: r.netProfit, at: r.lastCycleAt, epoch: null },
    winRate: { value: r.winRate, at: r.lastCycleAt, epoch: null },
    openCount: { value: openCount, at: r.lastCycleAt, epoch: null },
  } } }).a10 ?? {};
  const hasRetained = Object.keys(rv).length > 0;
  const cap = andrea10PaperCapital(r, metricValue(rv, "capital"));
  const lastAccountScope = useRef<string | null>(null);
  const currentAccountScope = demoReport?.nativeAccountScope
    ? retentionScope(user?.id, "ANDREA10", "DEMO", [demoReport.nativeAccountScope]) : null;
  if (currentAccountScope) lastAccountScope.current = currentAccountScope;
  if (!user?.id || !lastAccountScope.current?.startsWith(`${user.id}|`)) lastAccountScope.current = null;
  const accountScope = currentAccountScope ?? (demo.isError ? lastAccountScope.current : null);
  const account = demoReport?.nativeAccount;
  const accountCurrency = useRef<{ scope: string; currency: string } | null>(null);
  if (accountScope && account?.currency) accountCurrency.current = { scope: accountScope, currency: account.currency };
  const currency = accountCurrency.current?.scope === accountScope ? accountCurrency.current?.currency : null;
  const accountView = useMetricRetentionGroup(user?.id, { account: {
    scope: accountScope, receivedAt: demo.dataUpdatedAt,
    samples: andrea10AccountSamples(account, now, demo.isError),
  } }).account ?? {};
  const eq = metricValue(rv, "equity");
  const totalPnl = eq != null && cap != null ? eq - cap : null;
  const totalPct = totalPnl != null && cap != null && cap > 0 ? totalPnl / cap * 100 : null;
  const notStarted = !!r && r.mode === "OFF" && r.closedTrades === 0 && !hasOpen && r.initialCapital == null;
  const look = botCardAppearance(
    financialTone({ totalPnl, noVerifiedTrades: notStarted || (!!r && r.closedTrades === 0 && !hasOpen) }),
    linkTone(demoStateInput, { readFailed: demo.isError }));
  const markStale = (k: string) => rv[k]?.stale ? { at: rv[k]!.at, value: rv[k]!.value } : undefined;
  const costs = readAndrea10Costs(commission, slippage);
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100";
  const marketById = new Map(marketSessions.map((market) => [market.marketId, market]));
  const marketLine = (symbol: string, marketId: BertoMarketSession["marketId"]) => {
    const market = marketById.get(marketId);
    const marketState = market?.status ?? "UNKNOWN";
    return <ComparisonMarketLine key={symbol} symbol={symbol} status={marketState}
      checkedAt={market?.checkedAt} tx={tx} f={f}
      testId={`status-market-andrea10-${symbol.toLowerCase()}`} />;
  };

  const submit = () => {
    if (!pending || !ack) return;
    let data: Andrea10Control;
    try { data = buildAndrea10Control(pending, ack, false, commission, slippage); }
    catch { setMsg({ ok: false, text: t("a10.costsRequired") }); return; }
    setMsg(null);
    sendControl(data);
  };

  const sendControl = (data: Andrea10Control) => {
    ctl.mutate({ data }, {
      onSuccess: (next) => { qc.setQueryData(simKey, next); setPending(null); setMsg({ ok: true, text: t("a10.success") }); },
      onError: (e) => { setMsg({ ok: false, text: apiErrorReason(e) ?? t("a10.mutError") }); },
    });
  };

  const startPaper = () => {
    let data: Andrea10Control;
    try { data = buildAndrea10PaperControl(commission, slippage); }
    catch { setMsg({ ok: false, text: t("a10.costsRequired") }); return; }
    setMsg(null);
    sendControl(data);
  };

  return <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${look.className} ${selected ? "ring-1 ring-foreground/40" : ""}`}
    data-session-state={demoStatus.state} {...look.data} data-selected={selected || undefined}
    data-testid="card-compare-andrea10" data-panel-testid="card-andrea10-comparison">
    <button type="button" onClick={onSelect} aria-pressed={selected}
      className={`comparison-card-head flex items-start justify-between gap-1 text-left ${selected ? "rounded-sm ring-1 ring-foreground/40" : ""}`}
      data-testid="button-compare-select-andrea10">
      <div className="min-w-0"><h3 className="mono text-sm font-bold uppercase text-foreground">ANDREA10</h3>
        <p className="truncate text-[10px] text-muted-foreground">{t("a10.overviewSub")}</p></div>
      <span className="flex shrink-0 gap-1">
        <Badge tone="teal">{t("cmp.native")}</Badge>
        <Badge tone="teal">{t("cmp.virtual")}</Badge>
      </span>
    </button>
    <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${demoStatus.text}`} title={statusLabel} data-testid="status-compare-andrea10">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${demoStatus.dot}`} />
      <span>{statusLabel}</span>
    </p>
    <div className="comparison-card-rules">
      <InfoButton title={`${t("info.label")} — ANDREA10`} label={t("info.label")} testId="button-info-andrea10-comparison">
        <p>{t("a10.lab.channels")}</p>
        <p className="mt-2">{t("a10.lab.onePosition")}</p>
        <p className="mt-2">{t("a10.lab.noAuto")}</p>
        <p className="mt-2">{t("a10.offHelp")}</p>
        <p className="mt-2">{t("a10.liveOff")}</p>
        {demoReport?.reason && <p className="mt-2">{demoReport.reason}</p>}
        {(r || hasRetained) && <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
          <Cell k={t("a10.netProfit")} v={f.money(metricValue(rv, "netProfit"))}
            testId="text-andrea10-net" stale={markStale("netProfit")} tx={tx} f={f} />
          <Cell k={t("a10.winRate")} v={f.num(metricValue(rv, "winRate"), "%")}
            testId="text-andrea10-winrate" stale={markStale("winRate")} tx={tx} f={f} />
        </dl>}
        <p className="mt-2">{t("a10.lab.noCurrency")}</p>
        <p className="mt-2">{t("a10.lab.paperOnly")}</p>
      </InfoButton>
    </div>
    <div className="comparison-card-markets" data-testid="markets-andrea10">
      {marketLine("US500", "US500")}
      {marketLine("USTECH", "NASDAQ")}
    </div>
    <div className="comparison-card-body" data-testid="body-compare-andrea10">
      <section className="comparison-channel mb-2 rounded-md border border-border/70 bg-secondary/15 p-2" data-testid="panel-andrea10-demo">
        <div className="comparison-channel-heading flex items-center justify-between gap-2">
          <p className="comparison-channel-title mono text-[11px] font-bold text-foreground">ANDREA10 · DEMO AXI · MT5</p>
          <span className="flex items-center gap-1.5">
            <Badge tone={demoReport?.mode === "DEMO" ? "amber" : "neutral"}>
              {demoReport ? tx(`a10.mode.${demoReport.mode}`) : t("a10.unavailable")}
            </Badge>
            <Link href="/andrea10" className="text-[10px] font-semibold text-accent no-underline" data-testid="link-andrea10-comparison-controls">{t("a10.lab.toDemo")}</Link>
          </span>
        </div>
        <OpenPositionMarket testId="position-market-andrea10-demo" positions={demoOpenTrades
          ? demoOpenTrades.some(trade => ["SUBMITTING", "UNCERTAIN"].includes(trade.status.toUpperCase())) ? null
            : demoOpenTrades.filter(trade => trade.status.toUpperCase() === "OPEN") : null} />
        <BotDataHealth input={demoStateInput} tx={tx} f={f} scope={demoScope}
          receivedAt={demo.dataUpdatedAt} />
        <BotCapitalMetrics openPositions={demoPositionCount} capital={null} currency={null} mode="DEMO"
          tx={tx} f={f} testId="capital-andrea10-demo" retainScope={demoScope}
          readFailed={demo.isError} countStale={demoCountStale} receivedAt={demo.dataUpdatedAt} />
        <ComparisonStandardMetrics totalPnl={null} totalPct={null} openPnl={null} riskAtStop={null}
          equity={metricValue(accountView, "equity")} capital={metricValue(accountView, "balance")}
          equityLabel={tx("cmp.accountEquity")} capitalLabel={tx("cmp.accountBalance")} currency={currency}
          stale={staleFields(accountView, { equity: "equity", capital: "balance" })}
          closedTrades={demoClosedCount} notStarted={demoNotStarted &&
            metricValue(accountView, "balance") == null && metricValue(accountView, "equity") == null}
          notStartedLabel={tx("bsp.notStarted")} tx={tx} f={f} testIdPrefix="text-andrea10-demo"
          showRiskAtStop={false} />
        <InfoButton title={tx("cmp.axiReadOnly")} testId="button-andrea10-account-info">
          <p>{t("a10.accountInfo")}</p>
          <p>{tx("capital.asOf")}: {date(account?.observedAt ?? accountView.balance?.at ?? null)}</p>
        </InfoButton>
        <BotRiskDisclosure riskAtStop={null} capital={null} tx={tx} f={f}
          testId="risk-controls-andrea10-demo">
          <p className="text-[10px] text-muted-foreground">{t("a10.riskCap")}</p>
        </BotRiskDisclosure>
        {demo.isError && <p className="mt-1 text-[10px] text-orange-300" role="status">{apiErrorReason(demo.error) ?? t("a10.unavailable")}</p>}
        <p className="mt-1 text-[10px] text-muted-foreground">{t("cmp.lastCycle")}: {demoReport ? date(demoReport.lastCycleAt) : t("a10.unavailable")}</p>
      </section>
      <section className="comparison-channel rounded-md border border-border/70 bg-secondary/15 p-2" data-testid="panel-andrea10-paper">
      <div className="comparison-channel-heading flex items-center justify-between gap-2">
      <p className="comparison-channel-title mono text-[11px] font-bold text-foreground">ANDREA10 · PAPER</p>
        <Badge tone={r?.mode === "SIMULATION" ? "teal" : "neutral"}>{r ? tx(`a10.mode.${r.mode}`) : t("a10.unavailable")}</Badge>
      </div>
      <p className={`comparison-channel-state flex items-center gap-1.5 text-[10px] font-semibold ${paperStatus.text}`}
        title={paperStatusLabel} data-testid="status-compare-andrea10-paper">
        <span className={`inline-block h-1.5 w-1.5 rounded-full ${paperStatus.dot}`} />
        <span>{paperStatusLabel}</span>
      </p>
      {!enabled && <div className="mt-2 grid grid-cols-2 gap-2 rounded border border-border/70 p-2" data-testid="andrea10-paper-costs">
        <label className="text-[10px]"><span className="eyebrow">{t("a10.commission")}</span>
          <input type="number" inputMode="decimal" min={0} max={100} step="any" value={commission}
            onChange={e => setCommission(e.target.value)}
            className="mt-1 w-full rounded border border-input bg-background px-2 py-1.5 mono text-xs text-foreground"
            data-testid="input-andrea10-lab-commission" /></label>
        <label className="text-[10px]"><span className="eyebrow">{t("a10.slippage")}</span>
          <input type="number" inputMode="decimal" min={0} max={100} step="any" value={slippage}
            onChange={e => setSlippage(e.target.value)}
            className="mt-1 w-full rounded border border-input bg-background px-2 py-1.5 mono text-xs text-foreground"
            data-testid="input-andrea10-lab-slippage" /></label>
        <p className="col-span-2 text-[10px] text-muted-foreground">{t("a10.initialCosts")}</p>
      </div>}
      <OpenPositionMarket testId="position-market-andrea10-paper" positions={r
        ? r.trades.filter(trade => trade.status.toUpperCase() === "OPEN") : null} />
      <BotDataHealth input={stateInput} tx={tx} f={f} scope={a10Scope} receivedAt={sim.dataUpdatedAt} />
      <BotCapitalMetrics openPositions={metricValue(rv, "openCount")} capital={cap} currency={null} tx={tx} f={f} testId="capital-andrea10"
        receivedAt={sim.dataUpdatedAt} readFailed={sim.isError} countStale={markStale("openCount")} />
      {sim.isError && <p className="mt-2 text-[11px] text-orange-300" role="status" data-testid="text-andrea10-lab-error">
        {apiErrorReason(sim.error) ?? t("a10.lab.readError")}{hasRetained ? ` · ${t("cmp.retainedNotice")}` : ""}</p>}
      {r || hasRetained ? <>
        <ComparisonStandardMetrics totalPnl={totalPnl} totalPct={totalPct} openPnl={metricValue(rv, "openProfit")}
        riskAtStop={metricValue(rv, "stopRisk")} equity={eq} capital={cap} closedTrades={metricValue(rv, "closedTrades")}
        stale={staleFields(rv, { equity: "equity", "open-pnl": "openProfit", risk: "stopRisk", capital: "capital", trades: "closedTrades" }, {
          pnl: { value: totalPnl, from: "equity" }, pct: { value: totalPct, from: "equity" } })}
        notStarted={notStarted} notStartedLabel={t("bsp.notStarted")} tx={tx} f={f} testIdPrefix="text-andrea10"
        showRiskAtStop={false} />
      <BotRiskDisclosure riskAtStop={metricValue(rv, "stopRisk")} capital={cap} currency={null}
        stale={markStale("stopRisk")} tx={tx} f={f} testId="risk-controls-andrea10">
        <p className="text-[10px] text-muted-foreground">{t("a10.riskCap")}</p>
      </BotRiskDisclosure>
      </> : !sim.isError && <div className="mt-2 space-y-2" aria-hidden="true">
          {[0, 1, 2].map(i => <div key={i} className="skeleton h-8" />)}
        </div>}
      <p className="mt-1 text-[10px] text-muted-foreground">{t("cmp.lastCycle")}: {r ? date(r.lastCycleAt) : t("a10.unavailable")}</p>
      {msg && <p role="status" className={`mt-2 text-[11px] ${msg.ok ? "text-positive" : "text-orange-300"}`} data-testid="text-andrea10-lab-message">{msg.text}</p>}
      </section>
    </div>
    <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
      <button type="button" disabled={ctl.isPending || !!pending || !r || enabled || !costs.valid} onClick={startPaper}
        className={`${btn} bg-primary text-primary-foreground`} data-testid="button-andrea10-lab-start">{t("bsp.start")}</button>
      <button type="button" disabled={ctl.isPending || !!pending || !r || !enabled} onClick={() => { setPending("OFF"); setAck(false); setMsg(null); }}
        className={`${btn} border border-destructive/50 text-destructive`} data-testid="button-andrea10-lab-pause">{t("bsp.pause")}</button>
      <button type="button" onClick={onSelect} aria-pressed={selected}
        className={`${btn} border border-border text-foreground`} data-testid="button-andrea10-detail">{t("cmp.detail")}</button>
    </div>

    {pending && <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4" role="dialog" aria-modal="true" aria-labelledby="a10-lab-confirm-title">
      <div className="panel w-full max-w-md p-5 fade-up">
        <h2 id="a10-lab-confirm-title" className="display text-lg font-bold text-foreground">{t("a10.lab.confirmPause")}</h2>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{t("a10.lab.offHelp")}</p>
        <label className="mt-4 flex items-start gap-2 text-xs text-foreground">
          <input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} className="mt-0.5 accent-[hsl(var(--primary))]" data-testid="checkbox-andrea10-lab-ack" />
          {t("a10.confirmCheck")}
        </label>
        {msg && !msg.ok && <p className="mt-3 rounded border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive" role="alert">{msg.text}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setPending(null)} className="rounded border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-andrea10-lab-cancel">{t("a10.cancel")}</button>
          <button type="button" onClick={submit} disabled={!ack || ctl.isPending}
            className="rounded bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40" data-testid="button-andrea10-lab-confirm">
            {ctl.isPending ? t("a10.sending") : t("a10.confirm")}</button>
        </div>
      </div>
    </div>}
  </li>;
}
