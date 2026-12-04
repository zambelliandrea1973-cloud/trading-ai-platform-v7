import { Badge } from "@/components/common";
import type { Fmt, Tx } from "@/components/berto-simulation-detail";
import type { BertoMarketSession } from "@workspace/api-client-react";

export function ComparisonMarketLine({ symbol, status, checkedAt, tx, f, testId, calendarLabel }: {
  symbol: string;
  status: BertoMarketSession["status"] | "UNKNOWN";
  checkedAt?: string | null;
  tx: Tx;
  f: Fmt;
  testId: string;
  calendarLabel?: string;
}) {
  const tone = status === "OPEN" ? "positive" : status === "CLOSED" ? "amber" : "neutral";
  return (
    <div className="comparison-market-line mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 text-[10px]"
      data-testid={testId}>
      <span className="text-foreground" title={`${tx("cmp.market")}: ${symbol}`}>
        {tx("cmp.market")}: <span className="mono">{symbol}</span>
      </span>
      <Badge tone={tone}>{tx(`cmp.marketStatus.${status}`)}</Badge>
      <span className="col-span-2 text-muted-foreground">
        {calendarLabel && <span>{calendarLabel}{checkedAt ? " · " : ""}</span>}
        {checkedAt ? `${tx("cmp.marketAsOf")} ${f.date(checkedAt)}` : !calendarLabel ? "\u00a0" : null}
      </span>
    </div>
  );
}
