import { Link } from "wouter";
import type { ReactNode } from "react";
import type { BertoMarketSession, BertoSimulationComparison, BertoSimulationPortfolio } from "@workspace/api-client-react";
import { Badge } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import { BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus } from "./berto-card-status";
import {
  ComparisonMetricCell as Cell,
  ComparisonStandardMetrics,
  comparisonMetricTone,
} from "./comparison-standard-metrics";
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
    learningApplied: boolean;
    sampleSize: number | null;
    minimumSampleSize: number | null;
    winRatePct: number | null;
    berto1Closed: number | null;
    berto2to8Closed: number | null;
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
        side?: "buy" | "sell";
        entry: number | null;
        stop: number | null;
        volume: number | null;
        riskAmount: number | null;
        openPnl: number | null;
      };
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
  startable: (x: BertoSimulationPortfolio) => boolean;
};

export function BertoComparisonGrid({ s, sims, fiveBrains, tx, f, selected, pending, now, extraCards, onSelect, onStart, onPause, startable }: Props) {
  const nm = s.nativeMetrics;
  const account = s.nativeAccount;
  const nativeSelected = selected === "BERTO_GOLDEN_SETUP";
  const fiveBrainsSelected = selected === "FIVE_BRAINS_PAPER";
  const recent = (at: string | null | undefined) => !!at &&
    now - Date.parse(at) >= -1000 && now - Date.parse(at) <= 30000;
  const accountFresh = account?.status === "READY" && recent(account.observedAt);
  const openPnl = recent(account?.strategyObservedAt) ? account?.strategyOpenPnl ?? null : null;
  const nativeStale = s.native.enabled && (!s.native.lastCycleAt ||
    now - new Date(s.native.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS);
  const marketSessions = new Map(s.marketSessions.map((session) => [session.number, session]));
  const nativeHasOpen = s.native.orders.some((order) => order.status.toUpperCase() === "OPEN");
  const nativeStateInput = {
    phase: s.native.phase, enabled: s.native.enabled, stale: nativeStale,
    error: s.native.orders.some(order => order.status === "UNCERTAIN") ||
      (!!s.native.error && s.native.failureKind !== "READ_TIMEOUT"), hasOpen: nativeHasOpen, marketStatus: marketSessions.get(1)?.status,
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
      <p className="mt-1 flex flex-wrap items-center gap-1 text-[10px]" data-testid={`status-market-${testId}`}>
        <span className="text-muted-foreground">{tx("cmp.market")}:</span>
        <span className="text-foreground">{tx(labelKey)}</span>
        <Badge tone={badgeTone}>{tx(`cmp.marketStatus.${state}`)}</Badge>
        {checkedAt && <span className="text-muted-foreground">{tx("cmp.marketAsOf")} {checkedAt}</span>}
      </p>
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
  const fbStale = !!fbPaper?.enabled && (!fbPaper.lastCycleAt ||
    now - Date.parse(fbPaper.lastCycleAt) > BERTO_STATUS_STALE_MS);
  const fbMarketStatus = marketSessions.get(1)?.status;
  const fbStateInput = {
    phase: fbPaper?.phase === "WAIT_SIGNAL" ? "MONITORING" : fbPaper?.phase ?? "NOT_STARTED",
    enabled: fbPaper?.enabled === true, stale: fbStale, hasOpen: fbHasOpen,
    marketStatus: fbMarketStatus,
  };
  const fbStatus = bertoCardStatus(fbStateInput);
  const fbStatusLabel = !fbPaper ? tx("bsp.notStarted")
    : ["WAIT_RISK", "WAIT_REFRESH"].includes(fbPaper.phase) && fbPaper.enabled && !fbStale && !fbHasOpen && fbMarketStatus !== "CLOSED"
      ? paperPhase(fbPaper.phase)
      : tx(bertoCardLabelKey(fbStateInput));
  const fbTotalPnl = fbPaper?.equity != null && fbPaper.initialCapital != null
    ? fbPaper.equity - fbPaper.initialCapital : null;
  const fbTotalPct = fbTotalPnl != null && fbPaper?.initialCapital
    ? fbTotalPnl / fbPaper.initialCapital * 100 : null;
  const fbOpenPnl = fbPaper ? fbPaper.openPnl ?? (fbHasOpen ? null : 0) : null;
  const fbRiskAtStop = fbPaper ? fbPaper.riskAtStop ?? (fbHasOpen ? null : 0) : null;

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
        <div className="comparison-card-rules"><InfoButton title={tx("cmp.axiReadOnly")} testId="button-info-native-account"><p>{tx("cmp.nativeAccountInfo")}</p></InfoButton></div>
        <div className="comparison-card-markets">{marketLine(1)}</div>
        <div className="comparison-card-body" data-testid="body-compare-berto-1">
        <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
          <Cell k={tx("cmp.realizedPnl")} v={f.money(nm.netProfit, s.native.currency)} cls={comparisonMetricTone(nm.netProfit)} testId="text-compare-pnl-1" />
          <Cell k={tx("cmp.realizedPct")} v={f.num(nm.netReturnPct, "%")} cls={comparisonMetricTone(nm.netReturnPct)} />
          <Cell k={tx("cmp.openPnl")} v={f.money(openPnl, account?.currency ?? s.native.currency)} cls={comparisonMetricTone(openPnl)} testId="text-compare-open-pnl-1" />
          <div aria-hidden="true" />
          <Cell k={tx("cmp.accountEquity")} v={f.money(accountFresh ? account?.equity ?? null : null, account?.currency ?? undefined)} testId="text-compare-equity-1" />
          <Cell k={tx("bsp.capital")} v={f.money(nm.initialCapital, s.native.currency)} />
          <Cell k={tx("cmp.trades")} v={String(nm.closedTrades)} />
          <Cell k={tx("cmp.realizedCap")} v={f.money(nm.finalCapital, s.native.currency)} />
          <Cell k={tx("cmp.accountBalance")} v={f.money(accountFresh ? account?.balance ?? null : null, account?.currency ?? undefined)} testId="text-compare-balance-1" />
          <Cell k={tx("cmp.accountMargin")} v={f.money(accountFresh ? account?.margin ?? null : null, account?.currency ?? undefined)} />
          <Cell k={tx("cmp.accountFreeMargin")} v={f.money(accountFresh ? account?.freeMargin ?? null : null, account?.currency ?? undefined)} />
        </dl>
        <p className={`mt-2 text-[10px] ${nativeStale ? "text-primary" : "text-muted-foreground"}`}>{tx("cmp.lastCycle")}: {f.date(s.native.lastCycleAt)}{s.native.lastCycleAt && nativeStale ? ` · ${tx("cmp.stale")}` : ""}</p>
        {s.native.error && <p className={`mt-1 text-[10px] ${s.native.failureKind === "READ_TIMEOUT" ? "text-primary" : "text-destructive"}`}>{tx(s.native.failureKind === "READ_TIMEOUT" ? "bde.readTimeoutHelp" : "bvp2.failure")}</p>}
        <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.axiReadOnly")}: {accountFresh ? f.date(account?.observedAt) : tx("cmp.unavailable")}</p>
        <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.strategyPnlAsOf")}: {recent(account?.strategyObservedAt) ? f.date(account?.strategyObservedAt ?? null) : tx("cmp.unavailable")}</p>
        {!accountFresh && account?.reason && <p className="mt-1 text-[10px] text-primary">{account.reason}</p>}
        </div>
        <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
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
          <Badge tone="teal">{tx("cmp.virtual")}</Badge>
        </button>
        <p className={`comparison-card-state mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold ${fbStatus.text}`} title={fbStatusLabel} data-testid="status-compare-five-brains">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${fbStatus.dot}`} /><span>{fbStatusLabel}</span>
        </p>
        <div className="comparison-card-rules"><InfoButton title={`${tx("bsp.rules")} — ${tx("bsp.fiveBrainsTitle")}`} label={tx("bsp.rules")}
          testId="button-info-five-brains-rules">
          <p>{tx("bsp.fiveBrainsRiskRule")}</p>
          <p className="mt-2">{tx("botData.paperSingleNews")}</p>
          <p className="mt-2">{tx("bsp.fiveBrainsPaper")} · {tx("bsp.fiveBrainsNoBrokerOrders")}</p>
        </InfoButton></div>
        <div className="comparison-card-markets">{marketLine(1, "five-brains")}</div>
        <div className="comparison-card-body" data-testid="body-compare-five-brains">
        <ComparisonStandardMetrics
          totalPnl={fbTotalPnl} totalPct={fbTotalPct} openPnl={fbOpenPnl} riskAtStop={fbRiskAtStop}
          equity={fbPaper?.equity ?? null} capital={fbPaper?.initialCapital ?? null}
          closedTrades={fbPaper?.closedTrades ?? null} currency={fbPaper?.currency}
          notStarted={!fbPaper} tx={tx} f={f} testIdPrefix="text-five-brains"
        />
        <div className="mt-3 border-t border-border/70 pt-2">
          <p className="mb-1 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">{tx("bsp.fiveBrainsLearning")}</p>
          <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5">
            <Cell k={tx("bsp.fiveBrainsDecision")} v={fiveBrains.decision ?? "—"} testId="text-five-brains-decision" />
            <Cell k={tx("bsp.fiveBrainsScore")} v={fiveBrains.score == null ? "—" : `${fiveBrains.score}`} testId="text-five-brains-score" />
            <Cell k={tx("bsp.fiveBrainsLearning")} v={fiveBrains.learningApplied ? tx("bsp.fiveBrainsLearningApplied") : tx("bsp.fiveBrainsLearningWaiting")} />
            <Cell k={tx("bsp.fiveBrainsSample")} v={fiveBrains.sampleSize == null || fiveBrains.minimumSampleSize == null
              ? "—" : `${fiveBrains.sampleSize} / ${fiveBrains.minimumSampleSize}`} />
            <Cell k={tx("bsp.fiveBrainsWinRate")} v={fiveBrains.winRatePct == null ? "—" : `${fiveBrains.winRatePct}%`} />
            <Cell k={tx("cmp.maxDrawdown")} v={f.num(fbPaper?.maxDrawdownPct ?? null, "%")} />
            <Cell k={tx("bsp.fiveBrainsBerto1Closed")} v={fiveBrains.berto1Closed == null ? "—" : String(fiveBrains.berto1Closed)} />
            <Cell k={tx("bsp.fiveBrainsBertoPaperClosed")} v={fiveBrains.berto2to8Closed == null ? "—" : String(fiveBrains.berto2to8Closed)} />
            {fbPaper?.position && <>
              <Cell k={tx("bsp.fiveBrainsPosition")} v={`${fbPaper.position.side?.toUpperCase() ?? "—"} · ${f.num(fbPaper.position.volume)}`} />
              <Cell k={tx("bsp.fiveBrainsStop")} v={f.num(fbPaper.position.stop)} />
            </>}
          </dl>
        </div>
        {fiveBrains.reason && <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground" title={fiveBrains.reason}>{fiveBrains.reason}</p>}
        <p className="mt-1 text-[10px] text-muted-foreground" data-testid="text-five-brains-paper-updated">
          {fbPaper?.lastCycleAt
            ? `${tx("bsp.fiveBrainsPaperUpdated")}: ${f.date(fbPaper.lastCycleAt)}`
            : tx("bsp.fiveBrainsNoPaperUpdate")}
        </p>
        {fiveBrains.baselineDecision && fiveBrains.decision && (
          <p className="mt-1 text-[10px] text-muted-foreground">
            {tx("bsp.fiveBrainsBaseline")} {fiveBrains.baselineDecision}{fiveBrains.baselineScore == null ? "" : ` · ${fiveBrains.baselineScore}`} → {fiveBrains.decision}{fiveBrains.score == null ? "" : ` · ${fiveBrains.score}`}
          </p>
        )}
        <p className="mt-2 text-[10px] text-muted-foreground">
          {fiveBrains.cycleAt ? `${tx("bsp.fiveBrainsLatestCycle")}: ${f.date(fiveBrains.cycleAt)}` : tx("bsp.fiveBrainsNoCycle")}
        </p>
        </div>
        <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
          {fbPaper?.enabled
            ? <button type="button" disabled={pending} onClick={() => onPause("FIVE_BRAINS_PAPER")}
                className={`${btn} border border-destructive/50 text-destructive`} data-testid="button-compare-five-brains-control">{tx("bsp.pause")}</button>
            : <button type="button" disabled={pending} onClick={() => onStart("FIVE_BRAINS_PAPER")}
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
        const stateInput = { phase: x.phase, enabled: x.enabled, stale, hasOpen, hasPending, marketStatus: market?.status };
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
            </InfoButton></div>
            <div className="comparison-card-markets">{marketLine(x.number)}</div>
            <div className="comparison-card-body" data-testid={`body-compare-berto-${x.number}`}>
            <ComparisonStandardMetrics totalPnl={total} totalPct={pct} openPnl={openPnl}
              riskAtStop={riskAtStop} equity={x.equity} capital={x.initialCapital}
              closedTrades={x.closedTrades} currency={x.currency} notStarted={notStarted}
              tx={tx} f={f} testIdPrefix="text-compare" testIdSuffix={x.number} />
            <p className={`mt-2 text-[10px] ${stale ? "text-primary" : "text-muted-foreground"}`}>{tx("cmp.lastCycle")}: {f.date(x.lastCycleAt)}{stale ? ` · ${tx("cmp.stale")}` : ""}</p>
            </div>
            <div className="comparison-card-actions mt-auto flex gap-1.5 pt-2">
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
