import type { Andrea10Report } from "@workspace/api-client-react";
import { andrea10DemoView } from "@/lib/andrea10-reporting-view";
import { InfoButton } from "./info-button";

/** Shared comparison/detail explanation: uncertainty is not a confirmed position. */
export function Andrea10DemoEvidence({ report, now, readFailed = false, tx, date }: {
  report: Andrea10Report | undefined; now: number; readFailed?: boolean;
  tx: (key: string) => string; date: (at: string | null) => string;
}) {
  const view = andrea10DemoView(report, now, readFailed);
  return <div className="mt-2 space-y-1 text-[10px]" data-testid="andrea10-native-evidence">
    {view.labelKey && <p className="font-semibold text-orange-300" role="status">{tx(view.labelKey)}</p>}
    <p className="text-muted-foreground" data-testid="andrea10-native-counts">
      {tx("a10.demo.confirmed")}: {view.openPositions ?? tx("a10.unavailable")}
      {" · "}{tx("a10.demo.submitting")}: {view.submitting}
      {" · "}{tx("a10.demo.uncertain")}: {view.uncertain}
    </p>
    <p className="text-muted-foreground">{tx("a10.demo.nativeAt")}: {date(view.observedAt)}
      {!view.current && ` · ${tx("a10.demo.notCurrent")}`}</p>
    <InfoButton title={tx("a10.demo.evidenceInfo")} testId="button-andrea10-native-info">
      <p>{tx("a10.demo.evidenceNote")}</p>
      <p className="mt-2">{tx("a10.demo.moneyNote")}</p>
      {view.reason && <p className="mt-2">{view.reason}</p>}
      {readFailed && <p>{tx("a10.refreshError")}</p>}
    </InfoButton>
  </div>;
}
