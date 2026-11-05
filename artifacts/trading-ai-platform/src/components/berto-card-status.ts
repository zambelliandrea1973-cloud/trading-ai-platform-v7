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

/** A scheduled idle period is not a missing heartbeat. Exposure still needs fresh monitoring. */
export function isBertoScheduledWait(input: BertoCardStatusInput): boolean {
  return input.enabled && !input.hasOpen && !input.hasPending &&
    (input.marketStatus === "CLOSED" || input.phase === "WAIT_SESSION");
}

export function aggregateMarketStatus(statuses: Array<string | null | undefined>): string {
  if (statuses.some((status) => status === "OPEN")) return "OPEN";
  if (statuses.length > 0 && statuses.every((status) => status === "CLOSED")) return "CLOSED";
  return "UNKNOWN";
}

export function bertoCardStatus(input: BertoCardStatusInput) {
  const hasOpen = input.hasOpen ?? false;
  const hasPending = input.hasPending ?? false;
  let state: string;
  if (isBertoScheduledWait(input)) state = input.marketStatus === "OPEN" ? "waiting-window" : "waiting-session";
  else if (input.error) state = "error";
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
  if (isBertoScheduledWait(input)) {
    return input.marketStatus === "CLOSED" ? "cmp.waitSessionOpen"
      : input.marketStatus === "OPEN" ? "cmp.methodWindow" : "cmp.sessionUnverified";
  }
  if (input.error) return "cmp.nativeError";
  if (input.enabled && input.stale) return hasOpen ? "cmp.staleOpenPosition" : "cmp.cycleStale";
  if (!input.enabled) {
    if (hasOpen) return "cmp.pausedOpenPosition";
    return input.phase === "NOT_STARTED" ? "bsp.notStarted" : "bsp.paused";
  }
  if (hasOpen) return "cmp.stateActivePosition";
  if (input.hasPending) return "bsp.waitExecution";
  if (input.phase === "WAIT_DATA") return "cmp.stateActiveAxiData";
  if (input.phase === "MONITORING") return "cmp.stateActiveSignal";
  if (input.phase === "WAIT_SESSION") {
    return input.marketStatus === "OPEN" ? "cmp.methodWindow"
      : "cmp.sessionUnverified";
  }
  return `bvp.phase.${input.phase}`;
}
