import type { NormalizedNativeCandle } from "./broker/contract";
import type { VerifiedExecutionQuote } from "./demoVirtualExecution";
import type { BertoLevelState } from "./bertoGoldenSetup";

export const MAX_BERTO_EXECUTION_GAP_MS = 5_000;

export type BertoExitReason = "STOP_LOSS" | "TRAILING_STOP" | "FORCED_SESSION_EXIT";

export interface BertoVirtualTradeMeasurement {
  verified: true;
  closureVerified: true;
  currency: "USD";
  /** USD per 1.0 US500 price move, per one broker lot. */
  pointValuePerUnit: number;
  initialCapital: number;
  initialStopPrice: number;
  riskAmount: number;
  experimentId: "five-vs-berto-v1";
  exitReason: BertoExitReason;
  evidence: string;
}

export interface BertoExecutionHistoryRequest {
  accountId: string;
  symbol: string;
  sessionDate: string;
  sessionKind: "REGULAR" | "HALF_DAY";
  from: string;
  to: string;
  now: string;
}

export interface BertoExecutionHistory {
  accountId: string;
  symbol: string;
  sessionDate: string;
  from: string;
  to: string;
  currency: "USD";
  pointValuePerUnit: number;
  minimumLot: number;
  lotStep: number;
  maximumLot: number;
  ticks: BertoExecutableTick[];
  provenance: {
    source: string;
    provider: string;
    sourceId: string;
    verified: true;
    licensed: true;
    coverageComplete: true;
    evidence: string;
  };
  maxGapMs: number;
}

export interface BertoExecutableTick {
  timestamp: string;
  bid: number;
  ask: number;
  spread: number;
  /** Adverse slippage in US500 price units per side. */
  slippage: number;
  /** Verified transaction commission, USD per lot per side. */
  feesUsdPerLot: number;
}

export interface BertoHistoricalExecutionInput {
  history: BertoExecutionHistory;
  nativeM1Candles: NormalizedNativeCandle[];
  accountId: string;
  symbol: string;
  sessionDate: string;
  sessionKind: "REGULAR" | "HALF_DAY";
  from: string;
  to: string;
  cycleAt: string;
  now: string;
  signalKey: string;
  pending: BertoLevelState;
  initialCapital: number;
}

export interface BertoHistoricalExecutionReady {
  quantity: number;
  openedAt: string;
  closedAt: string;
  openEvidence: VerifiedExecutionQuote;
  closeEvidence: VerifiedExecutionQuote;
  measurement: BertoVirtualTradeMeasurement;
}

export type BertoHistoricalExecutionResult =
  | { state: "READY"; trade: BertoHistoricalExecutionReady }
  | { state: "WAIT_DATA"; reason: string };

export interface BertoExecutionHistoryConfiguration {
  endpoint: string;
  allowedHosts: string[];
  source: string;
  licensed: true;
  verified: true;
  verificationEvidence: string;
  maxGapMs: number;
  timeoutMs: number;
  maxBodyBytes: number;
  initialCapital: number;
}

export type BertoExecutionHistoryFetcher = (
  endpoint: string,
  timeoutMs: number,
  request: BertoExecutionHistoryRequest,
  maxBodyBytes: number,
) => Promise<unknown>;