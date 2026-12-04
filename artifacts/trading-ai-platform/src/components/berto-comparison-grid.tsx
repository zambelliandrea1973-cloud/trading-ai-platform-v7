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
import { BotRiskDisclosure } from "./bot-risk-disclosure";
import { bertoNeedsIntervention } from "./berto-outcome";
import type { BotDataHealth as DataHealth } from "@workspace/api-client-react";
import { aggregateMarketStatus, BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus, isBertoScheduledWait } from "./berto-card-status";
import {
  ComparisonMetricCell as Cell,
  ComparisonStandardMetrics,
} from "./comparison-standard-metrics";
import { hasVerifiedFiveBrainsPerformance } from "./five-brains-verified-performance";
import type { BertoSimulationTrade } from "@workspace/api-client-react";
import { botCardAppearance, financialTone, linkTone } from "./bot-card-appearance";
import { staleFields } from "./comparison-standard-metrics";
import { useMetricRetentionGroup, type RetentionEntry } from "@/hooks/use-metric-retention";
import { isSourceCurrent, metricValue, retentionScope } from "@/lib/metric-retention";
import { ComparisonMarketLine } from "./comparison-market-line";
import { OpenPositionMarket } from "./open-position-market";
import { BertoMt4Report } from "./berto-mt4-report";
const MARKET_SYMBOLS: Record<BertoMarketSession["marketId"], string> = {
  US500: "US500",
  QQQ: "QQQ",
  DAX_XETRA: "DAX",
  NASDAQ: "USTECH",
  GBPUSD_FX: "GBPUSD",
  USDJPY_FX: "USDJPY",
};

type Props = {
  s: BertoSimulationComparison;
  sims: BertoSimulationPortfolio[];
  mainPaper?: BertoSimulationPortfolio;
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
  tx: Tx;
  f: Fmt;
  selected?: string;
  pending: boolean;
  now: number;
  extraCards?: ReactNode;
  /** Authenticated owner id; isolates retained UI metrics. */
  ownerId?: string | null;
  receivedAt?: number;
  /** The comparison read failed; numbers in `s` are cached, not current. */
  readFailed?: boolean;
  onSelect: (id: string) => void;
  onStart: (id: string) => void;
  onPause: (id: string) => void;
  onClose: (id: string) => void;
  startable: (x: BertoSimulationPortfolio) => boolean;
};

export function BertoComparisonGrid({ s, sims, mainPaper, fiveBrains, tx, f, selected, pending, now, extraCards, ownerId, receivedAt, readFailed = false, onSelect, onStart, onPause, onClose, startable }: Props) {
  const nm = s.nativeMetrics;
  const account = s.nativeAccount;
  const nativeSelected = selected === "BERTO_GOLDEN_SETUP" || selected === "BERTO_GOLDEN_SETUP_PAPER";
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
  const mainPaperNotStarted = !mainPaper?.startedAt && mainPaper?.phase === "NOT_STARTED";
  const mainPaperHasOpen = !!mainPaper?.positions.some(position => position.status === "OPEN");
  const mainPaperHasPending = !!mainPaper?.positions.some(position => position.status === "PENDING");
  const mainPaperStale = !!mainPaper?.enabled && (!mainPaper.lastCycleAt ||
    now - new Date(mainPaper.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS);
  const mainPaperStateInput = mainPaper ? {
    dataHealth: mainPaper.dataHealth, now, phase: mainPaper.phase, enabled: mainPaper.enabled,
    stale: mainPaperStale, hasOpen: mainPaperHasOpen, hasPending: mainPaperHasPending,
    marketStatus: marketSessions.get(1)?.status,
  } : undefined;
  const mainPaperStatus = mainPaperStateInput ? bertoCardStatus(mainPaperStateInput) : null;
  const mainPaperRiskAtStop = !mainPaper?.positions.length ? 0
    : mainPaper.positions.every(position => Number.isFinite(position.riskAmount))
      ? mainPaper.positions.reduce((sum, position) => sum + (position.riskAmount ?? 0), 0) : null;
  const marketLine = (number: number, testId = String(number)) => {
    const market = marketSessions.get(number);
    const state = market?.status ?? "UNKNOWN";
    return <ComparisonMarketLine symbol={market ? MARKET_SYMBOLS[market.marketId] : tx("cmp.marketName.unknown")}
      status={state} checkedAt={market?.checkedAt} tx={tx} f={f} testId={`status-market-${testId}`}
      calendarLabel={number === 10 || number === 11 ? tx("cmp.axiCfdCalendar") : undefined} />;
  };
  const name = (n: number) => tx(`bsp.name.${n}`, "");
  const btn = "min-h-8 flex-1 rounded-md px-2 py-1 text-[11px] font-semibold disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100";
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
  const fbMarketStatus = fbPaper?.position
    ? marketSessions.get(fbPaper.position.symbol === "NASDAQ" ? 6 : 1)?.status
    : aggregateMarketStatus([marketSessions.get(1)?.status, marketSessions.get(6)?.status]);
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

  // Presentation-only retention; values never feed trading or risk logic.
  const nativeReadBlocked = readFailed || !!s.native.dataHealth?.cause;
  const fbMarkAt = fbPaper?.dataHealth?.lastVerifiedAt ?? null;
  const fbMarkCurrent = !fbHasOpen || isSourceCurrent(fbMarkAt, now,
    { blocked: readFailed || !!fbPaper?.dataHealth?.cause });
  const openEpoch = (ids: string[]) => ids.length ? ids.slice().sort().join("+") : "flat";
  const nativeOpenIds = s.native.orders.filter((o) => o.status.toUpperCase() === "OPEN").map((o) => o.positionId ?? o.id);
  const fbPos = fbPaper?.position;
  const fbEpoch = fbPos ? `${fbPos.side ?? "?"}@${fbPos.entry ?? "?"}x${fbPos.volume ?? "?"}` : "flat";
  const retentionEntries: Record<string, RetentionEntry> = {
    native: {
      receivedAt,
      // No broker account id in this payload: memory-only, never persisted, so no cross-account history.
      scope: retentionScope(ownerId, "BERTO_GOLDEN_SETUP", "DEMO",
        [nm.initialCapital, s.native.currency, account?.currency ?? null]),
      samples: {
        // Existing 30 s native limits (positionStatus / accountFresh) remain the currency gate.
        openPnl: { value: positions?.openPnl, at: positions?.observedAt ?? null, epoch: openEpoch(nativeOpenIds),
          current: !nativeReadBlocked && positionStatus === "READY" },
        equity: { value: account?.equity, at: account?.observedAt ?? null, epoch: account?.currency ?? null,
          current: !nativeReadBlocked && accountFresh },
      },
    },
    fiveBrains: {
      receivedAt,
      scope: fbPerformanceVerified ? retentionScope(ownerId, "FIVE_BRAINS_PAPER", "PAPER",
        [fbPaper?.initialCapital, fbPaper?.currency]) : null,
      samples: {
        equity: { value: fbPaper?.equity, at: fbMarkAt, epoch: fbEpoch, current: fbMarkCurrent },
        openPnl: { value: fbPaper?.openPnl, at: fbMarkAt, epoch: fbEpoch, current: fbMarkCurrent },
      },
    },
  };
  for (const x of sims) {
    const ids = openEpoch(x.positions.filter((p) => p.status === "OPEN").map((p) => p.id));
    const at = x.dataHealth?.lastVerifiedAt ?? null;
    // Flat portfolio: equity is a closed-ledger value and needs no quote clock.
    const current = ids === "flat" ? !readFailed
      : isSourceCurrent(at, now, { blocked: readFailed || !!x.dataHealth?.cause });
    retentionEntries[x.strategyId] = {
      receivedAt,
      // PAPER portfolio with no broker account; startedAt is the server reset identity.
      // Persisted only when that identity exists.
      persist: !!x.startedAt,
      scope: retentionScope(ownerId, x.strategyId, "PAPER", [x.initialCapital, x.startedAt, x.currency]),
      samples: {
        equity: { value: x.equity, at, epoch: ids, current },
        openPnl: { value: x.equity != null && x.balance != null ? x.equity - x.balance : null, at, epoch: ids, current },
      },
    };
  }
  const retained = useMetricRetentionGroup(ownerId, retentionEntries);
  const mainPaperRetained = mainPaper ? retained[mainPaper.strategyId] ?? {} : {};
  const mainPaperEquity = metricValue(mainPaperRetained, "equity");
  const mainPaperOpenPnl = metricValue(mainPaperRetained, "openPnl");
  const mainPaperTotal = mainPaperEquity != null && mainPaper?.initialCapital != null
    ? mainPaperEquity - mainPaper.initialCapital : null;
  const mainPaperPct = mainPaperTotal != null && mainPaper?.initialCapital
    ? mainPaperTotal / mainPaper.initialCapital * 100 : null;
  const nv = retained.native ?? {};
  const nativeOpenPnl = metricValue(nv, "openPnl");
  const nativeEquity = metricValue(nv, "equity");
  // Zero realized only when zero closed trades is verified; otherwise unknown.
  const nativeRealized = nm.netProfit ?? (nm.closedTrades === 0 ? 0 : null);
  const nativeTotal = nativeRealized == null ? null
    : nativeHasOpen ? nativeOpenPnl == null ? null : nativeRealized + nativeOpenPnl : nativeRealized;
  const nativeLook = botCardAppearance(
    financialTone({ totalPnl: nativeTotal, noVerifiedTrades: nm.closedTrades === 0 && !nativeHasOpen }),
    linkTone(nativeStateInput));
  const fv = retained.fiveBrains ?? {};
  const fbEquity = metricValue(fv, "equity");
  const fbCap = fbPerformanceVerified ? fbPaper?.initialCapital ?? null : null;
  const fbTotal = fbEquity != null && fbCap != null ? fbEquity - fbCap : null;
  const fbLook = botCardAppearance(
    financialTone({ totalPnl: fbTotal, noVerifiedTrades: !fbPaper || (fbPaper.closedTrades === 0 && !fbHasOpen) }),
    linkTone(fbStateInput));

  return (
    <ul className="comparison-grid grid grid-cols-1 gap-2 min-[440px]:grid-cols-2 lg:grid-cols-4" data-testid="grid-berto-compare">
      <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${nativeLook.className} ${nativeSelected ? "ring-1 ring-foreground/40" : ""}`} data-session-state={nativeStatus.state} {...nativeLook.data} data-testid="card-compare-berto-1">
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
          <InfoButton title={tx("cmp.axiReadOnly")} testId="button-info-native-account">
            <p>{tx("cmp.nativeAccountInfo")}</p>
            <p>{tx("cmp.openPnl")}: {tx(`cmp.positionStatus.${positionStatus}`)} · {tx("cmp.marketAsOf")} {f.date(positions?.observedAt ?? null)}</p>
            <p>{tx("cmp.accountEquity")}: {tx(`cmp.positionStatus.${accountFresh ? "READY" : "UNAVAILABLE"}`)} · {tx("cmp.marketAsOf")} {f.date(account?.observedAt ?? null)}</p>
          </InfoButton>
        </div>
        <div className="comparison-card-markets">{marketLine(1)}</div>
        <div className="comparison-card-body" data-testid="body-compare-berto-1">
        <section className="comparison-channel rounded-md border border-border/70 bg-secondary/15 p-2" data-testid="panel-berto1-demo">
        <div className="comparison-channel-heading flex items-center justify-between gap-2">
          <p className="comparison-channel-title mono text-[11px] font-bold text-foreground">BERTO 1 · {tx("cmp.native")} Axi · MT5</p>
          <Link href="/axi-demo" className="text-[10px] font-semibold text-accent no-underline" data-testid="link-compare-axi">{tx("cmp.toAxi")}</Link>
        </div>
        <BotDataHealth input={nativeStateInput} tx={tx} f={f} scope={retentionEntries.native.scope} receivedAt={receivedAt} />
        <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === "BERTO_GOLDEN_SETUP")}
          openPositions={positionStatus === "READY" ? positions?.openPositions ?? null : null}
          retainScope={retentionEntries.native.scope} readFailed={nativeReadBlocked} receivedAt={receivedAt}
          capital={nm.initialCapital} currency={s.native.currency} mode="DEMO" tx={tx} f={f} testId="capital-berto-1" />
        <ComparisonStandardMetrics totalPnl={nativeTotal}
          totalPct={nativeTotal != null && nm.initialCapital ? nativeTotal / nm.initialCapital * 100 : null}
          openPnl={nativeOpenPnl} riskAtStop={null} equity={nativeEquity} capital={nm.initialCapital}
          closedTrades={nm.closedTrades} currency={s.native.currency}
          notStarted={!s.native.enabled && !nativeHasOpen && nm.closedTrades === 0}
          notStartedLabel={tx("bsp.notStarted")} stale={staleFields(nv, { equity: "equity", "open-pnl": "openPnl" }, {
            pnl: { value: nativeTotal, from: "openPnl" },
            pct: { value: nativeTotal != null && nm.initialCapital ? nativeTotal / nm.initialCapital * 100 : null, from: "openPnl" },
          })}
          tx={tx} f={f} testIdPrefix="text-compare" testIdSuffix="1" showRiskAtStop={false} />
        <BotRiskDisclosure riskAtStop={null} capital={nm.initialCapital} currency={s.native.currency}
          tx={tx} f={f} testId="risk-controls-berto-1" />
        <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.lastCycle")}: {f.date(s.native.lastCycleAt)}</p>
        </section>
        </div>
        {mainPaper && mainPaperStateInput && mainPaperStatus && (
          <section className="comparison-channel mt-2 rounded-md border border-border/70 bg-secondary/15 p-2" data-testid="panel-berto-1-paper">
            <div className="comparison-channel-heading flex items-start justify-between gap-2">
              <div className="min-w-0">
            <p className="comparison-channel-title mono text-[11px] font-bold text-foreground">BERTO 1 · {tx("cmp.virtual")}</p>
                <p className={`mt-0.5 flex items-start gap-1.5 text-[10px] font-semibold ${mainPaperStatus.text}`}
                  data-testid="status-compare-berto-1-paper">
                  <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${mainPaperStatus.dot}`} />
                  <span>{mainPaperNotStarted ? tx("bsp.notStarted") : tx(bertoCardLabelKey(mainPaperStateInput))}</span>
                </p>
              </div>
              <Badge tone="teal">{tx("cmp.virtual")}</Badge>
            </div>
            <BotDataHealth input={mainPaperStateInput} tx={tx} f={f}
              scope={retentionEntries[mainPaper.strategyId]?.scope} receivedAt={receivedAt} />
            <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === mainPaper.strategyId)}
              openPositions={mainPaperNotStarted ? null : mainPaper.positions.filter(position => position.status === "OPEN").length}
              retainScope={retentionEntries[mainPaper.strategyId]?.scope ?? null}
              readFailed={readFailed} receivedAt={receivedAt} capital={mainPaper.initialCapital}
              currency={mainPaper.currency} tx={tx} f={f} testId="capital-berto-1-paper" />
            <ComparisonStandardMetrics totalPnl={mainPaperTotal} totalPct={mainPaperPct} openPnl={mainPaperOpenPnl}
              riskAtStop={mainPaperRiskAtStop} equity={mainPaperEquity} capital={mainPaper.initialCapital}
              stale={staleFields(mainPaperRetained, { equity: "equity", "open-pnl": "openPnl" }, {
                pnl: { value: mainPaperTotal, from: "equity" }, pct: { value: mainPaperPct, from: "equity" },
              })} closedTrades={mainPaper.closedTrades} currency={mainPaper.currency}
              notStarted={mainPaperNotStarted} tx={tx} f={f} testIdPrefix="text-compare-paper"
              testIdSuffix="1" showRiskAtStop={false} />
            <BotRiskDisclosure riskAtStop={mainPaperRiskAtStop} capital={mainPaper.initialCapital}
              currency={mainPaper.currency} stale={readFailed && mainPaperRiskAtStop != null
                ? { at: mainPaper.lastCycleAt, value: mainPaperRiskAtStop } : undefined}
              tx={tx} f={f} testId="risk-controls-berto-1-paper">
              <p className="text-[10px] text-muted-foreground">
                {f.num(mainPaper.riskPercent, "%")} {tx("bsp.tradeRisk")}
              </p>
            </BotRiskDisclosure>
            <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.lastCycle")}: {f.date(mainPaper.lastCycleAt)}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(mainPaperHasOpen || mainPaperHasPending) && <ManualCloseButton testId="button-compare-close-berto-1-paper"
                pending={pending} closing={mainPaper.phase === "CLOSING"}
                className={`${btn} border border-destructive/50 text-destructive`}
                actionLabel={tx("bsp.closePosition")} closingLabel={tx("bsp.closing")}
                title={tx("bsp.closeDialogTitle")} description={tx("bsp.closePaperBody")}
                confirmLabel={tx("bsp.confirmClose")} cancelLabel={tx("bsp.cancel")}
                onConfirm={() => onClose(mainPaper.strategyId)} />}
              <button type="button" disabled={pending || mainPaper.enabled || !startable(mainPaper)}
                onClick={() => onStart(mainPaper.strategyId)}
                className={`${btn} bg-primary text-primary-foreground`} data-testid="button-compare-start-berto-1-paper">{tx("bsp.start")}</button>
              <button type="button" disabled={pending || !mainPaper.enabled} onClick={() => onPause(mainPaper.strategyId)}
                className={`${btn} border border-destructive/50 text-destructive`} data-testid="button-compare-pause-berto-1-paper">{tx("bsp.pause")}</button>
              <button type="button" onClick={() => onSelect(mainPaper.strategyId)}
                className={`${btn} border border-border text-foreground`} data-testid="button-compare-detail-berto-1-paper">{tx("cmp.detail")}</button>
            </div>
          </section>
        )}
        <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
          {nativeHasOpen && <ManualCloseButton testId="button-compare-close-berto-1" pending={pending}
            closing={["CLOSING", "PAUSING"].includes(s.native.phase.toUpperCase())}
            className={`${btn} border border-destructive/50 text-destructive`}
            actionLabel={tx("bsp.closePosition")} closingLabel={tx("bsp.closing")}
            title={tx("bsp.closeDialogTitle")} description={tx("bsp.closeNativeBody")}
            confirmLabel={tx("bsp.confirmClose")} cancelLabel={tx("bsp.cancel")}
            onConfirm={() => onClose("BERTO_GOLDEN_SETUP")} />}
          <button type="button" onClick={() => onSelect("BERTO_GOLDEN_SETUP")} aria-pressed={nativeSelected}
            className={`${btn} border border-border text-foreground`} data-testid="button-compare-detail-native">{tx("cmp.detail")}</button>
        </div>
      </li>
      <li className="comparison-card flex min-w-0 flex-col rounded-lg border border-border p-2.5 sm:p-3"
        data-testid="card-compare-berto-10-mt4">
        <BertoMt4Report report={s.mt4Execution} now={now}
          readFailed={readFailed} tx={tx} f={f} markets={marketLine(10, "berto-10-mt4")} />
      </li>
      {extraCards}
      <li className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${fbLook.className} ${fiveBrainsSelected ? "ring-1 ring-foreground/40" : ""}`}
        data-session-state={fbStatus.state} {...fbLook.data} data-testid="card-compare-five-brains" data-selected={fiveBrainsSelected || undefined}>
        <button type="button" onClick={() => onSelect("FIVE_BRAINS_PAPER")} aria-pressed={fiveBrainsSelected}
          className={`comparison-card-head flex items-start justify-between gap-1 text-left ${fiveBrainsSelected ? "rounded-sm ring-1 ring-foreground/40" : ""}`} data-testid="button-compare-select-five-brains">
          <div className="min-w-0"><p className="mono text-sm font-bold uppercase text-foreground">{tx("bsp.fiveBrainsTitle")}</p><p className="truncate text-[10px] text-muted-foreground">US500 / USTECH · PAPER</p></div>
          <Badge tone="teal">{tx("cmp.virtual")}</Badge>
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
          <FiveBrainsLearningInfo runtime={fiveBrains.runtime} buttonLabel={tx("info.label")}>
            <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5" data-testid="metrics-five-brains">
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
          </FiveBrainsLearningInfo>
        </div>
        <div className="comparison-card-markets">{marketLine(1, "five-brains")}{marketLine(6, "five-brains-ustech")}</div>
        <OpenPositionMarket testId="position-market-five-brains" lastKnown={readFailed}
          positions={fbPaper ? fbPaper.position ? [{ symbol: fbPaper.position.symbol ?? "US500", side: fbPaper.position.side }] : [] : null} />
        <div className="comparison-card-body" data-testid="body-compare-five-brains">
          <BotDataHealth input={fbStateInput} tx={tx} f={f} scope={retentionEntries.fiveBrains.scope} receivedAt={receivedAt} />
          <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === "FIVE_BRAINS_PAPER")}
            openPositions={fbPaper ? (fbHasOpen ? 1 : 0) : null} capital={fbPaper?.initialCapital}
            retainScope={retentionScope(ownerId, "FIVE_BRAINS_PAPER", "PAPER", [fbPaper?.initialCapital, fbPaper?.currency])}
            readFailed={readFailed} receivedAt={receivedAt}
            currency={fbPaper?.currency} tx={tx} f={f} testId="capital-five-brains" />
          <ComparisonStandardMetrics
            totalPnl={fbTotal}
            totalPct={fbTotal != null && fbCap != null && fbCap > 0 ? fbTotal / fbCap * 100 : null}
            openPnl={fbPerformanceVerified ? metricValue(fv, "openPnl") : null}
            riskAtStop={fbPerformanceVerified ? fbHasOpen ? fbPaper?.riskAtStop ?? null : 0 : null}
            equity={fbEquity}
            stale={staleFields(fv, { equity: "equity", "open-pnl": "openPnl" }, {
              pnl: { value: fbTotal, from: "equity" },
              pct: { value: fbTotal != null && fbCap ? fbTotal / fbCap * 100 : null, from: "equity" } })}
            capital={fbPerformanceVerified ? fbPaper?.initialCapital ?? null : null}
            closedTrades={fbPerformanceVerified ? fbPaper?.closedTrades ?? null : null}
            currency={fbPaper?.currency} notStarted={!fbPerformanceVerified}
            notStartedLabel={tx("bsp.fiveBrainsNotSimulated")}
            tx={tx} f={f} testIdPrefix="text-five-brains" showRiskAtStop={false} />
          <BotRiskDisclosure riskAtStop={fbPerformanceVerified ? fbHasOpen ? fbPaper?.riskAtStop ?? null : 0 : null}
            capital={fbPerformanceVerified ? fbPaper?.initialCapital ?? null : null}
            currency={fbPaper?.currency} tx={tx} f={f} testId="five-brains-risk-controls">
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
          </BotRiskDisclosure>
          <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.lastCycle")}: {f.date(fiveBrains.cycleAt ?? null)}</p>
        </div>
        <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
          {fbPaper?.position && <ManualCloseButton testId="button-compare-close-five-brains" pending={pending}
            closing={fbPaper.phase === "CLOSING"}
            className={`${btn} border border-destructive/50 text-destructive`}
            actionLabel={tx("bsp.closePosition")} closingLabel={tx("bsp.closing")}
            title={tx("bsp.closeDialogTitle")} description={tx("bsp.closePaperBody")}
            confirmLabel={tx("bsp.confirmClose")} cancelLabel={tx("bsp.cancel")}
            onConfirm={() => onClose("FIVE_BRAINS_PAPER")} />}
          <button type="button" disabled={pending || !fbPaper || fbPaper.enabled || fbPaper.phase === "CLOSING"} onClick={() => onStart("FIVE_BRAINS_PAPER")}
            className={`${btn} bg-primary text-primary-foreground`} data-testid="button-compare-five-brains-start">{tx("bsp.start")}</button>
          <button type="button" disabled={pending || !fbPaper?.enabled} onClick={() => onPause("FIVE_BRAINS_PAPER")}
            className={`${btn} border border-destructive/50 text-destructive`} data-testid="button-compare-five-brains-control">{tx("bsp.pause")}</button>
          <button type="button" onClick={() => onSelect("FIVE_BRAINS_PAPER")}
            className={`${btn} border border-border text-foreground`} data-testid="button-compare-detail-five-brains">{tx("cmp.detail")}</button>
        </div>
      </li>
      {sims.filter((x) => x.strategyId !== "BERTO_GOLDEN_SETUP_PAPER")
        .slice().sort((a, b) => a.number - b.number).map((x) => {
        const notStarted = !x.startedAt && x.phase === "NOT_STARTED";
        const hasOpen = x.positions.some((p) => p.status === "OPEN");
        const hasPending = x.positions.some((p) => p.status === "PENDING");
        const xv = retained[x.strategyId] ?? {};
        const xEquity = metricValue(xv, "equity");
        const openPnl = metricValue(xv, "openPnl");
        const total = xEquity != null && x.initialCapital != null ? xEquity - x.initialCapital : null;
        const pct = total != null && x.initialCapital ? (total / x.initialCapital) * 100 : null;
        const riskAtStop = x.positions.length === 0 ? 0
          : x.positions.every((position) => typeof position.riskAmount === "number" && Number.isFinite(position.riskAmount))
            ? x.positions.reduce((sum, position) => sum + (position.riskAmount ?? 0), 0) : null;
        const stale = x.enabled && (!x.lastCycleAt || now - new Date(x.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS);
        const marketNumber = x.number;
        const market = marketSessions.get(marketNumber);
        const stateInput = { phase: x.phase, enabled: x.enabled, stale, hasOpen, hasPending, marketStatus: market?.status, dataHealth: x.dataHealth, now };
        const showStale = stale && !isBertoScheduledWait(stateInput);
        const status = bertoCardStatus(stateInput);
        const look = botCardAppearance(
          financialTone({ totalPnl: total, noVerifiedTrades: notStarted || (x.closedTrades === 0 && !hasOpen) }),
          linkTone(stateInput));
        const state = notStarted ? tx("bsp.notStarted") : tx(bertoCardLabelKey(stateInput));
        const isSel = selected === x.strategyId;
        return (
          <li key={x.strategyId} className={`comparison-card flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${look.className} ${isSel ? "ring-1 ring-foreground/40" : ""}`} data-session-state={status.state} {...look.data} data-testid={`card-compare-berto-${x.number}`}>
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
              {x.number === 10 && <>
                <p className="mt-2">{tx("botDetail.groupCountNote")}</p>
                <p>{tx("botDetail.closedGroups")}: {x.closedTrades}</p>
                <p>{tx("botDetail.pendingPositions")}: {x.positions.filter(position => position.status === "PENDING").length}</p>
                <p className="mt-2">{tx("lab.channel.berto10Mt4Note")}</p>
              </>}
            </InfoButton></div>
            <div className="comparison-card-markets">{marketLine(marketNumber, String(x.number))}</div>
            <div className="comparison-card-body" data-testid={`body-compare-berto-${x.number}`}>
            <BotDataHealth input={stateInput} tx={tx} f={f} scope={retentionEntries[x.strategyId]?.scope} receivedAt={receivedAt} />
            <BotCapitalMetrics report={s.capitalUsage?.find(u => u.strategyId === x.strategyId)}
              openPositions={notStarted ? null : x.positions.filter(position => position.status === "OPEN").length}
              retainScope={retentionEntries[x.strategyId]?.scope ?? null} readFailed={readFailed} receivedAt={receivedAt}
              capital={x.initialCapital} currency={x.currency} tx={tx} f={f} testId={`capital-berto-${x.number}`} />
            <ComparisonStandardMetrics totalPnl={total} totalPct={pct} openPnl={openPnl}
              riskAtStop={riskAtStop} equity={xEquity} capital={x.initialCapital}
              stale={staleFields(xv, { equity: "equity", "open-pnl": "openPnl" }, {
                pnl: { value: total, from: "equity" }, pct: { value: pct, from: "equity" } })}
              closedTrades={x.closedTrades}
              closedTradesLabel={x.number === 10 ? tx("botDetail.closedGroups") : undefined}
              currency={x.currency} notStarted={notStarted}
              tx={tx} f={f} testIdPrefix="text-compare" testIdSuffix={x.number} showRiskAtStop={false} />
            <BotRiskDisclosure riskAtStop={riskAtStop} capital={x.initialCapital} currency={x.currency}
              tx={tx} f={f} testId={`risk-controls-berto-${x.number}`}>
              <p className="text-[10px] text-muted-foreground">
                {f.num(x.riskPercent, "%")} {x.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk")}
              </p>
            </BotRiskDisclosure>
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
              <button type="button" disabled={pending || x.enabled || !startable(x)} onClick={() => onStart(x.strategyId)} className={`${btn} bg-primary text-primary-foreground`} data-testid={`button-compare-start-${x.number}`}>{tx("bsp.start")}</button>
              <button type="button" disabled={pending || !x.enabled} onClick={() => onPause(x.strategyId)} className={`${btn} border border-destructive/50 text-destructive`} data-testid={`button-compare-pause-${x.number}`}>{tx("bsp.pause")}</button>
              <button type="button" onClick={() => onSelect(x.strategyId)} className={`${btn} border border-border text-foreground`} data-testid={`button-compare-detail-${x.number}`}>{tx("cmp.detail")}</button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
