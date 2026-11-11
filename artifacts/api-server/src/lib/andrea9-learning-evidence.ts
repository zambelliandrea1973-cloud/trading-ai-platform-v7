import { and, eq, gte, lte, desc } from "drizzle-orm";
import { db, bertoSimulationsTable as portfolios, bertoSimulationTradesTable as trades,
  bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders } from "@workspace/db";
import { hasCompleteClosureEvidence, projectNativeFill, nativeNetProfit } from "./berto-demo-report";
import { PAPER_IDS } from "./berto-paper-engine";
import type { RuleOutcome } from "./adaptive-paper-learning";
import type { Andrea9Learning } from "./andrea9-learning";

const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const symbols: Record<string, string> = { US500: "US500", USTECH: "NASDAQ", NASDAQ: "NASDAQ" };
const ruleName = (strategy: string, group: string) => strategy === "BERTO_VARIANT_10"
  ? `${strategy}:${group.endsWith(":REV") ? "REVERSAL" : group.startsWith("B10:RS:") ? "RESPINTA"
    : group.startsWith("B10:RR:") ? "ROTTURA15" : "UNCLASSIFIED"}` : strategy;
export type Evidence = { outcomes: RuleOutcome[]; excluded: number; truncated: boolean; sources: Andrea9Learning["sources"] };
const cache = new Map<string, { until: number; data: Evidence }>();

type PnlPath = { openedAt: string; closedAt: string; netProfit: number; history: unknown };
type MovementEvidence = NonNullable<RuleOutcome["movement"]>;

function observedMovement(paths: PnlPath[], risk: number, finalProfit: number): MovementEvidence | undefined {
  if (!paths.length || risk <= 0) return undefined;
  const parsed = paths.map(path => {
    if (!Array.isArray(path.history)) return null;
    const points = path.history.flatMap((value) => {
      const point = record(value);
      return typeof point.at === "string" && Number.isFinite(Date.parse(point.at)) &&
        number(point.netProfit) ? [{ at: Date.parse(point.at), netProfit: point.netProfit }] : [];
    }).sort((a, b) => a.at - b.at);
    const opened = Date.parse(path.openedAt), closed = Date.parse(path.closedAt);
    if (points.length < 2 || !Number.isFinite(opened) || !Number.isFinite(closed) ||
      points.some(point => point.at < opened || point.at > closed) ||
      points[0]!.at !== opened || points.at(-1)!.at !== closed ||
      Math.abs(points[0]!.netProfit) > 0.02 ||
      Math.abs(points.at(-1)!.netProfit - path.netProfit) > 0.02) return null;
    const unique = [...new Map(points.map(point => [point.at, point])).values()];
    return { opened, closed, netProfit: path.netProfit, points: unique };
  });
  if (parsed.some(path => !path)) return undefined;
  const legs = parsed as NonNullable<(typeof parsed)[number]>[];
  const timeline = [...new Set(legs.flatMap(path =>
    [path.opened, path.closed, ...path.points.map(point => point.at)]))].sort((a, b) => a - b);
  const values = timeline.map(at => legs.reduce((sum, leg) => {
    if (at < leg.opened) return sum;
    if (at >= leg.closed) return sum + leg.netProfit;
    const point = [...leg.points].reverse().find(candidate => candidate.at <= at);
    return sum + (point?.netProfit ?? 0);
  }, 0));
  if (!values.length || Math.abs(values.at(-1)! - finalProfit) > 0.02) return undefined;
  let peak = 0, giveback = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    giveback = Math.max(giveback, peak - value);
  }
  const round = (value: number) => Number(value.toFixed(4));
  return {
    samples: timeline.length,
    maxFavorableR: round(Math.max(0, ...values) / risk),
    maxAdverseR: round(Math.min(0, ...values) / risk),
    maxGivebackR: round(giveback / risk),
  };
}

/** No open P&L, partial groups, other owner/account, or fabricated risk normalization. */
export function paperEvidence(input: {
  rows: { id: string; strategyId: string; evidence: unknown }[];
  active: { strategyId: string; brokerSymbol: string | null; state: unknown }[];
}, asOf: string): Evidence {
  const outcomes: RuleOutcome[] = [];
  let excluded = 0;
  const sources = input.active.map(s => ({ strategyId: s.strategyId, symbol: s.brokerSymbol ?? "UNKNOWN", observations: 0 }));
  const groups = new Map<string, { strategy: string; symbol: string; side: "buy" | "sell"; opened: string;
    closed: string; pnl: number; risk: number; count: number; invalid: boolean; group: string; paths: PnlPath[] }>();
  for (const row of input.rows) {
    const p = input.active.find(p => p.strategyId === row.strategyId);
    if (!p) continue;
    const t = record(row.evidence), group = typeof t.group === "string" ? t.group : "";
    const key = `${row.strategyId}:${group}`;
    const opened = typeof t.openedAt === "string" ? t.openedAt : "";
    const closed = typeof t.closedAt === "string" ? t.closedAt : "";
    const valid = group && number(t.netProfit) && number(t.riskAmount) && t.riskAmount > 0 &&
      (t.side === "buy" || t.side === "sell") && Number.isFinite(Date.parse(opened)) &&
      Date.parse(closed) > Date.parse(opened) && Date.parse(closed) <= Date.parse(asOf);
    const prior = groups.get(key);
    const stillOpen = Array.isArray(record(p.state).positions) &&
      (record(p.state).positions as unknown[]).some(v => record(v).group === group);
    if (!valid || stillOpen) {
      excluded++;
      if (prior) prior.invalid = true;
      else groups.set(key, { strategy: row.strategyId, symbol: p.brokerSymbol ?? "", side: "buy",
        opened, closed, pnl: 0, risk: 0, count: 0, invalid: true, group, paths: [] });
      continue;
    }
    const g = prior ?? { strategy: row.strategyId, symbol: p.brokerSymbol ?? "", side: t.side as "buy" | "sell",
      opened, closed, pnl: 0, risk: 0, count: 0, invalid: false, group, paths: [] };
    if (g.side !== t.side) g.invalid = true;
    g.opened = g.opened < opened ? g.opened : opened;
    g.closed = g.closed > closed ? g.closed : closed;
    g.pnl += t.netProfit as number; g.risk += t.riskAmount as number; g.count++;
    g.paths.push({ openedAt: opened, closedAt: closed, netProfit: t.netProfit as number, history: t.pnlHistory });
    groups.set(key, g);
  }
  for (const [id, g] of groups) {
    if (g.invalid || !g.risk) continue;
    const movement = observedMovement(g.paths, g.risk, g.pnl);
    outcomes.push({ id, rule: ruleName(g.strategy, g.group), symbol: symbols[g.symbol] ?? g.symbol,
      side: g.side, openedAt: g.opened, closedAt: g.closed, r: g.pnl / g.risk, kind: "RECORDED_PAPER",
      ...(movement ? { movement } : {}) });
    sources.find(s => s.strategyId === g.strategy)!.observations++;
  }
  return { outcomes, excluded, truncated: false, sources };
}

export async function loadAndrea9Evidence(scope: { userId: string; deviceId: string; accountId: string }, asOf: string): Promise<Evidence> {
  const key = JSON.stringify(scope);
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return structuredClone(cached.data);
  for (const [k, c] of cache) if (c.until <= Date.now()) cache.delete(k);
  const start = new Date(Date.parse(asOf) - 90 * 86400000), end = new Date(asOf);
  const [active, nativeRuns, closed, native] = await Promise.all([
    db.select().from(portfolios).where(and(eq(portfolios.userId, scope.userId),
      eq(portfolios.deviceId, scope.deviceId), eq(portfolios.accountId, scope.accountId), eq(portfolios.enabled, true))),
    db.select().from(runs).where(and(eq(runs.userId, scope.userId), eq(runs.deviceId, scope.deviceId),
      eq(runs.accountId, scope.accountId), eq(runs.enabled, true))),
    db.select().from(trades).where(and(eq(trades.userId, scope.userId), gte(trades.closedAt, start),
      lte(trades.closedAt, end))).orderBy(desc(trades.closedAt)).limit(5001),
    db.select().from(orders).where(and(eq(orders.userId, scope.userId), eq(orders.deviceId, scope.deviceId),
      eq(orders.accountId, scope.accountId), eq(orders.status, "CLOSED"), gte(orders.updatedAt, start),
      lte(orders.updatedAt, end))).orderBy(desc(orders.updatedAt)).limit(1001),
  ]);
  // PAPER ledgers lack an account column: use only trades after the current portfolio's source activation.
  const peers = active.filter(p => (PAPER_IDS as readonly string[]).includes(p.strategyId));
  const data = paperEvidence({ active: peers, rows: closed.filter(t =>
    peers.some(p => p.strategyId === t.strategyId && t.closedAt >= p.startedAt)) }, asOf);
  data.truncated = closed.length > 5000 || native.length > 1000;
  for (const run of nativeRuns) {
    const source = { strategyId: run.strategyId, symbol: String(record(run.state).brokerSymbol ?? "UNKNOWN"), observations: 0 };
    data.sources.push(source);
    for (const row of native.filter(r => r.strategyId === run.strategyId && r.createdAt >= run.activatedAt)) {
      try {
        const intent = record(row.intent);
        const fills = Array.isArray(row.fills) ? row.fills.map(v => projectNativeFill(record(v))) : [];
        const openedAt = fills.filter(f => f.entry === 0).map(f => f.at).sort()[0];
        const closedAt = fills.filter(f => f.entry === 1 || f.entry === 3).map(f => f.at).sort().at(-1);
        if (!hasCompleteClosureEvidence(fills) || !number(intent.riskBudget) || intent.riskBudget <= 0 ||
          !openedAt || !closedAt || closedAt > asOf || closedAt <= openedAt ||
          (intent.side !== "buy" && intent.side !== "sell") || typeof intent.brokerSymbol !== "string") {
          data.excluded++; continue;
        }
        data.outcomes.push({ id: row.id, rule: run.strategyId, symbol: symbols[intent.brokerSymbol] ?? intent.brokerSymbol,
          side: intent.side, openedAt, closedAt, r: nativeNetProfit(fills) / intent.riskBudget,
          kind: "RECORDED_DEMO" });
        source.symbol = intent.brokerSymbol; source.observations++;
      } catch { data.excluded++; }
    }
  }
  cache.set(key, { until: Date.now() + 30000, data: structuredClone(data) });
  return data;
}
