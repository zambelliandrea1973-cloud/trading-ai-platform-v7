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
