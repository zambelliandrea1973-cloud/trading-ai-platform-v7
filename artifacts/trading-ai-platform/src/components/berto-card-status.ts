/** Green means a recent, healthy monitoring cycle, not an open trade or a profit. */
export function bertoCardStatus(phase: string, enabled: boolean, stale: boolean, error = false) {
  const ready = enabled && !stale && !error && phase === "MONITORING";
  const state = !enabled ? "paused" : ready ? "ready" : "waiting";
  return {
    state,
    card: ready ? "border-emerald-500/60 bg-emerald-500/10"
      : enabled ? "border-orange-400/60 bg-orange-400/10" : "border-border bg-secondary/20",
    text: ready ? "text-emerald-400" : enabled ? "text-orange-300" : "text-muted-foreground",
    dot: ready ? "bg-emerald-400" : enabled ? "bg-orange-400" : "bg-muted-foreground/50",
  };
}
