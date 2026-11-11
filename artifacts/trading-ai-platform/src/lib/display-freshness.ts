/** Visual grace only. This clock must never authorize trading or change source timestamps. */
export const DISPLAY_FRESHNESS_HOLD_MS = 15_000;

type DisplayMetric = { value: number; at: string | null; stale: boolean };
type FieldClock = { signature: string; epoch: string | null; receivedAt: number | null; current: boolean; revision?: number };
export type DisplayFreshnessState = { scope: string; fields: Record<string, FieldClock> };

/**
 * Keep a recently received fresh value visually steady for 15 seconds.
 * Repeated stale/cached responses do not restart the clock. A new fresh observation,
 * or a successful fresh recovery, does. An already-old cache gets no fresh-data grace.
 */
export function applyDisplayFreshness(
  previous: DisplayFreshnessState | null | undefined,
  scope: string,
  metrics: Record<string, DisplayMetric | undefined>,
  now: number,
  epochs: Record<string, string | null | undefined> = {},
  receiptRevision?: number,
): { state: DisplayFreshnessState; view: Record<string, DisplayMetric | undefined> } {
  const fields: Record<string, FieldClock> = {};
  const view: Record<string, DisplayMetric | undefined> = {};
  const base = previous?.scope === scope ? previous.fields : {};
  for (const [key, metric] of Object.entries(metrics)) {
    if (!metric) continue;
    const epoch = epochs[key] ?? null;
    const signature = JSON.stringify([metric.value, metric.at, epoch]);
    // A noncurrent report can revise its displayed value/time without supplying
    // a fresh observation. Keep the last fresh receipt for the same field and
    // position identity: a changed signature must neither erase nor renew it.
    const old = base[key]?.epoch === epoch ? base[key] : undefined;
    const sameObservation = old?.signature === signature;
    const newReceipt = receiptRevision !== undefined && receiptRevision !== old?.revision;
    const receivedAt = !metric.stale
      ? old?.current && sameObservation && !newReceipt ? old.receivedAt ?? now : now
      : old?.receivedAt ?? null;
    fields[key] = { signature, epoch, receivedAt, current: !metric.stale,
      revision: !metric.stale ? receiptRevision : old?.revision };
    view[key] = {
      ...metric,
      stale: metric.stale && (receivedAt === null || now < receivedAt ||
        now - receivedAt >= DISPLAY_FRESHNESS_HOLD_MS),
    };
  }
  return { state: { scope, fields }, view };
}
