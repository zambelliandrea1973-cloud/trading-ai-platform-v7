export const FIVE_BRAINS_MANUAL_PAUSE_PREFIX = "Pausa manuale Five Brains";

export function shouldAutoStartFiveBrains(
  existing: { enabled: boolean; reason: string | null } | null | undefined,
): boolean {
  if (!existing) return true;
  if (existing.enabled) return false;
  return !existing.reason?.startsWith(FIVE_BRAINS_MANUAL_PAUSE_PREFIX);
}
