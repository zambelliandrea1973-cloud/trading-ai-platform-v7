import { useUser } from "@clerk/react";
import { RefreshCw } from "lucide-react";
import {
  getGetAndrea9QueryKey,
  getGetAndrea10QueryKey,
  getGetAndrea10SimulationQueryKey,
  getGetBertoSimulationsQueryKey,
  useGetAndrea9,
  useGetAndrea10,
  useGetAndrea10Simulation,
  useGetBertoSimulations,
} from "@workspace/api-client-react";
import { BotPerformanceSummary } from "./bot-performance-summary";
import { buildBotPerformanceRows } from "./bot-performance-data";
import { useI18n } from "@/lib/i18n";

export function DashboardBertoPerformance() {
  const { user } = useUser();
  const { t } = useI18n();
  const enabled = !!user?.id;
  const comparisonQuery = useGetBertoSimulations({
    query: {
      queryKey: [...getGetBertoSimulationsQueryKey(), user?.id],
      enabled,
      refetchInterval: 10_000,
      retry: false,
    },
  });
  const andrea9Query = useGetAndrea9({
    query: {
      queryKey: [...getGetAndrea9QueryKey(), user?.id],
      enabled,
      refetchInterval: 15_000,
      retry: false,
    },
  });
  const andrea10DemoQuery = useGetAndrea10({
    query: {
      queryKey: [...getGetAndrea10QueryKey(), user?.id],
      enabled,
      refetchInterval: 15_000,
      retry: false,
    },
  });
  const andrea10PaperQuery = useGetAndrea10Simulation({
    query: {
      queryKey: [...getGetAndrea10SimulationQueryKey(), user?.id],
      enabled,
      refetchInterval: 15_000,
      retry: false,
    },
  });

  const comparison = comparisonQuery.isError ? undefined : comparisonQuery.data;
  const rows = buildBotPerformanceRows({
    comparison,
    andrea9: andrea9Query.isError ? undefined : andrea9Query.data,
    andrea10Demo: andrea10DemoQuery.isError ? undefined : andrea10DemoQuery.data,
    andrea10Paper: andrea10PaperQuery.isError ? undefined : andrea10PaperQuery.data,
  });
  const additionalReportUnavailable =
    andrea9Query.isError || andrea10DemoQuery.isError || andrea10PaperQuery.isError;

  return <div className="mb-5">
    {comparisonQuery.isLoading && <p className="mb-3 rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground" aria-busy="true" data-testid="status-dashboard-berto-loading">
      {t("dashboard.bertoLoading")}
    </p>}
    {comparisonQuery.isError && <div className="mb-3 rounded-md border border-destructive/35 bg-destructive/5 p-3" role="alert" data-testid="status-dashboard-berto-error">
      <p className="text-xs text-foreground">{t("dashboard.bertoUnavailable")}</p>
      <button type="button" onClick={() => {
        void comparisonQuery.refetch();
        void andrea9Query.refetch();
        void andrea10DemoQuery.refetch();
        void andrea10PaperQuery.refetch();
      }} className="mt-2 inline-flex min-h-8 items-center gap-2 rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-dashboard-berto-retry">
        <RefreshCw size={13} />{t("dashboard.bertoRetry")}
      </button>
    </div>}
    {!enabled && <p className="mb-3 rounded-md bg-secondary/30 p-3 text-xs text-muted-foreground">{t("dashboard.bertoSignIn")}</p>}
    {comparison && <>
      <BotPerformanceSummary rows={rows} />
      {additionalReportUnavailable && <p className="mt-2 rounded-md border border-amber-400/30 bg-amber-400/5 p-3 text-[11px] text-muted-foreground" role="status" data-testid="status-dashboard-bot-source-partial">
        {t("dashboard.botSomeReportsUnavailable")}
        <button type="button" onClick={() => {
          void andrea9Query.refetch();
          void andrea10DemoQuery.refetch();
          void andrea10PaperQuery.refetch();
        }} className="ml-2 inline-flex items-center gap-1 font-semibold text-foreground" data-testid="button-dashboard-bot-source-retry">
          <RefreshCw size={12} />{t("dashboard.bertoRetry")}
        </button>
      </p>}
    </>}
  </div>;
}
