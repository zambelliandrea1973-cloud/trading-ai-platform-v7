import { Link } from "wouter";
import type { ReactNode } from "react";
import type { BertoMarketSession, BertoSimulationComparison, BertoSimulationPortfolio } from "@workspace/api-client-react";
import { Badge } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import { BERTO_STATUS_STALE_MS, bertoCardLabelKey, bertoCardStatus } from "./berto-card-status";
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

const tone = (v: number | null) => (v == null ? "text-muted-foreground" : v < 0 ? "text-destructive" : v > 0 ? "text-positive" : "text-foreground");

function Cell({ k, v, cls = "text-foreground", testId }: { k: string; v: string; cls?: string; testId?: string }) {
  return <div className="min-w-0"><dt className="break-words text-[9px] uppercase tracking-wider text-muted-foreground">{k}</dt><dd className={`mono break-words text-[11px] sm:text-xs ${cls}`} data-testid={testId}>{v}</dd></div>;
}

export function BertoComparisonGrid({ s, sims, fiveBrains, tx, f, selected, pending, now, extraCards, onSelect, onStart, onPause, startable }: Props) {
  const nm = s.nativeMetrics;
  const account = s.nativeAccount;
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
  const marketLine = (number: number) => {
    const market = marketSessions.get(number);
    const state = market?.status ?? "UNKNOWN";
    const badgeTone = state === "OPEN" ? "positive" : state === "CLOSED" ? "amber" : "neutral";
    const labelKey = market ? MARKET_LABEL_KEYS[market.marketId] : "cmp.marketName.unknown";
    const checkedAt = market ? new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome",
    }).format(new Date(market.checkedAt)) : null;
    return (
      <p className="mt-1 flex flex-wrap items-center gap-1 text-[10px]" data-testid={`status-market-${number}`}>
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
    if (phase === "WAIT_RISK") return tx("bsp.fiveBrainsPaperWaitRisk");
    if (phase === "WAIT_DATA") return tx("bsp.fiveBrainsPaperWaitData");
    return phase?.replace(/_/g, " ") ?? tx("bsp.fiveBrainsPaperWaitData");
  };

  return (
    <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="grid-berto-compare">
      <li className={`flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${nativeStatus.card}`} data-session-state={nativeStatus.state} data-testid="card-compare-berto-1">
        <div className="flex items-start justify-between gap-1">
          <div className="min-w-0"><p className="mono text-sm font-bold text-foreground">BERTO 1</p><p className="truncate text-[10px] text-muted-foreground">{name(1)}</p></div>
          <Badge tone="teal">{tx("cmp.native")}</Badge>
        </div>
        <p className={`mt-1.5 truncate text-[11px] font-semibold ${nativeStatus.text}`} data-testid="status-compare-berto-1">
          <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full ${nativeStatus.dot}`} />
          <span>{tx(bertoCardLabelKey(nativeStateInput))}</span>
        </p>
        {marketLine(1)}
        <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
          <Cell k={tx("cmp.realizedPnl")} v={f.money(nm.netProfit, s.native.currency)} cls={tone(nm.netProfit)} testId="text-compare-pnl-1" />
          <Cell k={tx("cmp.realizedPct")} v={f.num(nm.netReturnPct, "%")} cls={tone(nm.netReturnPct)} />
          <Cell k={tx("cmp.openPnl")} v={f.money(openPnl, account?.currency ?? s.native.currency)} cls={tone(openPnl)} testId="text-compare-open-pnl-1" />
          <Cell k={tx("cmp.accountEquity")} v={f.money(accountFresh ? account?.equity ?? null : null, account?.currency ?? undefined)} testId="text-compare-equity-1" />
          <Cell k={tx("cmp.accountBalance")} v={f.money(accountFresh ? account?.balance ?? null : null, account?.currency ?? undefined)} testId="text-compare-balance-1" />
          <Cell k={tx("cmp.accountMargin")} v={f.money(accountFresh ? account?.margin ?? null : null, account?.currency ?? undefined)} />
          <Cell k={tx("cmp.accountFreeMargin")} v={f.money(accountFresh ? account?.freeMargin ?? null : null, account?.currency ?? undefined)} />
          <Cell k={tx("bsp.capital")} v={f.money(nm.initialCapital, s.native.currency)} />
          <Cell k={tx("cmp.realizedCap")} v={f.money(nm.finalCapital, s.native.currency)} />
          <Cell k={tx("cmp.trades")} v={String(nm.closedTrades)} />
        </dl>
        <p className={`mt-2 text-[10px] ${nativeStale ? "text-primary" : "text-muted-foreground"}`}>{tx("cmp.lastCycle")}: {f.date(s.native.lastCycleAt)}{s.native.lastCycleAt && nativeStale ? ` · ${tx("cmp.stale")}` : ""}</p>
        {s.native.error && <p className={`mt-1 text-[10px] ${s.native.failureKind === "READ_TIMEOUT" ? "text-primary" : "text-destructive"}`}>{tx(s.native.failureKind === "READ_TIMEOUT" ? "bde.readTimeoutHelp" : "bvp2.failure")}</p>}
        <InfoButton title={tx("cmp.axiReadOnly")} testId="button-info-native-account"><p>{tx("cmp.nativeAccountInfo")}</p></InfoButton>
        <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.axiReadOnly")}: {accountFresh ? f.date(account?.observedAt) : tx("cmp.unavailable")}</p>
        <p className="mt-1 text-[10px] text-muted-foreground">{tx("cmp.strategyPnlAsOf")}: {recent(account?.strategyObservedAt) ? f.date(account?.strategyObservedAt ?? null) : tx("cmp.unavailable")}</p>
        {!accountFresh && account?.reason && <p className="mt-1 text-[10px] text-primary">{account.reason}</p>}
        <div className="mt-auto pt-2"><Link href="/axi-demo" className="flex min-h-8 items-center justify-center rounded-md border border-accent/40 px-2 text-[11px] font-semibold text-accent no-underline" data-testid="link-compare-axi">{tx("cmp.toAxi")}</Link></div>
      </li>
      <li className="flex min-w-0 flex-col rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5 sm:p-3" data-testid="card-compare-five-brains">
        <div className="flex items-start justify-between gap-1">
          <div className="min-w-0"><p className="mono text-sm font-bold text-foreground">{tx("bsp.fiveBrainsTitle")}</p><p className="truncate text-[10px] text-muted-foreground">{tx("bsp.fiveBrainsCompare")}{fiveBrains.symbol ? ` · ${fiveBrains.symbol}` : ""}</p></div>
           <Badge tone="amber">{tx("bsp.fiveBrainsPaper")}</Badge>
        </div>
        <p className="mt-1.5 truncate text-[11px] font-semibold text-primary" data-testid="status-compare-five-brains">
          {!fiveBrains.paper ? tx("bsp.notStarted")
            : fiveBrains.paper.enabled ? tx("bsp.fiveBrainsActive") : tx("bsp.fiveBrainsPaused")}
        </p>
        <p className="mt-1 truncate text-[10px] font-semibold text-muted-foreground" data-testid="status-five-brains-paper">
          {paperPhase(fiveBrains.paper?.phase)} · {tx("bsp.fiveBrainsNoBrokerOrders")}
        </p>
        <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
          <Cell k={tx("bsp.fiveBrainsDecision")} v={fiveBrains.decision ?? "—"} testId="text-five-brains-decision" />
          <Cell k={tx("bsp.fiveBrainsScore")} v={fiveBrains.score == null ? "—" : `${fiveBrains.score}`} testId="text-five-brains-score" />
          <Cell k={tx("bsp.fiveBrainsLearning")} v={fiveBrains.learningApplied ? tx("bsp.fiveBrainsLearningApplied") : tx("bsp.fiveBrainsLearningWaiting")} />
          <Cell k={tx("bsp.fiveBrainsSample")} v={fiveBrains.sampleSize == null || fiveBrains.minimumSampleSize == null
            ? "—" : `${fiveBrains.sampleSize} / ${fiveBrains.minimumSampleSize}`} />
          <Cell k={tx("bsp.fiveBrainsWinRate")} v={fiveBrains.winRatePct == null ? "—" : `${fiveBrains.winRatePct}%`} />
          <Cell k={tx("bsp.fiveBrainsBerto1Closed")} v={fiveBrains.berto1Closed == null ? "—" : String(fiveBrains.berto1Closed)} />
          <Cell k={tx("bsp.fiveBrainsBertoPaperClosed")} v={fiveBrains.berto2to8Closed == null ? "—" : String(fiveBrains.berto2to8Closed)} />
          <Cell k={tx("bsp.fiveBrainsInitialCapital")} v={f.money(fiveBrains.paper?.initialCapital ?? null, fiveBrains.paper?.currency ?? undefined)} />
          <Cell k={tx("bsp.fiveBrainsBalance")} v={f.money(fiveBrains.paper?.balance ?? null, fiveBrains.paper?.currency ?? undefined)} />
          <Cell k={tx("bsp.fiveBrainsEquity")} v={f.money(fiveBrains.paper?.equity ?? null, fiveBrains.paper?.currency ?? undefined)} />
          <Cell k={tx("cmp.openPnl")} v={f.money(fiveBrains.paper?.openPnl ?? null, fiveBrains.paper?.currency ?? undefined)}
            cls={tone(fiveBrains.paper?.openPnl ?? null)} testId="text-five-brains-open-pnl" />
          <Cell k={tx("bsp.fiveBrainsPnl")} v={f.money(fiveBrains.paper?.netProfit ?? null, fiveBrains.paper?.currency ?? undefined)}
            cls={tone(fiveBrains.paper?.netProfit ?? null)} testId="text-five-brains-realized-pnl" />
          <Cell k={tx("cmp.riskAtStop")} v={f.money(fiveBrains.paper?.riskAtStop ?? null, fiveBrains.paper?.currency ?? undefined)}
            cls={fiveBrains.paper?.riskAtStop ? "text-orange-300" : "text-muted-foreground"} testId="text-five-brains-risk" />
          <Cell k={tx("cmp.trades")} v={fiveBrains.paper?.closedTrades == null ? "—" : String(fiveBrains.paper.closedTrades)} />
          <Cell k={tx("cmp.maxDrawdown")} v={f.num(fiveBrains.paper?.maxDrawdownPct ?? null, "%")} />
          {fiveBrains.paper?.position && <>
            <Cell k={tx("bsp.fiveBrainsPosition")} v={`${fiveBrains.paper.position.side?.toUpperCase() ?? "—"} · ${f.num(fiveBrains.paper.position.volume)}`} />
            <Cell k={tx("bsp.fiveBrainsStop")} v={f.num(fiveBrains.paper.position.stop)} />
          </>}
        </dl>
        <p className="mt-2 text-[10px] text-muted-foreground">
          {tx("bsp.fiveBrainsRiskRule")}
        </p>
        {fiveBrains.paper?.reason && <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground" title={fiveBrains.paper.reason}>{fiveBrains.paper.reason}</p>}
        <p className="mt-1 text-[10px] text-muted-foreground" data-testid="text-five-brains-paper-updated">
          {fiveBrains.paper?.lastCycleAt
            ? `${tx("bsp.fiveBrainsPaperUpdated")}: ${f.date(fiveBrains.paper.lastCycleAt)}`
            : tx("bsp.fiveBrainsNoPaperUpdate")}
        </p>
        {fiveBrains.baselineDecision && fiveBrains.decision && (
          <p className="mt-2 text-[10px] text-muted-foreground">
            {tx("bsp.fiveBrainsBaseline")} {fiveBrains.baselineDecision}{fiveBrains.baselineScore == null ? "" : ` · ${fiveBrains.baselineScore}`} → {fiveBrains.decision}{fiveBrains.score == null ? "" : ` · ${fiveBrains.score}`}
          </p>
        )}
        {fiveBrains.reason && <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground" title={fiveBrains.reason}>{fiveBrains.reason}</p>}
        <button type="button" disabled={pending} className="mt-3 rounded border border-border px-3 py-2 text-xs disabled:opacity-50"
          data-testid="button-compare-five-brains-control"
          onClick={() => s.fiveBrains?.enabled ? onPause("FIVE_BRAINS_PAPER") : onStart("FIVE_BRAINS_PAPER")}>
          {s.fiveBrains?.enabled ? tx("bsp.pause") : tx("bsp.start")}
        </button>
        <p className="mt-auto pt-2 text-[10px] text-muted-foreground">
          {fiveBrains.cycleAt ? `${tx("bsp.fiveBrainsLatestCycle")}: ${f.date(fiveBrains.cycleAt)}` : tx("bsp.fiveBrainsNoCycle")}
        </p>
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
        const riskAtStopPct = riskAtStop != null && x.initialCapital != null && x.initialCapital > 0
          ? riskAtStop / x.initialCapital * 100 : null;
        const riskAtStopText = riskAtStop == null ? tx("cmp.unavailable")
          : `${f.money(riskAtStop, x.currency)}${riskAtStopPct == null ? "" : ` · ${f.num(riskAtStopPct, "%")}`}`;
        const stale = x.enabled && (!x.lastCycleAt || now - new Date(x.lastCycleAt).getTime() > BERTO_STATUS_STALE_MS);
        const market = marketSessions.get(x.number);
        const stateInput = { phase: x.phase, enabled: x.enabled, stale, hasOpen, hasPending, marketStatus: market?.status };
        const status = bertoCardStatus(stateInput);
        const state = notStarted ? tx("bsp.notStarted") : tx(bertoCardLabelKey(stateInput));
        const na = tx("cmp.unavailable");
        const isSel = selected === x.strategyId;
        return (
          <li key={x.strategyId} className={`flex min-w-0 flex-col rounded-lg border p-2.5 sm:p-3 ${status.card} ${isSel ? "ring-1 ring-foreground/40" : ""}`} data-session-state={status.state} data-testid={`card-compare-berto-${x.number}`}>
            <button type="button" onClick={() => onSelect(x.strategyId)} className="flex items-start justify-between gap-1 text-left" data-testid={`button-compare-select-${x.number}`} aria-pressed={isSel}>
              <span className="min-w-0"><span className="mono block text-sm font-bold text-foreground">BERTO {x.number}</span><span className="block truncate text-[10px] text-muted-foreground">{name(x.number) || x.label}</span></span>
              <Badge tone="teal">{tx("cmp.virtual")}</Badge>
            </button>
            <p className={`mt-1.5 flex items-center gap-1.5 truncate text-[11px] font-semibold ${status.text}`}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} /><span>{state}</span>
            </p>
            <InfoButton title={`${tx("bsp.rules")} — BERTO ${x.number}`} label={tx("bsp.rules")}
              testId={`button-info-compare-rules-${x.number}`}>
              <p className="font-semibold text-foreground">{x.riskPercent}% {x.riskBasis === "LEVEL_GROUP" ? tx("bsp.groupRisk") : tx("bsp.tradeRisk")}</p>
              <ul className="list-disc space-y-1 pl-4">
                {x.rules.map((rule, index) => <li key={index}>{rule}</li>)}
              </ul>
            </InfoButton>
            {marketLine(x.number)}
            <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1.5">
              <Cell k={tx("cmp.totalPnl")} v={notStarted ? na : f.money(total, x.currency)} cls={notStarted ? "text-muted-foreground" : tone(total)} testId={`text-compare-pnl-${x.number}`} />
              <Cell k={tx("cmp.totalPct")} v={notStarted ? na : f.num(pct, "%")} cls={notStarted ? "text-muted-foreground" : tone(pct)} />
              <Cell k={tx("cmp.openPnl")} v={notStarted ? na : f.money(openPnl, x.currency)} cls={notStarted ? "text-muted-foreground" : tone(openPnl)} />
              <Cell k={tx("cmp.riskAtStop")} v={notStarted ? na : riskAtStopText} cls={riskAtStop != null && riskAtStop > 0 ? "text-orange-300" : "text-muted-foreground"} testId={`text-compare-risk-${x.number}`} />
              <Cell k={tx("cmp.equity")} v={notStarted ? na : f.money(x.equity, x.currency)} />
              <Cell k={tx("cmp.capital")} v={f.money(x.initialCapital, x.currency)} />
              <Cell k={tx("cmp.trades")} v={notStarted ? na : String(x.closedTrades)} />
            </dl>
            <p className={`mt-2 text-[10px] ${stale ? "text-primary" : "text-muted-foreground"}`}>{tx("cmp.lastCycle")}: {f.date(x.lastCycleAt)}{stale ? ` · ${tx("cmp.stale")}` : ""}</p>
            <div className="mt-auto flex gap-1.5 pt-2">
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
