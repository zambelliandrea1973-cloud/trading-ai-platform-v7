import { and, desc, eq, gte, lt } from "drizzle-orm";
import { db, fiveBrainsSpreadObservationsTable as observations } from "@workspace/db";
import type { NormalizedQuote } from "./broker/contract";

export const FIVE_BRAINS_SPREAD_SOURCE = "AXI_MT5_VERIFIED_SPREAD_HISTORY_MEDIAN_20";
const STORED_QUOTE_SOURCE = "AXI_MT5_VERIFIED_QUOTE";
export const FIVE_BRAINS_SPREAD_SAMPLE_SIZE = 20;
export const FIVE_BRAINS_SPREAD_WINDOW_MS = 30 * 60_000;
export const FIVE_BRAINS_SPREAD_LATEST_MAX_AGE_MS = 2 * 60_000;
const CURRENT_QUOTE_MAX_AGE_MS = 60_000;
const RETENTION_MS = 24 * 60 * 60_000;

export type SpreadRiskCheck = {
  status: "AVAILABLE" | "UNAVAILABLE";
  value: number | null;
  source: string;
  checkedAt: string;
  observedAt: string | null;
  reason: string;
};

export type SpreadQuoteObservation = {
  accountId: string;
  symbol: string;
  bid: number;
  ask: number;
  spread: number;
  source: string;
  observedAt: string;
};

function unavailable(checkedAt: string, reason: string, observedAt: string | null = null): SpreadRiskCheck {
  return { status: "UNAVAILABLE", value: null, source: FIVE_BRAINS_SPREAD_SOURCE, checkedAt, observedAt, reason };
}

function validSpread(bid: number, ask: number, spread: number): boolean {
  return Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > bid
    && Number.isFinite(spread) && spread > 0 && Math.abs((ask - bid) - spread) < 1e-7;
}

function median(values: number[]): number {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}

export function deriveFiveBrainsSpreadRiskCheck(input: {
  now: number;
  accountId: string;
  symbol: string;
  accountVerified: boolean;
  currentQuote: NormalizedQuote | null;
  observations: SpreadQuoteObservation[];
}): SpreadRiskCheck {
  const checkedAt = new Date(input.now).toISOString();
  if (!input.accountVerified) return unavailable(checkedAt, "SPREAD_ACCOUNT_UNVERIFIED");
  const quoteAt = input.currentQuote ? Date.parse(input.currentQuote.timestamp) : NaN;
  const currentObservedAt = Number.isFinite(quoteAt) && quoteAt <= input.now + 1_000
    ? input.currentQuote!.timestamp : null;
  if (!input.currentQuote || !Number.isFinite(quoteAt) || quoteAt > input.now + 1_000
    || input.now - quoteAt > CURRENT_QUOTE_MAX_AGE_MS) {
    return unavailable(checkedAt, "SPREAD_CURRENT_QUOTE_UNAVAILABLE", currentObservedAt);
  }
  const currentSpread = input.currentQuote.ask - input.currentQuote.bid;
  if (input.currentQuote.symbol !== input.symbol || !validSpread(
    input.currentQuote.bid, input.currentQuote.ask, currentSpread,
  )) {
    return unavailable(checkedAt, "SPREAD_CURRENT_QUOTE_INVALID", currentObservedAt);
  }

  const normalized = input.observations.map(item => ({
    ...item,
    observedMs: Date.parse(item.observedAt),
  }));
  if (normalized.some(item => item.accountId !== input.accountId || item.symbol !== input.symbol
    || item.source !== STORED_QUOTE_SOURCE || !Number.isFinite(item.observedMs)
    || item.observedMs > input.now + 1_000 || !validSpread(item.bid, item.ask, item.spread))) {
    return unavailable(checkedAt, "SPREAD_HISTORY_SCOPE_OR_SAMPLE_INVALID", currentObservedAt);
  }
  const seen = new Set<number>();
  for (const item of normalized) {
    if (seen.has(item.observedMs)) {
      return unavailable(checkedAt, "SPREAD_HISTORY_SCOPE_OR_SAMPLE_INVALID", currentObservedAt);
    }
    seen.add(item.observedMs);
  }

  const prior = normalized
    .filter(item => item.observedMs < quoteAt && item.observedMs >= input.now - FIVE_BRAINS_SPREAD_WINDOW_MS)
    .sort((a, b) => b.observedMs - a.observedMs);
  const latestHistoryAt = normalized.reduce<number | null>((latest, item) =>
    item.observedMs < quoteAt && (latest === null || item.observedMs > latest) ? item.observedMs : latest, null);
  const latestObservedAt = latestHistoryAt === null ? currentObservedAt : new Date(latestHistoryAt).toISOString();

  if (prior.length < FIVE_BRAINS_SPREAD_SAMPLE_SIZE) {
    if (latestHistoryAt !== null && input.now - latestHistoryAt > FIVE_BRAINS_SPREAD_LATEST_MAX_AGE_MS) {
      return unavailable(checkedAt, "SPREAD_HISTORY_STALE", latestObservedAt);
    }
    return unavailable(checkedAt, "SPREAD_HISTORY_INSUFFICIENT", latestObservedAt);
  }
  const baselineSamples = prior.slice(0, FIVE_BRAINS_SPREAD_SAMPLE_SIZE);
  const latestBaselineAt = baselineSamples[0]!.observedMs;
  if (input.now - latestBaselineAt > FIVE_BRAINS_SPREAD_LATEST_MAX_AGE_MS) {
    return unavailable(checkedAt, "SPREAD_HISTORY_STALE", new Date(latestBaselineAt).toISOString());
  }
  const baseline = median(baselineSamples.map(item => item.spread));
  if (!Number.isFinite(baseline) || baseline <= 0) {
    return unavailable(checkedAt, "SPREAD_BASELINE_INVALID", currentObservedAt);
  }
  return {
    status: "AVAILABLE",
    value: Number((currentSpread / baseline).toFixed(4)),
    source: FIVE_BRAINS_SPREAD_SOURCE,
    checkedAt,
    observedAt: currentObservedAt,
    reason: "VERIFIED_FRESH_SOURCE",
  };
}

/** Persist only the fresh current quote after its MT5 account identity was verified. */
export async function recordAndReadFiveBrainsSpreadHistory(input: {
  now: number;
  accountId: string;
  symbol: string;
  quote: NormalizedQuote;
}): Promise<SpreadQuoteObservation[]> {
  const quoteAt = Date.parse(input.quote.timestamp);
  const spread = input.quote.ask - input.quote.bid;
  if (input.quote.symbol !== input.symbol || !Number.isFinite(quoteAt) || quoteAt > input.now + 1_000
    || input.now - quoteAt > CURRENT_QUOTE_MAX_AGE_MS || !validSpread(input.quote.bid, input.quote.ask, spread)) {
    return [];
  }

  await db.insert(observations).values({
    accountId: input.accountId,
    symbol: input.symbol,
    bid: input.quote.bid.toFixed(10),
    ask: input.quote.ask.toFixed(10),
    spread: spread.toFixed(10),
    source: STORED_QUOTE_SOURCE,
    observedAt: new Date(quoteAt),
  }).onConflictDoNothing({
    target: [observations.accountId, observations.symbol, observations.observedAt],
  });

  await db.delete(observations).where(and(
    eq(observations.accountId, input.accountId),
    eq(observations.symbol, input.symbol),
    lt(observations.observedAt, new Date(input.now - RETENTION_MS)),
  ));

  const rows = await db.select({
    accountId: observations.accountId,
    symbol: observations.symbol,
    bid: observations.bid,
    ask: observations.ask,
    spread: observations.spread,
    source: observations.source,
    observedAt: observations.observedAt,
  }).from(observations).where(and(
    eq(observations.accountId, input.accountId),
    eq(observations.symbol, input.symbol),
    gte(observations.observedAt, new Date(input.now - RETENTION_MS)),
    lt(observations.observedAt, new Date(quoteAt)),
  )).orderBy(desc(observations.observedAt)).limit(FIVE_BRAINS_SPREAD_SAMPLE_SIZE);

  return rows.map(row => ({
    accountId: row.accountId,
    symbol: row.symbol,
    bid: Number(row.bid),
    ask: Number(row.ask),
    spread: Number(row.spread),
    source: row.source,
    observedAt: row.observedAt.toISOString(),
  }));
}
