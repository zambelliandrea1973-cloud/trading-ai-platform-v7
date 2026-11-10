import { Link } from "wouter";
import type { ReactNode } from "react";
import type { BertoMarketSession, BertoSimulationComparison, BertoSimulationPortfolio } from "@workspace/api-client-react";
import { Badge } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { FiveBrainsLearningInfo } from "./five-brains-learning-info";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import { ManualCloseButton } from "@/components/manual-close-button";
import { BotDataHealth } from "./bot-data-health";
import { BotCapitalMetrics } from "./bot-capital-metrics";
import { bertoNeedsIntervention } from "./berto-outcome";
import type { BotDataHealth as DataHealth } from "@workspace/api-client-react";
import { BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus, isBertoScheduledWait } from "./berto-card-status";
import {
  ComparisonMetricCell as Cell,
  ComparisonStandardMetrics,
  comparisonMetricTone,
} from "./comparison-standard-metrics";
import { hasVerifiedFiveBrainsPerformance } from "./five-brains-verified-performance";
import type { BertoSimulationTrade } from "@workspace/api-client-react";
const MARKET_LABEL_KEYS: Record<BertoMarketSession["marketId"], string> = {
  US500: "cmp.marketName.us500",
  QQQ: "cmp.marketName.qqq",
  DAX_XETRA: "cmp.marketName.dax",
  NASDAQ: "cmp.marketName.nasdaq",
  GBPUSD_FX: "cmp.marketName.gbpusd",
  USDJPY_FX: "cmp.marketName.usdjpy",
};

type Props = {
  s: BertoSimulationComparison;
  sims: BertoSimulationPortfolio[];
  fiveBrains: {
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
      dataHealth?: DataHealth;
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
  tx: Tx;
  f: Fmt;
  selected?: string;
  pending: boolean;
  now: number;
  extraCards?: ReactNode;
  onSelect: (id: string) => void;
  onStart: (id: string) => void;
  onPause: (id: string) => void;
  onClose: (id: string) => void;
  startable: (x: BertoSimulationPortfolio) => boolean;
};

export function BertoComparisonGrid({ s, sims, fiveBrains, tx, f, selected, pending, now, extraCards, onSelect, onStart, onPause, onClose, startable }: Props) {
  const nm = s.nativeMetrics;
  const account = s.nativeAccount;
  const nativeSelected = selected === "BERTO_GOLDEN_SETUP";
  const fiveBrainsSelected = selected === "FIVE_BRAINS_PAPER";
  const recent = (at: string | null | undefined) => !!at &&
    now - Date.parse(at) >= -1000 && now - Date.parse(at) <= 30000;
  const accountFresh = account?.status === "READY" && recent(account.observedAt);
  const positions = s.native.positionMetrics;
  const positionStatus = positions?.status === "READY" && !recent(positions.observedAt)
    ? "STALE" : positions?.status ?? "UNAVAILABLE";
  const openPnl = positionStatus === "READY" ? positions?.openPnl ?? null : null;
  const nativeStale = s.native.enabled && (!s.native.lastCycleAt ||
    now - new Date(s.native.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS);
  const marketSessions = new Map<number, BertoMarketSession>(s.marketSessions.map((session) => [session.number, session]));
  const nativeHasOpen = s.native.orders.some((order) => order.status.toUpperCase() === "OPEN");
  const nativeStateInput = {
    dataHealth: s.native.dataHealth, now,
    phase: s.native.phase, enabled: s.native.enabled, stale: nativeStale,
    error: bertoNeedsIntervention(s.native), hasOpen: nativeHasOpen,
    hasPending: s.native.orders.some(order => ["SUBMITTING", "UNCERTAIN", "PENDING"].includes(order.status.toUpperCase())),
    marketStatus: marketSessions.get(1)?.status,
  };
  const nativeStatus = bertoCardStatus(nativeStateInput);
  const marketLine = (number: number, testId = String(number)) => {
    const market = marketSessions.get(number);
    const state = market?.status ?? "UNKNOWN";
    const badgeTone = state === "OPEN" ? "positive" : state === "CLOSED" ? "amber" : "neutral";
    const labelKey = market ? MARKET_LABEL_KEYS[market.marketId] : "cmp.marketName.unknown";
    const checkedAt = market ? new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome",
    }).format(new Date(market.checkedAt)) : null;
    return (
      <div className="comparison-market-line mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 text-[10px]"
        data-testid={`status-market-${testId}`}>
        <span className="text-foreground" title={`${tx("cmp.market")}: ${tx(labelKey)}`}>
          {tx("cmp.market")}: {tx(labelKey)}
        </span>
        <Badge tone={badgeTone}>{tx(`cmp.marketStatus.${state}`)}</Badge>
        <span className="col-span-2 text-muted-foreground">{checkedAt
          ? `${tx("cmp.marketAsOf")} ${checkedAt}` : "\u00a0"}</span>
      </div>
    );
  };
  const name = (n: number) => tx(`bsp.name.${n}`, "");
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:opacity-40";
  const paperPhase = (phase?: string) => {
    if (phase === "POSITION_OPEN") return tx("bsp.fiveBrainsPaperOpen");
    if (phase === "WAIT_SIGNAL") return tx("bsp.fiveBrainsPaperWaitSignal");
    if (phase === "WAIT_REFRESH") return tx("bvp.phase.WAIT_REFRESH");
    if (phase === "WAIT_RISK") return tx("bsp.fiveBrainsPaperWaitRisk");
    if (phase === "WAIT_DATA") return tx("bsp.fiveBrainsPaperWaitData");
    return phase?.replace(/_/g, " ") ?? tx("bsp.fiveBrainsPaperWaitData");
  };
  const fbPaper = fiveBrains.paper;
  const fbHasOpen = !!fbPaper?.position;
  const fbPerformanceVerified = hasVerifiedFiveBrainsPerformance(fbPaper, fbPaper?.trades);
  const fbStale = !!fbPaper?.enabled && (!fbPaper.lastCycleAt ||
    now - Date.parse(fbPaper.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const fbMarketStatus = marketSessions.get(1)?.status;
  const fbStateInput = {
    dataHealth: fbPaper?.dataHealth, now,
    phase: fbPaper?.phase === "WAIT_SIGNAL" ? "MONITORING" : fbPaper?.phase ?? "NOT_STARTED",
    enabled: fbPaper?.enabled === true, stale: fbStale, hasOpen: fbHasOpen,
    marketStatus: fbMarketStatus,
  };
  const fbStatus = bertoCardStatus(fbStateInput);
  const fbStatusLabel = !fbPaper ? tx("bsp.notStarted")
    : ["WAIT_RISK", "WAIT_REFRESH"].includes(fbPaper.phase) && fbPaper.enabled && !fbStale && !fbHasOpen && fbMarketStatus !== "CLOSED"
      ? paperPhase(fbPaper.phase)
      : tx(bertoCardLabelKey(fbStateInput));
  const notRecorded = tx("botDetail.notRecorded");
  const learningSample = fiveBrains.sampleSize != null && fiveBrains.minimumSampleSize != null
    ? fiveBrains.minimumSampleSize === 0 ? String(fiveBrains.sampleSize)
      : `${fiveBrains.sampleSize} / ${fiveBrains.minimumSampleSize}` : notRecorded;
  const learningApplied = fiveBrains.learningPhase === "EXPLORING" ? tx("a9.learning.exploring")
    : fiveBrains.learningPhase === "VALIDATED" ? tx("a9.learning.validated") : fiveBrains.learningApplied == null
    ? notRecorded
    : tx(fiveBrains.learningApplied ? "bsp.fiveBrainsLearningApplied" : "bsp.fiveBrainsLearningWaiting");
  const baseline = fiveBrains.baselineDecision
    ? `${fiveBrains.baselineDecision}${fiveBrains.baselineScore == null ? "" : ` · ${f.num(fiveBrains.baselineScore)}`}`
    : notRecorded;
  const riskKeys = [
    ["drawdownPct", "bsp.riskDrawdown", "%", 60_000],
    ["consecutiveLosses", "bsp.riskLossStreak", "", 60_000],
    ["volatilityShockMultiple", "bsp.riskVolatilityShock", "×", 15 * 60_000],
    ["spreadMultiple", "bsp.riskSpreadAnomaly", "×", 60_000],
    ["slippageMultiple", "bsp.riskSlippageAnomaly", "×", 60_000],
    ["portfolioCorrelation", "bsp.riskPortfolioCorrelation", "", 60_000],
  ] as const;
  const riskSource = fiveBrains.riskChecks && typeof fiveBrains.riskChecks === "object"
    ? fiveBrains.riskChecks as Record<string, unknown> : {};
  const riskReasonKeys: Record<string, string> = {
    VERIFIED_FRESH_SOURCE: "bsp.riskReasonVerified",
    PAPER_DRAWDOWN_NOT_FRESH: "bsp.riskReasonPaperDrawdownStale",
    NO_VERIFIED_PAPER_DRAWDOWN: "bsp.riskReasonNoPaperDrawdown",
    NO_VERIFIED_PAPER_CLOSED_TRADES: "bsp.riskReasonNoPaperTradeHistory",
    NO_VERIFIED_PAPER_LOSS_HISTORY: "bsp.riskReasonNoPaperTradeHistory",
    RISK_CHECK_EXPIRED: "bsp.riskReasonExpired",
    RISK_CHECK_INVALID: "bsp.riskReasonInvalid",
    INSUFFICIENT_OR_STALE_NATIVE_M1: "bsp.riskReasonNoFreshM1",
    NO_VERIFIED_HISTORICAL_SPREAD_BASELINE: "bsp.riskReasonNoSpreadBaseline",
    SPREAD_ACCOUNT_UNVERIFIED: "bsp.riskReasonSpreadAccountUnverified",
    SPREAD_CURRENT_QUOTE_UNAVAILABLE: "bsp.riskReasonSpreadQuoteUnavailable",
    SPREAD_CURRENT_QUOTE_INVALID: "bsp.riskReasonSpreadQuoteInvalid",
    SPREAD_HISTORY_INSUFFICIENT: "bsp.riskReasonSpreadHistoryInsufficient",
    SPREAD_HISTORY_STALE: "bsp.riskReasonSpreadHistoryStale",
    SPREAD_HISTORY_SCOPE_OR_SAMPLE_INVALID: "bsp.riskReasonSpreadHistoryInvalid",
    SPREAD_BASELINE_INVALID: "bsp.riskReasonSpreadBaselineInvalid",
    SPREAD_HISTORY_STORE_UNAVAILABLE: "bsp.riskReasonSpreadStoreUnavailable",
    PAPER_HAS_NO_BROKER_FILL_SLIPPAGE: "bsp.riskReasonPaperNoSlippage",
    FIVE_BRAINS_PAPER_HAS_AT_MOST_ONE_OPEN_POSITION: "bsp.riskReasonNoCorrelatedPosition",
    NO_RISK_CHECK_RECORDED: "bsp.riskReasonNotRecorded",
  };
  const riskSourceKeys: Record<string, string> = {
    AXI_MT5_VERIFIED_SPREAD_HISTORY_MEDIAN_20: "bsp.riskSourceSpreadHistory",
  };

  return (
    <ul className="comparison-grid grid grid-cols-1 gap-2 min-[440px]:grid-cols-2 lg:grid-cols-4" data-testid="grid-berto-compare">
      <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${nativeStatus.card} ${nativeSelected ? "ring-1 ring-foreground/40" : ""}`} data-session-state={nativeStatus.state} data-testid="card-compare-berto-1">
        <button type="button" onClick={() => onSelect("BERTO_GOLDEN_SETUP")} aria-pressed={nativeSelected}
          className="comparison-card-head flex items-start justify-between gap-1 text-left" data-testid="button-compare-select-native">
          <span className="min-w-0"><span className="mono block text-sm font-bold text-foreground">BERTO 1</span><span className="block truncate text-[10px] text-muted-foreground">{name(1)}</span></span>
          <Badge tone="teal">{tx("cmp.native")}</Badge>
        </button>
        <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${nativeStatus.text}`} title={tx(bertoCardLabelKey(nativeStateInput))} data-testid="status-compare-berto-1">
          <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full ${nativeStatus.dot}`} />
          <span>{tx(bertoCardLabelKey(nativeStateInput))}</span>
        </p>
        <div className="comparison-card-rules">
          <InfoButton title={tx("cmp.axiReadOnly")} testId="button-info-native-account"><p>{tx("cmp.nativeAccountInfo")}</p></InfoButton>
        </div>
        <div className="comparison-card-markets">{marketLine(1)}</div>
        <div className="comparison-card-body" data-testid="body-compare-berto-1">
        <BotDataHealth input={nativeStateInput} tx={tx} f={f} />
        <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === "BERTO_GOLDEN_SETUP")}
          openPositions={positionStatus === "READY" ? positions?.openPositions ?? null : null}
          capital={nm.initialCapital} currency={s.native.currency} mode="DEMO" tx={tx} f={f} testId="capital-berto-1" />
        <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
          <Cell k={tx("cmp.realizedPnl")} v={f.money(nm.netProfit, s.native.currency)} cls={comparisonMetricTone(nm.netProfit)} testId="text-compare-pnl-1" />
          <Cell k={tx("cmp.realizedPct")} v={f.num(nm.netReturnPct, "%")} cls={comparisonMetricTone(nm.netReturnPct)} />
          <Cell k={tx("cmp.openPnl")} v={f.money(openPnl, positions?.currency ?? s.native.currency)} cls={comparisonMetricTone(openPnl)} testId="text-compare-open-pnl-1" />
          <div aria-hidden="true" />
          <Cell k={tx("cmp.accountEquity")} v={f.money(accountFresh ? account?.equity ?? null : null, account?.currency ?? undefined)} testId="text-compare-equity-1" />
          <Cell k={tx("bsp.capital")} v={f.money(nm.initialCapital, s.native.currency)} />
          <Cell k={tx("cmp.trades")} v={String(nm.closedTrades)} />
        </dl>
        <p className="mt-2 text-[10px] text-muted-foreground" data-testid="text-compare-position-freshness-1">
          <span>{tx("cmp.openPnl")}: {tx(`cmp.positionStatus.${positionStatus}`)}</span>
          <span className="block">{tx("cmp.marketAsOf")} {f.date(positions?.observedAt ?? null)}</span>
        </p>
        <p className="mt-1 text-[10px] text-muted-foreground" data-testid="text-compare-account-freshness-1">
          <span>{tx("cmp.accountEquity")}: {tx(`cmp.positionStatus.${accountFresh ? "READY" : "UNAVAILABLE"}`)}</span>
          <span className="block">{tx("cmp.marketAsOf")} {f.date(account?.observedAt ?? null)}</span>
        </p>
        </div>
        <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
          {nativeHasOpen && <ManualCloseButton testId="button-compare-close-berto-1" pending={pending}
            closing={["CLOSING", "PAUSING"].includes(s.native.phase.toUpperCase())}
            className={`${btn} border border-destructive/50 text-destructive`}
            actionLabel={tx("bsp.closePosition")} closingLabel={tx("bsp.closing")}
            title={tx("bsp.closeDialogTitle")} description={tx("bsp.closeNativeBody")}
            confirmLabel={tx("bsp.confirmClose")} cancelLabel={tx("bsp.cancel")}
            onConfirm={() => onClose("BERTO_GOLDEN_SETUP")} />}
          <Link href="/axi-demo" className="flex min-h-8 flex-1 items-center justify-center rounded-md border border-accent/40 px-2 text-[11px] font-semibold text-accent no-underline" data-testid="link-compare-axi">{tx("cmp.toAxi")}</Link>
          <button type="button" onClick={() => onSelect("BERTO_GOLDEN_SETUP")} aria-pressed={nativeSelected}
            className={`${btn} border border-border text-foreground`} data-testid="button-compare-detail-native">{tx("cmp.detail")}</button>
        </div>
      </li>
      <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${fbStatus.card} ${fiveBrainsSelected ? "ring-1 ring-foreground/40" : ""}`}
        data-session-state={fbStatus.state} data-testid="card-compare-five-brains" data-selected={fiveBrainsSelected || undefined}>
        <button type="button" onClick={() => onSelect("FIVE_BRAINS_PAPER")} aria-pressed={fiveBrainsSelected}
          className={`comparison-card-head flex items-start justify-between gap-1 text-left ${fiveBrainsSelected ? "rounded-sm ring-1 ring-foreground/40" : ""}`} data-testid="button-compare-select-five-brains">
          <div className="min-w-0"><p className="mono text-sm font-bold text-foreground">{tx("bsp.fiveBrainsTitle")}</p><p className="truncate text-[10px] text-muted-foreground">{tx("bsp.fiveBrainsCompare")}{fiveBrains.symbol ? ` · ${fiveBrains.symbol}` : ""}</p></div>
          <Badge tone="teal">{tx("bsp.fiveBrainsShadow")}</Badge>
        </button>
        <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${fbStatus.text}`} title={fbStatusLabel} data-testid="status-compare-five-brains">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${fbStatus.dot}`} /><span>{fbStatusLabel}</span>
        </p>
        <div className="comparison-card-rules">
          <InfoButton title={`${tx("bsp.rules")} — ${tx("bsp.fiveBrainsTitle")}`} label={tx("bsp.rules")}
            testId="button-info-five-brains-rules">
            <p>{tx("bsp.fiveBrainsRiskRule")}</p>
            <p className="mt-2">{tx("bsp.riskSpreadBaselineInfo")}</p>
            <p className="mt-2">{tx("botData.paperSingleNews")}</p>
            <p className="mt-2">{tx("bsp.fiveBrainsPaper")} · {tx("bsp.fiveBrainsNoBrokerOrders")}</p>
          </InfoButton>
        </div>
        <div className="comparison-card-markets">{marketLine(1, "five-brains")}</div>
        <div className="comparison-card-body" data-testid="body-compare-five-brains">
          <BotDataHealth input={fbStateInput} tx={tx} f={f} />
          <FiveBrainsLearningInfo runtime={fiveBrains.runtime} />
          <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === "FIVE_BRAINS_PAPER")}
            openPositions={fbPaper ? (fbHasOpen ? 1 : 0) : null} capital={fbPaper?.initialCapital}
            currency={fbPaper?.currency} tx={tx} f={f} testId="capital-five-brains" />
          <ComparisonStandardMetrics
            totalPnl={fbPerformanceVerified && fbPaper?.equity != null && fbPaper.initialCapital != null
              ? fbPaper.equity - fbPaper.initialCapital : null}
            totalPct={fbPerformanceVerified && fbPaper?.equity != null && fbPaper.initialCapital != null && fbPaper.initialCapital > 0
              ? (fbPaper.equity - fbPaper.initialCapital) / fbPaper.initialCapital * 100 : null}
            openPnl={fbPerformanceVerified ? fbPaper?.openPnl ?? null : null}
            riskAtStop={fbPerformanceVerified ? fbHasOpen ? fbPaper?.riskAtStop ?? null : 0 : null}
            equity={fbPerformanceVerified ? fbPaper?.equity ?? null : null}
            capital={fbPerformanceVerified ? fbPaper?.initialCapital ?? null : null}
            closedTrades={fbPerformanceVerified ? fbPaper?.closedTrades ?? null : null}
            currency={fbPaper?.currency} notStarted={!fbPerformanceVerified}
            notStartedLabel={tx("bsp.fiveBrainsNotSimulated")}
            tx={tx} f={f} testIdPrefix="text-five-brains" />
          <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5" data-testid="metrics-five-brains">
            <Cell k={tx("bsp.fiveBrainsLatestCycle")}
              v={fiveBrains.cycleAt ? f.date(fiveBrains.cycleAt) : tx("bsp.fiveBrainsNoCycle")}
              testId="text-five-brains-cycle" />
            <Cell k={tx("bsp.fiveBrainsDecision")} v={fiveBrains.decision ?? notRecorded}
              testId="text-five-brains-decision" />
            <Cell k={tx("bsp.fiveBrainsScore")}
              v={fiveBrains.score == null ? notRecorded : f.num(fiveBrains.score)}
              testId="text-five-brains-score" />
            <Cell k={tx("bsp.fiveBrainsLearningApplied")} v={learningApplied}
              testId="text-five-brains-learning-applied" />
            <Cell k={tx("bsp.fiveBrainsSample")} v={learningSample}
              testId="text-five-brains-learning-sample" />
            <Cell k={tx("bsp.fiveBrainsWinRate")}
              v={fiveBrains.winRatePct == null ? notRecorded : f.num(fiveBrains.winRatePct, "%")}
              testId="text-five-brains-learning-win-rate" />
            <Cell k={tx("bsp.fiveBrainsBerto1Closed")}
              v={fiveBrains.berto1Closed == null ? notRecorded : String(fiveBrains.berto1Closed)}
              testId="text-five-brains-learning-berto1-closed" />
            <Cell k={tx("bsp.fiveBrainsBertoPaperClosed")}
              v={fiveBrains.berto2to10Closed == null ? notRecorded : String(fiveBrains.berto2to10Closed)}
              testId="text-five-brains-learning-berto-paper-closed" />
            <Cell k={tx("bsp.fiveBrainsBaseline")} v={baseline}
              testId="text-five-brains-baseline" />
          </dl>
          <div className="mt-2 rounded-md border border-border/70 p-2" data-testid="five-brains-risk-controls">
            <p className="text-[10px] font-semibold text-foreground">{tx("bsp.riskControlsTitle")}</p>
            <ul className="mt-1 space-y-1">
              {riskKeys.map(([key, label, suffix, maxAgeMs]) => {
                const raw = riskSource[key] && typeof riskSource[key] === "object"
                  ? riskSource[key] as Record<string, unknown> : {};
                const knownStatus = raw.status === "AVAILABLE" || raw.status === "UNAVAILABLE"
                  || raw.status === "NOT_APPLICABLE";
                const rawStatus = knownStatus ? raw.status : "UNAVAILABLE";
                const observedAt = typeof raw.observedAt === "string" ? raw.observedAt : null;
                const observedMs = observedAt ? Date.parse(observedAt) : NaN;
                const numericValue = typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : null;
                const hasValue = numericValue !== null;
                const expired = rawStatus === "AVAILABLE" && (!hasValue || !Number.isFinite(observedMs)
                  || observedMs > now + 1_000 || now - observedMs > maxAgeMs);
                const status = expired ? "UNAVAILABLE" : rawStatus;
                const value = !expired && hasValue
                  ? suffix === "" && key === "consecutiveLosses" ? String(numericValue) : f.num(numericValue, suffix)
                  : notRecorded;
                const reason = expired ? (hasValue ? "RISK_CHECK_EXPIRED" : "RISK_CHECK_INVALID")
                  : knownStatus && typeof raw.reason === "string" ? raw.reason : "NO_RISK_CHECK_RECORDED";
                const reasonKey = riskReasonKeys[reason] ?? "bsp.riskReasonNotRecorded";
                const sourceKey = key === "spreadMultiple" && typeof raw.source === "string"
                  ? riskSourceKeys[raw.source] : undefined;
                const checkedAt = typeof raw.checkedAt === "string" ? raw.checkedAt : null;
                const tone = status === "AVAILABLE" ? "positive" : status === "UNAVAILABLE" ? "amber" : "neutral";
                return <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-[10px]"
                  data-testid={`five-brains-risk-${key}`}>
                  <span className="font-medium text-foreground">{tx(label)}</span>
                  <span className="flex items-center gap-1.5">
                    {status === "AVAILABLE" ? <span className="text-muted-foreground">{value}</span> : null}
                    <Badge tone={tone}>{tx(`bsp.riskStatus.${status}`)}</Badge>
                  </span>
                  <span className="col-span-2 text-muted-foreground">
                    {sourceKey ? `${tx("bsp.riskSource")}: ${tx(sourceKey)} · ` : ""}
                    {tx(reasonKey)}
                    {checkedAt ? ` · ${tx("bsp.riskCheckedAt")} ${f.date(checkedAt)}` : ""}
                    {observedAt ? ` · ${tx("cmp.marketAsOf")} ${f.date(observedAt)}` : ""}
                  </span>
                </li>;
              })}
            </ul>
            <p className="mt-1 text-[10px] text-muted-foreground">{tx("bsp.riskMissingRule")}</p>
          </div>
        </div>
        <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
          {fbPaper?.position && <ManualCloseButton testId="button-compare-close-five-brains" pending={pending}
            closing={fbPaper.phase === "CLOSING"}
            className={`${btn} border border-destructive/50 text-destructive`}
            actionLabel={tx("bsp.closePosition")} closingLabel={tx("bsp.closing")}
            title={tx("bsp.closeDialogTitle")} description={tx("bsp.closePaperBody")}
            confirmLabel={tx("bsp.confirmClose")} cancelLabel={tx("bsp.cancel")}
            onConfirm={() => onClose("FIVE_BRAINS_PAPER")} />}
          {fbPaper?.enabled
            ? <button type="button" disabled={pending} onClick={() => onPause("FIVE_BRAINS_PAPER")}
                className={`${btn} border border-destructive/50 text-destructive`} data-testid="button-compare-five-brains-control">{tx("bsp.pause")}</button>
            : <button type="button" disabled={pending || fbPaper?.phase === "CLOSING"} onClick={() => onStart("FIVE_BRAINS_PAPER")}
                className={`${btn} bg-primary text-primary-foreground`} data-testid="button-compare-five-brains-control">{tx("bsp.start")}</button>}
          <button type="button" onClick={() => onSelect("FIVE_BRAINS_PAPER")}
            className={`${btn} border border-border text-foreground`} data-testid="button-compare-detail-five-brains">{tx("cmp.detail")}</button>
        </div>
      </li>
      {sims.map((x) => {
        const notStarted = !x.startedAt && x.phase === "NOT_STARTED";
        const hasOpen = x.positions.some((p) => p.status === "OPEN");
        const hasPending = x.positions.some((p) => p.status === "PENDING");
        const openPnl = x.equity != null && x.balance != null ? x.equity - x.balance : null;
        const total = x.equity != null && x.initialCapital != null ? x.equity - x.initialCapital : null;
        const pct = total != null && x.initialCapital ? (total / x.initialCapital) * 100 : null;
        const riskAtStop = x.positions.length === 0 ? 0
          : x.positions.every((position) => typeof position.riskAmount === "number" && Number.isFinite(position.riskAmount))
            ? x.positions.reduce((sum, position) => sum + (position.riskAmount ?? 0), 0) : null;
        const stale = x.enabled && (!x.lastCycleAt || now - new Date(x.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS);
        const market = marketSessions.get(x.number);
        const stateInput = { phase: x.phase, enabled: x.enabled, stale, hasOpen, hasPending, marketStatus: market?.status, dataHealth: x.dataHealth, now };
        const showStale = stale && !isBertoScheduledWait(stateInput);
        const status = bertoCardStatus(stateInput);
        const state = notStarted ? tx("bsp.notStarted") : tx(bertoCardLabelKey(stateInput));
        const isSel = selected === x.strategyId;
        return (
          <li key={x.strategyId} className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${status.card} ${isSel ? "ring-1 ring-foreground/40" : ""}`} data-session-state={status.state} data-testid={`card-compare-berto-${x.number}`}>
            <button type="button" onClick={() => onSelect(x.strategyId)} className="comparison-card-head flex items-start justify-between gap-1 text-left" data-testid={`button-compare-select-${x.number}`} aria-pressed={isSel}>
              <span className="min-w-0"><span className="mono block text-sm font-bold text-foreground">BERTO {x.number}</span><span className="block truncate text-[10px] text-muted-foreground">{name(x.number) || x.label}</span></span>
              <Badge tone="teal">{tx("cmp.virtual")}</Badge>
            </button>
            <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${status.text}`} title={state}>
              <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} /><span>{state}</span>
            </p>
            <div className="comparison-card-rules"><InfoButton title={`${tx("bsp.rules")} — BERTO ${x.number}`} label={tx("bsp.rules")}
              testId={`button-info-compare-rules-${x.number}`}>
              <p className="font-semibold text-foreground">{x.riskPercent}% {x.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk")}</p>
              <ul className="list-disc space-y-1 pl-4">
                {x.rules.map((rule, index) => <li key={index}>{rule}</li>)}
              </ul>
              {x.number === 10 && <p className="mt-2">{tx("botDetail.groupCountNote")}</p>}
            </InfoButton></div>
            <div className="comparison-card-markets">{marketLine(x.number)}</div>
            <div className="comparison-card-body" data-testid={`body-compare-berto-${x.number}`}>
            <BotDataHealth input={stateInput} tx={tx} f={f} />
            <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === x.strategyId)}
              openPositions={notStarted ? null : x.positions.filter(position => position.status === "OPEN").length}
              capital={x.initialCapital} currency={x.currency} tx={tx} f={f} testId={`capital-berto-${x.number}`} />
            <ComparisonStandardMetrics totalPnl={total} totalPct={pct} openPnl={openPnl}
              riskAtStop={riskAtStop} equity={x.equity} capital={x.initialCapital}
              closedTrades={x.closedTrades} currency={x.currency} notStarted={notStarted}
              closedTradesLabel={x.number === 10 ? tx("botDetail.closedGroups") : undefined}
              pendingPositions={x.number === 10 ? x.positions.filter(position => position.status === "PENDING").length : undefined}
              tx={tx} f={f} testIdPrefix="text-compare" testIdSuffix={x.number} />
            <p className={`mt-2 text-[10px] ${showStale ? "text-primary" : "text-muted-foreground"}`}>{tx("cmp.lastCycle")}: {f.date(x.lastCycleAt)}{showStale ? ` · ${tx("cmp.stale")}` : ""}</p>
            </div>
            <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
              {(hasOpen || hasPending) && <ManualCloseButton testId={`button-compare-close-${x.number}`}
                pending={pending} closing={x.phase === "CLOSING"}
                className={`${btn} border border-destructive/50 text-destructive`}
                actionLabel={tx("bsp.closePosition")} closingLabel={tx("bsp.closing")}
                title={tx("bsp.closeDialogTitle")} description={tx("bsp.closePaperBody")}
                confirmLabel={tx("bsp.confirmClose")} cancelLabel={tx("bsp.cancel")}
                onConfirm={() => onClose(x.strategyId)} />}
              {x.enabled
                ? <button type="button" disabled={pending} onClick={() => onPause(x.strategyId)} className={`${btn} border border-destructive/50 text-destructive`} data-testid={`button-compare-pause-${x.number}`}>{tx("bsp.pause")}</button>
                : <button type="button" disabled={pending || !startable(x)} onClick={() => onStart(x.strategyId)} className={`${btn} bg-primary text-primary-foreground`} data-testid={`button-compare-start-${x.number}`}>{tx("bsp.start")}</button>}
              <button type="button" onClick={() => onSelect(x.strategyId)} className={`${btn} border border-border text-foreground`} data-testid={`button-compare-detail-${x.number}`}>{tx("cmp.detail")}</button>
            </div>
          </li>
        );
      })}
      {extraCards}
    </ul>
  );
}
