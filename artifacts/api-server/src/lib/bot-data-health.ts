/** Evidence clocks are independent of scheduler attempts. Never use lastCycleAt as a quote clock. */
export type BotDataHealth = {
  lastVerifiedAt: string | null;
  operationalPhase: string | null;
  issueSince: string | null;
  cause: string | null;
};

export function readBotDataHealth(state: unknown): BotDataHealth {
  const raw = (state as { dataHealth?: Partial<BotDataHealth> } | null)?.dataHealth;
  const timestamp = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null;
  return {
    lastVerifiedAt: timestamp(raw?.lastVerifiedAt),
    operationalPhase: typeof raw?.operationalPhase === "string" ? raw.operationalPhase : null,
    issueSince: timestamp(raw?.issueSince),
    cause: typeof raw?.cause === "string" ? raw.cause : null,
  };
}

export function verifiedBotData(state: unknown, at: string, phase: string): BotDataHealth {
  return { ...readBotDataHealth(state), lastVerifiedAt: at, operationalPhase: phase, issueSince: null, cause: null };
}

export function failedBotData(state: unknown, cause: string, now = new Date()): BotDataHealth {
  const previous = readBotDataHealth(state);
  return { ...previous, cause, issueSince: previous.issueSince ?? now.toISOString() };
}
