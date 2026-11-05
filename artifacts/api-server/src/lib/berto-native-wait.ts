import { getPaperReadDeferral, type PaperReadDeferral } from "./paper-entry-schedule";

/** Park entry-only work; reconciliation of broker effects is never deferred. */
export async function deferBertoEntryRead(
  input: { strategyId: string; enabled: boolean; now: Date },
  deps: {
    hasExposure: () => Promise<boolean>;
    park: (deferral: PaperReadDeferral) => Promise<void>;
  },
): Promise<boolean> {
  if (!input.enabled) return false;
  const deferral = getPaperReadDeferral(input.strategyId, "US500", false, input.now);
  if (!deferral || await deps.hasExposure()) return false;
  await deps.park(deferral);
  return true;
}
