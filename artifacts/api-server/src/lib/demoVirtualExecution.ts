import { BERTO_RULES } from "./bertoGoldenSetup";
import type { BertoVirtualTradeMeasurement } from "./bertoExecutionEvidenceSource";

export interface VerifiedExecutionQuote {
  accountId: string;
  symbol: string;
  bid: number;
  ask: number;
  spread: number;
  slippage: number;
  fees: number;
  observedAt: string;
  provenance: {
    source: string;
    provider: string;
    sourceId: string;
    verified: true;
    evidence: string;
  };
}

export interface VirtualRoundTripInput {
  accountId: string;
  signalKey: string;
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  openedAt: string;
  closedAt: string;
  measurement: BertoVirtualTradeMeasurement;
  openEvidence: VerifiedExecutionQuote;
  closeEvidence: VerifiedExecutionQuote;
}

export interface VirtualRoundTrip {
  accountId: string;
  signalKey: string;
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  openedAt: string;
  closedAt: string;
  openPrice: number;
  closePrice: number;
  spread: number;
  slippage: number;
  fees: number;
  netPnl: number;
  measurement: BertoVirtualTradeMeasurement;
  openEvidence: VerifiedExecutionQuote;
  closeEvidence: VerifiedExecutionQuote;
}

export type VirtualExecutionResult =
  | { state: "READY"; trade: VirtualRoundTrip }
  | { state: "WAIT_DATA"; reason: string };

/**
 * Pure fail-closed virtual round trip calculation. Both entry and exit require
 * independently verified executable quotes and explicit transaction costs.
 */
export function calculateVerifiedVirtualRoundTrip(
  input: VirtualRoundTripInput,
): VirtualExecutionResult {
  if (!nonEmpty(input.signalKey) || !nonEmpty(input.symbol)) {
    return { state: "WAIT_DATA", reason: "A unique signal key and symbol are required." };
  }
  if (!["BUY", "SELL"].includes(input.side) || !positive(input.quantity)) {
    return { state: "WAIT_DATA", reason: "A valid side and positive finite quantity are required." };
  }
  const opened = Date.parse(input.openedAt);
  const closed = Date.parse(input.closedAt);
  if (!Number.isFinite(opened) || !Number.isFinite(closed) || closed <= opened) {
    return { state: "WAIT_DATA", reason: "Valid ordered open and close timestamps are required." };
  }
  if (!nonEmpty(input.accountId)) {
    return { state: "WAIT_DATA", reason: "A verified bound DEMO account is required." };
  }
  const openProblem = validateQuote(input.openEvidence, input.accountId, input.symbol, opened);
  if (openProblem) return { state: "WAIT_DATA", reason: `Open evidence: ${openProblem}` };
  const closeProblem = validateQuote(input.closeEvidence, input.accountId, input.symbol, closed);
  if (closeProblem) return { state: "WAIT_DATA", reason: `Close evidence: ${closeProblem}` };

  const openFill = input.side === "BUY"
    ? input.openEvidence.ask + input.openEvidence.slippage
    : input.openEvidence.bid - input.openEvidence.slippage;
  const closeFill = input.side === "BUY"
    ? input.closeEvidence.bid - input.closeEvidence.slippage
    : input.closeEvidence.ask + input.closeEvidence.slippage;
  if (!positive(openFill) || !positive(closeFill)) {
    return { state: "WAIT_DATA", reason: "Verified costs produce a non-positive executable fill." };
  }
  const measurementProblem = validateMeasurement(
    input.measurement,
    input.quantity,
    openFill,
    input.openEvidence.spread,
  );
  if (measurementProblem) return { state: "WAIT_DATA", reason: measurementProblem };
  const direction = input.side === "BUY" ? 1 : -1;
  const gross = (closeFill - openFill) * direction * input.quantity
    * input.measurement.pointValuePerUnit;
  const fees = input.openEvidence.fees + input.closeEvidence.fees;
  const netPnl = gross - fees;
  if (![gross, fees, netPnl].every(Number.isFinite)) {
    return { state: "WAIT_DATA", reason: "Virtual P&L calculation is not finite." };
  }
  return {
    state: "READY",
    trade: {
      accountId: input.accountId,
      signalKey: input.signalKey,
      symbol: input.symbol,
      side: input.side,
      quantity: input.quantity,
      openedAt: input.openedAt,
      closedAt: input.closedAt,
      openPrice: openFill,
      closePrice: closeFill,
      spread: input.openEvidence.spread + input.closeEvidence.spread,
      slippage: input.openEvidence.slippage + input.closeEvidence.slippage,
      fees,
      netPnl: Number(netPnl.toFixed(8)),
      measurement: input.measurement,
      openEvidence: input.openEvidence,
      closeEvidence: input.closeEvidence,
    },
  };
}

function validateMeasurement(
  measurement: BertoVirtualTradeMeasurement,
  quantity: number,
  openFill: number,
  entrySpread: number,
): string | undefined {
  if (!measurement || measurement.verified !== true || measurement.closureVerified !== true
    || measurement.currency !== "USD" || measurement.experimentId !== "five-vs-berto-v1"
    || !["STOP_LOSS", "TRAILING_STOP", "TAKE_PROFIT", "FORCED_SESSION_EXIT"].includes(measurement.exitReason)
    || !nonEmpty(measurement.evidence)
    || ![
      measurement.pointValuePerUnit,
      measurement.initialCapital,
      measurement.accountBalanceAtSizing,
      measurement.initialStopPrice,
      measurement.riskAmount,
      measurement.fixedLots,
      measurement.maximumLots,
      measurement.minimumLot,
      measurement.stopPoints,
    ]
      .every(positive)
    || !Number.isFinite(measurement.riskPercent)
    || measurement.riskPercent! < 0) {
    return "Verified USD account-currency costs, independent experiment baseline, sizing balance, Berto sizing metadata, closed-exit classification and evidence are required.";
  }
  const stopDistance = Math.abs(openFill - measurement.initialStopPrice);
  if (!Number.isFinite(stopDistance)
    || stopDistance < measurement.stopPoints!
    || stopDistance - measurement.stopPoints! > BERTO_RULES.maximumChasePoints + 1e-8) {
    return "Measured entry fill does not reflect Berto's actual initial stop distance after chase.";
  }
  const expectedRisk = quantity * stopDistance * measurement.pointValuePerUnit;
  const sizingRisk = quantity * Math.max(
    (measurement.stopPoints! + entrySpread) * measurement.pointValuePerUnit,
    stopDistance * measurement.pointValuePerUnit,
  );
  if (quantity > measurement.maximumLots! + 1e-8
    || measurement.maximumLots! > BERTO_RULES.maximumLots
    || quantity < measurement.minimumLot! - 1e-8
    || Math.abs(expectedRisk - measurement.riskAmount) > Math.max(1e-8, expectedRisk * 1e-8)) {
    return "Verified quantity, point value, configured maximum lots, and initial risk do not reconcile.";
  }
  if (measurement.riskPercent === 0) {
    if (quantity > measurement.fixedLots! + 1e-8) {
      return "Fixed-lot quantity exceeds the configured fixedLots setting.";
    }
  } else if (measurement.riskPercent! > 0 && measurement.riskPercent! <= BERTO_RULES.riskPerTradePct) {
    const maximumRisk = measurement.accountBalanceAtSizing! * measurement.riskPercent! / 100;
    const minimumLotOverride = Math.abs(quantity - measurement.minimumLot!) <= 1e-8
      && sizingRisk <= 2 * maximumRisk + Math.max(1e-8, maximumRisk * 1e-8);
    if (sizingRisk > maximumRisk + Math.max(1e-8, maximumRisk * 1e-8)
      && !minimumLotOverride) {
      return "Verified initial risk exceeds the configured current-balance risk limit.";
    }
  } else {
    return "Configured riskPercent must be zero for fixed lots or no greater than the two-percent guide maximum.";
  }
  return undefined;
}

function validateQuote(
  quote: VerifiedExecutionQuote,
  expectedAccountId: string,
  expectedSymbol: string,
  noLaterThan: number,
): string | undefined {
  if (!quote || quote.accountId !== expectedAccountId || quote.symbol !== expectedSymbol) {
    return "quote account or symbol does not match the explicitly bound signal scope.";
  }
  if (!positive(quote.bid) || !positive(quote.ask) || quote.ask < quote.bid) {
    return "bid/ask are not positive executable prices.";
  }
  if (![quote.spread, quote.slippage, quote.fees].every(Number.isFinite)
    || quote.spread < 0 || quote.slippage < 0 || quote.fees < 0
    || Math.abs((quote.ask - quote.bid) - quote.spread) > Math.max(1e-8, quote.spread * 1e-6)) {
    return "explicit spread, slippage and fees are missing or inconsistent with bid/ask.";
  }
  const observed = Date.parse(quote.observedAt);
  if (!Number.isFinite(observed) || observed > noLaterThan || noLaterThan - observed > 5_000) {
    return "quote timestamp is invalid, stale by more than 5 seconds, or occurs after the associated fill.";
  }
  const provenance = quote.provenance;
  if (!provenance || provenance.verified !== true
    || !nonEmpty(provenance.source)
    || !nonEmpty(provenance.provider)
    || !nonEmpty(provenance.sourceId)
    || !nonEmpty(provenance.evidence)) {
    return "verified source provenance and evidence are required.";
  }
  if (!provenance.sourceId.startsWith(`${expectedAccountId}:${expectedSymbol}`)) {
    return "verified source identifier is not scoped to the bound account and symbol.";
  }
  return undefined;
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}