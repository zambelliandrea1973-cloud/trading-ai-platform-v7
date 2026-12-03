import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Badge } from "@/components/common";

type StatusTone = "positive" | "amber" | "negative";

type ReadStatus = {
  label: string;
  value: string;
  tone: StatusTone;
  testId?: string;
};

export function NativeReadVerificationCard({
  testId,
  buttonTestId,
  detailsTestId,
  title,
  actionLabel,
  actionPendingLabel,
  actionPending,
  actionDisabled,
  onVerify,
  loading,
  loadingMessage,
  error,
  errorMessage,
  resultAvailable,
  emptyMessage,
  statuses,
  latestLabel,
  latestValue,
  checkedLabel,
  checkedValue,
  expiredMessage,
  completionMessage,
  completionTestId,
  detailsLabel,
  details,
}: {
  testId: string;
  buttonTestId: string;
  detailsTestId: string;
  title: string;
  actionLabel: string;
  actionPendingLabel: string;
  actionPending: boolean;
  actionDisabled: boolean;
  onVerify: () => void;
  loading: boolean;
  loadingMessage: string;
  error: boolean;
  errorMessage: string;
  resultAvailable: boolean;
  emptyMessage: string;
  statuses: ReadStatus[];
  latestLabel: string;
  latestValue: string;
  checkedLabel: string;
  checkedValue: string;
  expiredMessage?: string;
  completionMessage?: string;
  completionTestId?: string;
  detailsLabel: string;
  details: ReactNode;
}) {
  return <div className="mt-4 rounded-md border border-border p-4" data-testid={testId}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <button type="button" onClick={onVerify} disabled={actionDisabled}
        aria-busy={actionPending}
        className="inline-flex items-center gap-2 rounded-md border border-primary/40 px-3 py-2 text-xs font-semibold text-primary disabled:opacity-50"
        data-testid={buttonTestId}>
        <RefreshCw size={14} className={actionPending ? "animate-spin" : ""} aria-hidden="true" />
        {actionPending ? actionPendingLabel : actionLabel}
      </button>
    </div>
    {loading && <p className="mt-3 text-xs text-muted-foreground">{loadingMessage}</p>}
    {error && <p role="alert" className="mt-3 text-xs text-destructive">{errorMessage}</p>}
    {!loading && !error && !resultAvailable && <p className="mt-3 text-xs text-muted-foreground">{emptyMessage}</p>}
    {resultAvailable && <>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {statuses.map((status) => <div key={status.label}
          className="flex items-center justify-between gap-3 text-xs" data-testid={status.testId}>
          <span>{status.label}</span>
          <Badge tone={status.tone}>{status.value}</Badge>
        </div>)}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{latestLabel}: {latestValue}</p>
      <p className="text-xs text-muted-foreground">{checkedLabel}: {checkedValue}</p>
      {expiredMessage && <p role="status" className="text-xs text-amber-400">{expiredMessage}</p>}
      {completionMessage && <p role="status" className="rounded-md border border-primary/30 bg-primary/5 p-3 text-xs text-foreground" data-testid={completionTestId}>{completionMessage}</p>}
      <details className="rounded-md border border-border p-3" data-testid={detailsTestId}>
        <summary className="cursor-pointer text-xs font-semibold">{detailsLabel}</summary>
        <div className="mt-3 space-y-3">{details}</div>
      </details>
    </>}
  </div>;
}
