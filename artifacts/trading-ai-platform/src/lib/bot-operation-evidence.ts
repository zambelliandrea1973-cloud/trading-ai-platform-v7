import type { BotOperationChannel } from "@workspace/api-client-react";

export function currentBotOperation(channel: BotOperationChannel, now: number): BotOperationChannel {
  if (channel.phase !== "ACTIVE") return channel;
  const fresh = (at: string | null, ttl: number) => {
    const age = now - Date.parse(at ?? "");
    return Number.isFinite(age) && age >= -1_000 && age <= ttl;
  };
  return fresh(channel.lastVerifiedAt, 10_000) && fresh(channel.lastCycleAt, 90_000)
    ? channel : { ...channel, phase: "UNVERIFIED" };
}

export function botToggleIsDisabled(action: "start" | "pause", enabled: boolean | null | undefined): boolean {
  return action === "start" ? enabled === true : enabled === false;
}

/** Explain only explicit source failures, never infer connectivity from an old phase. */
export function botOperationSourceIssue(reason: string | null | undefined): "mt4Data" | "mapping" | "data" | null {
  if (!reason) return null;
  if (/WAIT_MAPPING\b/.test(reason)) return "mapping";
  if (/WAIT_DATA\b/.test(reason)) return /\bMT4\b/i.test(reason) ? "mt4Data" : "data";
  return null;
}
