export const BRIDGE_CONTACT_TTL_MS = 30_000;
export const BRIDGE_RECOVERY_GRACE_MS = 10 * 60_000;

export type BridgeContactState = "CONNECTED" | "RECOVERING" | "OFFLINE" | "UNKNOWN";

export function bridgeContactState(lastSeenAt: string | null | undefined, now: number) {
  if (!lastSeenAt) return { state: "UNKNOWN" as const, recoveryElapsedMs: null };
  const lastSeen = Date.parse(lastSeenAt);
  if (!Number.isFinite(lastSeen) || lastSeen > now + 5_000) {
    return { state: "UNKNOWN" as const, recoveryElapsedMs: null };
  }
  const age = Math.max(0, now - lastSeen);
  if (age <= BRIDGE_CONTACT_TTL_MS) return { state: "CONNECTED" as const, recoveryElapsedMs: 0 };
  const recoveryElapsedMs = age - BRIDGE_CONTACT_TTL_MS;
  return recoveryElapsedMs < BRIDGE_RECOVERY_GRACE_MS
    ? { state: "RECOVERING" as const, recoveryElapsedMs }
    : { state: "OFFLINE" as const, recoveryElapsedMs };
}
