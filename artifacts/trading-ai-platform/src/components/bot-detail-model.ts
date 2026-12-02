import type {
  Andrea10Report,
  Andrea9Report,
  BertoDemoOrder,
  BertoSettingsInput,
  BertoSimulationComparison,
  BertoSimulationPortfolio,
  BertoSimulationTrade,
  SharedFiveBrainsReport,
} from "@workspace/api-client-react";
import type { BotDetailField, BotDetailModel, BotDetailPoint, BotDetailSection, BotDetailTrade } from "@/components/bot-detail-panel";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import { aggregateMarketStatus, BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus } from "@/components/berto-card-status";
import { botHealthFields } from "./bot-data-health";
import { berto10TradeContext } from "./berto10-trade-context";
import { bertoOutcomeKey, isBertoReadRecovering, bertoNeedsIntervention } from "./berto-outcome";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const sign = (value: number | null): BotDetailField["tone"] =>
  value == null ? "neutral" : value >= 0 ? "positive" : "negative";
const metric = (label: string, value: string, tone?: BotDetailField["tone"]): BotDetailField =>
  ({ label, value, ...(tone ? { tone } : {}) });
function marketStatusField(
  symbol: string,
  market: BertoSimulationComparison["marketSessions"][number] | undefined,
  tx: Tx,
  f: Fmt,
): BotDetailField {
  const state = market?.status ?? "UNKNOWN";
  const checkedAt = market?.checkedAt ? ` · ${tx("cmp.marketAsOf")} ${f.date(market.checkedAt)}` : "";
  return metric(`${tx("cmp.market")} · ${symbol}`,
    `${tx(`cmp.marketStatus.${state}`)}${checkedAt}`,
    state === "OPEN" ? "positive" : state === "CLOSED" ? "warning" : "neutral");
}
const fresh = (at: string | null | undefined, now: number, maxAge = 30_000) =>
  !!at && Number.isFinite(Date.parse(at)) && now - Date.parse(at) >= -1_000 && now - Date.parse(at) <= maxAge;

export function curveFromTrades(trades: BotDetailTrade[]): BotDetailPoint[] {
  const ordered = trades
    .filter((trade): trade is BotDetailTrade & { closedAt: string; netProfit: number } =>
      !!trade.closedAt && Number.isFinite(Date.parse(trade.closedAt)) &&
      typeof trade.netProfit === "number" && Number.isFinite(trade.netProfit))
    .sort((a, b) => Date.parse(a.closedAt) - Date.parse(b.closedAt));
  let cumulative = 0;
  return ordered.map((trade) => {
    cumulative = Number((cumulative + trade.netProfit).toFixed(8));
    return { at: trade.closedAt, netProfit: cumulative };
  });
}

function statusTone(tone: string): BotDetailModel["stateTone"] {
  return tone === "positive" ? "positive"
    : tone === "negative" ? "negative"
      : tone === "amber" ? "warning" : "neutral";
}

function paperPhase(phase: string, tx: Tx): string {
  if (phase === "POSITION_OPEN") return tx("bsp.fiveBrainsPaperOpen");
  if (phase === "WAIT_SIGNAL") return tx("bsp.fiveBrainsPaperWaitSignal");
  if (phase === "WAIT_RISK") return tx("bsp.fiveBrainsPaperWaitRisk");
  if (phase === "WAIT_DATA") return tx("bsp.fiveBrainsPaperWaitData");
  return tx(`bvp.phase.${phase}`, phase.replace(/_/g, " "));
}

function simulationTrade(trade: BertoSimulationTrade, currency: string | null): BotDetailTrade {
  return {
    id: trade.id, status: "CLOSED", currency, side: trade.side, symbol: trade.symbol, volume: trade.volume,
    entry: trade.entry, exit: trade.exit, openedAt: trade.openedAt, closedAt: trade.closedAt,
    netProfit: trade.netProfit, costs: trade.costs, riskAmount: trade.riskAmount,
    reason: trade.reason, pnlHistory: trade.pnlHistory,
  };
}

function simulationOrder(order: BertoDemoOrder, currency: string | null): BotDetailTrade {
  const entries = order.fills.filter((fill) => fill.entry === 0);
  const exits = order.fills.filter((fill) => fill.entry === 1 || fill.entry === 3);
  const avgPrice = (fills: typeof order.fills) => {
    const volume = fills.reduce((sum, fill) => sum + fill.volume, 0);
    return volume > 0 ? fills.reduce((sum, fill) => sum + fill.price * fill.volume, 0) / volume : null;
  };
  const volume = entries.reduce((sum, fill) => sum + fill.volume, 0);
  const status = order.status.toUpperCase();
  const orderId = order.positionId ?? order.brokerOrderId ?? order.id;
  const costs = order.fills.reduce((sum, fill) => sum + fill.commission + fill.swap + fill.fee, 0);
  return {
    id: order.id, status: order.status, statusLabelKey: bertoOutcomeKey(order), currency,
    reference: `${order.level} · ${orderId}`,
    volume: volume > 0 ? volume : null,
    entry: avgPrice(entries), exit: avgPrice(exits),
    openedAt: order.createdAt, closedAt: status === "CLOSED" ? order.updatedAt : null,
    netProfit: order.netProfit, costs: Number.isFinite(costs) ? costs : null,
    reason: order.error,
  };
}

export function buildBertoSimulationDetail(
  portfolio: BertoSimulationPortfolio,
  tx: Tx,
  f: Fmt,
  now: number,
  market?: BertoSimulationComparison["marketSessions"][number],
): BotDetailModel {
  const hasOpen = portfolio.positions.some((position) => position.status === "OPEN");
  const hasPending = portfolio.positions.some((position) => position.status === "PENDING");
  const stateInput = {
    dataHealth: portfolio.dataHealth, now,
    phase: portfolio.phase, enabled: portfolio.enabled,
    stale: portfolio.enabled && (!portfolio.lastCycleAt || now - Date.parse(portfolio.lastCycleAt) > BERTO_STATUS_STALE_MS),
    hasOpen, hasPending, marketStatus: market?.status,
  };
  const status = bertoCardStatus(stateInput);
  const notStarted = !portfolio.startedAt && portfolio.phase === "NOT_STARTED";
  const currency = portfolio.currency;
  const openPnl = portfolio.equity != null && portfolio.balance != null
    ? portfolio.equity - portfolio.balance : null;
  const totalPnl = portfolio.equity != null && portfolio.initialCapital != null
    ? portfolio.equity - portfolio.initialCapital : null;
  const positionReporting = portfolio.number === 10;
  const context = (id: string) => positionReporting ? berto10TradeContext(id, tx, f) : undefined;
  const closedTrades = portfolio.trades.map((trade) => ({
    ...simulationTrade(trade, currency), context: context(trade.id),
  }));
  const openTrades = portfolio.positions.filter((position) => position.status === "OPEN").map((position) => {
    const lastMark = position.pnlHistory?.at(-1);
    return {
      id: position.id, status: position.status, currency, side: position.side, context: context(position.id),
      symbol: portfolio.brokerSymbol ?? portfolio.symbol, volume: position.volume,
      entry: position.entry, stop: position.stop, target: position.takeProfit,
      openedAt: position.openedAt, netProfit: lastMark?.netProfit,
      pnlLabel: lastMark ? tx("botDetail.lastVerifiedPnl") : null,
      pnlAt: lastMark?.at ?? null, riskAmount: position.riskAmount,
      pnlHistory: position.pnlHistory,
    };
  });
  const pendingTrades = portfolio.positions.filter((position) => position.status === "PENDING").map((position) => ({
    id: position.id, status: position.status, currency, side: position.side, context: context(position.id),
    symbol: portfolio.brokerSymbol ?? portfolio.symbol, volume: position.volume,
    entry: position.entry, stop: position.stop, target: position.takeProfit,
    openedAt: position.openedAt, riskAmount: position.riskAmount,
  }));
  const params = [
    metric(tx("bsp.symbol"), portfolio.brokerSymbol ?? portfolio.symbol),
    metric(tx("bsp.risk"), `${f.num(portfolio.riskPercent, "%")} · ${portfolio.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk")}`),
    metric(tx("bsp.capital"), f.money(portfolio.initialCapital, currency)),
    metric(tx("bsp.commission"), f.num(portfolio.commissionPerLot)),
    metric(tx("bsp.slippage"), f.num(portfolio.slippagePoints)),
    ...portfolio.rules.map((rule, index) => metric(`${tx("botDetail.rule")} ${index + 1}`, rule)),
  ];
  return {
    id: portfolio.strategyId, title: `BERTO ${portfolio.number} · ${tx(`bsp.name.${portfolio.number}`, portfolio.label)}`,
    execution: tx("bsp.paper"), state: notStarted ? tx("bsp.notStarted") : tx(bertoCardLabelKey(stateInput)),
    stateTone: statusTone(status.badgeTone),
    reason: portfolio.reason ? tx(`bsp.reason.${portfolio.reason}`, portfolio.reason) : null,
    lastCycleAt: portfolio.lastCycleAt, currency,
    metrics: [
      metric(tx("cmp.realizedPnl"), f.money(portfolio.balance != null && portfolio.initialCapital != null
        ? portfolio.balance - portfolio.initialCapital : null, currency),
      sign(portfolio.balance != null && portfolio.initialCapital != null ? portfolio.balance - portfolio.initialCapital : null)),
      metric(tx("cmp.openPnl"), f.money(openPnl, currency), sign(openPnl)),
      metric(tx("cmp.totalPnl"), f.money(totalPnl, currency), sign(totalPnl)),
      metric(tx("bsp.capital"), f.money(portfolio.initialCapital, currency)),
      metric(tx("bsp.balance"), f.money(portfolio.balance, currency)),
      metric(tx("bsp.equity"), f.money(portfolio.equity, currency)),
      metric(tx(positionReporting ? "botDetail.closedGroups" : "cmp.trades"), String(portfolio.closedTrades)),
      ...(positionReporting ? [
        metric(tx("botDetail.openPositions"), String(openTrades.length)),
        metric(tx("botDetail.pendingPositions"), String(pendingTrades.length)),
      ] : []),
      metric(tx("a9.winRate"), f.num(portfolio.winRate, "%")),
      metric(tx("cmp.maxDrawdown"), f.num(portfolio.maxDrawdownPct, "%")),
      metric(tx("bsp.costs"), f.money(portfolio.totalCosts, currency)),
      metric(tx("a9.profitFactor"), f.num(portfolio.profitFactor)),
    ],
    marketStatuses: [marketStatusField(portfolio.symbol, market, tx, f)],
    parameters: params, extraSections: [{ title: tx("botHealth.title"), fields: botHealthFields(stateInput, tx, f) }],
    openTrades, pendingTrades, closedTrades, positionReporting,
    closedCurve: curveFromTrades(closedTrades), historyLabel: positionReporting
      ? `${tx("botDetail.groupCountNote")} ${tx("botDetail.historyRecentTrades")}`
      : tx("botDetail.historyPaginated"),
  };
}

export function buildNativeBertoDetail(
  comparison: BertoSimulationComparison,
  tx: Tx,
  f: Fmt,
  now: number,
  settings?: BertoSettingsInput | null,
  settingsLoading = false,
  settingsUnavailable = false,
  settingsUpdatedAt?: string | null,
): BotDetailModel {
  const native = comparison.native;
  const account = comparison.nativeAccount;
  const accountFresh = account?.status === "READY" && fresh(account.observedAt, now);
  const strategyOpenFresh = fresh(account?.strategyObservedAt, now);
  const marketStatus = comparison.marketSessions.find((session) => session.number === 1)?.status;
  const market = comparison.marketSessions.find((session) => session.number === 1);
  const hasOpen = native.orders.some((order) => order.status.toUpperCase() === "OPEN");
  const stateInput = {
    dataHealth: native.dataHealth, now,
    phase: native.phase, enabled: native.enabled,
    stale: native.enabled && (!native.lastCycleAt || now - Date.parse(native.lastCycleAt) > BERTO_STATUS_STALE_MS),
    error: bertoNeedsIntervention(native),
    hasOpen,
    hasPending: native.orders.some(order => ["SUBMITTING", "UNCERTAIN", "PENDING"].includes(order.status.toUpperCase())),
    marketStatus,
  };
  const status = bertoCardStatus(stateInput);
  const settingsRows: BotDetailField[] = settings ? [
    metric(tx("bop.riskPercent"), f.num(settings.riskPercent, "%")),
    metric(tx("bop.fixedLots"), f.num(settings.fixedLots)),
    metric(tx("bop.maximumLots"), f.num(settings.maximumLots)),
    metric(tx("bop.stopPoints"), f.num(settings.stopPoints)),
    metric(tx("bop.trailingDistancePoints"), f.num(settings.trailingDistancePoints)),
    metric(tx("bop.maximumPreviousRangePct"), f.num(settings.maximumPreviousRangePct, "%")),
    metric(tx("bop.maximumDistanceFromOpenPoints"), f.num(settings.maximumDistanceFromOpenPoints)),
    metric(tx("bop.dataSource"), settings.dataSource),
    metric(tx("bop.updated"), f.date(settingsUpdatedAt ?? null)),
  ] : [metric(tx("bop.settings"), settingsLoading ? tx("botDetail.loading")
    : settingsUnavailable ? tx("botDetail.unavailableShort") : tx("botDetail.notRecorded"), "warning")];
  const closedTrades = native.orders.filter((order) => order.status.toUpperCase() === "CLOSED")
    .map((order) => simulationOrder(order, native.currency));
  const openTrades = native.orders.filter((order) => order.status.toUpperCase() === "OPEN")
    .map((order) => simulationOrder(order, native.currency));
  const pendingTrades = native.orders.filter((order) => {
    const state = order.status.toUpperCase();
    return !["OPEN", "CLOSED", "CANCELLED", "EXPIRED", "REJECTED"].includes(state);
  }).map((order) => simulationOrder(order, native.currency));
  const review = native.sessionReview;
  const parameters: BotDetailField[] = [...settingsRows, ...(review ? [
    metric(tx("botDetail.sessionDate"), review.sessionDate),
    metric(tx("botDetail.direction"), review.direction),
    metric(tx("botDetail.reviewComplete"), review.complete ? tx("botDetail.yes") : tx("botDetail.no"),
      review.complete ? "positive" : "warning"),
    metric(tx("botDetail.parametersCompatible"), review.parameterCompatible ? tx("botDetail.yes") : tx("botDetail.no"),
      review.parameterCompatible ? "positive" : "negative"),
    metric(tx("botDetail.candles"), `${review.receivedCandles} / ${review.expectedCandles}`),
    metric(tx("botDetail.nativeRange"), `${f.num(review.nativeLow)} – ${f.num(review.nativeHigh)}`),
    metric(tx("botDetail.lastNativeCandle"), f.date(review.lastNativeCandle)),
    ...review.parameterErrors.map((error, index) => metric(`${tx("botDetail.parameterError")} ${index + 1}`, error, "warning")),
    ...review.levels.map((level, index) => metric(`${tx("botDetail.level")} ${index + 1}`,
      `${f.num(level.price)} · ${level.runtimeState} / ${level.replayState}`)),
  ] : [metric(tx("botDetail.sessionReview"), tx("botDetail.notRecorded"), "warning")])];
  const accountCurrency = account?.currency ?? native.currency;
  const accountDetails: BotDetailSection = {
    title: tx("cmp.accountDetailsTitle"),
    fields: [
      metric(tx("cmp.accountMargin"), f.money(accountFresh ? account?.margin ?? null : null, accountCurrency)),
      metric(tx("cmp.accountFreeMargin"), f.money(accountFresh ? account?.freeMargin ?? null : null, accountCurrency)),
      metric(tx("cmp.accountObservedAt"), accountFresh ? f.date(account?.observedAt) : tx("cmp.unavailable")),
      metric(tx("cmp.strategyPnlAsOf"), fresh(account?.strategyObservedAt, now)
        ? f.date(account?.strategyObservedAt ?? null) : tx("cmp.unavailable")),
    ],
    note: !accountFresh ? account?.reason : null,
  };
  return {
    id: "BERTO_GOLDEN_SETUP", title: `BERTO 1 · ${tx("bsp.name.1")}`,
    execution: `${tx("cmp.native")} · Axi DEMO`, state: tx(bertoCardLabelKey(stateInput)),
    stateTone: statusTone(status.badgeTone),
    reason: isBertoReadRecovering(native) ? tx("outcome.recovering") : native.error ?? native.message ?? null, lastCycleAt: native.lastCycleAt,
    healthDiagnostic: native.error ? native.healthDiagnostic : null,
    currency: native.currency,
    marketStatuses: [marketStatusField("US500", market, tx, f)],
    metrics: [
      metric(tx("bsp.nativeRealizedPnl"), f.money(native.netProfit, native.currency), sign(native.netProfit)),
      metric(tx("cmp.openPnl"), f.money(strategyOpenFresh ? account?.strategyOpenPnl ?? null : null, accountCurrency),
        sign(strategyOpenFresh ? account?.strategyOpenPnl ?? null : null)),
      metric(tx("bsp.nativeRealizedReturn"), f.num(comparison.nativeMetrics.netReturnPct, "%"), sign(comparison.nativeMetrics.netReturnPct)),
      metric(tx("bsp.capital"), f.money(comparison.nativeMetrics.initialCapital, native.currency)),
      metric(tx("cmp.realizedCap"), f.money(comparison.nativeMetrics.finalCapital, native.currency)),
      metric(tx("cmp.trades"), String(comparison.nativeMetrics.closedTrades)),
      metric(tx("cmp.maxDrawdown"), f.num(comparison.nativeMetrics.maxDrawdownPct, "%")),
      metric(tx("a9.profitFactor"), f.num(comparison.nativeMetrics.profitFactor)),
      metric(tx("bsp.costs"), f.money(comparison.nativeMetrics.totalCosts, native.currency)),
      metric(`${tx("cmp.accountBalance")} · ${tx("botDetail.wholeAccount")}`,
        f.money(accountFresh ? account?.balance ?? null : null, accountCurrency)),
      metric(`${tx("cmp.accountEquity")} · ${tx("botDetail.wholeAccount")}`,
        f.money(accountFresh ? account?.equity ?? null : null, accountCurrency)),
    ],
    parameters, extraSections: [{ title: tx("botHealth.title"), fields: botHealthFields(stateInput, tx, f) }, accountDetails], openTrades, pendingTrades, closedTrades,
    closedCurve: curveFromTrades(closedTrades), historyLabel: tx("botDetail.historyPaginated"),
  };
}

export function buildFiveBrainsDetail(
  report: SharedFiveBrainsReport | null | undefined,
  tx: Tx,
  f: Fmt,
  now: number,
  marketSessions: BertoSimulationComparison["marketSessions"] = [],
): BotDetailModel {
  const runtime = report?.runtime ?? {};
  const proposal = record(runtime.proposal) ? runtime.proposal : {};
  const evidence = record(runtime.evidence) ? runtime.evidence : {};
  const learning = record(runtime.bertoLearning) ? runtime.bertoLearning : {};
  const sourceSummary = record(learning.sourceSummary) ? learning.sourceSummary : {};
  const sourceClosed = (key: string) => {
    const source = record(sourceSummary[key]) ? sourceSummary[key] : {};
    const closed = number(source.closedTrades);
    return closed == null ? tx("botDetail.notRecorded") : String(closed);
  };
  const enabled = report?.enabled ?? false;
  const phase = report?.phase ?? "NOT_STARTED";
  const hasOpen = !!report?.position;
  const stale = enabled && (!report?.lastCycleAt || now - Date.parse(report.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const marketStatus = report?.position
    ? marketSessions.find(session => session.number === (report.position!.symbol === "NASDAQ" ? 6 : 1))?.status
    : aggregateMarketStatus([marketSessions.find(session => session.number === 1)?.status,
      marketSessions.find(session => session.number === 6)?.status]);
  const stateInput = {
    dataHealth: report?.dataHealth, now,
    phase: phase === "WAIT_SIGNAL" ? "MONITORING" : phase,
    enabled, stale, hasOpen, marketStatus,
  };
  const status = bertoCardStatus(stateInput);
  const currency = report?.currency ?? "EUR";
  const closedTrades = (report?.trades ?? []).map((trade) => simulationTrade({ ...trade, symbol: trade.symbol ?? "US500" }, currency));
  const position = report?.position;
  const openTrades: BotDetailTrade[] = position ? [{
    id: `five-brains-${position.openedAt}`, status: "OPEN", currency, side: position.side,
    symbol: position.symbol === "NASDAQ" ? "USTECH" : position.symbol ?? "US500",
    volume: position.volume, entry: position.entry, stop: position.stop,
    openedAt: position.openedAt, netProfit: position.openPnl, pnlLabel: tx("botDetail.openPnl"),
    pnlAt: report?.lastCycleAt, riskAmount: position.riskAmount,
  }] : [];
  const params: BotDetailField[] = [
    metric(tx("bsp.capital"), f.money(report?.initialCapital ?? null, currency)),
    metric(tx("bsp.symbol"), "US500 / USTECH"),
    metric(tx("bsp.rules"), tx("bsp.fiveBrainsRiskRule")),
    metric(tx("botDetail.decision"), text(proposal.decision) ?? tx("botDetail.notRecorded")),
    metric(tx("botDetail.score"), f.num(number(proposal.finalScore))),
    metric(tx("botDetail.sizeMultiplier"), f.num(number(proposal.sizeMultiplier))),
    metric(tx("botDetail.hardVeto"), proposal.hardVeto === true ? tx("botDetail.yes") : proposal.hardVeto === false ? tx("botDetail.no") : tx("botDetail.notRecorded")),
    metric(tx("botDetail.signalReady"), runtime.ready === true ? tx("botDetail.yes") : runtime.ready === false ? tx("botDetail.no") : tx("botDetail.notRecorded")),
    ...Object.entries(evidence).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => {
      const item = record(value) ? value : {};
      const health = text(item.health) ?? tx("botDetail.notRecorded");
      const detail = text(item.detail);
      return metric(`${tx("botDetail.source")} · ${key}`, detail ? `${health} · ${detail}` : health,
        health === "OK" ? "positive" : "warning");
    }),
  ];
  const baselineDecision = text(learning.baselineDecision);
  const baselineScore = number(learning.baselineScore);
  const sampleSize = number(learning.sampleSize);
  const minimumSampleSize = number(learning.minimumSampleSize);
  const learningFields: BotDetailField[] = [
    metric(tx("bsp.fiveBrainsLearningApplied"),
      learning.applied === true ? tx("bsp.fiveBrainsLearningApplied")
        : learning.applied === false ? tx("bsp.fiveBrainsLearningWaiting") : tx("botDetail.notRecorded")),
    metric(tx("bsp.fiveBrainsSample"), sampleSize == null || minimumSampleSize == null
      ? tx("botDetail.notRecorded") : `${sampleSize} / ${minimumSampleSize}`),
    metric(tx("bsp.fiveBrainsWinRate"), f.num(number(learning.winRatePct), "%")),
    metric(tx("bsp.fiveBrainsBerto1Closed"), sourceClosed("BERTO_1_DEMO")),
    metric(tx("bsp.fiveBrainsBertoPaperClosed"), sourceClosed("BERTO_2_10_PAPER")),
    metric(tx("bsp.fiveBrainsBaseline"), baselineDecision
      ? `${baselineDecision}${baselineScore == null ? "" : ` · ${f.num(baselineScore)}`}`
      : tx("botDetail.notRecorded")),
  ];
  return {
    id: "FIVE_BRAINS_PAPER", title: tx("bsp.fiveBrainsTitle"),
    execution: `${tx("bsp.fiveBrainsPaper")} · ${tx("bsp.fiveBrainsNoBrokerOrders")}`,
    state: !report ? tx("bsp.notStarted")
      : phase === "WAIT_RISK" && enabled && !stale && !hasOpen && marketStatus !== "CLOSED"
        ? paperPhase(phase, tx)
        : tx(bertoCardLabelKey(stateInput)),
    stateTone: statusTone(status.badgeTone),
    reason: [runtime.newsPolicy === "PAPER_LATEST_AVAILABLE" ? tx("botData.paperLatestNews")
      : runtime.newsPolicy === "PAPER_SINGLE_SOURCE" ? tx("botData.paperSingleNews") : null,
      text(runtime.reason) ?? report?.reason ?? null].filter(Boolean).join(" · ") || null,
    lastCycleAt: report?.lastCycleAt ?? null, currency,
    marketStatuses: [marketStatusField("US500", marketSessions.find((session) => session.number === 1), tx, f),
      marketStatusField("USTECH", marketSessions.find((session) => session.number === 6), tx, f)],
    metrics: [
      metric(tx("cmp.realizedPnl"), f.money(report?.netProfit ?? null, currency), sign(report?.netProfit ?? null)),
      metric(tx("cmp.openPnl"), f.money(report?.openPnl ?? null, currency), sign(report?.openPnl ?? null)),
      metric(tx("cmp.totalPnl"), f.money(report && Number.isFinite(report.equity - report.initialCapital)
        ? report.equity - report.initialCapital : null, currency),
      sign(report ? report.equity - report.initialCapital : null)),
      metric(tx("bsp.capital"), f.money(report?.initialCapital ?? null, currency)),
      metric(tx("bsp.balance"), f.money(report?.balance ?? null, currency)),
      metric(tx("bsp.equity"), f.money(report?.equity ?? null, currency)),
      metric(tx("cmp.trades"), report ? String(report.closedTrades) : tx("botDetail.notRecorded")),
      metric(tx("a9.winRate"), f.num(report?.winRatePct ?? null, "%")),
      metric(tx("cmp.maxDrawdown"), f.num(report?.maxDrawdownPct ?? null, "%")),
      metric(tx("botDetail.riskAtStop"), f.money(report?.riskAtStop ?? null, currency)),
    ],
    parameters: params,
    extraSections: [{ title: tx("botHealth.title"), fields: botHealthFields(stateInput, tx, f) },
      { title: tx("bsp.fiveBrainsLearning"), fields: learningFields }],
    openTrades, pendingTrades: [], closedTrades,
    closedCurve: curveFromTrades(closedTrades), historyLabel: tx("botDetail.historyPaginated"),
  };
}

const A9_PARAMETER_LABELS: Record<string, (tx: Tx) => string> = {
  emaPeriod: () => "EMA · H1/H4", zPeriod: () => "Z-score · H1", atrPeriod: () => "ATR · H1/H4",
  zThreshold: () => "± Z-score", stopAtr: () => "Stop × ATR",
  minRewardRisk: (tx) => tx("a9.reward"), maxH4SlopeAtr: (tx) => tx("a9.slope"),
  maxVolatilityRatio: (tx) => tx("a9.volatility"), maxSpreadAtr: (tx) => tx("a9.spread"),
  slippageAtr: (tx) => tx("a9.slippage"), commissionPerLot: (tx) => tx("a9.commission"),
  riskPercent: (tx) => tx("a9.risk"), maxAggregateRiskPercent: (tx) => tx("a9.aggregate"),
  maxDailyLossPercent: (tx) => tx("a9.daily"), correlationLimit: (tx) => tx("a9.correlation"),
  maxHoldingBars: (tx) => tx("a9.holding"),
};

export function buildAndrea9Detail(
  report: Andrea9Report,
  tx: Tx,
  f: Fmt,
  now: number,
  marketSessions: BertoSimulationComparison["marketSessions"] = [],
): BotDetailModel {
  const hasOpen = !!report.position;
  const stale = report.enabled && (!report.lastCycleAt || now - Date.parse(report.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const marketStatus = aggregateMarketStatus([
    marketSessions.find((session) => session.number === 1 && session.marketId === "US500")?.status,
    marketSessions.find((session) => session.number === 6 && session.marketId === "NASDAQ")?.status,
  ]);
  const stateInput = {
    dataHealth: report.dataHealth, now,
    phase: report.phase === "WAIT_SIGNAL" ? "MONITORING" : report.phase,
    enabled: report.enabled, stale, hasOpen, marketStatus,
  };
  const status = bertoCardStatus(stateInput);
  const position = record(report.position) ? report.position : null;
  const diagnostics = record(report.diagnostics) ? report.diagnostics : {};
  const berto10Evidence = record(diagnostics.berto10OutcomeEvidence) ? diagnostics.berto10OutcomeEvidence : {};
  const berto10EvidenceFields: BotDetailField[] = [
    metric(tx("a9.berto10EvidenceNote"), tx("a9.berto10EvidenceOnly")),
    metric(tx("a9.berto10EvidenceTrades"), String(number(berto10Evidence.closedTrades) ?? 0)),
    metric(tx("a9.berto10EvidenceWinRate"), f.num(number(berto10Evidence.winRatePct), "%")),
    metric(tx("a9.berto10EvidencePnl"), f.money(number(berto10Evidence.realizedPnl), report.currency)),
    metric(tx("a9.berto10EvidenceLast"), f.date(text(berto10Evidence.lastClosedAt))),
    metric(tx("a9.berto10EvidenceWindow"), `${number(berto10Evidence.lookbackDays) ?? 90} ${tx("a9.berto10EvidenceDays")}`),
  ];
  const getNumber = (source: Record<string, unknown> | null, key: string) => number(source?.[key]);
  const getText = (source: Record<string, unknown> | null, key: string) => text(source?.[key]);
  const openTrades: BotDetailTrade[] = position ? [{
    id: `andrea9-${position.openedAt}`, status: "OPEN", currency: report.currency,
    side: getText(position, "side"), symbol: getText(position, "symbol"),
    volume: getNumber(position, "volume"), entry: getNumber(position, "entry"),
    stop: getNumber(position, "stop"), target: getNumber(position, "takeProfit"),
    openedAt: getText(position, "openedAt"),
    netProfit: report.openPnl, pnlLabel: tx("botDetail.lastMark"), pnlAt: report.lastMarkedAt,
    riskAmount: getNumber(position, "riskAmount"),
  }] : [];
  const closedTrades = report.events.filter((event) => event.type.toUpperCase() === "CLOSE").map((event) => {
    const detail = record(event.detail) ? event.detail : {};
    return {
      id: event.id, status: "CLOSED", currency: report.currency, symbol: event.symbol,
      side: text(detail.side), volume: number(detail.volume), entry: number(detail.entry), exit: number(detail.exit),
      stop: number(detail.stop), target: number(detail.takeProfit), closedAt: event.at,
      openedAt: text(detail.openedAt), netProfit: number(detail.netProfit), costs: number(detail.costs),
      riskAmount: number(detail.riskAmount), reason: text(detail.reason),
    };
  });
  const entryEvidence = position && record(position.entryEvidence) ? position.entryEvidence : null;
  const movement = position && record(position.movement) ? position.movement : null;
  const forecast = record(diagnostics.positionForecast) ? diagnostics.positionForecast : null;
  const positionAnalysis: BotDetailField[] = hasOpen && position ? [
    metric(tx("a9.forecast.entrySignal"), entryEvidence
      ? `${text(position.side) ?? "—"} · Z ${f.num(number(entryEvidence.z))} / ${f.num(number(entryEvidence.previousZ))}`
        + ` · H4 ${f.num(number(entryEvidence.slope))} ATR · ${tx("a9.volatility")} ${f.num(number(entryEvidence.volatility))}`
      : tx("botDetail.notRecorded")),
    metric(tx("a9.forecast.pathSamples"), movement ? String(number(movement.samples) ?? 0) : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.mfe"), movement ? f.num(number(movement.maxFavorableR), "R") : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.mae"), movement ? f.num(number(movement.maxAdverseR), "R") : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.giveback"), movement ? f.num(number(movement.maxGivebackR), "R") : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.analogCount"), forecast ? String(number(forecast.analogCount) ?? 0) : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.horizon"), forecast ? `${number(forecast.horizonBars) ?? 0} H1` : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.stop"), forecast?.status === "READY" ? f.num(number(forecast.stopPct), "%")
      : text(forecast?.reason) ?? tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.target"), forecast?.status === "READY" ? f.num(number(forecast.targetPct), "%")
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.openAtHorizon"), forecast?.status === "READY" ? f.num(number(forecast.horizonPct), "%")
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.mean"), forecast?.status === "READY" ? f.money(number(forecast.meanNetProfit), report.currency)
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.meanR"), forecast?.status === "READY" ? f.num(number(forecast.meanNetR), "R")
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.meanMfe"), forecast?.status === "READY" ? f.num(number(forecast.meanMfeR), "R")
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.meanMae"), forecast?.status === "READY" ? f.num(number(forecast.meanMaeR), "R")
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.meanGiveback"), forecast?.status === "READY" ? f.num(number(forecast.meanGivebackR), "R")
      : tx("a9.forecast.unavailable")),
    metric(tx("a9.forecast.range"), forecast?.status === "READY"
      ? `${f.money(number(forecast.p10NetProfit), report.currency)} / ${f.money(number(forecast.medianNetProfit), report.currency)} / ${f.money(number(forecast.p90NetProfit), report.currency)}`
      : tx("a9.forecast.unavailable")),
  ] : [];
  const params: BotDetailField[] = [
    metric(tx("bsp.capital"), f.money(report.initialCapital, report.currency)),
    ...Object.entries(report.params).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => metric(A9_PARAMETER_LABELS[key]?.(tx) ?? key, f.num(value))),
    ...Object.entries(report.brokerSymbols).sort(([a], [b]) => a.localeCompare(b))
      .map(([symbol, brokerSymbol]) => metric(`${tx("botDetail.symbol")} · ${symbol}`, brokerSymbol)),
    metric(tx("botDetail.validation"), report.validation),
  ];
  const research: BotDetailField[] = [
    metric(tx("a9.researchStatusLabel"), tx(`a9.researchStatus.${report.research.status}`)),
    metric(tx("a9.researchReasonLabel"), tx(`a9.researchReason.${report.research.reason}`)),
    metric(tx("a9.researchPeriod"), report.research.actualPeriodStart && report.research.actualPeriodEnd
      ? `${f.date(report.research.actualPeriodStart)} – ${f.date(report.research.actualPeriodEnd)}`
      : tx("a9.researchNoPeriod")),
    metric(tx("a9.researchData"), report.research.verifiedCandles == null
      ? tx("a9.researchNoDataset") : String(report.research.verifiedCandles)),
    ...report.research.recentFeedSnapshots.map((snapshot) => metric(
      `${tx("a9.researchSnapshots")} · ${snapshot.strategySymbol}`,
      `${snapshot.verifiedBrokerSymbol ?? snapshot.requiredBrokerSymbol} · ${tx(`a9.researchSnapshotStatus.${snapshot.status}`)} · ${
        snapshot.h1Candles == null || snapshot.h4Candles == null
          ? tx("a9.researchNoSnapshot")
          : `H1 ${snapshot.h1Candles} (${snapshot.h1Start ? f.date(snapshot.h1Start) : "—"} – ${snapshot.h1End ? f.date(snapshot.h1End) : "—"}) · H4 ${snapshot.h4Candles} (${snapshot.h4Start ? f.date(snapshot.h4Start) : "—"} – ${snapshot.h4End ? f.date(snapshot.h4End) : "—"})`
      }`,
    )),
    metric(tx("a9.researchRequirements"), `${report.research.minimumHistoryYears} ${tx("a9.researchYears")} · ${report.research.nativeTimeframes.join(" / ")} · ${tx(`a9.researchSource.${report.research.source}`)}`),
    ...report.research.contracts.map((contract) => metric(
      `${tx("a9.researchContract")} · ${contract.strategySymbol}`,
      contract.verifiedBrokerSymbol ?? `${contract.requiredBrokerSymbol} · ${tx("a9.notVerified")}`,
    )),
    metric(tx("a9.researchWalkForward"), `${tx(`a9.researchStatus.${report.research.walkForward.status}`)} · ${report.research.walkForward.trainingMonths}M / ${report.research.walkForward.testMonths}M · ${report.research.walkForward.purgeHoldingBars} H1`),
    metric(tx("a9.researchCosts"), `${tx("a9.researchCostEstimate")} · €${f.num(report.research.costs.commissionPerLotPerSide)}/lot/${tx("a9.researchSide")} · ${f.num(report.research.costs.slippageAtrPerSide)} ATR/${tx("a9.researchSide")}`),
    metric(tx("a9.researchMetrics"), tx("a9.researchNotCalculated")),
    ...report.research.limitations.map((limitation, index) => metric(
      `${tx("a9.researchLimit")} ${index + 1}`, tx(`a9.researchLimitation.${limitation}`),
    )),
  ];
  const journal: BotDetailField[] = report.events.map((event) => {
    const detail = record(event.detail) ? event.detail : {};
    const eventType = event.type.toUpperCase();
    const indicators = record(detail.indicators) ? detail.indicators : null;
    const evidence = record(detail.entryEvidence) ? detail.entryEvidence : null;
    const path = record(detail.movement) ? detail.movement : null;
    const signal = indicators || evidence ? {
      z: number(indicators?.z) ?? number(evidence?.z),
      previousZ: number(indicators?.previousZ) ?? number(evidence?.previousZ),
      slope: number(indicators?.slope) ?? number(evidence?.slope),
      volatility: number(indicators?.volatility) ?? number(evidence?.volatility),
    } : null;
    const entrySignal = signal
      ? `${text(detail.side) ?? "—"} · Z ${f.num(signal.z)} / ${f.num(signal.previousZ)}`
        + ` · H4 ${f.num(signal.slope)} ATR · ${tx("a9.volatility")} ${f.num(signal.volatility)}`
      : null;
    const movementSummary = path
      ? `${tx("a9.forecast.mfe")}: ${f.num(number(path.maxFavorableR), "R")} · ${tx("a9.forecast.mae")}: ${f.num(number(path.maxAdverseR), "R")}`
        + ` · ${tx("a9.forecast.giveback")}: ${f.num(number(path.maxGivebackR), "R")}`
      : null;
    const eventDetails = [
      text(detail.reason) ?? (eventType === "OPEN" ? "PAPER · SL / TP / MT5 risk verified" : null),
      entrySignal,
      eventType === "CLOSE"
        ? `${tx("a9.closedPnl")}: ${f.money(number(detail.netProfit), report.currency)} · ${tx("a9.costs")}: ${f.money(number(detail.costs), report.currency)}`
        : null,
      eventType === "CLOSE" ? movementSummary : null,
    ].filter(Boolean).join(" · ") || tx("botDetail.notRecorded");
    return metric(`${f.date(event.at)} · ${event.symbol} · ${eventType}`, eventDetails);
  });
  const total = report.equity == null ? null : report.equity - report.initialCapital;
  const totalPct = total == null || report.initialCapital <= 0 ? null : total / report.initialCapital * 100;
  const state = tx(bertoCardLabelKey(stateInput));
  return {
    id: report.strategyId, title: "Andrea9", execution: tx("a9.executionInfo"),
    state, stateTone: statusTone(status.badgeTone), reason: report.reason,
    lastCycleAt: report.lastCycleAt, currency: report.currency,
    marketStatuses: [
      marketStatusField("US500", marketSessions.find((session) => session.number === 1 && session.marketId === "US500"), tx, f),
      marketStatusField("US100", marketSessions.find((session) => session.number === 6 && session.marketId === "NASDAQ"), tx, f),
    ],
    metrics: [
      metric(tx("a9.closedPnl"), f.money(report.netProfit, report.currency), sign(report.netProfit)),
      metric(tx("cmp.openPnl"), f.money(report.openPnl, report.currency), sign(report.openPnl)),
      metric(tx("cmp.totalPnl"), f.money(total, report.currency), sign(total)),
      metric(tx("botDetail.totalReturn"), f.num(totalPct, "%"), sign(totalPct)),
      metric(tx("bsp.balance"), f.money(report.balance, report.currency)),
      metric(tx("bsp.equity"), f.money(report.equity, report.currency)),
      metric(tx("cmp.trades"), String(report.closedTrades)),
      metric(tx("a9.winRate"), f.num(report.winRate, "%")),
      metric(tx("a9.profitFactor"), f.num(report.profitFactor)),
      metric(tx("a9.drawdown"), f.num(report.maxDrawdownPct, "%")),
      metric(tx("a9.expectancy"), f.money(report.expectancy, report.currency)),
      metric(tx("botDetail.latestMark"), fresh(report.lastMarkedAt, now, 90_000)
        ? f.date(report.lastMarkedAt) : tx("a9.markStale"), fresh(report.lastMarkedAt, now, 90_000) ? "neutral" : "warning"),
    ],
    parameters: params,
    extraSections: [
      { title: tx("botHealth.title"), fields: botHealthFields(stateInput, tx, f) },
      ...(hasOpen ? [{ title: tx("a9.forecast.title"), fields: positionAnalysis, collapsible: true }] : []),
      { title: tx("a9.berto10EvidenceTitle"), fields: berto10EvidenceFields, collapsible: true },
      { title: tx("a9.researchTitle"), fields: research, collapsible: true },
      { title: tx("a9.journal"), fields: journal, collapsible: true },
    ],
    openTrades, pendingTrades: [], closedTrades,
    closedCurve: curveFromTrades(closedTrades), historyLabel: tx("botDetail.historyPaginated"),
  };
}

/** ANDREA10 Laboratory detail is strictly the internal PAPER ledger. */
export function buildAndrea10Detail(
  report: Andrea10Report,
  tx: Tx,
  f: Fmt,
): BotDetailModel {
  const trades: BotDetailTrade[] = report.trades
    .filter((trade) => trade.mode === "SIMULATION")
    .map((trade) => ({
      id: trade.id,
      status: trade.status,
      currency: null,
      symbol: trade.symbol,
      side: trade.side,
      volume: trade.volume,
      entry: trade.entry,
      stop: trade.stop,
      target: trade.target,
      openedAt: trade.openedAt,
      closedAt: trade.closedAt,
      netProfit: trade.netProfit ?? null,
    }));
  const openTrades = trades.filter((trade) => trade.status === "OPEN");
  const pendingTrades = trades.filter((trade) => !["OPEN", "CLOSED"].includes(trade.status));
  const closedTrades = trades.filter((trade) => trade.status === "CLOSED");
  const total = report.equity != null && report.initialCapital != null
    ? report.equity - report.initialCapital : null;
  const totalPct = total != null && report.initialCapital! > 0
    ? total / report.initialCapital! * 100 : null;
  const signalFields = report.signals.map((signal) => metric(
    `${signal.symbol} · ${signal.side?.toUpperCase() ?? "—"} · ${signal.signalAt ? f.date(signal.signalAt) : tx("botDetail.notRecorded")}`,
    [signal.status, signal.reason, signal.entry == null ? null : `${tx("a10.col.entry")}: ${f.num(signal.entry)}`,
      signal.stop == null ? null : `${tx("a10.col.stop")}: ${f.num(signal.stop)}`,
      signal.target == null ? null : `${tx("a10.col.target")}: ${f.num(signal.target)}`,
      signal.volume == null ? null : `${tx("a10.col.volume")}: ${f.num(signal.volume)}`,
      signal.riskMultiplier == null ? null : `${tx("a10.learnedSize")}: ×${f.num(signal.riskMultiplier)}`]
      .filter(Boolean).join(" · "),
  ));
  return {
    id: "ANDREA10_PAPER",
    title: "ANDREA10",
    execution: tx("a10.lab.paperOnly"),
    state: `${tx(`a10.mode.${report.mode}`)} · ${tx(`bvp.phase.${report.phase}`, report.phase)}`,
    stateTone: report.mode === "SIMULATION" ? "positive" : "neutral",
    reason: report.reason || null,
    lastCycleAt: report.lastCycleAt,
    currency: null,
    metrics: [
      metric(tx("a10.closedTrades"), String(report.closedTrades)),
      metric(tx("a10.netProfit"), f.money(report.netProfit), sign(report.netProfit)),
      metric(tx("a10.winRate"), f.num(report.winRate, "%")),
      metric(tx("cmp.openPnl"), f.money(report.openProfit ?? null), sign(report.openProfit ?? null)),
      metric(tx("cmp.totalPnl"), f.money(total), sign(total)),
      metric(tx("botDetail.totalReturn"), f.num(totalPct, "%"), sign(totalPct)),
      metric(tx("bsp.capital"), f.money(report.initialCapital ?? null)),
      metric(tx("bsp.equity"), f.money(report.equity ?? null)),
      metric(tx("a10.riskAtStop", "Rischio iniziale"), f.money(report.stopRisk ?? null)),
      metric(tx("a10.marketObservedAt", "Ultima quotazione verificata"),
        report.marketObservedAt ? f.date(report.marketObservedAt) : tx("botDetail.notRecorded")),
    ],
    parameters: [
      metric(tx("a10.strategy"), report.strategy),
      metric(tx("a10.validation"), report.validation),
      ...(report.berto11Learning ? [metric(tx("a10.berto11Learning"),
        `${report.berto11Learning.phase} · ×${f.num(report.berto11Learning.riskMultiplier)} · ${report.berto11Learning.observations} esiti verificati`)] : []),
    ],
    extraSections: [{
      title: tx("a10.scanner"),
      fields: signalFields,
    }],
    openTrades,
    pendingTrades,
    closedTrades,
    closedCurve: curveFromTrades(closedTrades),
    historyLabel: tx("botDetail.historyRecentTrades"),
  };
}

