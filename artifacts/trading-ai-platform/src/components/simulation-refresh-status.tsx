type Props = {
  label: string;
  updatedAt: string;
  refreshing?: string;
  error?: string;
  note: string;
};

/** Keep changing text inside stable elements: browser translators can replace text nodes. */
export function SimulationRefreshStatus({ label, updatedAt, refreshing, error, note }: Props) {
  return (
    <p
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground"
      data-testid="status-compare-refresh"
      translate="no"
    >
      <span>
        <span>{`${label}: `}</span>
        <span className="mono text-foreground">{updatedAt}</span>
        <span>{refreshing ? ` · ${refreshing}` : ""}</span>
      </span>
      <span className="text-destructive" hidden={!error}>{error ?? ""}</span>
      <span>{note}</span>
    </p>
  );
}
