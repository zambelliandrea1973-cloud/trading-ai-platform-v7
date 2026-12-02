import { and, desc, eq, gte, lte } from "drizzle-orm";
import { db, bertoSimulationTradesTable, bertoSimulationsTable } from "@workspace/db";
import type { RuleOutcome, RuleStats } from "./adaptive-paper-learning";
import { evaluateRules } from "./adaptive-paper-learning";

type RecordLike = Record<string, unknown>;
const record = (value: unknown): value is RecordLike =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const rules = new Set(["RESPINTA", "REVERSAL", "ROTTURA15"]);

export type Berto11LearningEvidence = {
  outcomes: RuleOutcome[];
  excluded: number;
  stats: RuleStats[];
  riskMultiplier: 0.5 | 1;
  phase: "COLLECTING" | "REDUCED" | "UNCHANGED";
};

/** Only complete, closed BERTO11 groups with native MT4/DEMO provenance can train PAPER consumers. */
export async function loadBerto11LearningEvidence(userId: string, asOf: string): Promise<Berto11LearningEvidence> {
  const end = new Date(asOf);
  if (!Number.isFinite(end.getTime())) throw new Error("Orario di apprendimento BERTO11 non valido.");
  const start = new Date(end.getTime() - 90 * 86_400_000);
  const [portfolio] = await db.select().from(bertoSimulationsTable).where(and(
    eq(bertoSimulationsTable.userId, userId),
    eq(bertoSimulationsTable.strategyId, "BERTO_VARIANT_11"),
  ));
  if (!portfolio) return { outcomes: [], excluded: 0, stats: [], riskMultiplier: 1, phase: "COLLECTING" };
  const state = record(portfolio.state) ? portfolio.state : {};
  const activeGroups = new Set(Array.isArray(state.positions)
    ? state.positions.flatMap(value => record(value) && typeof value.group === "string" ? [value.group] : [])
    : []);
  const rows = await db.select().from(bertoSimulationTradesTable).where(and(
    eq(bertoSimulationTradesTable.userId, userId),
    eq(bertoSimulationTradesTable.strategyId, "BERTO_VARIANT_11"),
    gte(bertoSimulationTradesTable.closedAt, start),
    lte(bertoSimulationTradesTable.closedAt, end),
  )).orderBy(desc(bertoSimulationTradesTable.closedAt)).limit(5001);
  const groups = new Map<string, {
    group: string; rule: string; side: "buy" | "sell"; openedAt: string; closedAt: string;
    netProfit: number; riskAmount: number; invalid: boolean;
  }>();
  const invalidGroups = new Set<string>();
  let excluded = rows.length > 5000 ? rows.length - 5000 : 0;
  for (const row of rows.slice(0, 5000)) {
    const trade = record(row.evidence) ? row.evidence : {};
    const source = record(trade.sourceEvidence) ? trade.sourceEvidence : {};
    const group = typeof trade.group === "string" ? trade.group : "";
    const rule = typeof trade.strategyRule === "string" ? trade.strategyRule : "";
    const openedAt = typeof trade.openedAt === "string" ? trade.openedAt : "";
    const closedAt = typeof trade.closedAt === "string" ? trade.closedAt : "";
    const valid = group.startsWith("B11:") && rules.has(rule) && trade.strategyVersion === "1.24";
    const validSide = trade.side === "buy" || trade.side === "sell";
    const provenanceValid = source.terminal === "MT4" && source.environment === "DEMO" &&
      source.dataType === "MT4_NATIVE_RATES_AND_EXECUTABLE_QUOTE" &&
      source.marketSymbol === "US500" && typeof source.brokerSymbol === "string" &&
      source.brokerSymbol.length > 0 && typeof source.accountFingerprint === "string" &&
      source.accountFingerprint.length >= 8 && typeof source.qqqProvider === "string" &&
      source.qqqProvider.length > 0 && typeof source.qqqSessionDate === "string" &&
      Number.isFinite(Date.parse(source.quoteAt as string));
    if (!valid || !validSide || !provenanceValid || !finite(trade.netProfit) ||
      !finite(trade.riskAmount) || trade.riskAmount <= 0 ||
      !Number.isFinite(Date.parse(openedAt)) || !Number.isFinite(Date.parse(closedAt)) ||
      Date.parse(closedAt) <= Date.parse(openedAt) || Date.parse(closedAt) !== row.closedAt.getTime()) {
      if (group.startsWith("B11:")) invalidGroups.add(group);
      excluded++;
      continue;
    }
    const key = `${group}:${rule}`;
    const prior = groups.get(key);
    if (activeGroups.has(group)) {
      invalidGroups.add(group);
      if (prior) prior.invalid = true;
      else groups.set(key, { group, rule, side: trade.side as "buy" | "sell", openedAt, closedAt,
        netProfit: 0, riskAmount: 0, invalid: true });
      excluded++;
      continue;
    }
    const item = prior ?? { group, rule, side: trade.side as "buy" | "sell", openedAt, closedAt,
      netProfit: 0, riskAmount: 0, invalid: false };
    if (item.side !== trade.side) item.invalid = true;
    if (Date.parse(openedAt) < Date.parse(item.openedAt)) item.openedAt = openedAt;
    if (Date.parse(closedAt) > Date.parse(item.closedAt)) item.closedAt = closedAt;
    item.netProfit += trade.netProfit;
    item.riskAmount += trade.riskAmount;
    groups.set(key, item);
  }
  const outcomes: RuleOutcome[] = [...groups.entries()].flatMap(([key, group]) =>
    !group.invalid && !invalidGroups.has(group.group) && group.riskAmount > 0 ? [{
      id: `berto11:${key}`,
      rule: `BERTO_VARIANT_11:${group.rule}`,
      symbol: "US500",
      side: group.side,
      openedAt: group.openedAt,
      closedAt: group.closedAt,
      r: group.netProfit / group.riskAmount,
      kind: "RECORDED_PAPER" as const,
    }] : []);
  const stats = evaluateRules(outcomes, asOf);
  const tested = stats.filter(item => item.eligible && item.testMeanR !== null);
  const riskMultiplier: 0.5 | 1 = tested.some(item =>
    (item.testMeanR ?? 0) <= 0 || (item.lowerBoundR ?? 0) <= 0) ? 0.5 : 1;
  return { outcomes, excluded, stats, riskMultiplier,
    phase: !tested.length ? "COLLECTING" : riskMultiplier < 1 ? "REDUCED" : "UNCHANGED" };
}
