import { bertoDataStatus, isBertoScheduledWait, type BertoCardStatusInput } from "./berto-card-status";

/** Economic result only. Never derived from connection state. */
export type FinancialTone = "positive" | "negative" | "neutral" | "unknown";
/** Connection/data evidence only. Never derived from profit or loss. */
export type LinkTone = "verified" | "recovering" | "intervention" | "idle";

export function financialTone(input: { totalPnl: number | null | undefined; noVerifiedTrades?: boolean }): FinancialTone {
  const v = input.totalPnl;
  if (typeof v !== "number" || !Number.isFinite(v)) return input.noVerifiedTrades ? "neutral" : "unknown";
  return v > 0 ? "positive" : v < 0 ? "negative" : "neutral";
}

/**
 * Red only for an identified fault requiring human intervention.
 * Scheduled waits, pending entries and OFF/paused are not connection failures.
 */
export function linkTone(input: BertoCardStatusInput, opts: { readFailed?: boolean } = {}): LinkTone {
  if (input.error) return "intervention";
  if (opts.readFailed) return "recovering";
  const data = bertoDataStatus(input);
  if (data.blocked) return "recovering";
  const at = input.dataHealth?.lastVerifiedAt;
  if (at && !data.expired) return "verified";
  const exposed = !!input.hasOpen || !!input.hasPending;
  if (isBertoScheduledWait(input) || (!input.enabled && !exposed)) return "idle";
  return at ? "idle" : "recovering";
}

export function botCardAppearance(fin: FinancialTone, link: LinkTone) {
  return {
    className: `bot-card-fin-${fin} bot-card-link-${link}`,
    data: { "data-financial": fin, "data-link": link },
  };
}

/** Pulse class for a retained (noncurrent) numeric value; fresh values never pulse. */
export function staleMetricClass(value: number | null, stale: boolean): string {
  if (!stale || value == null) return "";
  return `metric-stale ${value > 0 ? "metric-stale-pos" : value < 0 ? "metric-stale-neg" : "metric-stale-zero"}`;
}
