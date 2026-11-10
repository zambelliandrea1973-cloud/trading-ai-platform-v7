import type { Bar, Costs, Contract, Quote } from "./engine";
import type { VerifiedClosure } from "./session-calendar";

export type HistoricalQuote = Quote & { contract: Contract; costs?: Costs };
export type FinancingEvent = {
  at: number;
  /** EUR per lot, positive expense / negative documented credit.
   * Includes the actual day's multiplier; never apply triple a second time. */
  buyPerLot: number; sellPerLot: number; evidenceId: string;
};
export type Dataset = {
  source: "AXI_MT5_EXECUTABLE_HISTORY"; symbol: "US500" | "NASDAQ"; brokerSymbol: "US500" | "USTECH";
  currency: "EUR"; bars: Bar[]; quotes: HistoricalQuote[]; costs: Costs;
  provenance: { historyId: string; costEvidenceId: string; timestampBasis: "UTC" };
  exceptionalClosures?: VerifiedClosure[];
  financing?: { from: number; to: number; evidenceId: string; events: FinancingEvent[] };
};
