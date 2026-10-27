export const BERTO_STATUS_STALE_MS = 5 * 60 * 1000;

export type BertoCardStatusInput = {
  phase: string;
  enabled: boolean;
  stale: boolean;
  error?: boolean;
  hasOpen?: boolean;
  hasPending?: boolean;
  marketStatus?: string;
};

export function bertoCardStatus(input: BertoCardStatusInput) {
  const hasOpen = input.hasOpen ?? false;
  const hasPending = input.hasPending ?? false;
  let state: string;
  if (input.error) state = "error";
  else if (input.enabled && input.stale) state = hasOpen ? "stale-exposure" : "stale";
  else if (!input.enabled) state = hasOpen ? "paused-exposure" : "paused";
  else if (hasOpen) state = "active";
  else if (hasPending) state = "pending";
  else if (input.phase === "MONITORING") state = "ready";
  else state = "waiting";

  const color = state === "error" ? "red"
    : state === "active" || state === "ready" ? "green"
      : state === "paused" ? "gray" : "orange";
  return {
    state,
    badgeTone: color === "red" ? "negative" as const
      : color === "green" ? "positive" as const
        : color === "gray" ? "neutral" as const : "amber" as const,
    card: color === "red" ? "border-destructive/70 bg-destructive/10"
      : color === "green" ? "border-emerald-500/60 bg-emerald-500/10"
        : color === "gray" ? "border-border bg-secondary/20"
          : "border-orange-400/60 bg-orange-400/10",
    text: color === "red" ? "text-destructive"
      : color === "green" ? "text-emerald-400"
        : color === "gray" ? "text-muted-foreground" : "text-orange-300",
    dot: color === "red" ? "bg-destructive"
      : color === "green" ? "bg-emerald-400"
        : color === "gray" ? "bg-muted-foreground/50" : "bg-orange-400",
  };
}

export function bertoCardLabelKey(input: BertoCardStatusInput): string {
  const hasOpen = input.hasOpen ?? false;
  if (input.error) return "cmp.nativeError";
  if (input.enabled && input.stale) return hasOpen ? "cmp.staleOpenPosition" : "cmp.cycleStale";
  if (!input.enabled) {
    if (hasOpen) return "cmp.pausedOpenPosition";
    return input.phase === "NOT_STARTED" ? "bsp.notStarted" : "bsp.paused";
  }
  if (hasOpen) return "bsp.tradeActive";
  if (input.hasPending) return "bsp.waitExecution";
  if (input.phase === "MONITORING") return "bsp.waitSignal";
  if (input.phase === "WAIT_SESSION") {
    return input.marketStatus === "OPEN" ? "cmp.methodWindow"
      : input.marketStatus === "CLOSED" ? "cmp.waitMarketSession" : "cmp.sessionUnverified";
  }
  return `bvp.phase.${input.phase}`;
}
