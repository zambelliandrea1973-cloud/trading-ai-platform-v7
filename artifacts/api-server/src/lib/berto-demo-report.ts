import { and, eq, desc } from "drizzle-orm";
import { db, bertoDemoRunsTable, bertoDemoOrdersTable } from "@workspace/db";
import { ReviewBertoDemoSessionResponse, type BertoDemoStatus, type BertoDemoFill } from "@workspace/api-zod";
import { readBotDataHealth } from "./bot-data-health";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { BERTO_MAIN_ID, type BertoProfileId } from "./berto-profiles";
import { bertoPositionMetrics } from "./berto-native-account";
import { allowedMt5HealthDiagnostic, MT5_HEALTH_MESSAGES } from "./broker/mt5-health-diagnostic";
import { bertoOrderOutcome } from "./berto-order-outcome";

export function projectNativeFill(value: Record<string, unknown>): BertoDemoFill {
  const number = (key: string) => {
    const result = Number(value[key]);
    if (value[key] == null || !Number.isFinite(result)) throw new Error("Invalid broker deal evidence.");
    return result;
  };
  const identity = (key: string) => {
    const result = String(value[key] ?? "");
    if (!/^\d+$/.test(result)) throw new Error("Invalid native deal identity.");
    return result;
  };
  return {
    ticket: identity("ticket"), orderId: identity("order"), positionId: identity("position_id"),
    entry: number("entry"), price: number("price"), volume: number("volume"),
    profit: number("profit"), commission: number("commission"), swap: number("swap"), fee: number("fee"),
    at: axiServerTimestampToUtc(new Date(number("time") * 1000).toISOString()),
  };
}

export const nativeNetProfit = (fills: BertoDemoFill[]) =>
  Number(fills.reduce((sum, fill) => sum + fill.profit + fill.commission + fill.swap + fill.fee, 0).toFixed(8));

export function hasCompleteClosureEvidence(fills: BertoDemoFill[]): boolean {
  if (!fills.length || fills.some(fill => fill.entry === 2)) return false;
  const entries = fills.filter(fill => fill.entry === 0).reduce((sum, fill) => sum + fill.volume, 0);
  const exits = fills.filter(fill => fill.entry === 1 || fill.entry === 3).reduce((sum, fill) => sum + fill.volume, 0);
  return entries > 0 && Math.abs(entries - exits) < 1e-8;
}

export function projectNativeOrder(row: typeof bertoDemoOrdersTable.$inferSelect) {
  const fills = (row.fills as Record<string, unknown>[]).map(projectNativeFill);
  const receipt = row.receipt && typeof row.receipt === "object" ? row.receipt as Record<string, unknown> : {};
  const rejection = row.status === "REJECTED" ? [
    typeof receipt.reason === "string" ? receipt.reason.slice(0, 500) : null,
    typeof receipt.retcode === "number" && Number.isFinite(receipt.retcode) ? `MT5 retcode: ${receipt.retcode}` : null,
  ].filter(Boolean).join(" · ") : "";
  return { id: row.id, accountId: row.accountId, status: row.status, level: row.level, brokerOrderId: row.brokerOrderId,
    outcomeKind: bertoOrderOutcome(row.status, typeof receipt.reason === "string" ? receipt.reason : row.error),
    positionId: row.positionId, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
     error: row.error ?? (rejection || null), fills, netProfit: row.status === "CLOSED" && hasCompleteClosureEvidence(fills) ? nativeNetProfit(fills) : null };
}

export async function getBertoDemoReport(userId: string, strategyId: BertoProfileId = BERTO_MAIN_ID): Promise<BertoDemoStatus> {
  const [run] = await db.select().from(bertoDemoRunsTable).where(and(eq(bertoDemoRunsTable.userId, userId),
    eq(bertoDemoRunsTable.strategyId, strategyId)));
  const rows = await db.select().from(bertoDemoOrdersTable).where(and(eq(bertoDemoOrdersTable.userId, userId),
    eq(bertoDemoOrdersTable.strategyId, strategyId),
    run ? eq(bertoDemoOrdersTable.accountId, run.accountId) : undefined))
    .orderBy(desc(bertoDemoOrdersTable.createdAt));
  const book = (run?.state ?? {}) as { phase?: string; message?: string; currency?: string; sessionReview?: unknown };
  const evidence = (run?.state ?? {}) as {
    nativeReadObservedAt?: unknown;
    lastBrokerFailure?: { kind?: unknown; at?: unknown; healthDiagnostic?: unknown };
    nativePositionMetrics?: { observedAt?: unknown };
  };
  const failure = evidence.lastBrokerFailure;
  const healthDiagnostic = run?.error ? allowedMt5HealthDiagnostic(failure?.healthDiagnostic) : null;
  const review = ReviewBertoDemoSessionResponse.safeParse(book.sessionReview);
  const orders = rows.map(projectNativeOrder);
  const closed = orders.filter(order => order.status === "CLOSED" && order.netProfit !== null);
  return {
    enabled: run?.enabled ?? false, liveEnabled: false, phase: book.phase ?? "NOT_STARTED",
    message: book.message ?? "Nessuna esecuzione BERTO DEMO avviata.",
    error: healthDiagnostic ? MT5_HEALTH_MESSAGES[healthDiagnostic] : run?.error ?? null,
    healthDiagnostic, dataHealth: readBotDataHealth(run?.state),
     failureKind: run?.error ? failure?.kind === "READ_TIMEOUT" ? "READ_TIMEOUT" :
       failure?.kind === "READ_INTERRUPTION" ? "READ_INTERRUPTION" : "OTHER" : null,
     failureAt: run?.error && typeof failure?.at === "string" ? failure.at : null,
     lastBrokerReadAt: typeof evidence.nativeReadObservedAt === "string" ? evidence.nativeReadObservedAt : null,
    activatedAt: run?.activatedAt.toISOString() ?? null, lastCycleAt: run?.lastCycleAt?.toISOString() ?? null,
    currency: book.currency ?? null, closedTrades: closed.length,
    positionMetrics: bertoPositionMetrics(run?.state, run?.accountId, strategyId, book.currency),
    netProfit: closed.length ? Number(closed.reduce((sum, order) => sum + order.netProfit!, 0).toFixed(8)) : null,
    orders, ...(review.success ? { sessionReview: review.data } : {}),
  };
}
