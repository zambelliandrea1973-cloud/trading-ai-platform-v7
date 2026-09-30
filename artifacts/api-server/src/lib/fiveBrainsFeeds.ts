import { mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";
import type { NormalizedM1Candle, NormalizedQuote } from "./broker/contract";
import { getNewsSnapshot } from "../routes/trading";
import type { FundamentalInput } from "./fundamentalBrain";
import type { MasterDecisionInput } from "./masterDecisionEngine";
import { logger } from "./logger";

export type FeedHealth = "OK" | "DEGRADED" | "STALE" | "INVALID" | "UNAVAILABLE";
export type FeedEvidence = {
  source: string;
  observedAt: string | null;
  checkedAt: string;
  health: FeedHealth;
  detail?: string;
  sourceUrl?: string;
};
type FeedName = "technical" | "macroCalendar" | "news" | "fundamentals" | "statistical" | "account";
export type FeedSnapshot = {
  input: MasterDecisionInput;
  market: { symbol: string; observedAt: string; bid: number; ask: number } | null;
  evidence: Record<FeedName, FeedEvidence>;
  ready: boolean;
};
type RemoteFeed = { symbol: string; observedAt: string; sourceUrl: string; [key: string]: unknown };
type BrokerReader = Pick<typeof mt5BridgeAdapter, "getM1Candles" | "getQuotes" | "getAccountSnapshot" | "getPositions" | "getHistory" | "getStatus">;
const remoteCache = new Map<string, { at: number; value: RemoteFeed | null; error?: string }>();
const activeSymbols = new Set<string>();
const REFRESH_MS = 60_000;
const trustedUrl = (value: string) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error("HTTPS source required");
  return url;
};
function currentEvidence(source: string, checkedAt: string, observedAt: unknown, ttlMs: number, now: number, sourceUrl?: string): FeedEvidence {
  const time = typeof observedAt === "string" ? Date.parse(observedAt) : NaN;
  return { source, checkedAt, observedAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
    health: !Number.isFinite(time) || time > now + 60_000 ? "INVALID" : now - time > ttlMs ? "STALE" : "OK", sourceUrl };
}
const unavailable = (source: string, checkedAt: string, detail: string): FeedEvidence =>
  ({ source, checkedAt, observedAt: null, health: "UNAVAILABLE", detail });

async function remote(kind: "macroCalendar" | "fundamentals", symbol: string, now: number): Promise<{ value: RemoteFeed | null; error?: string }> {
  const key = `${kind}:${symbol}`;
  const cached = remoteCache.get(key);
  if (cached && now - cached.at < REFRESH_MS) return cached;
  const configured = process.env[kind === "macroCalendar" ? "FIVE_BRAINS_MACRO_FEED_URL" : "FIVE_BRAINS_FUNDAMENTALS_FEED_URL"];
  if (!configured) return { value: null, error: "Server feed URL not configured" };
  try {
    const url = trustedUrl(configured);
    url.searchParams.set("symbol", symbol);
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: "error", headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get("content-length")) > 100_000) throw new Error("Feed too large");
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Malformed feed");
    const item = data as RemoteFeed;
    if (item.symbol !== symbol || typeof item.sourceUrl !== "string" ||
      trustedUrl(item.sourceUrl).host !== url.host || typeof item.observedAt !== "string" ||
      !Number.isFinite(Date.parse(item.observedAt))) throw new Error("Feed provenance or symbol mismatch");
    const result = { value: item };
    remoteCache.set(key, { at: now, ...result });
    return result;
  } catch (error) {
    const result = { value: null, error: error instanceof Error ? error.message : "Feed unavailable" };
    remoteCache.set(key, { at: now, ...result });
    return result;
  }
}
// Refresh public source data independently of requests. The account and broker reads remain request-scoped.
const refreshTimer = setInterval(() => {
  for (const symbol of activeSymbols) for (const kind of ["macroCalendar", "fundamentals"] as const) {
    remoteCache.delete(`${kind}:${symbol}`);
    void remote(kind, symbol, Date.now()).catch((error: unknown) => logger.warn({ error }, "Five Brains feed refresh failed"));
  }
}, REFRESH_MS);
refreshTimer.unref();

const validPrice = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
function validCandles(candles: NormalizedM1Candle[], symbol: string, from: number, to: number): boolean {
  const recent = candles.slice(-30);
  return candles.length >= 30 && recent.every((c, i) => i === 0 ||
    Date.parse(c.timestamp) - Date.parse(recent[i - 1]!.timestamp) === 60_000) &&
    candles.every((c, i) => c.symbol === symbol
    && Date.parse(c.timestamp) >= from && Date.parse(c.timestamp) <= to
    && (i === 0 || Date.parse(c.timestamp) > Date.parse(candles[i - 1]!.timestamp))
    && [c.open, c.high, c.low, c.close].every(validPrice) && c.high >= Math.max(c.open, c.close)
    && c.low <= Math.min(c.open, c.close));
}
function correlation(a: NormalizedM1Candle[], b: NormalizedM1Candle[]): number | null {
  const right = new Map(b.map((c) => [c.timestamp, c.close]));
  const pairs = a.slice(1).map((c, i) => [c.close / a[i]!.close - 1, right.has(c.timestamp) && right.has(a[i]!.timestamp)
    ? right.get(c.timestamp)! / right.get(a[i]!.timestamp)! - 1 : NaN]).filter((p) => p.every(Number.isFinite));
  if (pairs.length < 20) return null;
  const mx = pairs.reduce((s, p) => s + p[0]!, 0) / pairs.length;
  const my = pairs.reduce((s, p) => s + p[1]!, 0) / pairs.length;
  const covariance = pairs.reduce((s, p) => s + (p[0]! - mx) * (p[1]! - my), 0);
  const sx = pairs.reduce((s, p) => s + (p[0]! - mx) ** 2, 0);
  const sy = pairs.reduce((s, p) => s + (p[1]! - my) ** 2, 0);
  return sx > 0 && sy > 0 ? covariance / Math.sqrt(sx * sy) : null;
}

export async function collectFiveBrainsFeeds(
  request: { accountId: string; symbol: string; comparisonSymbol: string; horizon: MasterDecisionInput["horizon"] },
  broker: BrokerReader = mt5BridgeAdapter,
  now = Date.now(),
  newsReader: typeof getNewsSnapshot = getNewsSnapshot,
): Promise<FeedSnapshot> {
  const { accountId, symbol, comparisonSymbol, horizon } = request;
  if (activeSymbols.size < 100) activeSymbols.add(symbol);
  const checkedAt = new Date(now).toISOString();
  const evidence = {} as Record<FeedName, FeedEvidence>;
  const input: MasterDecisionInput = { horizon, technical: {}, macroNews: {} };
  let market: FeedSnapshot["market"] = null;
  const from = new Date(now - 24 * 60 * 60_000).toISOString();
  const to = new Date(now).toISOString();
  const startOfUtcDay = new Date(now);
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const [brokerData, macro, fundamentals, news] = await Promise.all([
    Promise.allSettled([broker.getM1Candles({ accountId, symbol, from, to, limit: 1500 }),
      broker.getM1Candles({ accountId, symbol: comparisonSymbol, from, to, limit: 1500 }),
      broker.getQuotes([symbol]), broker.getAccountSnapshot(), broker.getPositions(),
      broker.getHistory(startOfUtcDay.toISOString(), to), broker.getStatus()]),
    remote("macroCalendar", symbol, now), remote("fundamentals", symbol, now),
    newsReader("en").catch(() => null),
  ]);
  const [candlesResult, comparisonResult, quotesResult, accountResult, positionsResult, historyResult, statusResult] = brokerData;
  const candles = candlesResult.status === "fulfilled" ? candlesResult.value : [];
  const comparison = comparisonResult.status === "fulfilled" ? comparisonResult.value : [];
  const validHistory = validCandles(candles, symbol, now - 24 * 60 * 60_000, now);
  evidence.technical = validHistory ? currentEvidence("MT5_NATIVE_M1", checkedAt, candles.at(-1)!.timestamp, 15 * 60_000, now) :
    unavailable("MT5_NATIVE_M1", checkedAt, "Insufficient or invalid native M1 history");
  if (evidence.technical.health === "OK") {
    const latest = candles.at(-1)!.close;
    const mean = candles.slice(-30).reduce((sum, c) => sum + c.close, 0) / 30;
    input.technical = { score: Math.max(0, Math.min(100, 50 + (latest / mean - 1) * 2_000)), confidence: 65 };
  }
  const quote = quotesResult.status === "fulfilled" ? quotesResult.value.find((q: NormalizedQuote) => q.symbol === symbol) : undefined;
  if (quote && validPrice(quote.bid) && validPrice(quote.ask) && quote.ask >= quote.bid &&
    currentEvidence("MT5_QUOTE", checkedAt, quote.timestamp, 60_000, now).health === "OK") {
    market = { symbol, bid: quote.bid, ask: quote.ask, observedAt: quote.timestamp };
  } else {
    evidence.technical = unavailable("MT5_QUOTE", checkedAt, "Fresh executable bid/ask missing");
    input.technical = {};
  }
  const corr = validHistory && validCandles(comparison, comparisonSymbol, now - 24 * 60 * 60_000, now)
    ? correlation(candles, comparison) : null;
  evidence.statistical = corr === null ? unavailable("MT5_NATIVE_M1", checkedAt, "Insufficient aligned comparison history") :
    currentEvidence("MT5_NATIVE_M1", checkedAt, comparison.at(-1)!.timestamp, 15 * 60_000, now);
  if (corr !== null && evidence.statistical.health === "OK") input.statistical = { correlation: corr, directionalBias: "NEUTRAL" };

  const macroEvidence = macro.value ? currentEvidence("CONFIGURED_MACRO_FEED", checkedAt, macro.value.observedAt, 24 * 60 * 60_000, now, macro.value.sourceUrl)
    : unavailable("CONFIGURED_MACRO_FEED", checkedAt, macro.error ?? "No macro calendar");
  const events = macro.value?.events;
  const validEvents = Array.isArray(events) && events.length > 0 && events.every((event) => event && typeof event === "object"
    && typeof event.at === "string" && Number.isFinite(Date.parse(event.at)) && ["HIGH", "MEDIUM", "LOW"].includes(event.impact));
  evidence.macroCalendar = validEvents ? macroEvidence : { ...macroEvidence, health: macro.value ? "INVALID" : macroEvidence.health };
  if (evidence.macroCalendar.health === "OK" && Array.isArray(events)) {
    const upcoming = events.filter((event) => event.impact === "HIGH" && Date.parse(event.at) >= now)
      .map((event) => (Date.parse(event.at) - now) / 60_000).sort((a, b) => a - b)[0];
    if (upcoming !== undefined) input.safety = { minutesToHighImpactEvent: upcoming };
  }
  const articles = news?.items.filter((item) => item.symbols.includes(symbol) &&
    item.canonicalUrl.startsWith("https://") && Number.isFinite(Date.parse(item.publishedAt)) &&
    now - Date.parse(item.publishedAt) <= 6 * 60 * 60_000 && now >= Date.parse(item.publishedAt)) ?? [];
  evidence.news = articles.length ? currentEvidence("PUBLISHER_RSS", checkedAt, articles[0]!.publishedAt, 6 * 60 * 60_000, now, articles[0]!.canonicalUrl)
    : unavailable("PUBLISHER_RSS", checkedAt, "No fresh cited symbol-specific articles");
  if (articles.length && evidence.macroCalendar.health === "OK") {
    const weighted = articles.reduce((sum, item) => sum + (item.sentiment === "supportive" ? 1 : item.sentiment === "adverse" ? -1 : 0), 0);
    input.macroNews = { score: Math.max(0, Math.min(100, 50 + weighted * 8)), confidence: Math.min(75, 40 + articles.length * 5) };
  }
  const metrics = fundamentals.value?.metrics;
  const numericMetrics = ["epsTtm", "epsForward", "expectedEpsGrowthPct", "revenueGrowthPct", "operatingMarginPct", "roePct", "debtToEquity", "sectorPeMedian"];
  const validMetrics = metrics && typeof metrics === "object" && !Array.isArray(metrics) &&
    numericMetrics.some((key) => validPrice((metrics as Record<string, unknown>)[key])) &&
    numericMetrics.every((key) => (metrics as Record<string, unknown>)[key] == null || typeof (metrics as Record<string, unknown>)[key] === "number"
      && Number.isFinite((metrics as Record<string, number>)[key]));
  evidence.fundamentals = fundamentals.value
    ? { ...currentEvidence("CONFIGURED_FUNDAMENTALS_FEED", checkedAt, fundamentals.value.observedAt, 7 * 24 * 60 * 60_000, now, fundamentals.value.sourceUrl),
      ...(!validMetrics ? { health: "INVALID" as const } : {}) }
    : unavailable("CONFIGURED_FUNDAMENTALS_FEED", checkedAt, fundamentals.error ?? "No fundamentals");
  if (evidence.fundamentals.health === "OK" && market) input.fundamentals = { ...(metrics as FundamentalInput), price: (market.bid + market.ask) / 2 };
  const account = accountResult.status === "fulfilled" ? accountResult.value : null;
  const positions = positionsResult.status === "fulfilled" ? positionsResult.value : null;
  const history = historyResult.status === "fulfilled" ? historyResult.value : null;
  const status = statusResult.status === "fulfilled" ? statusResult.value : null;
  const accountValid = account && account.externalAccountId === accountId && validPrice(account.balance) &&
    validPrice(account.equity) && typeof account.margin === "number" && Number.isFinite(account.margin) &&
    account.margin >= 0 && positions && history && status?.connected === true;
  evidence.account = accountValid ? { source: "AXI_MT5_ACCOUNT", checkedAt, observedAt: checkedAt, health: "OK" }
    : unavailable("AXI_MT5_ACCOUNT", checkedAt, "Connected, bound account, positions and history required");
  const closedPnl = history?.filter((entry) => entry.status === "closed" && entry.closedAt &&
    Date.parse(entry.closedAt) >= startOfUtcDay.getTime() && typeof entry.profit === "number")
    .reduce((sum, entry) => sum + (entry.profit ?? 0), 0) ?? 0;
  input.safety = { ...input.safety, brokerConnected: !!accountValid,
    dataHealth: evidence.technical.health === "OK" ? "OK" : "STALE",
    ...(accountValid ? { dailyLossPct: Math.max(0, -(closedPnl + Math.min(0, account.equity - account.balance)) / account.balance * 100),
      riskScore: Math.min(100, Math.max(0, account.margin! / account.equity * 100)) } : {}) };
  return { input, market, evidence,
    ready: !!market && (["technical", "macroCalendar", "news", "fundamentals", "statistical", "account"] as FeedName[])
      .every((name) => evidence[name].health === "OK") };
}