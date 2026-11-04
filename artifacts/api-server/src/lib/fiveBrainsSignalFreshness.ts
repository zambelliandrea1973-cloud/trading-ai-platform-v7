const SIGNAL_VALID_MS = 5_000;

export function fiveBrainsSignalFreshness(
  runtime: Record<string, unknown>,
  enabled: boolean,
  now: number,
  hasOpen = false,
): { ready: boolean; refreshPending: boolean } {
  const evaluatedAt = typeof runtime.evaluatedAt === "string" ? Date.parse(runtime.evaluatedAt) : NaN;
  const age = now - evaluatedAt;
  const active = enabled || hasOpen;
  const current = Number.isFinite(age) && age >= 0 && age <= SIGNAL_VALID_MS;
  return {
    ready: active && runtime.ready === true && current,
    // Do not describe an expired decision as missing broker data. It still
    // cannot drive a new entry until the next complete evaluation succeeds.
    refreshPending: active && runtime.ready === true && Number.isFinite(age) && age > SIGNAL_VALID_MS,
  };
}
