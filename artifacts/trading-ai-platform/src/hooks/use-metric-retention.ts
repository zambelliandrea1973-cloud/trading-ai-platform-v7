import { useEffect, useMemo, useRef } from "react";
import {
  loadRetention, mergeMetrics, purgeOtherOwners, saveRetention,
  type MetricSample, type RetentionState, type RetentionView,
} from "@/lib/metric-retention";
import { applyDisplayFreshness, type DisplayFreshnessState } from "@/lib/display-freshness";
import { useObservationClock } from "./use-observation-clock";

/**
 * `persist` enables sessionStorage only where the scope carries a verifiable portfolio
 * reset identity. Otherwise retention lives in component memory for the current scope only.
 */
export type RetentionEntry = {
  scope: string | null; samples: Record<string, MetricSample> | null; persist?: boolean;
  /** Successful response revision, never the source timestamp or an execution clock. */
  receivedAt?: number;
};

/**
 * One hook for a list of cards (no hooks inside map loops).
 * Session-scoped; survives remounts and reloads in the same tab.
 */
export function useMetricRetentionGroup(owner: string | null | undefined,
  entries: Record<string, RetentionEntry>): Record<string, RetentionView> {
  const states = useRef<Record<string, RetentionState | null>>({});
  const displayClocks = useRef<Record<string, DisplayFreshnessState>>({});
  const now = useObservationClock();
  const ownerRef = useRef<string | null>(null);
  if ((owner ?? null) !== ownerRef.current) {
    ownerRef.current = owner ?? null;
    states.current = {};
    displayClocks.current = {};
    if (owner) purgeOtherOwners(owner);
  }
  const key = JSON.stringify(entries);
  const merged = useMemo(() => {
    const out: Record<string, { state: RetentionState; view: RetentionView }> = {};
    for (const [id, e] of Object.entries(entries)) {
      if (!owner || !e.scope || !e.scope.startsWith(`${owner}|`)) {
        // No trustworthy identity: show only current values, retain nothing.
        out[id] = { state: { scope: "", metrics: {} }, view: mergeMetrics(null, "", e.samples ?? {}).view };
        continue;
      }
      let prev = states.current[id];
      if (!prev || prev.scope !== e.scope) prev = e.persist ? loadRetention(e.scope) : null;
      out[id] = mergeMetrics(prev, e.scope, e.samples);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, key]);
  useEffect(() => {
    for (const [id, m] of Object.entries(merged)) {
      if (!m || !m.state.scope) continue;
      states.current[id] = m.state;
      if (entries[id]?.persist) saveRetention(m.state);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merged]);
  const views: Record<string, RetentionView> = {};
  for (const [id, m] of Object.entries(merged)) {
    const epochs = Object.fromEntries(Object.entries(m.state.metrics).map(([key, value]) => [key, value.epoch]));
    // The observation tick triggers rerenders; actual receipt time must not be rounded
    // down to that tick, otherwise the 15-second minimum could be shortened.
    const display = applyDisplayFreshness(displayClocks.current[id], m.state.scope, m.view,
      Math.max(now, Date.now()), epochs, entries[id]?.receivedAt);
    displayClocks.current[id] = display.state;
    views[id] = display.view;
  }
  return views;
}
