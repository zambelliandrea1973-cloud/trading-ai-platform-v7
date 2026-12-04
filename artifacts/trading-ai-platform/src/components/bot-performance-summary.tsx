import { useEffect, useMemo, useState } from "react";
import { LineChart, X } from "lucide-react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { BertoPnlTimeline } from "@/components/berto-pnl-timeline";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import type { BotPerformanceChannel, BotPerformanceRow } from "./bot-performance-data";

type Props = {
  rows: BotPerformanceRow[];
};

type Filter = "ALL" | BotPerformanceChannel;

function money(value: number | null, currency: string | null, locale: string) {
  if (value == null || !Number.isFinite(value)) return "—";
  const prefix = value > 0 ? "+" : value < 0 ? "−" : "";
  const number = Math.abs(value).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${prefix}${number}${currency ? ` ${currency}` : ""}`;
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  const color = tone === "positive" ? "text-positive" : tone === "negative" ? "text-destructive" : "text-foreground";
  return <div className="min-w-0">
    <dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</dt>
    <dd className={`mono mt-0.5 break-words text-[11px] font-semibold ${color}`}>{value}</dd>
  </div>;
}

function amountTone(value: number | null) {
  return value == null ? undefined : value < 0 ? "negative" : value > 0 ? "positive" : undefined;
}

export function BotPerformanceSummary({ rows }: Props) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = selectedKey ? rows.find((row) => row.key === selectedKey) ?? null : null;
  useEffect(() => {
    if (!selectedKey) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedKey(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedKey]);
  const tx: Tx = (key, fallback) => t(key as Parameters<typeof t>[0]) ?? fallback ?? key;
  const numberLocale = locale === "en" ? "en-GB" : "it-IT";
  const visibleRows = useMemo(() => filter === "ALL" ? rows : rows.filter((row) => row.channel === filter), [filter, rows]);
  const demoCount = rows.filter((row) => row.channel === "AXI_DEMO").length;
  const paperCount = rows.filter((row) => row.channel === "PAPER").length;
  const monthName = new Intl.DateTimeFormat(numberLocale, { month: "short", timeZone: "Europe/Rome" }).format(new Date());
  const yearName = new Intl.DateTimeFormat(numberLocale, { year: "numeric", timeZone: "Europe/Rome" }).format(new Date());
  const f: Fmt = {
    money: (value, currency) => money(value, currency ?? null, numberLocale),
    num: (value, suffix = "") => value == null ? "—" : `${value.toLocaleString(numberLocale, { maximumFractionDigits: 2 })}${suffix}`,
    date: (value) => value ? new Intl.DateTimeFormat(numberLocale, {
      dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome",
    }).format(new Date(value)) : "—",
  };

  const channelLabel = (row: BotPerformanceRow) => row.channel === "AXI_DEMO"
    ? `${t("dashboard.botAxiDemo")} · ${row.platform ?? "—"}`
    : t("dashboard.botPaper");
  const stateLabel = (state: BotPerformanceRow["state"]) => t(`dashboard.botState.${state}`);
  const connectionLabel = (state: BotPerformanceRow["connection"]) => t(`dashboard.botConnection.${state}`);
  const sourceLabel = (row: BotPerformanceRow) => row.channel === "AXI_DEMO"
    ? t("dashboard.botTerminal")
    : row.dataSource === "MT5" ? t("dashboard.botPaperMt5Source")
    : row.dataSource === "MT4" ? t("dashboard.botPaperMt4Source") : t("dashboard.botInternalSource");
  const chartLabel = (row: BotPerformanceRow) => `${t("dashboard.botChart")} · ${row.name} · ${channelLabel(row)}`;

  const PeriodValues = ({ row }: { row: BotPerformanceRow }) => (
    <div className="grid grid-cols-2 gap-x-3 gap-y-1">
      <div className="min-w-0"><span className="mr-1 text-[9px] text-muted-foreground">{monthName}</span>
        <span className={`mono text-[10px] ${amountTone(row.monthPnl) === "negative" ? "text-destructive" : row.monthPnl == null ? "text-muted-foreground" : "text-positive"}`}>
          {money(row.monthPnl, row.currency, numberLocale)}{row.monthReturnPct != null ? ` · ${row.monthReturnPct >= 0 ? "+" : ""}${row.monthReturnPct.toLocaleString(numberLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%` : ""}
        </span>
      </div>
      <div className="min-w-0"><span className="mr-1 text-[9px] text-muted-foreground">{yearName}</span>
        <span className={`mono text-[10px] ${amountTone(row.yearPnl) === "negative" ? "text-destructive" : row.yearPnl == null ? "text-muted-foreground" : "text-positive"}`}>
          {money(row.yearPnl, row.currency, numberLocale)}{row.yearReturnPct != null ? ` · ${row.yearReturnPct >= 0 ? "+" : ""}${row.yearReturnPct.toLocaleString(numberLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%` : ""}
        </span>
      </div>
    </div>
  );

  const StateBadge = ({ row }: { row: BotPerformanceRow }) => (
    <Badge tone={row.state === "active" ? "positive" : row.state === "paused" || row.state === "notStarted" ? "amber" : "neutral"}>
      {stateLabel(row.state)}
    </Badge>
  );

  const ConnectionMark = ({ row }: { row: BotPerformanceRow }) => {
    const good = row.connection === "connected" || row.connection === "fresh";
    return <span className="inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${good ? "bg-positive" : row.connection === "waiting" ? "bg-amber-400" : "bg-muted-foreground/50"}`} />
      {connectionLabel(row.connection)}
    </span>;
  };

  const ChartButton = ({ row }: { row: BotPerformanceRow }) => (
    <button type="button" onClick={() => setSelectedKey(row.key)} aria-label={chartLabel(row)}
      className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 text-[10px] font-semibold text-foreground hover:border-primary/60 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      data-testid={`button-dashboard-bot-chart-${row.key.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`}>
      <LineChart size={13} />{t("dashboard.botChart")}
    </button>
  );

  return <section className="mb-5 panel p-4 sm:p-5 md:p-6" aria-labelledby="dashboard-berto-performance-title" data-testid="dashboard-berto-performance">
    <SectionLabel aside={<InfoButton title={t("dashboard.bertoInfoTitle")} testId="button-info-dashboard-berto">
      <p>{t("dashboard.botInfoChannels")}</p>
      <p>{t("dashboard.botInfoPeriods")}</p>
      <p>{t("dashboard.botInfoUnavailable")}</p>
    </InfoButton>}>
      <span id="dashboard-berto-performance-title">{t("dashboard.bertoPerformanceTitle")}</span>
    </SectionLabel>
    <p className="mb-4 text-xs leading-relaxed text-muted-foreground">{t("dashboard.bertoPerformanceIntro")}</p>

    <div className="mb-4 grid overflow-hidden rounded-md border border-border text-[10px] sm:grid-cols-3">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border px-3 py-2 sm:border-b-0 sm:border-r">
        <span className="text-muted-foreground">{t("dashboard.botContexts")}</span><b className="mono text-foreground">{rows.length}</b>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border px-3 py-2 sm:border-b-0 sm:border-r">
        <span className="text-muted-foreground">{t("dashboard.botAxiDemoMt")}</span><b className="mono text-amber-300">{demoCount}</b>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-3 px-3 py-2">
        <span className="text-muted-foreground">{t("dashboard.botInternalPaper")}</span><b className="mono text-primary">{paperCount}</b>
      </div>
    </div>

    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="eyebrow">{t("dashboard.botStateAndResults")}</h3>
      <div className="flex items-center gap-1 rounded-md border border-border p-1" role="group" aria-label={t("dashboard.botFilter")}>
        {([
          ["ALL", t("dashboard.botFilterAll")],
          ["AXI_DEMO", t("dashboard.botFilterDemo")],
          ["PAPER", t("dashboard.botFilterPaper")],
        ] as const).map(([value, label]) => (
          <button key={value} type="button" onClick={() => setFilter(value)}
            aria-pressed={filter === value}
            className={`min-h-7 rounded px-2.5 text-[10px] ${filter === value ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            data-testid={`button-dashboard-bot-filter-${value.toLowerCase()}`}>{label}</button>
        ))}
      </div>
    </div>

    <div className="hidden overflow-x-auto rounded-md border border-border md:block">
      <div className="min-w-[1040px]">
        <div className="grid grid-cols-[minmax(130px,1.25fr)_minmax(115px,1fr)_minmax(85px,.8fr)_minmax(125px,1.1fr)_60px_64px_92px_minmax(145px,1.3fr)_72px] items-center gap-2 border-b border-border bg-secondary/25 px-3 py-2 text-[9px] uppercase tracking-wider text-muted-foreground">
          <span>{t("dashboard.botColumn")}</span><span>{t("dashboard.botChannelPlatform")}</span><span>{t("dashboard.botStateColumn")}</span>
          <span>{t("dashboard.botConnectionSource")}</span><span>{t("dashboard.botOpenPositions")}</span><span>{t("dashboard.botClosedTrades")}</span>
          <span>{t("dashboard.botOpenPnl")}</span><span>{t("dashboard.botPeriod")}</span><span>{t("dashboard.botChart")}</span>
        </div>
        {visibleRows.map((row) => (
          <div key={row.key} className="grid grid-cols-[minmax(130px,1.25fr)_minmax(115px,1fr)_minmax(85px,.8fr)_minmax(125px,1.1fr)_60px_64px_92px_minmax(145px,1.3fr)_72px] items-center gap-2 border-b border-border/70 px-3 py-2.5 last:border-b-0 hover:bg-secondary/10" data-testid={`row-dashboard-bot-${row.key.toLowerCase()}`}>
            <div className="min-w-0"><b className="block truncate text-[11px] text-foreground">{row.name}</b><span className="text-[9px] text-muted-foreground">{row.symbol}</span></div>
            <div className="min-w-0"><b className="block text-[10px] text-foreground">{channelLabel(row)}</b><span className="text-[9px] text-muted-foreground">{sourceLabel(row)}</span></div>
            <div><StateBadge row={row} /></div>
            <div className="flex flex-col items-start gap-1"><ConnectionMark row={row} />
              {row.lastUpdatedAt && <span className="text-[8px] text-muted-foreground">{f.date(row.lastUpdatedAt)}</span>}
            </div>
            <div className="mono text-[11px] text-foreground">{row.openPositions ?? "—"}</div>
            <div className="mono text-[11px] text-foreground">{row.closedTrades ?? "—"}</div>
            <div className={`mono text-[10px] ${amountTone(row.openPnl) === "negative" ? "text-destructive" : row.openPnl == null ? "text-muted-foreground" : "text-foreground"}`}>{money(row.openPnl, row.currency, numberLocale)}</div>
            <PeriodValues row={row} />
            <ChartButton row={row} />
          </div>
        ))}
      </div>
    </div>

    <div className="mt-2 grid gap-2 md:hidden">
      {visibleRows.map((row) => (
        <article key={`mobile-${row.key}`} className="rounded-md border border-border bg-card/55 p-3" data-testid={`card-dashboard-bot-${row.key.toLowerCase()}`}>
          <div className="flex items-start justify-between gap-2 border-b border-border/70 pb-2">
            <div className="min-w-0"><b className="text-xs text-foreground">{row.name}</b><p className="text-[10px] text-muted-foreground">{row.symbol}</p></div>
            <StateBadge row={row} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
            <div><b className="block text-[10px] text-foreground">{channelLabel(row)}</b><span className="text-[9px] text-muted-foreground">{sourceLabel(row)}</span></div>
            <ConnectionMark row={row} />
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border/70 pt-2">
            <Metric label={t("dashboard.botOpenPositions")} value={row.openPositions == null ? "—" : String(row.openPositions)} />
            <Metric label={t("dashboard.botClosedTrades")} value={row.closedTrades == null ? "—" : String(row.closedTrades)} />
            <Metric label={t("dashboard.botOpenPnl")} value={money(row.openPnl, row.currency, numberLocale)} tone={amountTone(row.openPnl)} />
            <div><dt className="mb-1 text-[9px] uppercase tracking-wider text-muted-foreground">{t("dashboard.botPeriod")}</dt><PeriodValues row={row} /></div>
          </dl>
          <div className="mt-2 flex justify-end"><ChartButton row={row} /></div>
        </article>
      ))}
    </div>

    <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground">{t("dashboard.botFootnote")}</p>

    {selected && <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-black/70 p-3 sm:p-6"
      role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedKey(null); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="dashboard-bot-chart-title"
        className="my-auto max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-border bg-background p-4 shadow-2xl sm:p-6"
        data-testid="dialog-dashboard-bot-chart">
        <header className="flex items-start justify-between gap-3 border-b border-border pb-3">
          <div className="min-w-0">
            <p className="eyebrow">{channelLabel(selected)} · {selected.platform ?? t("dashboard.botInternalSource")}</p>
            <h2 id="dashboard-bot-chart-title" className="mt-1 text-lg font-semibold text-foreground">{selected.name} · {selected.symbol}</h2>
          </div>
          <button type="button" onClick={() => setSelectedKey(null)} aria-label={t("dashboard.botCloseChart")}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground"
            data-testid="button-dashboard-bot-chart-close"><X size={16} /></button>
        </header>
        <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Metric label={t("dashboard.botTotalPnl")} value={money(selected.totalPnl, selected.currency, numberLocale)} tone={amountTone(selected.totalPnl)} />
          <Metric label={t("dashboard.botOpenPnl")} value={money(selected.openPnl, selected.currency, numberLocale)} tone={amountTone(selected.openPnl)} />
          <Metric label={t("dashboard.botClosedTrades")} value={selected.closedTrades == null ? "—" : String(selected.closedTrades)} />
          <Metric label={t("dashboard.botCapital")} value={money(selected.initialCapital, selected.currency, numberLocale)} />
          <Metric label={t("dashboard.botEquity")} value={money(selected.equity, selected.currency, numberLocale)} />
          <Metric label={monthName} value={`${money(selected.monthPnl, selected.currency, numberLocale)}${selected.monthReturnPct != null ? ` · ${selected.monthReturnPct >= 0 ? "+" : ""}${selected.monthReturnPct.toLocaleString(numberLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%` : ""}`} tone={amountTone(selected.monthPnl)} />
          <Metric label={yearName} value={`${money(selected.yearPnl, selected.currency, numberLocale)}${selected.yearReturnPct != null ? ` · ${selected.yearReturnPct >= 0 ? "+" : ""}${selected.yearReturnPct.toLocaleString(numberLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%` : ""}`} tone={amountTone(selected.yearPnl)} />
        </dl>
        {selected.historyComplete && selected.curve.length > 0
          ? <div className="mt-4"><BertoPnlTimeline history={selected.curve} active={false} f={f} tx={tx}
              title={t("dashboard.botClosedPnlChart")} currency={selected.currency} gapThresholdMs={Number.MAX_SAFE_INTEGER} /></div>
          : <p className="mt-4 rounded-md border border-border bg-secondary/20 p-3 text-xs text-muted-foreground" role="status" data-testid="status-dashboard-bot-chart-history">
              {selected.historyNote === "mt4Limited" || selected.historyNote === "mt4Aggregates" ? t("dashboard.botMt4HistoryLimited")
                : selected.historyNote === "incomplete" ? t("dashboard.botHistoryIncomplete")
                  : selected.historyComplete ? t("dashboard.botNoClosedTrades") : t("dashboard.botHistoryUnavailable")}
            </p>}
        <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground">{t("dashboard.botChartNote")}</p>
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={() => setSelectedKey(null)} className="min-h-9 rounded-md border border-border px-4 text-xs font-semibold text-foreground hover:bg-secondary"
            data-testid="button-dashboard-bot-chart-done">{t("dashboard.botCloseChart")}</button>
        </div>
      </section>
    </div>}
  </section>;
}
