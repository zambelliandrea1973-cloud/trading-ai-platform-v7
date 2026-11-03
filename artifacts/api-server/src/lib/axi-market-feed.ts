import type { Market, MarketCandle, MarketFeed } from "@workspace/api-zod";
import { sharedFeed, source as paperSource, simulationMethod } from "./berto-simulation-service";
import { db, bertoSimulationsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { paperId, type PaperId } from "./berto-paper-engine";
import { resolveSharedSymbol } from "./berto-shared-feed";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";

export type Instrument = { symbol: string; name: string; assetClass: string; brokerSymbol?: string | null };
type Source = { deviceId: string; accountId: string; currency: string; name: string | null; instruments: Instrument[] };
const instrumentKey = (item: Instrument) => JSON.stringify([item.symbol, item.brokerSymbol ?? null]);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const utc = (epoch: number) => axiServerTimestampToUtc(new Date(epoch * 1000).toISOString());
const missing = (item: Instrument, reason: string, status = "UNAVAILABLE"): Market => ({
  ...item, price: null, bid: null, ask: null, change: null, changePercent: null, sparkline: [],
  candles: [], status, reason, quoteAt: null, observedAt: null, historyAt: null, brokerSymbol: item.brokerSymbol ?? null,
});

function candles(raw: unknown, duration: number, now: number): MarketCandle[] {
  if (!Array.isArray(raw)) return [];
  const result: MarketCandle[] = [];
  for (const item of raw) {
    if (!record(item) || !positive(item.time) ||
      ![item.open, item.high, item.low, item.close].every(positive)) return [];
    const timestamp = utc(item.time);
    if (Date.parse(timestamp) + duration > now) continue; // Never plot forming/future bars.
    if (item.high as number < Math.max(item.open as number, item.close as number) ||
      item.low as number > Math.min(item.open as number, item.close as number) ||
      (result.length && timestamp <= result.at(-1)!.timestamp)) return [];
    result.push({ timestamp, open: item.open as number, high: item.high as number,
      low: item.low as number, close: item.close as number });
  }
  return result;
}

/** Pure projection: no synthetic OHLC, zero placeholders, clock repair or LIVE fallback. */
export function projectAxiMarket(item: Instrument, raw: unknown, scope: Source, now: number): Market {
  if (!record(raw) || raw.accountId !== scope.accountId || raw.environment !== "DEMO" ||
    raw.readOnly !== true || raw.currency !== scope.currency ||
    typeof raw.brokerSymbol !== "string" || !raw.brokerSymbol ||
    typeof raw.observedAt !== "string" || !Number.isFinite(Date.parse(raw.observedAt)) ||
    !positive(raw.quoteTime) || !positive(raw.bid) || !positive(raw.ask) || raw.ask < raw.bid) {
    throw new Error("Identità conto, ambiente DEMO o prezzi Axi non verificati.");
  }
  const quoteAt = utc(raw.quoteTime), quoteAge = now - Date.parse(quoteAt);
  const observedAge = now - Date.parse(raw.observedAt);
  if (quoteAge < -1000 || observedAge < -1000) throw new Error("Orario della lettura Axi nel futuro; quotazione non verificata.");
  const bars = record(raw.bars) ? raw.bars : {};
  // Use only the terminal's own M1 closes. Missing periods are not filled.
  const history = candles(bars.m1, 60_000, now).slice(-120);
  const daily = candles(bars.d1, 86_400_000, now).at(-1);
  const reference = daily && now - Date.parse(daily.timestamp) <= 7 * 86_400_000 ? daily.close : null;
  const change = reference !== null ? raw.bid - reference : null;
  const stale = quoteAge > AXI_MAX_QUOTE_AGE_MS || observedAge > 15000;
  return { ...item, price: raw.bid, bid: raw.bid, ask: raw.ask, brokerSymbol: raw.brokerSymbol,
    change, changePercent: change !== null && reference !== null ? change / reference * 100 : null,
    quoteAt, observedAt: raw.observedAt, historyAt: history.at(-1)?.timestamp ?? null,
    candles: history, sparkline: history.map(bar => bar.close), status: stale ? "STALE" : "FRESH",
    reason: stale ? "Ultima quotazione ricevuta non aggiornata: non è un prezzo in tempo reale."
      : history.length < 2 ? "Storico M1 verificato non disponibile; nessun grafico sostitutivo." : null };
}

async function ownerSource(userId: string): Promise<Source> {
  const { main, device } = await paperSource(userId);
  const state = main?.state as { currency?: string } | undefined;
  if (!main || !state?.currency) throw new Error("Il conto del collegamento BERTO non è ancora verificato.");
  if (!device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > 30000 ||
    device.lastSeenAt.getTime() > Date.now() + 1000) throw new Error("Il PC del collegamento Axi non è online.");
  const saved = await db.select().from(bertoSimulationsTable).where(and(eq(bertoSimulationsTable.userId, userId),
    eq(bertoSimulationsTable.accountId, main.accountId), eq(bertoSimulationsTable.deviceId, device.deviceId)));
  const nativeState = record(main.state) ? main.state : {};
  const instruments: Instrument[] = [{ symbol: "US500", name: "US500 · BERTO 1", assetClass: "Index",
    brokerSymbol: typeof nativeState.brokerSymbol === "string" ? nativeState.brokerSymbol : null }];
  for (const row of saved) {
    if (row.strategyId === "STATISTICAL_MEAN_REVERSION_V1") {
      const symbols = record(row.state) && record(row.state.brokerSymbols) ? row.state.brokerSymbols : {};
      for (const symbol of ["US500", "NASDAQ"]) if (typeof symbols[symbol] === "string") {
        instruments.push({ symbol, name: `${symbol} · Andrea9`, assetClass: "Index", brokerSymbol: symbols[symbol] as string });
      }
      continue;
    }
    if (!paperId(row.strategyId) && row.strategyId !== "FIVE_BRAINS_PAPER") continue;
    const method = row.strategyId === "FIVE_BRAINS_PAPER" ? { symbol: "US500", label: "Five Brains" }
      : simulationMethod(row.strategyId as PaperId);
    instruments.push({ symbol: method.symbol, name: `${method.symbol} · ${method.label}`,
      assetClass: ["GBPUSD", "USDJPY"].includes(method.symbol) ? "Forex" : "Index", brokerSymbol: row.brokerSymbol });
  }
  return { deviceId: device.deviceId, accountId: main.accountId, currency: state.currency, name: device.displayName ?? null,
    instruments };
}

export function createAxiMarketFeed(deps = { source: ownerSource, feed: sharedFeed, now: Date.now }) {
  type Cache = { raw: Map<string, unknown>; errors: Map<string, string>; next: number; pending?: Promise<void>; scope: Source };
  const cache = new Map<string, Cache>();
  const keyFor = (user: string, scope: Source) => JSON.stringify([user, scope.deviceId, scope.accountId, scope.currency]);
  async function get(userId: string): Promise<MarketFeed> {
    const scope = await deps.source(userId); // Identity/online checks apply even to cached historical reads.
    // A configuration change invalidates this exact source's watchlist, not another owner's data.
    const watched = [...new Map(scope.instruments.map(item => [instrumentKey(item), item])).values()];
    const key = keyFor(userId, scope) + JSON.stringify(watched.map(instrumentKey).sort());
    let state = cache.get(key);
    if (!state) {
      state = { raw: new Map(), errors: new Map(), next: 0, scope };
      cache.set(key, state);
      // Bound memory without evicting an in-flight read.
      if (cache.size > 64) for (const [other, value] of cache) {
        if (other !== key && !value.pending) { cache.delete(other); break; }
      }
    }
    const current = state;
    if (!current.pending && deps.now() >= current.next) {
      current.pending = (async () => {
        let inventory: Awaited<ReturnType<typeof sharedFeed.inventory>>;
        try { inventory = await deps.feed.inventory(scope.deviceId, scope.accountId); }
        catch (error) {
          current.raw.clear();
          for (const item of watched) current.errors.set(instrumentKey(item), error instanceof Error ? error.message : "Inventario MT5 non disponibile.");
          return;
        }
        // At most two background snapshot reads. Native BERTO operational reads keep priority.
        for (let i = 0; i < watched.length; i += 2) await Promise.all(watched.slice(i, i + 2).map(async item => {
          try {
            const mapping = resolveSharedSymbol(inventory, item.symbol, item.brokerSymbol);
            const raw = await deps.feed.snapshot({ ...scope, strategyId: "MARKET_READ_ONLY",
              symbol: item.symbol, brokerSymbol: mapping.brokerSymbol });
            projectAxiMarket(item, raw, scope, deps.now());
            if (record(raw) && raw.brokerSymbol !== mapping.brokerSymbol) throw new Error("Contratto ricevuto diverso da quello configurato per il bot.");
            current.raw.set(instrumentKey(item), raw);
            current.errors.delete(instrumentKey(item));
          } catch (error) {
            current.raw.delete(instrumentKey(item));
            current.errors.set(instrumentKey(item), error instanceof Error ? error.message : "Lettura MT5 non disponibile.");
          }
        }));
      })().finally(() => { current.pending = undefined; current.next = deps.now() + 1000; });
    }
    return { source: "AXI_MT5", environment: "DEMO", checkedAt: new Date(deps.now()).toISOString(),
      sourceDevice: scope.name, updating: !!current.pending,
      markets: watched.map(item => {
        const raw = current.raw.get(instrumentKey(item));
        if (!raw) return missing(item, current.errors.get(instrumentKey(item)) ?? "Lettura Axi in corso.",
          current.errors.has(instrumentKey(item)) ? "UNAVAILABLE" : "LOADING");
        try { return projectAxiMarket(item, raw, scope, deps.now()); }
        catch (error) { return missing(item, error instanceof Error ? error.message : "Lettura non valida."); }
      }) };
  }
  return { get, async waitForRefresh() { await Promise.all([...cache.values()].map(state => state.pending)); } };
}

export const axiMarketFeed = createAxiMarketFeed();
