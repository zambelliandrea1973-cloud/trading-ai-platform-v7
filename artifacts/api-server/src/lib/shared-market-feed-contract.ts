import { createHash } from "node:crypto";
import { isWhitelistedReadPath } from "./broker/outbound-contract";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";

export type MarketFeedScope = { userId: string; deviceId: string; accountId: string; currency: string };
export const SHARED_FEED_WAIT = "WAIT_SHARED_FEED";
export const FEED_DEMAND_MS = 120000;
export const DEVICE_FEED_LEASE_MS = 30000;
export const BROADCAST_FALLBACK_MS = 5000;
// Recovery scheduling only, never quote validity. The PC publisher shares MT5
// with command reads; probing it during ordinary publication jitter adds work
// ahead of the next broadcast and can prolong that very interruption.
export const BROADCAST_SILENCE_MS = 30000;
export type MarketBroadcastSample = {
  streamId: string;
  payload?: unknown;
  historyVersion?: string;
  baseHistoryVersion?: string;
  error?: string;
};

/** Queue fallback must not destroy the PC's last acknowledged history.
 * Its newer bars are a separate snapshot, not the basis of an older PC delta.
 */
export function assembleFallbackPayload(previous: unknown, incoming: unknown): unknown {
  if (!previous || typeof previous !== "object" || Array.isArray(previous) ||
    !incoming || typeof incoming !== "object" || Array.isArray(incoming)) return incoming;
  const old = previous as Record<string, unknown>;
  const { broadcastHistoryVersion: _version, broadcastHistoryBars: _bars, ...data } = incoming as Record<string, unknown>;
  const acknowledgedBars = old.broadcastHistoryBars ?? old.bars;
  if (typeof old.broadcastHistoryVersion !== "string" || !/^[a-f0-9]{64}$/.test(old.broadcastHistoryVersion) ||
    !acknowledgedBars || typeof acknowledgedBars !== "object" || Array.isArray(acknowledgedBars)) return data;
  return { ...data, broadcastHistoryVersion: old.broadcastHistoryVersion,
    broadcastHistoryBars: structuredClone(acknowledgedBars) };
}

/** A quote patch may reuse only the exact native history acknowledged by the server. */
export function assembleBroadcastPayload(path: string, previous: unknown, sample: MarketBroadcastSample): Record<string, unknown> {
  const incoming = sample.payload;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    throw new Error("WAIT_SHARED_FEED: pubblicazione Axi senza campione.");
  }
  const { broadcastHistoryBars: _reservedBars, ...data } = incoming as Record<string, unknown>;
  if (path === "simulation/inventory") {
    if (sample.historyVersion || sample.baseHistoryVersion) throw new Error("Versione inventario non ammessa.");
    return { ...data };
  }
  const old = previous && typeof previous === "object" ? previous as Record<string, unknown> : {};
  if (sample.baseHistoryVersion) {
    const acknowledgedBars = old.broadcastHistoryBars ?? old.bars;
    if (sample.historyVersion || "bars" in data || old.broadcastHistoryVersion !== sample.baseHistoryVersion ||
      !acknowledgedBars || typeof acknowledgedBars !== "object" || Array.isArray(acknowledgedBars)) {
      throw new Error("WAIT_SHARED_FEED: storico comune da ripubblicare integralmente.");
    }
    return { ...data, bars: structuredClone(acknowledgedBars), broadcastHistoryVersion: sample.baseHistoryVersion };
  }
  if (!sample.historyVersion || !/^[a-f0-9]{64}$/.test(sample.historyVersion) ||
    !data.bars || typeof data.bars !== "object" || Array.isArray(data.bars)) {
    throw new Error("WAIT_SHARED_FEED: storico nativo completo e versione richiesti.");
  }
  return { ...data, broadcastHistoryVersion: sample.historyVersion };
}
const requiredParameters: Record<string, string[]> = {
  "simulation/inventory": [],
  "simulation/market-data": ["symbol", "brokerSymbol"],
  "simulation/statistical-data": ["symbol", "brokerSymbol", "riskBudget", "atrPeriod", "stopAtr", "slippageAtr", "commissionPerLot"],
};
export function marketFeedPath(path: string): string {
  if (!isWhitelistedReadPath(path)) throw new Error(`${SHARED_FEED_WAIT}: percorso non ammesso.`);
  const [endpoint] = path.split("?");
  const required = requiredParameters[endpoint!];
  if (!required) throw new Error(`${SHARED_FEED_WAIT}: solo acquisizione di mercato in sola lettura.`);
  const params = new URLSearchParams(path.includes("?") ? path.slice(path.indexOf("?") + 1) : "");
  const keys = [...params.keys()];
  if (keys.length !== required.length || new Set(keys).size !== keys.length ||
    required.some(key => !params.has(key) || !params.get(key))) {
    throw new Error(`${SHARED_FEED_WAIT}: parametri del canale non verificati.`);
  }
  if (keys.length && (!["US500", "NASDAQ", "DAX", "GBPUSD", "USDJPY"].includes(params.get("symbol")!) ||
    params.get("brokerSymbol")!.length > 64)) throw new Error(`${SHARED_FEED_WAIT}: strumento non verificato.`);
  if (endpoint === "simulation/statistical-data" && required.slice(2).some(key => {
    const value = Number(params.get(key));
    return !Number.isFinite(value) || value < 0 ||
      (["riskBudget", "atrPeriod", "stopAtr"].includes(key) && value <= 0) ||
      (key === "atrPeriod" && !Number.isInteger(value));
  })) throw new Error(`${SHARED_FEED_WAIT}: parametri di rischio non verificati.`);
  params.sort();
  return `${endpoint}${keys.length ? `?${params}` : ""}`;
}
export function marketFeedId(scope: MarketFeedScope, path: string) {
  return createHash("sha256").update(JSON.stringify([
    scope.userId, scope.deviceId, scope.accountId, scope.currency, marketFeedPath(path),
  ])).digest("hex");
}
export function marketFeedSubscriptionId(scope: MarketFeedScope, path: string, consumer: string) {
  const [endpoint, query] = marketFeedPath(path).split("?");
  const params = new URLSearchParams(query);
  return createHash("sha256").update(JSON.stringify([scope.userId, scope.deviceId, scope.accountId,
    scope.currency, consumer, endpoint, params.get("symbol"), params.get("brokerSymbol")])).digest("hex");
}
export function validateSharedMarketSample(scope: MarketFeedScope, path: string, raw: unknown, now: Date) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${SHARED_FEED_WAIT}: campione MT5 mancante.`);
  const data = raw as Record<string, unknown>;
  if (data.accountId !== scope.accountId || data.environment !== "DEMO") {
    throw new Error(`${SHARED_FEED_WAIT}: conto Axi DEMO diverso dal canale.`);
  }
  if (path === "simulation/inventory") {
    if (!Array.isArray(data.symbols)) throw new Error(`${SHARED_FEED_WAIT}: inventario non verificato.`);
    return;
  }
  const params = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  if (data.currency !== scope.currency || data.readOnly !== true ||
    data.brokerSymbol !== params.get("brokerSymbol") ||
    ![data.bid, data.ask].every(value => typeof value === "number" && Number.isFinite(value) && value > 0) ||
    (data.ask as number) < (data.bid as number)) {
    throw new Error(`${SHARED_FEED_WAIT}: contratto o valuta diversi dal canale.`);
  }
  const observedAt = typeof data.observedAt === "string" ? Date.parse(data.observedAt) : NaN;
  const quoteAt = typeof data.quoteTime === "number" && Number.isFinite(data.quoteTime) && data.quoteTime > 0
    ? Date.parse(axiServerTimestampToUtc(new Date(data.quoteTime * 1000).toISOString())) : NaN;
  if (![observedAt, quoteAt].every(Number.isFinite) || now.getTime() - observedAt > 15000 ||
    observedAt - now.getTime() > 1000 || now.getTime() - quoteAt > AXI_MAX_QUOTE_AGE_MS || quoteAt - now.getTime() > 1000) {
    throw new Error(`${SHARED_FEED_WAIT}: campione scaduto; tick Axi richiesto entro ${AXI_MAX_QUOTE_AGE_MS / 1000} secondi.`);
  }
}
