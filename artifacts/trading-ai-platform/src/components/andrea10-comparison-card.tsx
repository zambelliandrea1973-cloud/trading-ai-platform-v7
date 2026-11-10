import { useUser } from "@clerk/react";
import { getGetAndrea10QueryKey, useGetAndrea10 } from "@workspace/api-client-react";
import { Link } from "wouter";
import { Badge } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useI18n } from "@/lib/i18n";

/** Read-only view of the same ANDREA10 run. Never sends a control command. */
export function Andrea10ComparisonCard() {
  const { user } = useUser();
  const { t, locale } = useI18n();
  const query = useGetAndrea10({ query: {
    queryKey: [...getGetAndrea10QueryKey(), user?.id],
    enabled: !!user?.id, refetchInterval: 10_000,
  } });
  // Do not present cached economic values as current after a failed read.
  const report = query.isError ? undefined : query.data;
  const fmt = (value: number | null | undefined, percent = false) =>
    value == null ? t("a10.unavailable") :
      `${value.toLocaleString(locale === "en" ? "en-GB" : "it-IT", { maximumFractionDigits: 2 })}${percent ? "%" : ""}`;
  const open = report?.trades.filter(trade => trade.status === "OPEN").length;
  const pending = report?.trades.filter(trade =>
    ["SUBMITTING", "UNCERTAIN", "UNKNOWN"].includes(trade.status)).length;
  const cells = [
    [t("a10.openPositions"), fmt(open)],
    [t("a10.pendingOrders"), fmt(pending)],
    [t("a10.netProfit"), fmt(report?.netProfit)],
    [t("a10.closedTrades"), fmt(report?.closedTrades)],
    [t("a10.winRate"), fmt(report?.winRate, true)],
  ];
  return <section className="flex min-w-0 flex-col rounded-lg border border-primary/30 bg-primary/5 p-4" data-testid="card-andrea10-comparison">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-foreground">ANDREA10</h3>
      <Badge tone="amber">{report ? t(`a10.mode.${report.mode}`) : t("a10.unavailable")}</Badge>
    </div>
    <p className="mt-1 text-[11px] text-muted-foreground">{t("a10.overviewSub")}</p>
    <p className="mt-4 text-xs text-primary" role="status">{report
      ? `${report.phase} · ${report.reason}`
      : query.isError ? t("a10.overviewReadError") : t("a10.loading")}</p>
    <div className="my-3 flex items-center justify-between text-[11px] text-muted-foreground">
      <span>{t("a10.liveOff")}</span>
      <InfoButton title="ANDREA10" testId="button-info-andrea10-comparison"><p>{t("a10.overviewInfo")}</p></InfoButton>
    </div>
    <dl className="grid grid-cols-2 gap-x-3 gap-y-4 text-xs">
      {cells.map(([label, value]) => <div key={label}><dt className="text-[10px] uppercase text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-foreground">{value}</dd></div>)}
    </dl>
    <p className="mt-3 text-[10px] text-muted-foreground">{t("a10.overviewMetrics")}</p>
    <p className="mt-3 text-[10px] text-muted-foreground">{t("a10.lastCycle")}: {report?.lastCycleAt
      ? new Date(report.lastCycleAt).toLocaleString(locale === "en" ? "en-GB" : "it-IT", { timeZone: "Europe/Rome" })
      : t("a10.never")}</p>
    <Link href="/andrea10" className="mt-4 rounded-md border border-primary/40 px-3 py-2 text-center text-xs font-semibold text-primary no-underline hover:bg-primary/10" data-testid="link-andrea10-comparison-controls">{t("a10.openControls")}</Link>
  </section>;
}
