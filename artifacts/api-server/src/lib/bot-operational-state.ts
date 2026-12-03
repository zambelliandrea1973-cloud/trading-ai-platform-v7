import type { BotOperationChannel } from "@workspace/api-zod";
import { readBotDataHealth } from "./bot-data-health";
import { recordedPaperTerminal, type BotDefinition } from "./bot-registry";

export type OperationalRow = {
  state: unknown; deviceId: string; enabled?: boolean; mode?: string; phase?: string;
  reason?: string | null; error?: string | null; lastCycleAt: Date | null;
};
export function botChannelActions(bot: BotDefinition, channel: "DEMO" | "PAPER"): BotOperationChannel["actions"] {
  if (channel === "PAPER") return bot.family === "ANDREA10" ? ["start", "pause"] : ["start", "pause", "close"];
  if (bot.nativeIntegration === "NONE") return [];
  if (bot.nativeIntegration === "EXTERNAL") return ["verify"];
  return ["start", "pause"];
}
const fresh = (at: string | null, now: number, ttl: number) => {
  const age = now - Date.parse(at ?? "");
  return Number.isFinite(age) && age >= -1_000 && age <= ttl;
};
/** Authorization, strategy phase and fresh data are deliberately separate. */
export function projectBotChannel(bot: BotDefinition, channel: "DEMO" | "PAPER",
  row?: OperationalRow, now = Date.now()): BotOperationChannel {
  const actions = botChannelActions(bot, channel);
  const pauseBehavior: BotOperationChannel["pauseBehavior"] = !actions.includes("pause") ? "NONE"
    : channel === "DEMO" && bot.family === "BERTO" ? "CLOSE_EXPOSURE" : "MANAGE_EXPOSURE";
  const base = { channel, actions, pauseBehavior, enabled: null, lastCycleAt: null, lastVerifiedAt: null,
    recordedTerminal: null, sourceStatus: "NOT_STARTED", strategyPhase: null, reason: null } as const;
  if (channel === "DEMO" && bot.nativeIntegration !== "ENGINE") {
    return { ...base, phase: bot.nativeIntegration === "EXTERNAL" ? "EXTERNAL" : "UNAVAILABLE",
      sourceStatus: "UNVERIFIED" };
  }
  if (!row) return { ...base, phase: "NOT_STARTED", enabled: false };
  const state = row.state as { phase?: string; message?: string; reason?: string; position?: unknown;
    positions?: unknown[]; manualCloseRequestedAt?: unknown; marketObservedAt?: string } | null;
  const enabled = row.enabled ?? (channel === "DEMO" ? row.mode === "DEMO" : row.mode === "SIMULATION");
  const actual = channel === "PAPER" ? recordedPaperTerminal(row.deviceId) : bot.terminal;
  const aligned = actual === bot.terminal;
  const health = readBotDataHealth(state);
  // ANDREA10's existing engine records the original executable quote clock
  // here, not in dataHealth. Never replace it with lastCycleAt or read time.
  const lastVerifiedAt = health.lastVerifiedAt ?? (bot.family === "ANDREA10" &&
    typeof state?.marketObservedAt === "string" && Number.isFinite(Date.parse(state.marketObservedAt))
    ? state.marketObservedAt : null);
  const cycle = row.lastCycleAt?.toISOString() ?? null;
  const strategyPhase = row.phase ?? state?.phase ?? null;
  const exposure = !!state?.position || (state?.positions?.length ?? 0) > 0;
  let phase: BotOperationChannel["phase"];
  if (state?.manualCloseRequestedAt || strategyPhase === "CLOSING") phase = "CLOSING";
  else if (!enabled && !exposure && ["PAUSED", "OFF"].includes(strategyPhase ?? "")) phase = "PAUSED";
  else if (!aligned || !fresh(cycle, now, 90_000)) phase = "UNVERIFIED";
  else if (strategyPhase?.startsWith("WAIT") ||
    ["PAUSING", "RECONCILING", "SUBMITTING", "MANAGING_EXIT"].includes(strategyPhase ?? "") || !enabled) phase = "WAITING";
  else if (["BLOCKED", "ERROR"].includes(strategyPhase ?? "")) phase = "UNVERIFIED";
  else phase = fresh(lastVerifiedAt, now, 10_000) && !health.cause ? "ACTIVE" : "UNVERIFIED";
  return { channel, actions, pauseBehavior, enabled, phase, strategyPhase,
    reason: row.error ?? row.reason ?? state?.reason ?? state?.message ?? null,
    lastCycleAt: cycle, lastVerifiedAt, recordedTerminal: actual,
    sourceStatus: aligned ? "ALIGNED" : "MIGRATION_REQUIRED" };
}
