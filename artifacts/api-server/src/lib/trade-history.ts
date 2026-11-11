import { and, count, desc, eq, gte, lt } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  db,
  andrea9EventsTable,
  bertoDemoRunsTable,
  bertoDemoOrdersTable,
  bertoSimulationsTable,
  bertoSimulationTradesTable,
} from "@workspace/db";
import type { BertoSimulationTrade, TradeHistoryItem, TradeHistoryPage } from "@workspace/api-zod";
import { z } from "zod";
import { projectNativeOrder } from "./berto-demo-report";
import { PAPER_IDS } from "./berto-paper-engine";
import { FIVE_BRAINS_PAPER_ID } from "./fiveBrains-paper-engine";
import { ANDREA9_ID } from "./andrea9-engine";

const nativeId = "BERTO_GOLDEN_SETUP";
const strategyIds = new Set<string>([...PAPER_IDS, FIVE_BRAINS_PAPER_ID, ANDREA9_ID, nativeId]);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const nullableNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const nullableText = (value: unknown): string | null => typeof value === "string" ? value : null;
const paperTradeEvidenceSchema = z.object({
  id: z.string(), group: z.string(), side: z.enum(["buy", "sell"]), entry: z.number(),
  symbol: z.string().optional(),
  exit: z.number(), volume: z.number(), netProfit: z.number(), costs: z.number(),
  riskAmount: z.number(), openedAt: z.string(), closedAt: z.string(), reason: z.string(),
});

export type TradeHistoryInput = {
  strategyId: string;
  from?: string;
  to?: string;
  offset?: number;
  limit?: number;
};

function bounds(input: TradeHistoryInput) {
  const from = input.from ? new Date(input.from) : undefined;
  const to = input.to ? new Date(input.to) : undefined;
  if ((from && !Number.isFinite(from.getTime())) || (to && !Number.isFinite(to.getTime())) ||
    (from && to && from >= to)) {
    throw new Error("Intervallo storico non valido.");
  }
  return { from, to };
}

function dateConditions(column: AnyPgColumn, from?: Date, to?: Date) {
  return [from ? gte(column, from) : undefined, to ? lt(column, to) : undefined];
}

function paperItem(value: unknown, currency: string | null, legacySymbol?: string): TradeHistoryItem {
  const trade = paperTradeEvidenceSchema.parse(value) as BertoSimulationTrade;
  return {
    id: trade.id, occurredAt: new Date(trade.closedAt), openedAt: new Date(trade.openedAt), status: "CLOSED",
    symbol: trade.symbol ?? legacySymbol ?? null, side: trade.side,
    volume: trade.volume, entry: trade.entry, exit: trade.exit, netProfit: trade.netProfit,
    currency, costs: trade.costs, reason: trade.reason,
  };
}

function nativeItem(row: typeof bertoDemoOrdersTable.$inferSelect, currency: string | null): TradeHistoryItem {
  const order = projectNativeOrder(row);
  const entries = order.fills.filter(fill => fill.entry === 0);
  const exits = order.fills.filter(fill => fill.entry === 1 || fill.entry === 3);
  const average = (fills: typeof order.fills) => {
    const volume = fills.reduce((sum, fill) => sum + fill.volume, 0);
    return volume > 0 ? fills.reduce((sum, fill) => sum + fill.price * fill.volume, 0) / volume : null;
  };
  const totalVolume = entries.reduce((sum, fill) => sum + fill.volume, 0);
  const costs = order.fills.reduce((sum, fill) => sum + fill.commission + fill.swap + fill.fee, 0);
  const intent = record(row.intent) ? row.intent : {};
  return {
    id: order.id, occurredAt: new Date(order.updatedAt), openedAt: entries[0] ? new Date(entries[0].at) : null, status: order.status,
    symbol: nullableText(intent.symbol) ?? nullableText(intent.brokerSymbol),
    side: nullableText(intent.side),
    volume: totalVolume || null, entry: average(entries), exit: average(exits),
    netProfit: order.netProfit, currency, costs: Number.isFinite(costs) ? costs : null,
    reason: order.error,
  };
}

export async function getTradeHistory(userId: string, input: TradeHistoryInput): Promise<TradeHistoryPage> {
  const { from, to } = bounds(input);
  const offset = input.offset ?? 0, limit = input.limit ?? 100;
  if (!strategyIds.has(input.strategyId) || !Number.isInteger(offset) || offset < 0 ||
    !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("Bot o pagina dello storico non validi.");
  }

  let source: TradeHistoryPage["source"];
  let total = 0;
  let items: TradeHistoryItem[] = [];
  if (input.strategyId === nativeId) {
    source = "AXI_DEMO";
    const [run] = await db.select({ accountId: bertoDemoRunsTable.accountId, state: bertoDemoRunsTable.state }).from(bertoDemoRunsTable)
      .where(and(eq(bertoDemoRunsTable.userId, userId), eq(bertoDemoRunsTable.strategyId, nativeId)));
    const currency = record(run?.state) ? nullableText(run.state.currency) : null;
    const where = and(eq(bertoDemoOrdersTable.userId, userId),
      eq(bertoDemoOrdersTable.strategyId, nativeId), eq(bertoDemoOrdersTable.status, "CLOSED"),
      run ? eq(bertoDemoOrdersTable.accountId, run.accountId) : undefined,
      ...dateConditions(bertoDemoOrdersTable.updatedAt, from, to));
    const [countRow] = await db.select({ value: count() }).from(bertoDemoOrdersTable).where(where);
    total = countRow?.value ?? 0;
    const rows = await db.select().from(bertoDemoOrdersTable).where(where)
      .orderBy(desc(bertoDemoOrdersTable.updatedAt)).limit(limit).offset(offset);
    items = rows.map(row => nativeItem(row, currency));
  } else if (input.strategyId === ANDREA9_ID) {
    source = "ANDREA9_PAPER";
    const where = and(eq(andrea9EventsTable.userId, userId), eq(andrea9EventsTable.type, "CLOSE"),
      ...dateConditions(andrea9EventsTable.observedAt, from, to));
    const [countRow] = await db.select({ value: count() }).from(andrea9EventsTable).where(where);
    total = countRow?.value ?? 0;
    const rows = await db.select().from(andrea9EventsTable).where(where)
      .orderBy(desc(andrea9EventsTable.observedAt)).limit(limit).offset(offset);
    items = rows.map(row => {
      const detail = record(row.detail) ? row.detail : {};
      return {
        id: row.id, occurredAt: row.observedAt,
        openedAt: nullableText(detail.openedAt) ? new Date(nullableText(detail.openedAt)!) : null,
        status: "CLOSED", symbol: row.symbol,
        side: nullableText(detail.side), volume: nullableNumber(detail.volume),
        entry: nullableNumber(detail.entry), exit: nullableNumber(detail.exit),
        netProfit: nullableNumber(detail.netProfit), currency: "EUR",
        costs: nullableNumber(detail.costs), reason: nullableText(detail.reason),
      };
    });
  } else {
    source = input.strategyId === FIVE_BRAINS_PAPER_ID ? "FIVE_BRAINS_PAPER" : "BERTO_PAPER";
    const [portfolio] = await db.select({ currency: bertoSimulationsTable.currency }).from(bertoSimulationsTable)
      .where(and(eq(bertoSimulationsTable.userId, userId),
        eq(bertoSimulationsTable.strategyId, input.strategyId)));
    const where = and(eq(bertoSimulationTradesTable.userId, userId),
      eq(bertoSimulationTradesTable.strategyId, input.strategyId),
      ...dateConditions(bertoSimulationTradesTable.closedAt, from, to));
    const [countRow] = await db.select({ value: count() }).from(bertoSimulationTradesTable).where(where);
    total = countRow?.value ?? 0;
    const rows = await db.select().from(bertoSimulationTradesTable).where(where)
      .orderBy(desc(bertoSimulationTradesTable.closedAt)).limit(limit).offset(offset);
    items = rows.map(row => paperItem(row.evidence, portfolio?.currency ?? null,
      input.strategyId === FIVE_BRAINS_PAPER_ID ? "US500" : undefined));
  }

  const normalizedFrom = from ?? null;
  const normalizedTo = to ?? null;
  return {
    strategyId: input.strategyId, source, from: normalizedFrom, to: normalizedTo,
    offset, limit, total, hasMore: offset + items.length < total, items,
  };
}

export const tradeHistoryStrategies = [...strategyIds];
