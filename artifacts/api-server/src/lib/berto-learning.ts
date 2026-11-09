import { and, desc, eq, gte, lte } from "drizzle-orm";
import {
  bertoDemoOrdersTable,
  bertoDemoRunsTable,
  bertoSimulationTradesTable,
  bertoSimulationsTable,
  db,
} from "@workspace/db";
import type { BertoSimulationTrade } from "@workspace/api-zod";
import { hasCompleteClosureEvidence, nativeNetProfit, projectNativeFill } from "./berto-demo-report";
import { PAPER_IDS, type PaperId } from "./berto-paper-engine";
import { simulationMethod } from "./berto-simulation-service";
import type { MasterDecisionResult } from "./masterDecisionEngine";

export type BertoLearningSource = "BERTO_1_DEMO" | "BERTO_2_10_PAPER";
type Direction = "BUY" | "SELL";

type ClosedOutcome = {
  strategyId: string;
  source: BertoLearningSource;
  symbol: string;
  side: Direction;
  netProfit: number;
  closedAt: string;
};

export type BertoLearningContext = {
  symbol: string;
  asOf: string;
  windowDays: number;
  eligibleTrades: number;
  excludedUnverifiedTrades: number;
  sources: Record<BertoLearningSource, { closedTrades: number; strategies: string[] }>;
  strategyOutcomes: Record<string, {
    closedTrades: number; wins: number; winRatePct: number | null; netProfit: number; lastClosedAt: string | null;
  }>;
  bySide: Record<Direction, {
    closedTrades: number;
    wins: number;
    winRatePct: number | null;
    strategyCount: number;
    sourceCounts: Record<BertoLearningSource, number>;
    readyForAdaptation: boolean;
  }>;
  lastClosedAt: string | null;
};

const WINDOW_DAYS = 90;
const MIN_SIDE_TRADES = 5;
const CONTEXT_CACHE_MS = 30_000;
const contextCache = new Map<string, { expiresAt: number; value: BertoLearningContext }>();
const normalizedSymbol = (value: unknown) =>
  typeof value === "string" ? value.trim().toUpperCase() : "";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const validDirection = (value: unknown): value is Direction =>
  value === "BUY" || value === "SELL";

function validPaperTrade(value: unknown): BertoSimulationTrade | undefined {
  if (!isRecord(value) || !validDirection(typeof value.side === "string" ? value.side.toUpperCase() : value.side)
    || typeof value.group !== "string" || !value.group
    || typeof value.closedAt !== "string" || !Number.isFinite(Date.parse(value.closedAt))
    || typeof value.netProfit !== "number" || !Number.isFinite(value.netProfit)) return undefined;
  return { ...value, side: String(value.side).toLowerCase() as "buy" | "sell" } as unknown as BertoSimulationTrade;
}

export async function loadBertoLearningContext(
  userId: string,
  symbol: string,
  asOf: string,
): Promise<BertoLearningContext> {
  const target = normalizedSymbol(symbol);
  const end = new Date(asOf);
  if (!target || !Number.isFinite(end.getTime())) throw new Error("Simbolo e orario di apprendimento non validi.");
  const cacheKey = `${userId}:${target}:${Math.floor(end.getTime() / CONTEXT_CACHE_MS)}`;
  const cached = contextCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.value);
  for (const [key, value] of contextCache) if (value.expiresAt <= Date.now()) contextCache.delete(key);
  const start = new Date(end.getTime() - WINDOW_DAYS * 24 * 60 * 60_000);
  const [mainRuns, nativeRows, simulationRows, paperRows] = await Promise.all([
    db.select().from(bertoDemoRunsTable).where(and(
      eq(bertoDemoRunsTable.userId, userId),
      eq(bertoDemoRunsTable.strategyId, "BERTO_GOLDEN_SETUP"),
    )),
    db.select().from(bertoDemoOrdersTable).where(and(
      eq(bertoDemoOrdersTable.userId, userId),
      eq(bertoDemoOrdersTable.strategyId, "BERTO_GOLDEN_SETUP"),
      eq(bertoDemoOrdersTable.status, "CLOSED"),
      gte(bertoDemoOrdersTable.updatedAt, start),
      lte(bertoDemoOrdersTable.updatedAt, end),
    )).orderBy(desc(bertoDemoOrdersTable.updatedAt)).limit(1000),
    db.select().from(bertoSimulationsTable).where(eq(bertoSimulationsTable.userId, userId)),
    db.select().from(bertoSimulationTradesTable).where(and(
      eq(bertoSimulationTradesTable.userId, userId),
      gte(bertoSimulationTradesTable.closedAt, start),
      lte(bertoSimulationTradesTable.closedAt, end),
    )).orderBy(desc(bertoSimulationTradesTable.closedAt)).limit(5000),
  ]);

  const mainAccountId = mainRuns[0]?.accountId;
  const outcomes: ClosedOutcome[] = [];
  let excludedUnverifiedTrades = 0;
  for (const row of nativeRows) {
    if (!mainAccountId || row.accountId !== mainAccountId) continue;
    const intent = isRecord(row.intent) ? row.intent : {};
    const side = typeof intent.side === "string" ? intent.side.toUpperCase() : "";
    const orderSymbol = normalizedSymbol(intent.brokerSymbol);
    try {
      const fills = Array.isArray(row.fills)
        ? (row.fills as Record<string, unknown>[]).map(projectNativeFill)
        : [];
      if (row.status !== "CLOSED" || !hasCompleteClosureEvidence(fills) || !validDirection(side)
        || orderSymbol !== target) {
        excludedUnverifiedTrades += 1;
        continue;
      }
      const closeFills = fills.filter(fill => fill.entry === 1 || fill.entry === 3);
      const closedAt = closeFills.map(fill => fill.at).sort().at(-1);
      if (!closedAt || Date.parse(closedAt) > end.getTime() || Date.parse(closedAt) < start.getTime()) {
        excludedUnverifiedTrades += 1;
        continue;
      }
      outcomes.push({
        strategyId: "BERTO_GOLDEN_SETUP",
        source: "BERTO_1_DEMO",
        symbol: orderSymbol,
        side,
        netProfit: nativeNetProfit(fills),
        closedAt,
      });
    } catch {
      excludedUnverifiedTrades += 1;
    }
  }

  const portfolioSymbols = new Map(simulationRows.map(row => [
    row.strategyId,
    normalizedSymbol(row.brokerSymbol) || normalizedSymbol(
      PAPER_IDS.includes(row.strategyId as PaperId) ? simulationMethod(row.strategyId as PaperId).symbol : "",
    ),
  ]));
  const groups = new Map<string, { strategyId: string; symbol: string; side: Direction; netProfit: number; closedAt: string }>();
  const invalidGroups = new Set<string>();
  for (const row of paperRows) {
    if (!PAPER_IDS.includes(row.strategyId as PaperId)) continue;
    const methodSymbol = normalizedSymbol(simulationMethod(row.strategyId as PaperId).symbol);
    const portfolioSymbol = portfolioSymbols.get(row.strategyId) || methodSymbol;
    if (target !== portfolioSymbol) continue;
    const evidence = validPaperTrade(row.evidence);
    if (!evidence || Date.parse(evidence.closedAt) > end.getTime()
      || normalizedSymbol(evidence.side) === "") {
      excludedUnverifiedTrades += 1;
      continue;
    }
    const side = evidence.side.toUpperCase() as Direction;
    const key = `${row.strategyId}:${evidence.group}`;
    if (invalidGroups.has(key)) continue;
    const prior = groups.get(key);
    if (prior && prior.side !== side) {
      groups.delete(key);
      invalidGroups.add(key);
      excludedUnverifiedTrades += 1;
      continue;
    }
    groups.set(key, {
      strategyId: row.strategyId,
      symbol: portfolioSymbol,
      side,
      netProfit: (prior?.netProfit ?? 0) + evidence.netProfit,
      closedAt: !prior || Date.parse(evidence.closedAt) > Date.parse(prior.closedAt) ? evidence.closedAt : prior.closedAt,
    });
  }
  for (const trade of groups.values()) outcomes.push({ ...trade, source: "BERTO_2_10_PAPER" });

  const bySide = {} as BertoLearningContext["bySide"];
  for (const side of ["BUY", "SELL"] as const) {
    const rows = outcomes.filter(row => row.side === side);
    const strategies = new Set(rows.map(row => row.strategyId));
    const sourceCounts: BertoLearningContext["bySide"][Direction]["sourceCounts"] = {
      BERTO_1_DEMO: rows.filter(row => row.source === "BERTO_1_DEMO").length,
      BERTO_2_10_PAPER: rows.filter(row => row.source === "BERTO_2_10_PAPER").length,
    };
    const wins = rows.filter(row => row.netProfit > 0).length;
    bySide[side] = {
      closedTrades: rows.length,
      wins,
      winRatePct: rows.length ? Number((wins / rows.length * 100).toFixed(1)) : null,
      strategyCount: strategies.size,
      sourceCounts,
      readyForAdaptation: rows.length >= MIN_SIDE_TRADES,
    };
  }

  const sourceRows = (source: BertoLearningSource) => outcomes.filter(row => row.source === source);
  const native = sourceRows("BERTO_1_DEMO");
  const paper = sourceRows("BERTO_2_10_PAPER");
  const strategyOutcomes: BertoLearningContext["strategyOutcomes"] = {};
  for (const row of outcomes) {
    const current = strategyOutcomes[row.strategyId] ?? {
      closedTrades: 0, wins: 0, winRatePct: null, netProfit: 0, lastClosedAt: null,
    };
    current.closedTrades++;
    if (row.netProfit > 0) current.wins++;
    current.netProfit += row.netProfit;
    if (!current.lastClosedAt || Date.parse(row.closedAt) > Date.parse(current.lastClosedAt)) current.lastClosedAt = row.closedAt;
    current.winRatePct = Number((current.wins / current.closedTrades * 100).toFixed(1));
    strategyOutcomes[row.strategyId] = current;
  }
  const context: BertoLearningContext = {
    symbol,
    asOf,
    windowDays: WINDOW_DAYS,
    eligibleTrades: outcomes.length,
    excludedUnverifiedTrades,
    sources: {
      BERTO_1_DEMO: { closedTrades: native.length, strategies: [...new Set(native.map(row => row.strategyId))] },
      BERTO_2_10_PAPER: { closedTrades: paper.length, strategies: [...new Set(paper.map(row => row.strategyId))] },
    },
    strategyOutcomes,
    bySide,
    lastClosedAt: outcomes.map(row => row.closedAt).sort().at(-1) ?? null,
  };
  contextCache.set(cacheKey, { expiresAt: Date.now() + CONTEXT_CACHE_MS, value: context });
  return structuredClone(context);
}

export function adaptFiveBrainsProposal(
  baseline: MasterDecisionResult,
  context: BertoLearningContext,
): { proposal: MasterDecisionResult; adaptation: Record<string, unknown> } {
  const originalDecision = baseline.decision;
  const side = originalDecision === "BUY" || originalDecision === "SELL" ? originalDecision : null;
  const history = side ? context.bySide[side] : undefined;
  const ready = !!history?.readyForAdaptation;
  const winRate = ready ? history.winRatePct! / 100 : 0.5;
  const sampleConfidence = ready ? Math.min(1, history.closedTrades / 20) : 0;
  const directionalDelta = ready
    ? Number(((winRate - 0.5) * 12 * sampleConfidence).toFixed(2))
    : 0;
  const scoreDelta = side === "BUY" ? directionalDelta : side === "SELL" ? -directionalDelta : 0;
  const finalScore = baseline.finalScore === null
    ? null
    : Math.max(0, Math.min(100, Number((baseline.finalScore + scoreDelta).toFixed(1))));
  const decision = originalDecision === "BUY" && (finalScore === null || finalScore < 66)
    || originalDecision === "SELL" && (finalScore === null || finalScore > 34)
    ? "WAIT"
    : originalDecision;
  const sizeMultiplier = decision === "WAIT" ? 0
    : Number((baseline.sizeMultiplier * Math.max(0.8, Math.min(1, 1 + Math.min(0, scoreDelta) / 100))).toFixed(2));
  const proposal: MasterDecisionResult = {
    ...baseline,
    finalScore,
    decision,
    sizeMultiplier,
    rationale: ready && scoreDelta !== 0
      ? `${baseline.rationale} Adattamento limitato ai risultati chiusi BERTO dello stesso simbolo e lato.`
      : baseline.rationale,
  };
  return {
    proposal,
    adaptation: {
      applied: ready && scoreDelta !== 0,
      source: "BERTO_1_DEMO_AND_BERTO_2_10_PAPER",
      symbol: context.symbol,
      asOf: context.asOf,
      windowDays: context.windowDays,
      sampleSize: history?.closedTrades ?? 0,
      minimumSampleSize: MIN_SIDE_TRADES,
      side,
      winRatePct: history?.winRatePct ?? null,
      baselineDecision: originalDecision,
      baselineScore: baseline.finalScore,
      adjustedDecision: decision,
      adjustedScore: finalScore,
      scoreDelta,
      sourceCounts: history?.sourceCounts ?? { BERTO_1_DEMO: 0, BERTO_2_10_PAPER: 0 },
      sourceSummary: context.sources,
      excludedUnverifiedTrades: context.excludedUnverifiedTrades,
      lastClosedAt: context.lastClosedAt,
      note: ready
        ? "Prestazioni valutate solo su trade chiusi prima della decisione, dello stesso simbolo e lato; BERTO conserva le proprie regole."
        : `Adattamento non applicato: servono almeno ${MIN_SIDE_TRADES} chiusure verificate dello stesso simbolo e lato.`,
    },
  };
}
