/** Read-only compatibility with the SAME paired terminal used by native BERTO.
 * No execution requests, configuration writes, remote installs or alternate feed.
 */
import { nativeMarketCopies } from "./broker/native-market-copies";
export type SharedRead = (deviceId: string, path: string, timeout: number) => Promise<unknown>;
type SymbolRow = { brokerSymbol: string; description: string; symbol?: string; timeframes?: string[] };
type Context = { deviceId: string; accountId: string; currency: string; strategyId: string; symbol: string; brokerSymbol: string | null };
// Access is independent of strategy rules. Every reader receives the same
// available native frames; only the engine checks which ones its rules need.
const SHARED_FRAMES = { M1: 2000, M5: 30, M15: 2500, D1: 70 };
type RecordValue = Record<string, unknown>;
const record = (v: unknown): RecordValue => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Risposta MT5 non valida.");
  return v as RecordValue;
};
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const aliases: Record<string, string[]> = {
  US500: ["US500", "SPX500", "SP500"], DAX: ["DAX", "DAX40", "GER40", "DE40"],
  NASDAQ: ["NASDAQ", "NAS100", "US100", "USTEC", "USTECH"], GBPUSD: ["GBPUSD"], USDJPY: ["USDJPY"],
};
export function resolveSharedSymbol(rows: SymbolRow[], symbol: string, selected?: string | null) {
  const matches = rows.filter(row => selected ? row.brokerSymbol === selected :
    (aliases[symbol] ?? [symbol]).includes((row.symbol ?? row.brokerSymbol).toUpperCase()));
  if (matches.length !== 1) throw new Error(`WAIT_MAPPING: il collegamento MT5 esistente ${
    matches.length ? "espone più simboli compatibili" : "non espone un simbolo verificato"} per ${symbol}. Nessun simbolo viene inventato.`);
  return matches[0]!;
}
function requiredFrames(id: string) {
  if (id === "BERTO_VARIANT_10") return { M1: 2000, H1: 500 };
  return ["BERTO_VARIANT_2", "BERTO_FADE_QQQ", "BERTO_USDJPY_ASIA"].includes(id) ? { M1: 2000 } :
    id === "BERTO_DAX_0910" ? { M1: 2000, M15: 2500, D1: 70 } :
    id === "BERTO_STRADDLE_QQQ" ? { M1: 2000, M5: 30, D1: 70 } : { M1: 2000, D1: 70 };
}
export function assertSimulationFrames(raw: unknown, strategyId: string, symbol: string) {
  const bars = record(record(raw).bars);
  const missing = Object.keys(requiredFrames(strategyId)).filter(frame =>
    !Array.isArray(bars[frame.toLowerCase()]) || (bars[frame.toLowerCase()] as unknown[]).length === 0);
  if (missing.length) throw new Error(`WAIT_DATA: ${symbol}: dati nativi ${missing.join(", ")} non disponibili nel feed comune. Nessuna candela viene ricostruita.`);
}

export function createSharedBertoFeed(read: SharedRead, now = () => Date.now(),
  copyNative = nativeMarketCopies.read) {
  // Capability failures are device-local and cached too: seven portfolios must
  // not repeatedly flood a legacy client with the same rejected command.
  const unsupported = new Map<string, number>();
  const cache = new Map<string, { expires: number; pending: boolean; value: Promise<unknown> }>();
  function cached(key: string, ttl: number, load: () => Promise<unknown>) {
    const old = cache.get(key);
    if (old && (old.pending || old.expires > now())) return old.value;
    const entry = { expires: now() + ttl, pending: true, value: Promise.resolve().then(load) };
    cache.set(key, entry);
    // A common-feed wait describes the old broadcast, not a terminal capability
    // failure. Caching it hides a fresh sample behind an obsolete error.
    // Keep single-flight, but allow immediate recovery.
    void entry.value.then(() => { entry.pending = false; entry.expires = now() + ttl; },
      error => {
        entry.pending = false;
        if (error instanceof Error && error.message.startsWith("WAIT_SHARED_FEED")) {
          if (cache.get(key) === entry) cache.delete(key);
        } else entry.expires = now() + 5000;
      });
    if (cache.size > 200) for (const [k, v] of cache) if (!v.pending && v.expires <= now()) cache.delete(k);
    return entry.value;
  }
  async function modern(deviceId: string, path: string) {
    if ((unsupported.get(deviceId) ?? 0) > now()) return undefined;
    try { return await read(deviceId, path, 10000); }
    catch (error) {
      // A collector wait/failure must never bypass the common source by
      // falling back to new per-bot terminal reads.
      if (error instanceof Error && error.message.startsWith("WAIT_SHARED_FEED")) throw error;
      // Only explicit protocol rejection selects the legacy read path.
      // Timeouts and terminal/data failures must not be reinterpreted as it.
      const unsupportedQuery = path.startsWith("simulation/market-data?symbol=") && error instanceof Error && /HTTP 400\b/.test(error.message);
      if (!(error instanceof Error) || (!unsupportedQuery && !/HTTP (403|404)\b/.test(error.message))) throw error;
      unsupported.set(deviceId, now() + 300000);
      return undefined;
    }
  }
  async function legacyInventory(deviceId: string, accountId: string): Promise<SymbolRow[]> {
    return await cached(`legacy-inventory:${deviceId}:${accountId}`, 60000, async () => {
      const data = record(await read(deviceId, `symbols?${new URLSearchParams({ accountId })}`, 10000));
      if (data.accountId !== accountId || !Array.isArray(data.symbols)) throw new Error("Inventario del conto collegato non verificato.");
      return data.symbols.map(value => {
        const row = record(value);
        if (typeof row.symbol !== "string" || typeof row.brokerSymbol !== "string" ||
          !row.brokerSymbol || row.brokerSymbol.length > 64 || !Array.isArray(row.timeframes) ||
          !row.timeframes.every(v => typeof v === "string")) throw new Error("Mappatura MT5 non verificata.");
        return { symbol: row.symbol, brokerSymbol: row.brokerSymbol, timeframes: row.timeframes, description: row.symbol };
      });
    }) as SymbolRow[];
  }
  function nativeState(ctx: Context) {
    const copied = copyNative(ctx.deviceId, ctx.accountId, ctx.currency);
    return copied ? Promise.resolve(copied) :
      cached(`native:${ctx.deviceId}:${ctx.accountId}`, 1000, () => read(ctx.deviceId, "berto/state", 10000));
  }
  async function inventory(deviceId: string, accountId: string): Promise<SymbolRow[]> {
    const result = await cached(`inventory:${deviceId}:${accountId}`, 60000, async () => {
      const upgraded = await modern(deviceId, "simulation/inventory");
      if (upgraded !== undefined) {
        const data = record(upgraded);
        if (data.accountId !== accountId || data.environment !== "DEMO" || !Array.isArray(data.symbols)) {
          throw new Error("Inventario Axi DEMO non verificato.");
        }
        return data.symbols.map(value => {
          const row = record(value);
          if (typeof row.brokerSymbol !== "string" || !row.brokerSymbol || row.brokerSymbol.length > 64) {
            throw new Error("Simbolo nativo non verificato.");
          }
          return { brokerSymbol: row.brokerSymbol, description: typeof row.description === "string" ? row.description : "",
            ...(typeof row.symbol === "string" ? { symbol: row.symbol } : {}) };
        });
      }
      return legacyInventory(deviceId, accountId);
    });
    return result as SymbolRow[];
  }
  async function snapshot(ctx: Context): Promise<unknown> {
    const rows = await inventory(ctx.deviceId, ctx.accountId);
    let selected = ctx.brokerSymbol;
    if (!selected && ctx.symbol === "US500") {
      try { selected = resolveSharedSymbol(rows, ctx.symbol).brokerSymbol; }
      catch {
        const native = record(await nativeState(ctx));
        if (native.accountId !== ctx.accountId || native.environment !== "DEMO" ||
          native.currency !== ctx.currency || typeof native.brokerSymbol !== "string") {
          throw new Error("Sorgente BERTO 1 non verificata per il conto DEMO.");
        }
        selected = native.brokerSymbol;
      }
    }
    const mapping = resolveSharedSymbol(rows, ctx.symbol, selected);
    // Strategy identity must not grant different data access or create a second
    // quote for another method evaluating the same contract.
    const key = JSON.stringify(["snapshot", ctx.deviceId, ctx.accountId, ctx.currency, ctx.symbol, mapping.brokerSymbol]);
    return structuredClone(await cached(key, 1000, () => readSnapshot(ctx, mapping)));
  }
  async function readSnapshot(ctx: Context, selected: SymbolRow): Promise<unknown> {
    let mapping = selected;
    const params = new URLSearchParams({ symbol: ctx.symbol, brokerSymbol: mapping.brokerSymbol });
    const upgraded = await modern(ctx.deviceId, `simulation/market-data?${params}`);
    if (upgraded !== undefined) return upgraded;
    if (!mapping.timeframes) {
      mapping = resolveSharedSymbol(await legacyInventory(ctx.deviceId, ctx.accountId), ctx.symbol, mapping.brokerSymbol);
    }
    // Legacy metadata is available in BERTO 1's verified state ONLY for its own
    // US500 contract. Never borrow its point value for DAX/Nasdaq/FX.
    if (ctx.symbol !== "US500") throw new Error(`WAIT_DATA: ${ctx.symbol}: il bridge già collegato non espone il valore monetario del contratto per questo strumento. Nessun dato US500 viene sostituito.`);
    const bars: Record<string, unknown[]> = { m1: [], m5: [], m15: [], d1: [] };
    const frameErrors: Record<string, string> = {};
    for (const [frame, count] of Object.entries({ ...SHARED_FRAMES, ...requiredFrames(strategyId) })) {
      if (!mapping.timeframes?.includes(frame)) continue;
      let response: unknown;
      try {
        response = await cached(`rates:${ctx.deviceId}:${ctx.accountId}:${mapping.brokerSymbol}:${frame}`, 20000, () =>
          read(ctx.deviceId, `rates?${new URLSearchParams({ accountId: ctx.accountId,
            normalizedSymbol: mapping.symbol!, symbol: mapping.brokerSymbol, timeframe: frame, count: String(count) })}`, 10000));
      } catch {
        frameErrors[frame] = "Storico nativo temporaneamente non disponibile.";
        continue;
      }
      const data = record(response);
      const provenance = record(data.provenance);
      if (data.accountId !== ctx.accountId || data.normalizedSymbol !== mapping.symbol ||
        data.brokerSymbol !== mapping.brokerSymbol || data.timeframe !== frame ||
        provenance.source !== "mt5-terminal" || provenance.dataType !== "native-rates" ||
        !Array.isArray(data.candles) || data.candles.length !== count) {
        throw new Error("Storico MT5 condiviso non verificato.");
      }
      bars[frame.toLowerCase()] = data.candles.map(value => {
        const b = record(value), time = Date.parse(String(b.timestamp)) / 1000;
        if (!Number.isFinite(time) || ![b.open, b.high, b.low, b.close].every(positive)) throw new Error("Candela MT5 condivisa non valida.");
        return { time, open: b.open, high: b.high, low: b.low, close: b.close };
      });
    }
    // Read the executable quote AFTER history, not before a potentially slow
    // candle request. Sharing never extends the approved quote age limit.
    const state = record(await nativeState(ctx));
    const quote = record(state.quote), contract = record(state.contract);
    if (state.accountId !== ctx.accountId || state.environment !== "DEMO" || state.currency !== ctx.currency ||
      state.brokerSymbol !== mapping.brokerSymbol || (state.strategyId !== undefined && state.strategyId !== "BERTO_GOLDEN_SETUP") ||
      typeof state.observedAt !== "string" || ![contract.minimumLot, contract.maximumLot, contract.lotStep,
        contract.pointValuePerLot, quote.bid, quote.ask, quote.time].every(positive)) {
      throw new Error("Contratto e prezzo di BERTO 1 non verificati per la simulazione condivisa.");
    }
    return { accountId: ctx.accountId, environment: "DEMO", readOnly: true, observedAt: state.observedAt,
      currency: ctx.currency, brokerSymbol: mapping.brokerSymbol, bid: quote.bid, ask: quote.ask,
      quoteTime: quote.time, pointValue: contract.pointValuePerLot, minimumLot: contract.minimumLot,
      maximumLot: contract.maximumLot, lotStep: contract.lotStep, pip: 1, bars, frameErrors, closedBars: true };
  }
  return { inventory, snapshot };
}
