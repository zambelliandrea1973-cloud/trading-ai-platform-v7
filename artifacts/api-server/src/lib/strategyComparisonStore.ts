import { and, asc, eq } from "drizzle-orm";
import {
  db,
  strategyDemoVirtualTradesTable,
  strategyComparisonTradesTable,
  type InsertStrategyComparisonTrade,
} from "@workspace/db";
import type {
  ComparisonTrade,
} from "./strategyComparisonLab";
import { BERTO_RULES } from "./bertoGoldenSetup";

const DEFAULT_EXPERIMENT_ID = "five-vs-berto-v1";

export interface ComparisonMeasurementAudit {
  includedComparisonRows: number;
  includedDemoRows: number;
  excluded: Array<{
    strategy: string;
    externalTradeId: string;
    source: "comparison" | "demo";
    reason: string;
  }>;
}

export interface ComparisonLedgerRead {
  trades: ComparisonTrade[];
  audit: ComparisonMeasurementAudit;
}

export interface DemoVirtualTradeCandidate {
  userId: string;
  strategyId: string;
  accountId: string;
  symbol: string;
  signalKey: string;
  side: string;
  quantity: string | number;
  openedAt: Date | string;
  closedAt: Date | string | null;
  openPrice: string | number;
  closePrice: string | number | null;
  spread: string | number;
  slippage: string | number;
  fees: string | number;
  netPnl: string | number | null;
  openEvidence: unknown;
  closeEvidence: unknown;
}

export interface ComparisonLedgerCandidate {
  strategy: string;
  externalTradeId: string;
  openedAt: Date | string;
  closedAt: Date | string;
  initialCapital: string | number;
  netPnl: string | number;
  riskAmount: string | number;
  fees: string | number;
  slippage: string | number;
}

export type DemoTradeMappingResult =
  | { state: "INCLUDED"; externalTradeId: string; trade: ComparisonTrade }
  | { state: "EXCLUDED"; externalTradeId: string; reason: string };

export class StrategyComparisonStore {
  async append(input: InsertStrategyComparisonTrade): Promise<boolean> {
    const rows = await db.insert(strategyComparisonTradesTable)
      .values(input)
      .onConflictDoNothing()
      .returning({ externalTradeId: strategyComparisonTradesTable.externalTradeId });
    return rows.length === 1;
  }

  async list(
    userId: string,
    experimentId = DEFAULT_EXPERIMENT_ID,
  ): Promise<ComparisonTrade[]> {
    return (await this.listWithAudit(userId, experimentId)).trades;
  }

  /**
   * Read-only merge of the legacy comparison ledger and verified, closed DEMO
   * Berto round trips. It never backfills or mutates either source table.
   */
  async listWithAudit(
    userId: string,
    experimentId = DEFAULT_EXPERIMENT_ID,
    initialCapital = configuredInitialCapital(),
  ): Promise<ComparisonLedgerRead> {
    if (!nonEmpty(userId) || !nonEmpty(experimentId) || !positive(initialCapital)) {
      throw new Error("Comparison user, experiment and capital scope must be explicit.");
    }

    const [comparisonRows, demoRows] = await Promise.all([
      db.select()
        .from(strategyComparisonTradesTable)
        .where(and(
          eq(strategyComparisonTradesTable.userId, userId),
          eq(strategyComparisonTradesTable.experimentId, experimentId),
        ))
        .orderBy(asc(strategyComparisonTradesTable.closedAt)),
      db.select()
        .from(strategyDemoVirtualTradesTable)
        .where(and(
          eq(strategyDemoVirtualTradesTable.userId, userId),
          eq(strategyDemoVirtualTradesTable.strategyId, "BERTO_GOLDEN_SETUP"),
        ))
        .orderBy(asc(strategyDemoVirtualTradesTable.closedAt)),
    ]);

    return mergeComparisonLedgerRows(
      comparisonRows,
      demoRows,
      userId,
      experimentId,
      initialCapital,
    );
  }
}

export function mergeComparisonLedgerRows(
  comparisonRows: ComparisonLedgerCandidate[],
  demoRows: DemoVirtualTradeCandidate[],
  userId: string,
  experimentId: string,
  initialCapital: number,
): ComparisonLedgerRead {
  const audit: ComparisonMeasurementAudit = {
    includedComparisonRows: 0,
    includedDemoRows: 0,
    excluded: [],
  };
  const bertoDemo = new Map<string, ComparisonTrade>();
  for (const row of demoRows) {
    const mapped = mapVerifiedDemoTrade(userId, experimentId, row, initialCapital);
    if (mapped.state === "EXCLUDED") {
      audit.excluded.push({
        strategy: row.strategyId,
        externalTradeId: mapped.externalTradeId,
        source: "demo",
        reason: mapped.reason,
      });
    } else if (bertoDemo.has(mapped.externalTradeId)) {
      audit.excluded.push({
        strategy: row.strategyId,
        externalTradeId: mapped.externalTradeId,
        source: "demo",
        reason: "DUPLICATE_DEMO_SIGNAL",
      });
    } else {
      bertoDemo.set(mapped.externalTradeId, mapped.trade);
    }
  }

  const trades: ComparisonTrade[] = [];
  for (const row of comparisonRows) {
    if (row.strategy === "BERTO_GOLDEN_SETUP") {
      audit.excluded.push({
        strategy: row.strategy,
        externalTradeId: row.externalTradeId,
        source: "comparison",
        reason: bertoDemo.has(row.externalTradeId)
          ? "DUPLICATE_OF_VERIFIED_DEMO_LEDGER_ROW"
          : "LEGACY_BERTO_ROW_MISSING_VERIFIED_CLOSE_MEASUREMENT",
      });
      continue;
    }
    if (row.strategy !== "FIVE_BRAINS_STRATEGY") {
      audit.excluded.push({
        strategy: row.strategy,
        externalTradeId: row.externalTradeId,
        source: "comparison",
        reason: "UNKNOWN_STRATEGY",
      });
      continue;
    }

    const mapped = mapComparisonRow(row, initialCapital);
    if (mapped.state === "EXCLUDED") {
      audit.excluded.push({
        strategy: row.strategy,
        externalTradeId: row.externalTradeId,
        source: "comparison",
        reason: mapped.reason,
      });
      continue;
    }
    trades.push(mapped.trade);
    audit.includedComparisonRows += 1;
  }

  for (const trade of bertoDemo.values()) {
    // The verified DEMO ledger is canonical; any comparison import with the
    // same stable ID is suppressed, never double-counted.
    trades.push(trade);
    audit.includedDemoRows += 1;
  }

  trades.sort((left, right) => Date.parse(left.closedAt) - Date.parse(right.closedAt));
  return { trades, audit };
}

function mapComparisonRow(
  row: ComparisonLedgerCandidate,
  initialCapital: number,
): { state: "INCLUDED"; trade: ComparisonTrade } | { state: "EXCLUDED"; reason: string } {
  const capital = numeric(row.initialCapital);
  if (!sameCapital(capital, initialCapital)) {
    return { state: "EXCLUDED", reason: "INITIAL_CAPITAL_MISMATCH" };
  }
  const closedAt = timestamp(row.closedAt);
  const openedAt = timestamp(row.openedAt);
  if (!closedAt || !openedAt || closedAt < openedAt) {
    return { state: "EXCLUDED", reason: "INVALID_OR_OPEN_TRADE" };
  }
  return {
    state: "INCLUDED",
    trade: {
      strategy: "FIVE_BRAINS_STRATEGY",
      openedAt: openedAt.toISOString(),
      closedAt: closedAt.toISOString(),
      initialCapital: capital,
      netPnl: numeric(row.netPnl),
      riskAmount: numeric(row.riskAmount),
      fees: numeric(row.fees),
      slippage: numeric(row.slippage),
    },
  };
}

export function mapVerifiedDemoTrade(
  expectedUserId: string,
  expectedExperimentId: string,
  row: DemoVirtualTradeCandidate,
  expectedInitialCapital: number,
): DemoTradeMappingResult {
  const externalTradeId = stableDemoExternalTradeId(expectedUserId, row.strategyId, row.signalKey);
  const exclude = (reason: string): DemoTradeMappingResult => ({
    state: "EXCLUDED",
    externalTradeId,
    reason,
  });
  if (row.userId !== expectedUserId) return exclude("USER_SCOPE_MISMATCH");
  if (row.strategyId !== "BERTO_GOLDEN_SETUP") return exclude("STRATEGY_SCOPE_MISMATCH");
  if (row.symbol !== "US500") return exclude("EXECUTION_SYMBOL_MISMATCH");
  if (!isRecord(row.closeEvidence) || !isRecord(row.openEvidence)) {
    return exclude("MISSING_OPEN_OR_CLOSE_EVIDENCE");
  }
  const open = readVerifiedQuote(row.openEvidence, row.accountId, row.symbol);
  const close = readVerifiedQuote(row.closeEvidence, row.accountId, row.symbol);
  if (!open) return exclude("INVALID_OPEN_EXECUTION_EVIDENCE");
  if (!close) return exclude("INVALID_CLOSE_EXECUTION_EVIDENCE");

  const evidenceMeasurement = row.closeEvidence["measurement"];
  if (!isRecord(evidenceMeasurement)) return exclude("MISSING_CLOSE_MEASUREMENT");
  const measurement = evidenceMeasurement;
  if (measurement["verified"] !== true || measurement["closureVerified"] !== true) {
    return exclude("CLOSE_OR_CLOSURE_NOT_VERIFIED");
  }
  if (measurement["experimentId"] !== expectedExperimentId) return exclude("EXPERIMENT_SCOPE_MISMATCH");
  if (measurement["currency"] !== "USD") return exclude("UNSUPPORTED_PNL_CURRENCY");
  if (!positive(expectedInitialCapital)) return exclude("INVALID_COMPARISON_BASELINE");
  const capital = finite(measurement["initialCapital"]);
  if (capital === undefined || !sameCapital(capital, expectedInitialCapital)) {
    return exclude("INITIAL_CAPITAL_MISMATCH");
  }
  const balanceAtSizing = finite(measurement["accountBalanceAtSizing"]);
  if (balanceAtSizing === undefined || balanceAtSizing <= 0) {
    return exclude("INVALID_SIZING_BALANCE");
  }
  const riskAmount = finite(measurement["riskAmount"]);
  if (riskAmount === undefined || riskAmount <= 0) return exclude("INVALID_RISK_AMOUNT");
  const pointValuePerUnit = finite(measurement["pointValuePerUnit"]);
  if (pointValuePerUnit === undefined || pointValuePerUnit <= 0) return exclude("INVALID_POINT_VALUE");
  const riskPercent = finite(measurement["riskPercent"]);
  const fixedLots = finite(measurement["fixedLots"]);
  const maximumLots = finite(measurement["maximumLots"]);
  const minimumLot = finite(measurement["minimumLot"]);
  const stopPoints = finite(measurement["stopPoints"]);
  if (riskPercent === undefined || riskPercent < 0 || riskPercent > BERTO_RULES.riskPerTradePct
    || fixedLots === undefined || fixedLots <= 0
    || maximumLots === undefined || maximumLots <= 0 || maximumLots > BERTO_RULES.maximumLots
    || minimumLot === undefined || minimumLot <= 0
    || stopPoints === undefined || stopPoints <= 0) {
    return exclude("INVALID_BERTO_SIZING_METADATA");
  }
  const initialStopPrice = finite(measurement["initialStopPrice"]);
  if (initialStopPrice === undefined || initialStopPrice <= 0) {
    return exclude("INVALID_INITIAL_STOP_PRICE");
  }
  if (!nonEmpty(measurement["evidence"])) return exclude("MISSING_CLOSURE_EVIDENCE");
  const exitReason = measurement["exitReason"];
  if (!["STOP_LOSS", "TRAILING_STOP", "TAKE_PROFIT", "FORCED_SESSION_EXIT"].includes(String(exitReason))) {
    return exclude("UNSUPPORTED_EXIT_REASON");
  }

  const side = row.side === "BUY" ? "BUY" : row.side === "SELL" ? "SELL" : undefined;
  const quantity = finite(row.quantity);
  const openedAt = timestamp(row.openedAt);
  const closedAt = timestamp(row.closedAt);
  const openPrice = finite(row.openPrice);
  const closePrice = finite(row.closePrice);
  const persistedFees = finite(row.fees);
  const persistedSpread = finite(row.spread);
  const persistedSlippage = finite(row.slippage);
  const persistedPnl = finite(row.netPnl);
  if (!side || quantity === undefined || quantity <= 0
    || quantity > maximumLots + 1e-8
    || quantity < minimumLot - 1e-8
    || !openedAt || !closedAt || closedAt <= openedAt
    || openPrice === undefined || closePrice === undefined || openPrice <= 0 || closePrice <= 0
    || persistedFees === undefined || persistedFees < 0
    || persistedSpread === undefined || persistedSpread < 0
    || persistedSlippage === undefined || persistedSlippage < 0
    || persistedPnl === undefined) {
    if (quantity !== undefined && quantity > maximumLots + 1e-8) {
      return exclude("QUANTITY_EXCEEDS_MAXIMUM_LOTS");
    }
    return exclude("INVALID_OR_OPEN_DEMO_TRADE");
  }
  if (open.observedAt > openedAt.getTime() || openedAt.getTime() - open.observedAt > 5_000
    || close.observedAt > closedAt.getTime() || closedAt.getTime() - close.observedAt > 5_000) {
    return exclude("QUOTE_TIMESTAMP_OUTSIDE_FILL_WINDOW");
  }
  const openFill = side === "BUY" ? open.ask + open.slippage : open.bid - open.slippage;
  const closeFill = side === "BUY" ? close.bid - close.slippage : close.ask + close.slippage;
  if (!samePrice(openPrice, openFill) || !samePrice(closePrice, closeFill)) {
    return exclude("FILL_PRICE_DOES_NOT_MATCH_EXECUTION_EVIDENCE");
  }
  const stopDirectionValid = side === "BUY"
    ? initialStopPrice < openFill
    : initialStopPrice > openFill;
  if (!stopDirectionValid) return exclude("INVALID_INITIAL_STOP_DIRECTION");
  const stopDistance = Math.abs(openFill - initialStopPrice);
  const inferredEntryStop = side === "BUY"
    ? initialStopPrice + stopPoints
    : initialStopPrice - stopPoints;
  const actualChasePoints = side === "BUY"
    ? openFill - inferredEntryStop
    : inferredEntryStop - openFill;
  if (actualChasePoints < -1e-8
    || actualChasePoints > BERTO_RULES.maximumChasePoints + 1e-8) {
    return exclude("INITIAL_STOP_DOES_NOT_MATCH_BERTO_RULE");
  }
  const verifiedRiskAmount = stopDistance * quantity * pointValuePerUnit;
  if (!Number.isFinite(verifiedRiskAmount)
    || !samePnl(riskAmount, verifiedRiskAmount)) {
    return exclude("INITIAL_RISK_DOES_NOT_MATCH_STOP");
  }
  if (riskPercent === 0) {
    if (quantity > fixedLots + 1e-8) return exclude("FIXED_LOTS_EXCEEDED");
  } else {
    const maximumRisk = balanceAtSizing * riskPercent / 100;
    const sizingRiskAmount = quantity * Math.max(
      (stopPoints + open.spread) * pointValuePerUnit,
      stopDistance * pointValuePerUnit,
    );
    const minimumLotOverride = Math.abs(quantity - minimumLot) <= 1e-8
      && sizingRiskAmount <= 2 * maximumRisk + Math.max(1e-8, maximumRisk * 1e-8);
    if (!Number.isFinite(maximumRisk)
      || sizingRiskAmount > maximumRisk + Math.max(1e-8, maximumRisk * 1e-8)
        && !minimumLotOverride) {
      return exclude("INITIAL_RISK_EXCEEDS_CAP");
    }
  }
  const fees = open.fees + close.fees;
  const slippagePoints = open.slippage + close.slippage;
  const quotedSpreadPoints = open.spread + close.spread;
  if (!samePrice(persistedFees, fees)
    || !samePrice(persistedSlippage, slippagePoints)
    || !samePrice(persistedSpread, quotedSpreadPoints)) {
    return exclude("PERSISTED_COSTS_DO_NOT_MATCH_EXECUTION_EVIDENCE");
  }
  const sign = side === "BUY" ? 1 : -1;
  const expectedPnl = (closePrice - openPrice) * sign * quantity * pointValuePerUnit - fees;
  if (!samePnl(persistedPnl, expectedPnl)) return exclude("PNL_DOES_NOT_MATCH_VERIFIED_FILLS_AND_COSTS");
  const slippageCost = slippagePoints * quantity * pointValuePerUnit;
  // Each executable fill differs from midpoint by half the quoted spread.
  const spreadPoints = quotedSpreadPoints / 2;
  const spreadCost = spreadPoints * quantity * pointValuePerUnit;
  if (![expectedPnl, slippageCost, spreadCost].every(Number.isFinite)) {
    return exclude("NON_FINITE_DERIVED_MEASUREMENT");
  }
  return {
    state: "INCLUDED",
    externalTradeId,
    trade: {
      strategy: "BERTO_GOLDEN_SETUP",
      openedAt: openedAt.toISOString(),
      closedAt: closedAt.toISOString(),
      initialCapital: Number(capital.toFixed(2)),
      netPnl: Number(expectedPnl.toFixed(8)),
      riskAmount: Number(verifiedRiskAmount.toFixed(8)),
      fees,
      slippage: Number(slippageCost.toFixed(8)),
      spreadCosts: Number(spreadCost.toFixed(8)),
    },
  };
}

export function stableDemoExternalTradeId(
  userId: string,
  strategyId: string,
  signalKey: string,
): string {
  return `demo-v1:${encodeURIComponent(userId)}:${encodeURIComponent(strategyId)}:${encodeURIComponent(signalKey)}`;
}

interface ReadVerifiedQuote {
  bid: number;
  ask: number;
  spread: number;
  slippage: number;
  fees: number;
  observedAt: number;
}

function readVerifiedQuote(
  value: Record<string, unknown>,
  accountId: string,
  symbol: string,
): ReadVerifiedQuote | undefined {
  if (value["accountId"] !== accountId || value["symbol"] !== symbol) return undefined;
  const bid = finite(value["bid"]);
  const ask = finite(value["ask"]);
  const spread = finite(value["spread"]);
  const slippage = finite(value["slippage"]);
  const fees = finite(value["fees"]);
  const observedAt = timestamp(value["observedAt"]);
  const provenance = isRecord(value["provenance"]) ? value["provenance"] : undefined;
  if (bid === undefined || ask === undefined || spread === undefined
    || slippage === undefined || fees === undefined || observedAt === undefined
    || bid <= 0 || ask < bid || spread < 0 || slippage < 0 || fees < 0
    || !samePrice(ask - bid, spread)
    || !provenance || provenance["verified"] !== true
    || !nonEmpty(provenance["source"]) || !nonEmpty(provenance["provider"])
    || !nonEmpty(provenance["evidence"])
    || typeof provenance["sourceId"] !== "string"
    || !provenance["sourceId"].startsWith(`${accountId}:${symbol}:`)) {
    return undefined;
  }
  return { bid, ask, spread, slippage, fees, observedAt: observedAt.getTime() };
}

function timestamp(value: unknown): Date | undefined {
  const parsed = value instanceof Date
    ? new Date(value.getTime())
    : typeof value === "string" ? new Date(value) : undefined;
  return parsed && Number.isFinite(parsed.getTime()) ? parsed : undefined;
}

function finite(value: unknown): number | undefined {
  const parsed = typeof value === "number" || typeof value === "string"
    ? Number(value)
    : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function numeric(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error("Invalid comparison ledger value.");
  return parsed;
}

function sameCapital(left: number, right: number): boolean {
  return Math.round(left * 100) === Math.round(right * 100);
}

function samePrice(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(1e-8, Math.abs(right) * 1e-8);
}

function samePnl(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(1e-7, Math.abs(right) * 1e-8);
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configuredInitialCapital(): number {
  const configured = Number(process.env["STRATEGY_LAB_INITIAL_CAPITAL"]);
  return Number.isFinite(configured) && configured > 0 ? configured : 5_000;
}

export const strategyComparisonStore = new StrategyComparisonStore();
