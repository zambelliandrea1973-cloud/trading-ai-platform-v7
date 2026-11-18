import { useUser } from "@clerk/react";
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
import { buildBotPerformanceRows } from "./bot-performance-data";

export function useBotPerformanceData() {
  const { user } = useUser();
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

  const rows = buildBotPerformanceRows({
    comparison: comparisonQuery.isError ? undefined : comparisonQuery.data,
    andrea9: andrea9Query.isError ? undefined : andrea9Query.data,
    andrea10Demo: andrea10DemoQuery.isError ? undefined : andrea10DemoQuery.data,
    andrea10Paper: andrea10PaperQuery.isError ? undefined : andrea10PaperQuery.data,
  });

  const retry = () => {
    void comparisonQuery.refetch();
    void andrea9Query.refetch();
    void andrea10DemoQuery.refetch();
    void andrea10PaperQuery.refetch();
  };

  return {
    enabled,
    rows,
    hasComparison: !!comparisonQuery.data && !comparisonQuery.isError,
    loading: comparisonQuery.isLoading || andrea9Query.isLoading ||
      andrea10DemoQuery.isLoading || andrea10PaperQuery.isLoading,
    error: comparisonQuery.isError,
    additionalReportUnavailable: andrea9Query.isError ||
      andrea10DemoQuery.isError || andrea10PaperQuery.isError,
    retry,
  };
}
