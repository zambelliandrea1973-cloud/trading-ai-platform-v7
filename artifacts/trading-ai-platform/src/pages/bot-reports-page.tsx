import { useMemo, useState } from "react";
import { buildBotReportData } from "@/components/bot-report-data";
import type { BotReportNoticeCode } from "@/components/bot-report-data";
import { useBotPerformanceData } from "@/components/use-bot-performance-data";
import { useI18n } from "@/lib/i18n";
import {
  BotReportsView,
  type BotReportChannel,
  type BotReportPeriod,
} from "./bot-reports-view";

export function BotReportsPage() {
  const [period, setPeriod] = useState<BotReportPeriod>("MONTH");
  const [channel, setChannel] = useState<BotReportChannel>("ALL");
  const { t } = useI18n();
  const { rows: sourceRows, loading, error, retry } = useBotPerformanceData();
  const noticeKeys: Record<BotReportNoticeCode, Parameters<typeof t>[0]> = {
    allChannels: "reports.noticeAllChannels",
    demoSharedCapital: "reports.noticeDemoSharedCapital",
    lifetimeStarts: "reports.noticeLifetimeStarts",
    partial: "reports.noticePartial",
    mt4Limit: "reports.noticeMt4Limit",
    currencyMismatch: "reports.noticeCurrencyMismatch",
    capitalMissing: "reports.noticeCapitalMissing",
  };
  const report = useMemo(
    () => buildBotReportData(sourceRows, period, channel, Date.now(), (code, values) => {
      const message = t(noticeKeys[code]);
      return code === "partial" && values
        ? message.replace("{verified}", String(values.verified)).replace("{total}", String(values.total))
        : message;
    }),
    [sourceRows, period, channel, t],
  );

  return (
    <BotReportsView
      period={period}
      channel={channel}
      onPeriodChange={setPeriod}
      onChannelChange={setChannel}
      loading={loading}
      error={error}
      onRetry={retry}
      rows={report.rows}
      summary={report.summary}
    />
  );
}
