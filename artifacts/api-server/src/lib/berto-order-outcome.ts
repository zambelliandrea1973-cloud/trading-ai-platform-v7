export type BertoOrderOutcome = "NORMAL" | "RISK_BLOCK" | "SESSION_WAIT" |
  "PRECONDITION_BLOCK" | "BROKER_REJECTION" | "TECHNICAL_ERROR" | "UNCERTAIN";

/** Only explicit bridge evidence is classified as an expected refusal.
 * Order IDs and arbitrary MT5 codes are never interpreted as risk filters. */
export function bertoOrderOutcome(status: string, reason: string | null): BertoOrderOutcome {
  if (status === "UNCERTAIN") return "UNCERTAIN";
  if (status !== "REJECTED") return "NORMAL";
  if (reason === "BERTO native spread/chase limit exceeded." ||
      reason === "BERTO verified risk or available margin exceeded.") return "RISK_BLOCK";
  if (reason === "BERTO session is closed or unresolved." ||
      reason === "BERTO session expiry is outside today's session.") return "SESSION_WAIT";
  if (reason === "Terminal/account automated trading permission is disabled." ||
      reason === "Only the bound DEMO account may execute BERTO." ||
      reason === "The active terminal is not verified as Axi." ||
      reason === "BERTO execution symbol differs from the explicit US500 mapping." ||
      reason === "US500 is already occupied by an order or position." ||
      reason === "Axi contract does not support all-or-nothing market fills." ||
      reason === "Axi contract cannot expire this pending order at session close.") return "PRECONDITION_BLOCK";
  if (reason === "Native quote/contract is unavailable." ||
      reason === "US500 occupancy could not be verified." ||
      reason === "BERTO volume, risk and protected entry must be valid." ||
      reason === "BERTO protection direction is invalid." ||
      reason === "BERTO volume is outside native contract limits.") return "TECHNICAL_ERROR";
  if (reason && /(?:expired before broker execution|outcome uncertain|terminal.*unavailable|MT5.*(?:unavailable|failed))/i.test(reason)) {
    return "TECHNICAL_ERROR";
  }
  return "BROKER_REJECTION";
}
