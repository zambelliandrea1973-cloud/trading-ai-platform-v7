import { useUser } from "@clerk/react";
import { RefreshCw } from "lucide-react";
import { getGetBertoSimulationsQueryKey, useGetBertoSimulations } from "@workspace/api-client-react";
import type { BertoSimulationPortfolio, BotCapitalUsage } from "@workspace/api-client-react";
import { Badge, SectionLabel } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";
import { BotCapitalMetrics } from "./bot-capital-metrics";
import type { Fmt } from "./berto-simulation-detail";

const capitalFmt = (locale: string): Fmt => ({
  money: (value, currency) => amount(value, currency, locale),
  num: (value, suffix = "") => value == null ? "—" : `${value.toLocaleString(locale, { maximumFractionDigits: 2 })}${suffix}`,
  date: value => time(value, locale),
});

function amount(value: number | null | undefined, currency: string | null | undefined, locale: string, signed = false) {
  if (value == null || !Number.isFinite(value) || !currency) return "—";
  const prefix = signed && value > 0 ? "+" : signed && value < 0 ? "−" : "";
  const formatted = Math.abs(value).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${prefix}${formatted} ${currency}`;
}

function time(value: string | null | undefined, locale: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "short", timeStyle: "short", timeZone: "Europe/Rome",
  }).format(new Date(value));
}

function Metric({ label, value, className = "text-foreground" }: { label: string; value: string; className?: string }) {
  return <div className="min-w-0 rounded-md border border-border bg-background/45 p-3">
    <dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</dt>
    <dd className={`mono mt-1 break-words text-sm font-semibold ${className}`}>{value}</dd>
  </div>;
}

function SimulationCard({ item, locale, t, capitalUsage }: { item: BertoSimulationPortfolio; locale: string; t: (key: string) => string; capitalUsage?: BotCapitalUsage }) {
  const started = item.startedAt !== null;
  const openPositions = item.positions.filter((position) => position.status === "OPEN").length;
  const totalPnl = item.equity !== null && item.initialCapital !== null
    ? item.equity - item.initialCapital
    : null;
  const openPnl = item.equity !== null && item.balance !== null
    ? item.equity - item.balance
    : null;
  const status = !started
    ? item.initialCapital === null ? t("dashboard.bertoStatusNotStarted") : t("dashboard.bertoStatusConfigured")
    : item.enabled ? t("dashboard.bertoStatusEnabled") : t("dashboard.bertoStatusPaused");
  const statusTone = !started ? "amber" : item.enabled ? "positive" : "neutral";
  const pnlTone = totalPnl === null ? "text-muted-foreground" : totalPnl >= 0 ? "text-accent" : "text-destructive";

  return <article className="rounded-lg border border-border bg-card/55 p-3 sm:p-4" data-testid={`card-dashboard-berto-${item.number}`}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="mono text-sm font-bold text-foreground">BERTO {item.number}</h3>
        <p className="mt-0.5 text-[10px] text-muted-foreground">{item.symbol}</p>
      </div>
      <Badge tone={statusTone}>{status}</Badge>
    </div>
    <dl className="mt-3 grid grid-cols-2 gap-2">
      <Metric label={t("dashboard.bertoVirtualCapital")} value={amount(item.initialCapital, item.currency, locale)} />
      <Metric label={t("dashboard.bertoVirtualEquity")} value={amount(item.equity, item.currency, locale)} />
      <Metric label={t("dashboard.bertoTotalPnl")} value={amount(totalPnl, item.currency, locale, true)} className={pnlTone} />
      <Metric label={t("dashboard.bertoOpenPnl")} value={amount(openPnl, item.currency, locale, true)} />
      <Metric label={t("dashboard.bertoClosedTrades")} value={started ? String(item.closedTrades) : "—"} />
    </dl>
    <BotCapitalMetrics report={capitalUsage} openPositions={started ? openPositions : null}
      capital={item.initialCapital} currency={item.currency} tx={t} f={capitalFmt(locale)}
      testId={`dashboard-capital-${item.number}`} />
    {item.lastCycleAt && <p className="mt-2 text-[10px] text-muted-foreground">{t("dashboard.bertoLastCycle")}: {time(item.lastCycleAt, locale)}</p>}
  </article>;
}

export function DashboardBertoPerformance() {
  const { user } = useUser();
  const { t, locale } = useI18n();
  const numberLocale = locale === "en" ? "en-GB" : "it-IT";
  const queryKey = [...getGetBertoSimulationsQueryKey(), user?.id];
  const query = useGetBertoSimulations({
    query: { queryKey, enabled: !!user?.id, refetchInterval: 10_000, retry: false },
  });
  const data = query.data;
  const nativePnlTone = data?.nativeMetrics.netProfit == null
    ? "text-muted-foreground"
    : data.nativeMetrics.netProfit >= 0 ? "text-accent" : "text-destructive";
  const simulations = [...(data?.simulations ?? [])].filter((item) => item.number !== 1).sort((a, b) => a.number - b.number);

  return <section className="mb-5 panel p-4 sm:p-5 md:p-6" aria-labelledby="dashboard-berto-performance-title" data-testid="dashboard-berto-performance">
    <SectionLabel aside={<InfoButton title={t("dashboard.bertoInfoTitle")} testId="button-info-dashboard-berto">
      <p>{t("dashboard.bertoInfoNative")}</p>
      <p>{t("dashboard.bertoInfoSimulated")}</p>
      <p>{t("dashboard.bertoInfoUnavailable")}</p>
    </InfoButton>}>
      <span id="dashboard-berto-performance-title">{t("dashboard.bertoPerformanceTitle")}</span>
    </SectionLabel>
    <p className="mb-4 text-xs leading-relaxed text-muted-foreground">{t("dashboard.bertoPerformanceIntro")}</p>

    {query.isLoading && <p className="rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground" aria-busy="true" data-testid="status-dashboard-berto-loading">{t("dashboard.bertoLoading")}</p>}
    {query.isError && <div className="mb-3 rounded-md border border-destructive/35 bg-destructive/5 p-3" role="alert" data-testid="status-dashboard-berto-error">
      <p className="text-xs text-foreground">{t(data ? "dashboard.bertoRefreshError" : "dashboard.bertoUnavailable")}</p>
      <button type="button" onClick={() => void query.refetch()} className="mt-2 inline-flex min-h-8 items-center gap-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-dashboard-berto-retry">
        <RefreshCw size={13} />{t("dashboard.bertoRetry")}
      </button>
    </div>}
    {!user?.id && <p className="rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground">{t("dashboard.bertoSignIn")}</p>}
    {!query.isLoading && !query.isError && !data && user?.id && <p className="rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground">{t("dashboard.bertoUnavailable")}</p>}

    {data && <>
      <article className="rounded-lg border border-primary/25 bg-primary/5 p-3 sm:p-4" data-testid="card-dashboard-berto-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="mono text-sm font-bold text-foreground">BERTO 1</h3>
            <p className="mt-0.5 text-[10px] text-muted-foreground">{t("dashboard.bertoNativeSource")}</p>
          </div>
          <Badge tone="amber">{t("dashboard.bertoNativeBadge")}</Badge>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Metric label={t("dashboard.bertoNativePnl")} value={amount(data.nativeMetrics.netProfit, data.native.currency, numberLocale, true)} className={nativePnlTone} />
          <Metric label={t("dashboard.bertoClosedTrades")} value={String(data.nativeMetrics.closedTrades)} />
        </dl>
        <BotCapitalMetrics report={data.capitalUsage?.find(u => u.strategyId === "BERTO_GOLDEN_SETUP")}
          openPositions={data.capitalUsage?.find(u => u.strategyId === "BERTO_GOLDEN_SETUP")?.openPositions ?? null}
          capital={data.nativeMetrics.initialCapital} currency={data.native.currency} mode="DEMO"
          tx={t} f={capitalFmt(numberLocale)} testId="dashboard-capital-native" />
        {data.native.lastCycleAt && <p className="mt-2 text-[10px] text-muted-foreground">{t("dashboard.bertoLastCycle")}: {time(data.native.lastCycleAt, numberLocale)}</p>}
        <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">{t("dashboard.bertoNativeLimit")}</p>
      </article>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {simulations.map((item) => <SimulationCard key={item.strategyId} item={item} locale={numberLocale} t={t}
          capitalUsage={data.capitalUsage?.find(u => u.strategyId === item.strategyId)} />)}
      </div>
      {simulations.length === 0 && <p className="mt-3 rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground">{t("dashboard.bertoNoSimulations")}</p>}
    </>}
  </section>;
}
