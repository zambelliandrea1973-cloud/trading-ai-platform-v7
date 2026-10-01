import type { NormalizedNativeCandle } from "./broker/contract";
import type { VerifiedExecutionQuote } from "./demoVirtualExecution";
import type { BertoLevelState } from "./bertoGoldenSetup";
import type { BertoSettings } from "./bertoGoldenSetup";

export const MAX_BERTO_EXECUTION_GAP_MS = 5_000;

export type BertoExitReason = "STOP_LOSS" | "TRAILING_STOP" | "TAKE_PROFIT" | "FORCED_SESSION_EXIT";

export interface BertoVirtualTradeMeasurement {
  verified: true;
  closureVerified: true;
  /** Account currency for point value, sizing balance, risk, fees, and P&L. */
  currency: string;
  /** Experiment's configured USD baseline; independent from the sizing balance. */
  initialCapital: number;
  /** Account-currency value of a 1.0 US500 price move per broker lot. */
  pointValuePerUnit: number;
  /** Current account balance in currency at sizing time; never the experiment baseline. */
  accountBalanceAtSizing?: number;
  initialStopPrice: number;
  riskAmount: number;
  riskPercent?: number;
  fixedLots?: number;
  maximumLots?: number;
  minimumLot?: number;
  stopPoints?: number;
  experimentId: "five-vs-berto-v1";
  exitReason: BertoExitReason;
  evidence: string;
}

export interface BertoSizingAccountContext {
  accountId: string;
  currency: string;
  balance: number;
  freeMargin: number;
  timestamp: string;
  verified: true;
}

export interface BertoCurrencyConversion {
  fromCurrency: string;
  toCurrency: string;
  rate: number;
  verified: true;
  observedAt: string;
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
  accountContext?: BertoSizingAccountContext;
  settings?: Partial<BertoSettings>;
  /** Configured experiment baseline, in USD; used for comparison only, not sizing. */
  initialCapital?: number;
}

export interface BertoExecutionHistory {
  accountId: string;
  symbol: string;
  sessionDate: string;
  from: string;
  to: string;
  /** Currency of the supplied account context and account-denominated costs. */
  currency: string;
  /** Currency in which the raw contract point value is denominated. */
  pointValueCurrency: string;
  pointValuePerUnit: number;
  pointValueConversion?: BertoCurrencyConversion;
  marginRequiredPerLot: number;
  marginCurrency: string;
  marginVerified: true;
  marginConversion?: BertoCurrencyConversion;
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
  /** Transaction commission in the verified account currency per lot per side. */
  feesPerLot: number;
  feesCurrency: string;
  /** @deprecated USD-only source compatibility; conversion must be explicitly verified. */
  feesUsdPerLot?: number;
  feesCurrencyConversion?: BertoCurrencyConversion;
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
  accountContext?: BertoSizingAccountContext;
  settings?: Partial<BertoSettings>;
  /** Configured comparison experiment baseline; never used for account sizing. */
  initialCapital?: number;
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
}

export type BertoExecutionHistoryFetcher = (
  endpoint: string,
  timeoutMs: number,
  request: BertoExecutionHistoryRequest,
  maxBodyBytes: number,
) => Promise<unknown>;