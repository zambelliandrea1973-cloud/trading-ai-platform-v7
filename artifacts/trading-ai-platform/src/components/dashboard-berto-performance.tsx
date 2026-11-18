import { RefreshCw } from "lucide-react";
import { BotPerformanceSummary } from "./bot-performance-summary";
import { useBotPerformanceData } from "./use-bot-performance-data";
import { useI18n } from "@/lib/i18n";

export function DashboardBertoPerformance() {
  const { t } = useI18n();
  const { enabled, rows, hasComparison, loading, error, additionalReportUnavailable, retry } =
    useBotPerformanceData();

  return <div className="mb-5">
    {loading && <p className="mb-3 rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground" aria-busy="true" data-testid="status-dashboard-berto-loading">
      {t("dashboard.bertoLoading")}
    </p>}
    {error && <div className="mb-3 rounded-md border border-destructive/35 bg-destructive/5 p-3" role="alert" data-testid="status-dashboard-berto-error">
      <p className="text-xs text-foreground">{t("dashboard.bertoUnavailable")}</p>
      <button type="button" onClick={retry} className="mt-2 inline-flex min-h-8 items-center gap-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-dashboard-berto-retry">
        <RefreshCw size={13} />{t("dashboard.bertoRetry")}
      </button>
    </div>}
    {!enabled && <p className="mb-3 rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground">{t("dashboard.bertoSignIn")}</p>}
    {!error && enabled && hasComparison && <>
      <BotPerformanceSummary rows={rows} />
      {additionalReportUnavailable && <p className="mt-2 rounded-md border border-amber-400/30 bg-amber-400/5 p-3 text-[11px] text-muted-foreground" role="status" data-testid="status-dashboard-bot-source-partial">
        {t("dashboard.botSomeReportsUnavailable")}
        <button type="button" onClick={retry} className="ml-2 inline-flex items-center gap-1 font-semibold text-foreground" data-testid="button-dashboard-bot-source-retry">
          <RefreshCw size={12} />{t("dashboard.bertoRetry")}
        </button>
      </p>}
    </>}
  </div>;
}
