const SIGNAL_VALID_MS = 5_000;
const FAILED_EVALUATION_RETRY_MS = 60_000;

export function shouldRefreshFiveBrains(runtime: Record<string, unknown>, now: number): boolean {
  const attemptedAt = typeof runtime.attemptedAt === "string" ? Date.parse(runtime.attemptedAt) : NaN;
  const age = now - attemptedAt;
  if (!Number.isFinite(age) || age < 0 || age >= FAILED_EVALUATION_RETRY_MS) return true;
  // Refresh a successful assessment before using it again after expiry.
  // A failed assessment keeps its existing backoff, avoiding a broker retry flood.
  return runtime.ready === true && !fiveBrainsSignalFreshness(runtime, true, now).ready;
}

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
