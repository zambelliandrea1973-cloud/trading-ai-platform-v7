import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { getGetTradeHistoryQueryKey, getTradeHistory } from "@workspace/api-client-react";
import type { GetTradeHistoryParams, TradeHistoryItem, BotCapitalUsage } from "@workspace/api-client-react";
import { BertoPnlTimeline } from "@/components/berto-pnl-timeline";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import type { ReactNode } from "react";
import { Mt5HealthDiagnostic, mt5HealthDiagnosticKey } from "./mt5-health-diagnostic";
import { curveFromTrades } from "./bot-detail-model";
import { BotCapitalMetrics, capitalMarginText, positionMarginValue } from "./bot-capital-metrics";
import { useObservationClock } from "@/hooks/use-observation-clock";

export type BotDetailPoint = { at: string; netProfit: number };
export type BotDetailTrade = {
  id: string;
  status: string;
  statusLabelKey?: string;
  currency?: string | null;
  reference?: string | null;
  context?: string | null;
  side?: string | null;
  symbol?: string | null;
  volume?: number | null;
  entry?: number | null;
  exit?: number | null;
  stop?: number | null;
  target?: number | null;
  openedAt?: string | null;
  closedAt?: string | null;
  netProfit?: number | null;
  pnlLabel?: string | null;
  pnlAt?: string | null;
  costs?: number | null;
  riskAmount?: number | null;
  reason?: string | null;
  pnlHistory?: BotDetailPoint[];
};
export type BotDetailField = {
  label: string;
  value: string;
  tone?: "positive" | "negative" | "warning" | "neutral" | string;
};
export type BotDetailSection = {
  title: string;
  fields: BotDetailField[];
  note?: string | null;
  collapsible?: boolean;
};
export type BotDetailModel = {
  id: string;
  title: string;
  execution: string;
  state: string;
  stateTone?: "positive" | "negative" | "warning" | "neutral";
  reason: string | null;
  healthDiagnostic?: string | null;
  lastCycleAt: string | null;
  currency?: string | null;
  marketStatuses?: BotDetailField[];
  metrics: BotDetailField[];
  parameters: BotDetailField[];
  extraSections?: BotDetailSection[];
  openTrades: BotDetailTrade[];
  pendingTrades: BotDetailTrade[];
  closedTrades: BotDetailTrade[];
  closedCurve: BotDetailPoint[];
  historyLabel: string;
  positionReporting?: boolean;
};

type Props = {
  model: BotDetailModel | null;
  tx: Tx;
  f: Fmt;
  loading?: boolean;
  unavailable?: boolean;
  testIdPrefix?: string;
  parametersContent?: ReactNode;
  historyOwnerId?: string;
  capitalUsage?: BotCapitalUsage;
};

const toneClass = (tone?: string) => {
  if (tone === "positive") return "text-positive";
  if (tone === "negative") return "text-destructive";
  if (tone === "warning") return "text-orange-300";
  return "text-foreground";
};

function SectionHeading({ children, testId }: { children: ReactNode; testId: string }) {
  return <h3 className="eyebrow mb-2" data-testid={testId}>{children}</h3>;
}

function FieldList({ fields, testIdPrefix, emptyLabel }: { fields: BotDetailField[]; testIdPrefix: string; emptyLabel: string }) {
  if (fields.length === 0) {
    return <p className="text-[11px] text-muted-foreground" data-testid={`${testIdPrefix}-empty`}>{emptyLabel}</p>;
  }
  return (
    <dl className="min-w-0 space-y-1 rounded-md border border-border bg-background/35 p-3 text-[11px]">
      {fields.map((field, index) => (
        <div key={`${field.label}-${index}`} className="flex min-w-0 justify-between gap-3" data-testid={`${testIdPrefix}-field-${index}`}>
          <dt className="min-w-0 break-words text-muted-foreground">{field.label}</dt>
          <dd className={`mono min-w-0 break-words text-right ${toneClass(field.tone)}`}>{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TradeFacts({ trade, f, tx }: { trade: BotDetailTrade; f: Fmt; tx: Tx }) {
  const facts: string[] = [];
  if (trade.side) facts.push(trade.side.toUpperCase());
  if (trade.symbol) facts.push(trade.symbol);
  if (trade.reference) facts.push(`${tx("botDetail.reference", "Reference")}: ${trade.reference}`);
  if (trade.volume != null) facts.push(f.num(trade.volume));
  if (trade.entry != null) facts.push(`@ ${f.num(trade.entry)}`);
  if (trade.exit != null) facts.push(`→ ${f.num(trade.exit)}`);
  if (trade.stop != null) facts.push(`SL ${f.num(trade.stop)}`);
  if (trade.target != null) facts.push(`TP ${f.num(trade.target)}`);
  if (trade.costs != null) facts.push(`${tx("botDetail.costs", "Costs")}: ${f.money(trade.costs, trade.currency)}`);
  return <span className="mono break-words text-foreground">{facts.length ? facts.join(" · ") : "—"}</span>;
}

function TradeList({
  trades, f, tx, prefix, active, capitalUsage, marginMode = "PAPER",
}: {
  trades: BotDetailTrade[];
  f: Fmt;
  tx: Tx;
  prefix: string;
  active: boolean;
  capitalUsage?: BotCapitalUsage;
  marginMode?: "PAPER" | "DEMO";
}) {
  const now = useObservationClock();
  if (trades.length === 0) {
    return <p className="text-[11px] text-muted-foreground" data-testid={`${prefix}-empty`}>{tx("botDetail.noTrades", "No trades recorded.")}</p>;
  }
  return (
    <ul className="space-y-1.5">
      {trades.map((trade) => (
        <li key={trade.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-background/35 px-3 py-2 text-[11px]" data-testid={`${prefix}-trade-${trade.id}`}>
          <div className="min-w-0 flex-1 space-y-1">
            {trade.context && <p className="break-words font-semibold text-foreground">{trade.context}</p>}
            <TradeFacts trade={trade} f={f} tx={tx} />
            {active && trade.status === "OPEN" && <p className="text-muted-foreground" data-testid={`${prefix}-margin-${trade.id}`}>
              {tx((capitalUsage?.mode ?? marginMode) === "DEMO" ? "capital.demo" : "capital.paper")}:{" "}
              {capitalMarginText(positionMarginValue(capitalUsage, trade.id, now), capitalUsage?.capital,
                capitalUsage?.currency, f, tx)}
            </p>}
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
              {trade.openedAt && <span>{tx("botDetail.opened", "Opened")}: {f.date(trade.openedAt)}</span>}
              {trade.closedAt && <span>{tx("botDetail.closed", "Closed")}: {f.date(trade.closedAt)}</span>}
              {trade.pnlAt && <span>{tx("botDetail.markedAt", "Updated")}: {f.date(trade.pnlAt)}</span>}
              {trade.reason && <span className="break-words">{trade.reason}</span>}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="rounded border border-border px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-muted-foreground" data-testid={`${prefix}-status-${trade.id}`}>{tx(trade.statusLabelKey ?? `botDetail.status.${trade.status}`, trade.status)}</span>
            {trade.netProfit != null && <span className={`mono ${trade.netProfit >= 0 ? "text-positive" : "text-destructive"}`} data-testid={`${prefix}-pnl-${trade.id}`}>
              {trade.pnlLabel ? `${trade.pnlLabel}: ` : ""}{f.money(trade.netProfit, trade.currency)}
            </span>}
          </div>
          {trade.pnlHistory && trade.pnlHistory.length > 0 && (
            <div className="basis-full">
              <BertoPnlTimeline history={trade.pnlHistory} active={active} f={f} tx={tx} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

const HISTORY_LIMIT = 100;
const historyStrategies = new Set([
  "BERTO_GOLDEN_SETUP", "BERTO_VARIANT_2", "BERTO_DAX_0910", "BERTO_FADE_QQQ",
  "BERTO_GBPUSD_ASIA", "BERTO_NASDAQ_ASIA", "BERTO_STRADDLE_QQQ", "BERTO_USDJPY_ASIA",
  "FIVE_BRAINS_PAPER", "STATISTICAL_MEAN_REVERSION_V1",
]);

function romeMidnight(date: string) {
  if (!date) return undefined;
  const [year, month, day] = date.split("-").map(Number);
  const wallTime = Date.UTC(year, month - 1, day);
  let utcTime = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const zone = new Intl.DateTimeFormat("en", {
      timeZone: "Europe/Rome", timeZoneName: "shortOffset",
    }).formatToParts(new Date(utcTime)).find(part => part.type === "timeZoneName")?.value ?? "GMT";
    const offset = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(zone);
    const minutes = offset ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === "-" ? -1 : 1) : 0;
    utcTime = wallTime - minutes * 60_000;
  }
  return new Date(utcTime).toISOString();
}

function nextRomeDay(date: string) {
  if (!date) return undefined;
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return romeMidnight(value.toISOString().slice(0, 10));
}

function toDetailTrade(item: TradeHistoryItem, currency?: string | null): BotDetailTrade {
  return {
    id: item.id, status: item.status, currency: item.currency ?? currency,
    side: item.side, symbol: item.symbol, volume: item.volume, entry: item.entry,
    exit: item.exit, openedAt: item.openedAt, closedAt: item.occurredAt,
    netProfit: item.netProfit, costs: item.costs, reason: item.reason,
  };
}

export function BotDetailPanel({
  model, tx, f, loading = false, unavailable = false, testIdPrefix = "panel-bot-detail",
  parametersContent, historyOwnerId, capitalUsage,
}: Props) {
  const label = (key: string, fallback: string) => tx(`botDetail.${key}`, fallback);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const historyEnabled = !!model && !!historyOwnerId && historyStrategies.has(model.id);
  const from = romeMidnight(fromDate);
  const to = nextRomeDay(toDate);
  const rangeInvalid = !!fromDate && !!toDate && fromDate > toDate;
  const historyParams: GetTradeHistoryParams = {
    strategyId: model?.id ?? "", from, to, offset: 0, limit: HISTORY_LIMIT,
  };
  const historyQuery = useInfiniteQuery({
    queryKey: [...getGetTradeHistoryQueryKey(historyParams), historyOwnerId],
    queryFn: ({ pageParam }) => getTradeHistory({ ...historyParams, offset: pageParam as number }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.hasMore ? lastPage.offset + lastPage.items.length : undefined,
    enabled: historyEnabled && !rangeInvalid,
    retry: false,
  });

  if (loading) {
    return (
      <section className="min-w-0 space-y-4" aria-label={label("loading", "Selected bot details loading")} aria-busy="true" data-testid={`${testIdPrefix}-loading`}>
        <div className="skeleton h-14 rounded-md" />
        <div className="grid gap-3 sm:grid-cols-2"><div className="skeleton h-36 rounded-md" /><div className="skeleton h-36 rounded-md" /></div>
        <div className="skeleton h-32 rounded-md" />
        <div className="skeleton h-48 rounded-md" />
      </section>
    );
  }

  if (unavailable) {
    return (
      <section className="rounded-md border border-border bg-background/35 p-4 text-xs" role="status" data-testid={`${testIdPrefix}-unavailable`}>
        <h3 className="eyebrow">{label("unavailableTitle", "Bot details unavailable")}</h3>
        <p className="mt-2 text-muted-foreground">{label("unavailable", "The selected bot report is unavailable. No replacement values are shown.")}</p>
      </section>
    );
  }

  if (!model) {
    return (
      <section className="rounded-md border border-border bg-background/35 p-4 text-xs" role="status" data-testid={`${testIdPrefix}-empty`}>
        <h3 className="eyebrow">{label("noSelection", "No bot selected")}</h3>
        <p className="mt-2 text-muted-foreground">{label("selectBot", "Select a bot to view its report.")}</p>
      </section>
    );
  }

  const pages = historyQuery.data?.pages ?? [];
  const historyTrades = pages.flatMap(page => page.items).map(item => toDetailTrade(item, model.currency));
  const displayedTrades = historyEnabled ? historyTrades : model.closedTrades;
  const displayedCurve = historyEnabled ? curveFromTrades(historyTrades) : model.closedCurve;
  const firstPage = pages[0];
  const lastPage = pages.at(-1);
  const historySourceKey = firstPage?.source ? `botDetail.source.${firstPage.source}` : null;
  const sourceLabel = historySourceKey ? tx(historySourceKey, firstPage!.source) : "";
  const displayedValidCurve = displayedCurve.filter((point) =>
    Number.isFinite(point.netProfit) && Number.isFinite(Date.parse(point.at)));
  const validCurve = model.closedCurve.filter((point) => Number.isFinite(point.netProfit) && Number.isFinite(Date.parse(point.at)));
  const statusTone = model.stateTone === "positive" ? "text-positive"
    : model.stateTone === "negative" ? "text-destructive"
      : model.stateTone === "warning" ? "text-orange-300"
    : model.state.toLowerCase().includes("error") ? "text-destructive"
    : model.state.toLowerCase().includes("active") || model.state.toLowerCase().includes("enabled") ? "text-positive"
      : "text-muted-foreground";

  return (
    <section className="min-w-0 space-y-4" data-testid={`${testIdPrefix}-${model.id}`} aria-label={`${model.title} ${label("details", "details")}`}>
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-background/35 p-3">
        <div className="min-w-0">
          <p className="eyebrow">{label("selectedBot", "Selected bot")}</p>
          <h2 className="mt-1 break-words text-base font-semibold text-foreground">{model.title}</h2>
          <p className="mt-1 text-[11px] text-muted-foreground">{model.execution}</p>
        </div>
        <div className="min-w-0 text-left sm:text-right">
          <span className={`inline-flex rounded-md border border-border px-2 py-1 text-[10px] font-semibold uppercase tracking-wide ${statusTone}`} data-testid={`${testIdPrefix}-status`}>
            {model.state}
          </span>
          {!!model.marketStatuses?.length && (
            <div className="mt-2 flex flex-wrap justify-start gap-1.5 sm:justify-end" data-testid={`${testIdPrefix}-market-statuses`}>
              {model.marketStatuses.map((market, index) => (
                <span key={`${market.label}-${index}`} className={`rounded border border-border px-1.5 py-0.5 text-[9px] ${toneClass(market.tone)}`}>
                  {market.label}: {market.value}
                </span>
              ))}
            </div>
          )}
          {mt5HealthDiagnosticKey(model.healthDiagnostic) ? <Mt5HealthDiagnostic code={model.healthDiagnostic} />
            : model.reason && <p className="mt-2 max-w-xl break-words text-[11px] text-muted-foreground">{model.reason}</p>}
          {model.lastCycleAt && <p className="mt-1 text-[10px] text-muted-foreground">{label("lastCycle", "Last cycle")}: {f.date(model.lastCycleAt)}</p>}
        </div>
      </header>

      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <SectionHeading testId={`${testIdPrefix}-metrics-heading`}>{label("metrics", "Metrics")}</SectionHeading>
           <FieldList fields={model.metrics} testIdPrefix={`${testIdPrefix}-metric`} emptyLabel={label("noValues", "No recorded values.")} />
           <BotCapitalMetrics report={capitalUsage}
             openPositions={capitalUsage?.openPositions ?? (model.id === "BERTO_GOLDEN_SETUP" ? null : model.openTrades.length)}
             currency={model.currency} mode={model.id === "BERTO_GOLDEN_SETUP" ? "DEMO" : "PAPER"}
             tx={tx} f={f} testId={`${testIdPrefix}-capital`} />
        </div>
        <div className="min-w-0">
          <SectionHeading testId={`${testIdPrefix}-parameters-heading`}>{label("parameters", "Parameters")}</SectionHeading>
          {parametersContent ?? <FieldList fields={model.parameters} testIdPrefix={`${testIdPrefix}-parameter`} emptyLabel={label("noValues", "No recorded values.")} />}
        </div>
      </div>

      {model.extraSections?.map((section, index) => {
        const prefix = `${testIdPrefix}-extra-${index}`;
        const content = (
          <>
            {section.note && <p className="mb-2 text-[11px] text-muted-foreground">{section.note}</p>}
            <FieldList fields={section.fields} testIdPrefix={prefix} emptyLabel={label("noValues", "No recorded values.")} />
          </>
        );
        return section.collapsible ? (
          <details key={`${section.title}-${index}`} className="min-w-0 rounded-md border border-border bg-background/20 p-3" data-testid={`${prefix}-section`}>
            <summary className="cursor-pointer text-xs font-semibold text-foreground">{section.title}</summary>
            <div className="mt-3">{content}</div>
          </details>
        ) : (
          <div key={`${section.title}-${index}`} className="min-w-0" data-testid={`${prefix}-section`}>
            <SectionHeading testId={`${prefix}-heading`}>{section.title}</SectionHeading>
            {content}
          </div>
        );
      })}

      <div className="min-w-0">
        <SectionHeading testId={`${testIdPrefix}-performance-heading`}>{label("performance", "Performance")} · {model.historyLabel}</SectionHeading>
        {historyEnabled && (
          <div className="mb-3 rounded-md border border-border bg-background/35 p-3 text-[11px]" data-testid={`${testIdPrefix}-history-controls`}>
            <div className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1 text-muted-foreground">
                <span>{label("historyFrom", "From")}</span>
                <input type="date" value={fromDate} onChange={event => setFromDate(event.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-foreground"
                  data-testid={`${testIdPrefix}-history-from`} />
              </label>
              <label className="grid gap-1 text-muted-foreground">
                <span>{label("historyTo", "To")}</span>
                <input type="date" value={toDate} onChange={event => setToDate(event.target.value)}
                  className="rounded border border-input bg-background px-2 py-1.5 text-foreground"
                  data-testid={`${testIdPrefix}-history-to`} />
              </label>
              {(fromDate || toDate) && <button type="button" onClick={() => { setFromDate(""); setToDate(""); }}
                className="rounded border border-border px-2 py-1.5 text-foreground hover:bg-secondary"
                data-testid={`${testIdPrefix}-history-clear`}>{label("historyClear", "Clear dates")}</button>}
            </div>
            <p className="mt-2 text-muted-foreground">
              {rangeInvalid ? label("historyInvalidRange", "Start date must not be after end date.")
                : historyQuery.isError ? label("historyUnavailable", "Recorded history is unavailable; no substitute data is shown.")
                  : historyQuery.isLoading ? label("historyLoading", "Loading recorded history…")
                    : firstPage
                      ? `${label("historyShowing", "Showing")} ${historyTrades.length} ${label("historyOf", "of")} ${firstPage.total} · ${sourceLabel}`
                      : label("historyNoRecords", "No recorded trades in this period.")}
            </p>
            <p className="mt-1 text-muted-foreground">{label("historyRangeNote", "The chart and table use this same date range. Overall bot metrics remain cumulative.")}</p>
            {lastPage?.hasMore && <p className="mt-1 text-muted-foreground">
              {label("historyMoreAvailable", "More records are available; load them to extend both chart and table.")}
            </p>}
            {historyQuery.hasNextPage && !rangeInvalid && (
              <button type="button" onClick={() => void historyQuery.fetchNextPage()} disabled={historyQuery.isFetchingNextPage}
                className="mt-2 rounded border border-primary/40 px-3 py-1.5 font-semibold text-primary disabled:opacity-50"
                data-testid={`${testIdPrefix}-history-load-more`}>
                {historyQuery.isFetchingNextPage ? label("historyLoadingMore", "Loading…") : label("historyLoadMore", "Load more trades")}
              </button>
            )}
            {historyQuery.isFetchNextPageError && <p className="mt-2 text-destructive">
              {label("historyMoreError", "Could not load the next page. Try again.")}
            </p>}
          </div>
        )}
        {(historyEnabled ? displayedValidCurve : validCurve).length > 0
          ? <BertoPnlTimeline history={historyEnabled ? displayedValidCurve : validCurve} active={false} f={f} tx={tx}
              title={label("realizedCurve", "Cumulative realized P&L · closed trades")}
              currency={model.currency} gapThresholdMs={Number.MAX_SAFE_INTEGER} />
          : <div className="rounded-md border border-border/70 bg-background/35 p-3 text-[11px] text-muted-foreground" role="status" data-testid={`${testIdPrefix}-performance-unavailable`}>
              {label("performanceUnavailable", "Verified performance points are not available.")}
            </div>}
      </div>

      <div className="min-w-0">
        <SectionHeading testId={`${testIdPrefix}-open-heading`}>{`${label("openPositions", "Open positions")}: ${model.openTrades.length}`}</SectionHeading>
        <TradeList trades={model.openTrades} f={f} tx={tx} prefix={`${testIdPrefix}-open`} active capitalUsage={capitalUsage}
          marginMode={model.id === "BERTO_GOLDEN_SETUP" ? "DEMO" : "PAPER"} />
      </div>

      <div className="min-w-0">
        <SectionHeading testId={`${testIdPrefix}-pending-heading`}>{model.positionReporting
          ? `${label("pendingPositions", "Pending entries")}: ${model.pendingTrades.length}`
          : label("pendingTrades", "Pending trades")}</SectionHeading>
        <TradeList trades={model.pendingTrades} f={f} tx={tx} prefix={`${testIdPrefix}-pending`} active />
      </div>

      <div className="min-w-0">
        <SectionHeading testId={`${testIdPrefix}-closed-heading`}>{model.positionReporting
          ? `${label("closedPositions", "Recorded closed positions")}: ${displayedTrades.length}`
          : label("closedTrades", "Closed trades")}</SectionHeading>
        <TradeList trades={displayedTrades} f={f} tx={tx} prefix={`${testIdPrefix}-closed`} active={false} />
      </div>
    </section>
  );
}
