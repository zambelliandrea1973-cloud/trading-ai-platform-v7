import { useI18n } from "@/lib/i18n";
import { Badge, Notice, PageHeader, SectionLabel, StateMessage } from "@/components/common";
import { AlertCircle, CalendarDays, Layers3, ShieldCheck } from "lucide-react";

export type BotReportPeriod = "MONTH" | "YEAR" | "LIFETIME";
export type BotReportChannel = "ALL" | "AXI_DEMO" | "PAPER";
export type BotReportHistoryState = "complete" | "incomplete" | "unavailable";

export interface BotReportRow {
  key: string;
  name: string;
  symbol: string;
  channel: Exclude<BotReportChannel, "ALL">;
  platform: string | null;
  currency: string | null;
  historyState: BotReportHistoryState;
  periodStart: string | null;
  periodEnd: string | null;
  tradeCount: number | null;
  winRatePct: number | null;
  returnPct: number | null;
  netPnl: number | null;
  averageTradePct: number | null;
  averageWinPct: number | null;
  averageLossPct: number | null;
  maxLossPct: number | null;
  maxDrawdownPct: number | null;
  maxDrawdownAt: string | null;
  averageTradePnl: number | null;
  averageWinPnl: number | null;
  averageLossPnl: number | null;
  maxLossPnl: number | null;
  maxDrawdownPnl: number | null;
}

export interface BotReportSummary {
  verifiedBotCount: number | null;
  completeHistoryCount: number | null;
  closedTrades: number | null;
  netPnl: number | null;
  currency: string | null;
  returnPct: number | null;
  maxDrawdownPct: number | null;
  maxDrawdownAt: string | null;
  offPeakPct: number | null;
  notice: string | null;
}

export interface BotReportsViewProps {
  period: BotReportPeriod;
  channel: BotReportChannel;
  onPeriodChange: (period: BotReportPeriod) => void;
  onChannelChange: (channel: BotReportChannel) => void;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  rows: BotReportRow[];
  summary: BotReportSummary;
}

function formatNumber(value: number | null, locale: string, missing: string, suffix = "") {
  if (value == null || !Number.isFinite(value)) return missing;
  const rendered = value.toLocaleString(locale === "it" ? "it-IT" : "en-GB", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  });
  return `${value > 0 ? "+" : ""}${rendered}${suffix}`;
}

function formatMoney(value: number | null, currency: string | null, locale: string, missing: string) {
  if (value == null || !Number.isFinite(value)) return missing;
  const number = Math.abs(value).toLocaleString(locale === "it" ? "it-IT" : "en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${number}${currency ? ` ${currency}` : ""}`;
}

function formatDate(value: string | null, locale: string, missing: string) {
  if (!value) return missing;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "it" ? "it-IT" : "en-GB", {
    dateStyle: "medium",
    timeZone: "Europe/Rome",
  }).format(date);
}

function valueTone(value: number | null) {
  if (value == null || value === 0) return "text-foreground";
  return value > 0 ? "text-positive" : "text-negative";
}

function MetricValue({
  label,
  value,
  detail,
  tone,
  testId,
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: string;
  testId: string;
}) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-[9px] uppercase tracking-[.12em] text-muted-foreground">{label}</dt>
      <dd className={`mono mt-1 break-words text-[11px] font-semibold tabular-nums ${tone ?? "text-foreground"}`}>{value}</dd>
      {detail && <dd className="mt-0.5 break-words text-[9px] leading-relaxed text-muted-foreground">{detail}</dd>}
    </div>
  );
}

export function BotReportsView({
  period,
  channel,
  onPeriodChange,
  onChannelChange,
  loading,
  error,
  onRetry,
  rows,
  summary,
}: BotReportsViewProps) {
  const { locale, t } = useI18n();
  const text = {
    eyebrow: t("reports.eyebrow"),
    title: t("reports.title"),
    subtitle: t("reports.subtitle"),
    period: t("reports.period"),
    channel: t("reports.channel"),
    month: t("reports.month"),
    year: t("reports.year"),
    lifetime: t("reports.lifetime"),
    all: t("reports.all"),
    demo: t("reports.demo"),
    paper: t("reports.paper"),
    verified: t("reports.verified"),
    coverage: t("reports.coverage"),
    closed: t("reports.closed"),
    net: t("reports.net"),
    return: t("reports.return"),
    drawdown: t("reports.drawdown"),
    offPeak: t("reports.offPeak"),
    asOf: t("reports.asOf"),
    table: t("reports.table"),
    history: t("reports.history"),
    complete: t("reports.complete"),
    incomplete: t("reports.incomplete"),
    unavailableHistory: t("reports.unavailableHistory"),
    tradeCount: t("reports.tradeCount"),
    winRate: t("reports.winRate"),
    avgTrade: t("reports.avgTrade"),
    avgWin: t("reports.avgWin"),
    avgLoss: t("reports.avgLoss"),
    maxLoss: t("reports.maxLoss"),
    dd: t("reports.maxDrawdownShort"),
    netPnl: t("reports.netPnl"),
    periodRange: t("reports.periodRange"),
    noRowsTitle: t("reports.noRowsTitle"),
    noRowsBody: t("reports.noRowsBody"),
    loading: t("reports.loading"),
    errorTitle: t("reports.errorTitle"),
    errorBody: t("reports.errorBody"),
    caution: t("reports.caution"),
    missing: t("reports.unavailable"),
    filtersAria: t("reports.filtersAria"),
    summaryAria: t("reports.summaryAria"),
    botChannel: t("reports.botChannel"),
    incompleteMobile: t("reports.incompleteMobile"),
    incompleteBottom: t("reports.incompleteBottom"),
    returnBasis: t("reports.returnBasis"),
  };
  const filteredRows = channel === "ALL" ? rows : rows.filter((row) => row.channel === channel);
  const periodLabel = period === "MONTH" ? text.month : period === "YEAR" ? text.year : text.lifetime;
  const historyLabel = (state: BotReportHistoryState) =>
    state === "complete" ? text.complete : state === "incomplete" ? text.incomplete : text.unavailableHistory;
  const historyTone = (state: BotReportHistoryState) =>
    state === "complete" ? "positive" : state === "incomplete" ? "amber" : "neutral";
  const rangeLabel = (row: BotReportRow) => {
    if (period === "LIFETIME") return `${formatDate(row.periodStart, locale, text.missing)} — ${formatDate(row.periodEnd, locale, text.missing)}`;
    return `${formatDate(row.periodStart, locale, text.missing)} — ${formatDate(row.periodEnd, locale, text.missing)}`;
  };
  const metric = (
    label: string,
    pct: number | null,
    pnl: number | null,
    key: keyof BotReportRow,
    row: BotReportRow,
  ) => (
    <MetricValue
      label={label}
      value={formatNumber(pct, locale, text.missing, "%")}
      detail={formatMoney(pnl, row.currency, locale, text.missing)}
      tone={valueTone(pct)}
      testId={`value-${String(key)}-${row.key}`}
    />
  );
  const rowMetrics = (row: BotReportRow) => (
    <>
      <MetricValue label={text.tradeCount} value={row.tradeCount == null ? text.missing : row.tradeCount.toLocaleString(locale === "it" ? "it-IT" : "en-GB")} testId={`value-trades-${row.key}`} />
      <MetricValue label={text.winRate} value={formatNumber(row.winRatePct, locale, text.missing, "%")} tone={valueTone(row.winRatePct)} testId={`value-win-rate-${row.key}`} />
      <MetricValue label={text.return} value={formatNumber(row.returnPct, locale, text.missing, "%")} tone={valueTone(row.returnPct)} testId={`value-return-${row.key}`} />
      <MetricValue label={text.netPnl} value={formatMoney(row.netPnl, row.currency, locale, text.missing)} tone={valueTone(row.netPnl)} testId={`value-net-pnl-${row.key}`} />
      {metric(text.avgTrade, row.averageTradePct, row.averageTradePnl, "averageTradePct", row)}
      {metric(text.avgWin, row.averageWinPct, row.averageWinPnl, "averageWinPct", row)}
      {metric(text.avgLoss, row.averageLossPct, row.averageLossPnl, "averageLossPct", row)}
      {metric(text.maxLoss, row.maxLossPct, row.maxLossPnl, "maxLossPct", row)}
      <MetricValue
        label={text.dd}
        value={formatNumber(row.maxDrawdownPct, locale, text.missing, "%")}
        detail={`${formatMoney(row.maxDrawdownPnl, row.currency, locale, text.missing)} · ${formatDate(row.maxDrawdownAt, locale, text.missing)}`}
        tone="text-negative"
        testId={`value-drawdown-${row.key}`}
      />
    </>
  );
  const tableMetricCells = (row: BotReportRow) => (
    <>
      <td className="px-2 py-3 align-top"><MetricValue label={text.tradeCount} value={row.tradeCount == null ? text.missing : row.tradeCount.toLocaleString(locale === "it" ? "it-IT" : "en-GB")} testId={`value-trades-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.winRate} value={formatNumber(row.winRatePct, locale, text.missing, "%")} tone={valueTone(row.winRatePct)} testId={`value-win-rate-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.return} value={formatNumber(row.returnPct, locale, text.missing, "%")} tone={valueTone(row.returnPct)} testId={`value-return-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.netPnl} value={formatMoney(row.netPnl, row.currency, locale, text.missing)} tone={valueTone(row.netPnl)} testId={`value-net-pnl-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.avgTrade} value={formatNumber(row.averageTradePct, locale, text.missing, "%")} detail={formatMoney(row.averageTradePnl, row.currency, locale, text.missing)} tone={valueTone(row.averageTradePct)} testId={`value-averageTradePct-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.avgWin} value={formatNumber(row.averageWinPct, locale, text.missing, "%")} detail={formatMoney(row.averageWinPnl, row.currency, locale, text.missing)} tone={valueTone(row.averageWinPct)} testId={`value-averageWinPct-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.avgLoss} value={formatNumber(row.averageLossPct, locale, text.missing, "%")} detail={formatMoney(row.averageLossPnl, row.currency, locale, text.missing)} tone={valueTone(row.averageLossPct)} testId={`value-averageLossPct-${row.key}`} /></td>
      <td className="px-2 py-3 align-top"><MetricValue label={text.maxLoss} value={formatNumber(row.maxLossPct, locale, text.missing, "%")} detail={formatMoney(row.maxLossPnl, row.currency, locale, text.missing)} tone={valueTone(row.maxLossPct)} testId={`value-maxLossPct-${row.key}`} /></td>
      <td className="px-2 py-3 align-top">
        <MetricValue
          label={text.dd}
          value={formatNumber(row.maxDrawdownPct, locale, text.missing, "%")}
          detail={`${formatMoney(row.maxDrawdownPnl, row.currency, locale, text.missing)} · ${formatDate(row.maxDrawdownAt, locale, text.missing)}`}
          tone="text-negative"
          testId={`value-drawdown-${row.key}`}
        />
      </td>
    </>
  );
  const channelName = (value: BotReportChannel) => value === "AXI_DEMO" ? text.demo : value === "PAPER" ? text.paper : text.all;

  return (
    <div className="content-wrap min-h-[100dvh]">
      <PageHeader
        eyebrow={text.eyebrow}
        title={text.title}
        subtitle={text.subtitle}
        action={
          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            <span className="inline-flex items-center gap-1.5 rounded border border-primary/30 bg-primary/5 px-2.5 py-2 mono text-[10px] text-primary" data-testid="text-selected-period">
              <CalendarDays size={13} />{periodLabel}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded border border-accent/30 bg-accent/5 px-2.5 py-2 mono text-[10px] text-accent" data-testid="text-selected-channel">
              <Layers3 size={13} />{channelName(channel)}
            </span>
          </div>
        }
      />

      <section className="mb-5 flex flex-col gap-4 rounded-lg border border-border bg-card/70 p-3 sm:flex-row sm:items-center sm:justify-between sm:px-4" aria-label={text.filtersAria}>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div>
            <p className="eyebrow mb-1.5">{text.period}</p>
            <div className="flex rounded-md border border-border bg-background/50 p-1" role="group" aria-label={text.period}>
              {([
                ["MONTH", text.month],
                ["YEAR", text.year],
                ["LIFETIME", text.lifetime],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => onPeriodChange(value)}
                  aria-pressed={period === value}
                  className={`min-h-8 rounded px-2.5 text-[10px] transition-colors duration-150 ${period === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
                  data-testid={`button-report-period-${value.toLowerCase()}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="eyebrow mb-1.5">{text.channel}</p>
            <div className="flex rounded-md border border-border bg-background/50 p-1" role="group" aria-label={text.channel}>
              {([
                ["ALL", text.all],
                ["AXI_DEMO", text.demo],
                ["PAPER", text.paper],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => onChannelChange(value)}
                  aria-pressed={channel === value}
                  className={`min-h-8 rounded px-2.5 text-[10px] transition-colors duration-150 ${channel === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground"}`}
                  data-testid={`button-report-channel-${value.toLowerCase()}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-border/70 pt-3 text-[10px] text-muted-foreground sm:border-t-0 sm:pt-0" data-testid="status-report-scope">
          <ShieldCheck size={14} className="shrink-0 text-accent" />
          <span>{periodLabel} <span className="text-border">/</span> {channelName(channel)}</span>
        </div>
      </section>

      {summary.notice && (
        <div className="mb-5" data-testid="notice-report-summary">
          <Notice tone="amber">{summary.notice}</Notice>
        </div>
      )}

      <section className="mb-5" aria-label={text.summaryAria}>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
          <div className="rounded-lg border border-border bg-card px-3 py-3">
            <p className="eyebrow">{text.verified}</p>
            <p className="mono mt-2 text-lg font-semibold tabular-nums" data-testid="value-summary-verified-bots">{summary.verifiedBotCount == null ? text.missing : summary.verifiedBotCount.toLocaleString(locale === "it" ? "it-IT" : "en-GB")}</p>
          </div>
          <div className="rounded-lg border border-border bg-card px-3 py-3">
            <p className="eyebrow">{text.coverage}</p>
            <p className="mono mt-2 text-lg font-semibold tabular-nums" data-testid="value-summary-complete-history">{summary.completeHistoryCount == null ? text.missing : summary.completeHistoryCount.toLocaleString(locale === "it" ? "it-IT" : "en-GB")}</p>
          </div>
          <div className="rounded-lg border border-border bg-card px-3 py-3">
            <p className="eyebrow">{text.closed}</p>
            <p className="mono mt-2 text-lg font-semibold tabular-nums" data-testid="value-summary-closed-trades">{summary.closedTrades == null ? text.missing : summary.closedTrades.toLocaleString(locale === "it" ? "it-IT" : "en-GB")}</p>
          </div>
          <div className="rounded-lg border border-border bg-card px-3 py-3">
            <p className="eyebrow">{text.net}</p>
            <p className={`mono mt-2 text-lg font-semibold tabular-nums ${valueTone(summary.netPnl)}`} data-testid="value-summary-net-pnl">{formatMoney(summary.netPnl, summary.currency, locale, text.missing)}</p>
          </div>
          <div className="rounded-lg border border-border bg-card px-3 py-3">
            <p className="eyebrow">{text.return}</p>
            <p className={`mono mt-2 text-lg font-semibold tabular-nums ${valueTone(summary.returnPct)}`} data-testid="value-summary-return">{formatNumber(summary.returnPct, locale, text.missing, "%")}</p>
          </div>
          <div className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-3">
            <p className="eyebrow">{text.drawdown}</p>
            <p className="mono mt-2 text-lg font-semibold tabular-nums text-primary" data-testid="value-summary-drawdown">{formatNumber(summary.maxDrawdownPct, locale, text.missing, "%")}</p>
            <p className="mt-1 text-[9px] text-muted-foreground" data-testid="value-summary-drawdown-date">{text.asOf}: {formatDate(summary.maxDrawdownAt, locale, text.missing)}</p>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 bg-secondary/15 px-3 py-2 text-[10px] text-muted-foreground">
          <span data-testid="value-summary-off-peak">{text.offPeak}: <b className={`mono ml-1 ${valueTone(summary.offPeakPct)}`}>{formatNumber(summary.offPeakPct, locale, text.missing, "%")}</b></span>
          <span className="inline-flex items-center gap-1.5"><AlertCircle size={12} className="text-primary" />{text.caution}</span>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground" data-testid="status-report-return-basis">{text.returnBasis}</p>
      </section>

      <section aria-labelledby="bot-report-table-heading">
        <SectionLabel>
          <span id="bot-report-table-heading">{text.table}</span>
        </SectionLabel>
        {loading ? (
          <div data-testid="state-report-loading">
            <StateMessage kind="loading" title={text.loading} body={text.loading} />
          </div>
        ) : error ? (
          <div data-testid="state-report-error">
            <StateMessage kind="error" title={text.errorTitle} body={text.errorBody} onRetry={onRetry} />
          </div>
        ) : filteredRows.length === 0 ? (
          <div data-testid="state-report-empty">
            <StateMessage kind="empty" title={text.noRowsTitle} body={text.noRowsBody} />
          </div>
        ) : (
          <>
            <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
              <table className="w-full min-w-[1260px] border-collapse text-left">
                <thead className="bg-secondary/30">
                  <tr className="border-b border-border">
                    <th className="w-[220px] px-3 py-3 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{text.botChannel}</th>
                    <th className="px-2 py-3 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{text.periodRange}</th>
                    <th className="px-2 py-3 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{text.history}</th>
                    {[text.tradeCount, text.winRate, text.return, text.netPnl, text.avgTrade, text.avgWin, text.avgLoss, text.maxLoss, text.dd].map((label) => (
                      <th key={label} className="px-2 py-3 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => (
                    <tr key={row.key} className={`border-b border-border/70 transition-colors duration-150 last:border-b-0 hover:bg-secondary/15 ${row.historyState === "incomplete" ? "bg-primary/[.025]" : ""}`} data-testid={`row-bot-report-${row.key}`}>
                      <td className="px-3 py-3 align-top">
                        <p className="text-[11px] font-semibold text-foreground" data-testid={`value-bot-name-${row.key}`}>{row.name}</p>
                        <p className="mono mt-0.5 text-[10px] text-muted-foreground">{row.symbol}</p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          <Badge tone={row.channel === "AXI_DEMO" ? "amber" : "teal"}>{channelName(row.channel)}</Badge>
                          {row.platform && <span className="rounded border border-border px-1.5 py-0.5 mono text-[8px] text-muted-foreground" data-testid={`value-platform-${row.key}`}>{row.platform}</span>}
                        </div>
                      </td>
                      <td className="px-2 py-3 align-top"><span className="mono text-[9px] leading-relaxed text-muted-foreground" data-testid={`value-window-${row.key}`}>{rangeLabel(row)}</span></td>
                      <td className="px-2 py-3 align-top"><Badge tone={historyTone(row.historyState)}>{historyLabel(row.historyState)}</Badge></td>
                      {tableMetricCells(row)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="grid gap-3 md:hidden">
              {filteredRows.map((row) => (
                <article key={row.key} className={`rounded-lg border bg-card p-3 ${row.historyState === "incomplete" ? "border-primary/45" : "border-border"}`} data-testid={`card-bot-report-${row.key}`}>
                  <header className="flex items-start justify-between gap-3 border-b border-border/70 pb-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold" data-testid={`value-bot-name-mobile-${row.key}`}>{row.name}</p>
                      <p className="mono mt-0.5 text-[10px] text-muted-foreground">{row.symbol} · {row.platform ?? text.missing}</p>
                      <p className="mt-1 text-[9px] text-muted-foreground">{rangeLabel(row)}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <Badge tone={row.channel === "AXI_DEMO" ? "amber" : "teal"}>{channelName(row.channel)}</Badge>
                      <Badge tone={historyTone(row.historyState)}>{historyLabel(row.historyState)}</Badge>
                    </div>
                  </header>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-3">{rowMetrics(row)}</dl>
                  {row.historyState === "incomplete" && (
                    <p className="mt-3 rounded border border-primary/25 bg-primary/5 px-2.5 py-2 text-[10px] leading-relaxed text-primary" data-testid={`status-history-incomplete-${row.key}`}>
                      {text.incompleteMobile}
                    </p>
                  )}
                </article>
              ))}
            </div>
            {filteredRows.some((row) => row.historyState === "incomplete" || row.historyState === "unavailable") && (
              <p className="mt-3 flex items-center gap-2 text-[10px] leading-relaxed text-primary" data-testid="status-partial-history">
                <AlertCircle size={13} className="shrink-0" />
                {text.incompleteBottom}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
