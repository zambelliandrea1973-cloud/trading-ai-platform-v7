import { setTimeout as delay } from "node:timers/promises";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";

export const BERTO_MAX_QUOTE_AGE_MS = AXI_MAX_QUOTE_AGE_MS;
export const BERTO_QUOTE_RETRY_SECONDS = 15;
const MAX_REFRESH_READS = 2;
const REFRESH_DELAY_MS = 500;

export type NativeExecutableQuote = { bid: number; ask: number; time: number; time_msc?: number };

export class BertoStaleQuoteError extends Error {
  constructor(public readonly ageMs: number, public readonly refreshReads: number) {
    super(`Quotazione eseguibile nativa non recente. Età ${(ageMs / 1000).toFixed(3)} s, limite ${BERTO_MAX_QUOTE_AGE_MS / 1000} s; ${refreshReads} riletture senza prezzo fresco.`);
  }
}

/** Millisecond precision must describe the same broker tick as its second epoch. */
export function bertoQuoteAgeMs(quote: NativeExecutableQuote, nowMs: number): number {
  if (!Number.isSafeInteger(quote.time) || quote.time <= 0 || !Number.isFinite(nowMs) ||
    !Number.isFinite(quote.bid) || quote.bid <= 0 || !Number.isFinite(quote.ask) || quote.ask < quote.bid) {
    throw new Error("Quotazione eseguibile nativa non valida.");
  }
  let wall = quote.time * 1000;
  if (quote.time_msc !== undefined) {
    if (!Number.isSafeInteger(quote.time_msc) || Math.floor(quote.time_msc / 1000) !== quote.time) {
      throw new Error("Timestamp nativi della quotazione non coerenti.");
    }
    wall = quote.time_msc;
  }
  const utc = Date.parse(axiServerTimestampToUtc(new Date(wall).toISOString()));
  const age = nowMs - utc;
  // Keep the existing one-second maximum future-clock tolerance.
  if (age < -1000) throw new Error("Orario della quotazione nativa nel futuro.");
  return age;
}

/** MT5 closes bar zero only when a tick opens the next minute. */
export function bertoLastClosedCandleAt(quote: NativeExecutableQuote, nowMs: number): string {
  const age = bertoQuoteAgeMs(quote, nowMs);
  if (age > BERTO_MAX_QUOTE_AGE_MS) throw new BertoStaleQuoteError(age, 0);
  // Even the tolerated future-clock skew cannot close a candle early.
  const verifiedClock = Math.min(nowMs, nowMs - age);
  return new Date(Math.floor(verifiedClock / 60_000) * 60_000 - 60_000).toISOString();
}

/**
 * One shared budget per cycle, including the final pre-entry check.
 * Only read operations are retried; execution commands must never be retried here.
 * The caller validates ownership, DEMO account and snapshot readiness on every read.
 */
export function createBertoQuoteRecovery<T extends { quote: NativeExecutableQuote }>(dependencies: {
  read: () => Promise<T>;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<unknown>;
}) {
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? delay;
  let refreshReads = 0;
  return async (initial: T): Promise<T> => {
    let state = initial;
    for (;;) {
      const age = bertoQuoteAgeMs(state.quote, now());
      if (age <= BERTO_MAX_QUOTE_AGE_MS) return state;
      if (refreshReads >= MAX_REFRESH_READS) throw new BertoStaleQuoteError(age, refreshReads);
      await sleep(REFRESH_DELAY_MS);
      refreshReads++;
      // Transport/account/protocol failures keep their ordinary recovery policy.
      state = await dependencies.read();
    }
  };
}

export function hasBertoExecutionExposure(
  native: { orders: unknown[]; positions: unknown[] },
  rows: { status: string }[],
): boolean {
  return native.orders.length > 0 || native.positions.length > 0 ||
    rows.some(row => ["SUBMITTING", "UNCERTAIN", "OPEN", "PENDING"].includes(row.status));
}
