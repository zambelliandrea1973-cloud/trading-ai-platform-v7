import { mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";
import type { NormalizedM1Candle, NormalizedQuote } from "./broker/contract";
import { completedM1Window } from "./broker/completed-m1-window";
import { getNewsSnapshot, discardNewsContent, currentNewsVersions, type NewsItem } from "../routes/trading";
import type { FundamentalInput } from "./fundamentalBrain";
import type { MasterDecisionInput } from "./masterDecisionEngine";
import { logger } from "./logger";
import { compareNewsPriority, newsEdition } from "./newsPriority";
import { licensedNewsConfigured } from "./licensedNewsProvider";
import { paperDailyLoss } from "./fiveBrains-paper-risk";
import { FiveBrainsRemoteCache } from "./fiveBrainsRemoteCache";
import { fetchPublicIndexFundamentals, publicIndexProvider, supportsPublicIndexFundamentals } from "./fiveBrainsIndexFundamentals";
import { describeMacroCoverage, fetchOfficialMacroCalendar, macroCoverageAt, type MacroCoverage } from "./fiveBrainsPublicSources";
import {
  fetchJsonGateway,
  fetchSecPublicFundamentals,
  ProviderFetchError,
  selectFiveBrainsProvider,
} from "./fiveBrainsFeedProviders";
import {
  deriveFiveBrainsSpreadRiskCheck,
  FIVE_BRAINS_SPREAD_SOURCE,
  recordAndReadFiveBrainsSpreadHistory,
} from "./fiveBrainsSpreadHistory";

export type FeedHealth = "OK" | "DEGRADED" | "STALE" | "INVALID" | "UNAVAILABLE";
export type FiveBrainsNewsPolicy = "INDEPENDENT_CONFIRMATION" | "PAPER_SINGLE_SOURCE" | "PAPER_LATEST_AVAILABLE";
export type FeedEvidence = {
  source: string;
  observedAt: string | null;
  checkedAt: string;
  health: FeedHealth;
  detail?: string;
  sourceUrl?: string;
  coverage?: MacroCoverage[];
  newsPolicy?: FiveBrainsNewsPolicy;
  singleSourceAcceptedCount?: number;
};
export type FiveBrainsRiskCheck = {
  status: "AVAILABLE" | "UNAVAILABLE" | "NOT_APPLICABLE";
  value: number | null;
  source: string | null;
  checkedAt: string;
  observedAt: string | null;
  reason: string;
};
export type FiveBrainsRiskChecks = Record<
  "drawdownPct" | "consecutiveLosses" | "volatilityShockMultiple" | "spreadMultiple" | "slippageMultiple" | "portfolioCorrelation",
  FiveBrainsRiskCheck
>;
type FeedName = "technical" | "macroCalendar" | "news" | "fundamentals" | "statistical" | "account";
export type FiveBrainsProviderReadiness = {
  providers: Record<"macroCalendar" | "fundamentals" | "news" | "nativeM1" | "statistical" | "account", {
    providerId: string;
    displayName: string;
    configured: boolean;
    applicable?: boolean;
    authenticationConfigured: boolean;
    sourceUrl: string | null;
    health: FeedHealth | "NOT_CHECKED" | "REQUEST_SCOPED";
    checkedAt?: string;
    observedAt?: string | null;
    detail: string;
    coverage?: MacroCoverage[];
  }>;
  complete: false;
};
export type FeedSnapshot = {
  input: MasterDecisionInput;
  market: { symbol: string; observedAt: string; bid: number; ask: number } | null;
  evidence: Record<FeedName, FeedEvidence>;
  riskChecks: FiveBrainsRiskChecks;
  ready: boolean;
};
export type FiveBrainsPaperRiskContext = {
  observedAt: string;
  lastCycleAt: string | null;
  maxDrawdownPct: number | null;
  closedTrades: { closedAt: string; netProfit: number }[];
  historyValid: boolean;
  balance?: number;
  equity?: number;
};
type RemoteFeed = { symbol?: string; observedAt: string | null; sourceUrl: string; [key: string]: unknown };
type MacroEvent = { at: string; impact?: "HIGH" | "MEDIUM" | "LOW"; title?: string };
type BrokerReader = Pick<typeof mt5BridgeAdapter, "getM1Candles" | "getQuotes" | "getAccountSnapshot" | "getPositions" | "getHistory" | "getStatus">;
type RemoteResult = { value: RemoteFeed | null; error?: string; health?: FeedHealth };
const remoteCache = new FiveBrainsRemoteCache<RemoteResult>();
const activeSymbols = new Set<string>();
const REFRESH_MS = 60_000;
const FAILED_SOURCE_RETRY_MS = 10_000;
const SEC_FUNDAMENTALS_FRESHNESS_MS = 120 * 24 * 60 * 60_000;
const remoteCacheKey = (
  kind: "macroCalendar" | "fundamentals",
  symbol: string,
  provider: ReturnType<typeof selectFiveBrainsProvider>,
) => `${kind}:${provider.providerId}:${provider.sourceUrl ?? "none"}:${kind === "macroCalendar" && provider.mode === "public" ? "PUBLIC_CALENDAR" : symbol}`;
const trustedUrl = (value: string) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash
    || [...url.searchParams.keys()].some((key) => /token|secret|api.?key|auth/i.test(key))) {
    throw new Error("HTTPS source required without credentials or secret query parameters");
  }
  return url;
};
const isIndexLikeInstrument = (symbol: string): boolean =>
  /^(?:QQQ|QQQM|SPY|US500|USA500|SPX|SPX500|SP500|NAS100|NDX)$/i.test(symbol.trim());
function fundamentalProviderFor(symbol?: string) {
  const configured = selectFiveBrainsProvider("fundamentals");
  return symbol && supportsPublicIndexFundamentals(symbol) && configured.providerId === "sec-edgar-companyfacts"
    ? publicIndexProvider() : configured;
}
function currentEvidence(source: string, checkedAt: string, observedAt: unknown, ttlMs: number, now: number, sourceUrl?: string): FeedEvidence {
  const time = typeof observedAt === "string" ? Date.parse(observedAt) : NaN;
  return { source, checkedAt, observedAt: Number.isFinite(time) ? observedAt as string : null,
    health: !Number.isFinite(time) || time > now + 60_000 ? "INVALID" : now - time > ttlMs ? "STALE" : "OK", sourceUrl };
}
const unavailable = (source: string, checkedAt: string, detail: string): FeedEvidence =>
  ({ source, checkedAt, observedAt: null, health: "UNAVAILABLE", detail });

/** This is a schedule check time, NOT a publisher publication/update timestamp. */
export function officialScheduleCheckedAt(coverage?: MacroCoverage[]): string | null {
  if (!coverage || coverage.length !== 4 || new Set(coverage.map(item => item.category)).size !== 4
    || coverage.some(item => item.health !== "OK" || item.validationBasis !== "OFFICIAL_SCHEDULE_RECHECK"
      || !Number.isFinite(Date.parse(item.checkedAt)))) return null;
  return new Date(Math.min(...coverage.map(item => Date.parse(item.checkedAt)))).toISOString();
}

/** Only fresh, directly corroborated, symbol-specific publisher reports influence the news score. */
export function verifiedCurrentNews(
  items: NewsItem[], symbol: string, now: number,
  policy: FiveBrainsNewsPolicy = "INDEPENDENT_CONFIRMATION",
): NewsItem[] {
  const fresh = (item: NewsItem) => {
    const at = Date.parse(item.publishedAt);
    try {
      trustedUrl(item.canonicalUrl);
      return Number.isFinite(at) && at <= now &&
        (policy === "PAPER_LATEST_AVAILABLE" || now - at <= 6 * 60 * 60_000) && item.symbols.includes(symbol);
    } catch { return false; }
  };
  const candidates = policy === "PAPER_LATEST_AVAILABLE" ? currentNewsVersions(items, now, "LATEST_AVAILABLE") : items;
  const accepted = candidates.filter(item => {
    if (!fresh(item) || item.verification?.status === "contradicted") return false;
    if ((policy === "PAPER_SINGLE_SOURCE" || policy === "PAPER_LATEST_AVAILABLE") && item.sourceId &&
      ["standalone", "confirmed", "duplicate"].includes(item.verification?.status)) return true;
    if (item.agencyOriginalVerified === true) return true;
    if (!["confirmed", "duplicate"].includes(item.verification?.status) || item.verification.sourceCount < 2) return false;
    return item.verification.relatedItemIds.some(id => {
      const peer = items.find(candidate => candidate.id === id);
      return peer && fresh(peer) && peer.sourceId !== item.sourceId && peer.canonicalUrl !== item.canonicalUrl
        && (peer.originSourceId ?? peer.sourceId) !== (item.originSourceId ?? item.sourceId)
        && new URL(peer.canonicalUrl).hostname !== new URL(item.canonicalUrl).hostname
        && peer.sentiment === item.sentiment
        && Math.abs(Date.parse(peer.publishedAt) - Date.parse(item.publishedAt)) <= 60 * 60_000
        && (newsEdition(peer) === "PREVIEW") === (newsEdition(item) === "PREVIEW")
        && ["confirmed", "duplicate"].includes(peer.verification?.status);
    });
  });
  // The owner-authorized PAPER range has no fixed age cutoff. Select the
  // latest useful publication, not a pile of old reports with accumulated votes.
  if (policy === "PAPER_LATEST_AVAILABLE") {
    return accepted.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
      compareNewsPriority(a, b, now)).slice(0, 1);
  }
  // Direct copies/corroboration are evidence, not extra votes for the same story.
  const seen = new Set<string>();
  return accepted.sort((a, b) => compareNewsPriority(a, b, now)).filter(item => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    item.verification.relatedItemIds.forEach(id => seen.add(id));
    return true;
  }).slice(0, 5);
}

async function remote(kind: "macroCalendar" | "fundamentals", symbol: string, now: number) {
  const provider = kind === "fundamentals" ? fundamentalProviderFor(symbol) : selectFiveBrainsProvider(kind);
  const key = remoteCacheKey(kind, symbol, provider);
  const result = await remoteCache.get(key, now, () => loadRemote(kind, symbol, now, provider), result =>
    !result.value || (typeof result.value.health === "string" && result.value.health !== "OK")
      ? FAILED_SOURCE_RETRY_MS : REFRESH_MS);
  // Source provenance is shared, not the requesting asset's context. Isolate
  // returned public objects so one consumer cannot change another's snapshot.
  return { ...result, value: result.value && kind === "macroCalendar" && provider.mode === "public"
    ? { ...structuredClone(result.value), symbol } : result.value };
}

async function loadRemote(
  kind: "macroCalendar" | "fundamentals", symbol: string, now: number,
  provider: ReturnType<typeof selectFiveBrainsProvider>,
): Promise<RemoteResult> {
  if (kind === "fundamentals" && isIndexLikeInstrument(symbol) && provider.providerId !== "factset-public-sp500-report") {
    const result = {
      value: null,
      error: "Company-style EPS and fundamentals are not applicable to an ETF or index/CFD.",
      health: "UNAVAILABLE" as const,
    };
    return result;
  }
  try {
    let item: RemoteFeed;
    if (kind === "macroCalendar" && provider.mode === "public") {
      const calendar = await fetchOfficialMacroCalendar(now, provider.providerId === "federal-reserve-calendar" ? "fed"
        : provider.providerId === "bls-release-calendar" ? "bls" : "all", "OFFICIAL_SCHEDULE_RECHECK");
      item = calendar;
    } else if (kind === "fundamentals" && provider.providerId === "factset-public-sp500-report") {
      item = await fetchPublicIndexFundamentals(symbol, now);
    } else if (kind === "fundamentals" && provider.mode === "public" && provider.providerId === "sec-edgar-companyfacts") {
      item = await fetchSecPublicFundamentals(symbol, now);
    } else if (provider.mode === "gateway") {
      const { payload, endpoint } = await fetchJsonGateway(kind, symbol);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new ProviderFetchError("Configured provider returned a malformed feed object.", "INVALID");
      }
      item = payload as RemoteFeed;
      let citationHost: string;
      try {
        citationHost = typeof item.sourceUrl === "string" ? trustedUrl(item.sourceUrl).host : "";
      } catch {
        throw new ProviderFetchError("Provider citation URL is invalid.", "INVALID");
      }
      if (item.symbol !== symbol || citationHost !== endpoint.host || typeof item.observedAt !== "string" ||
        !Number.isFinite(Date.parse(item.observedAt))) {
        throw new ProviderFetchError("Provider provenance, symbol or observation timestamp did not validate.", "INVALID");
      }
    } else {
      throw new ProviderFetchError(provider.detail,
        provider.providerId === "none" ? "UNAVAILABLE" : "INVALID");
    }
    const result = { value: item };
    return result;
  } catch (error) {
    const result = {
      value: null,
      error: error instanceof ProviderFetchError ? error.message : "Provider request failed.",
      health: error instanceof ProviderFetchError ? error.health : "UNAVAILABLE" as const,
    };
    return result;
  }
}

/** Read-only public-source probe; this does not touch the terminal or start a strategy. */
export async function refreshFiveBrainsPublicFundamentals(symbol: string, now = Date.now()): Promise<void> {
  if (activeSymbols.size < 100) activeSymbols.add(symbol);
  await Promise.all([remote("fundamentals", symbol, now), remote("macroCalendar", symbol, now)]);
}

export function getFiveBrainsFeedReadiness(
  symbol?: string,
  now = Date.now(),
): FiveBrainsProviderReadiness {
  const macroProvider = selectFiveBrainsProvider("macroCalendar");
  const fundamentalProvider = fundamentalProviderFor(symbol);
  const cachedFor = (provider: ReturnType<typeof selectFiveBrainsProvider>) => {
    const kind = provider.kind;
    if (symbol) return remoteCache.peek(remoteCacheKey(kind, symbol, provider));
    return [...remoteCache.entries()]
      .filter(([key]) => key.startsWith(`${kind}:${provider.providerId}:${provider.sourceUrl ?? "none"}:`))
      .sort((a, b) => b[1].at - a[1].at)[0]?.[1];
  };
  const toReadiness = (provider: ReturnType<typeof selectFiveBrainsProvider>) => {
    const notApplicable = provider.kind === "fundamentals" && !!symbol && isIndexLikeInstrument(symbol)
      && provider.providerId !== "factset-public-sp500-report";
    const cached = cachedFor(provider);
    const freshnessMs = provider.providerId === "sec-edgar-companyfacts"
      ? SEC_FUNDAMENTALS_FRESHNESS_MS
      : provider.providerId === "factset-public-sp500-report" ? 8 * 24 * 60 * 60_000 : 7 * 24 * 60 * 60_000;
    const evidence = cached?.value
      ? currentEvidence(provider.providerId, new Date(now).toISOString(), cached.value.observedAt,
        provider.kind === "macroCalendar" ? 24 * 60 * 60_000 : freshnessMs, now, cached.value.sourceUrl)
      : null;
    const cachedDetail = typeof cached?.value?.detail === "string" ? cached.value.detail : null;
    const coverage = provider.mode === "public" && cached?.value?.coverage
      ? macroCoverageAt(cached.value.coverage as MacroCoverage[], now) : undefined;
    const partialCoverage = coverage?.some((item) => item.health !== "OK");
    return {
      providerId: provider.providerId,
      displayName: provider.displayName,
      configured: provider.configured,
      ...(symbol ? { applicable: !notApplicable } : {}),
      authenticationConfigured: provider.authenticationConfigured,
      sourceUrl: evidence?.sourceUrl ?? cached?.value?.sourceUrl ?? provider.sourceUrl,
      health: notApplicable ? "UNAVAILABLE" as const
        : cached?.value?.health === "UNAVAILABLE" ? "UNAVAILABLE" as const
        : partialCoverage ? "DEGRADED" as const
        : officialScheduleCheckedAt(coverage) ? "OK" as const
        : evidence?.health ?? cached?.health ?? (provider.configured ? "NOT_CHECKED" as const : "UNAVAILABLE" as const),
      ...(coverage ? { coverage } : {}),
      ...(cached ? { checkedAt: new Date(cached.at).toISOString(), observedAt: cached.value?.observedAt ?? null } : {}),
      detail: notApplicable ? "Company-style EPS and fundamentals do not describe this ETF or index/CFD; no metrics are requested or synthesized."
        : coverage ? describeMacroCoverage(coverage)
        : cached?.error ?? (evidence?.health === "STALE"
          ? cachedDetail ?? "The last filing is outside the source freshness policy."
          : cachedDetail
            ?? (provider.configured && !cached
              ? `Configured, but no source fetch has completed yet. ${provider.detail}`
              : provider.detail)),
    };
  };
  const requestScoped = (providerId: string, displayName: string, detail: string) => ({
    providerId,
    displayName,
    configured: true,
    authenticationConfigured: false,
    sourceUrl: null,
    health: "REQUEST_SCOPED" as const,
    detail,
  });
  return {
    providers: {
      macroCalendar: toReadiness(macroProvider),
      fundamentals: toReadiness(fundamentalProvider),
      news: requestScoped("publisher-rss-verification", "Publisher RSS source-verification pipeline",
        `Private internal analysis; fresh publication clocks and symbol relevance required. Recent flash/preview priority; agency originals and syndication stay distinct. Professional adapter ${licensedNewsConfigured() ? "configured" : "prepared but disabled; usage rights required"}. Content is discarded after interpretation, never republished.`),
      nativeM1: requestScoped("axi-mt5-native-m1", "Bound MT5 bridge native M1 history",
        "Request-scoped; only validated continuous broker-native M1 is used. Connection and symbol mapping are not assumed."),
      statistical: requestScoped("axi-mt5-native-m1-statistical", "Statistics derived from bound native M1",
        "Request-scoped and unavailable until at least 20 returns are derived from a validated continuous aligned native-M1 window."),
      account: requestScoped("axi-mt5-bound-account", "Bound MT5 account, quote and safety context",
        "Request-scoped; connectivity, account binding, quote, positions and history must all validate."),
    },
    complete: false,
  };
}

/** Refresh each distinct source scope once, without evicting a still-fresh check. */
export async function refreshActiveFiveBrainsFeeds(now = Date.now()): Promise<void> {
  const scopes = new Map<string, { kind: "macroCalendar" | "fundamentals"; symbol: string }>();
  for (const symbol of activeSymbols) for (const kind of ["macroCalendar", "fundamentals"] as const) {
    const provider = kind === "fundamentals" ? fundamentalProviderFor(symbol) : selectFiveBrainsProvider(kind);
    scopes.set(remoteCacheKey(kind, symbol, provider), { kind, symbol });
  }
  await Promise.all([...scopes.values()].map(({ kind, symbol }) => remote(kind, symbol, now)
    .catch((error: unknown) => logger.warn({ error }, "Five Brains feed refresh failed"))));
}
// Broker/account context remains request-scoped; no forced invalidation per asset.
const refreshTimer = setInterval(() => { void refreshActiveFiveBrainsFeeds(); }, REFRESH_MS);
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
function correlation(a: NormalizedM1Candle[], b: NormalizedM1Candle[]): { value: number; observedAt: string } | null {
  const right = new Map(b.map((c) => [Date.parse(c.timestamp), c.close]));
  const aligned = a.flatMap((c) => {
    const timestamp = Date.parse(c.timestamp);
    const comparisonClose = right.get(timestamp);
    return comparisonClose !== undefined ? [{ timestamp, close: c.close, comparisonClose, sourceTimestamp: c.timestamp }] : [];
  });
  const pairs: Array<[number, number]> = [];
  for (let i = 1; i < aligned.length; i++) {
    const previous = aligned[i - 1]!;
    const current = aligned[i]!;
    if (current.timestamp - previous.timestamp !== 60_000) {
      pairs.length = 0;
      continue;
    }
    pairs.push([
      current.close / previous.close - 1,
      current.comparisonClose / previous.comparisonClose - 1,
    ]);
  }
  if (pairs.length < 20) return null;
  const mx = pairs.reduce((s, p) => s + p[0]!, 0) / pairs.length;
  const my = pairs.reduce((s, p) => s + p[1]!, 0) / pairs.length;
  const covariance = pairs.reduce((s, p) => s + (p[0]! - mx) * (p[1]! - my), 0);
  const sx = pairs.reduce((s, p) => s + (p[0]! - mx) ** 2, 0);
  const sy = pairs.reduce((s, p) => s + (p[1]! - my) ** 2, 0);
  return sx > 0 && sy > 0
    ? { value: covariance / Math.sqrt(sx * sy), observedAt: aligned.at(-1)!.sourceTimestamp }
    : null;
}

function unavailableRiskCheck(
  checkedAt: string,
  reason: string,
): FiveBrainsRiskCheck {
  return { status: "UNAVAILABLE", value: null, source: null, checkedAt, observedAt: null, reason };
}

function availableRiskCheck(
  value: number,
  source: string,
  checkedAt: string,
  observedAt: string,
): FiveBrainsRiskCheck {
  return { status: "AVAILABLE", value, source, checkedAt, observedAt, reason: "VERIFIED_FRESH_SOURCE" };
}

function deriveVolatilityShock(candles: NormalizedM1Candle[]): number | null {
  if (candles.length < 30) return null;
  const selected = candles.slice(-30);
  const ranges = selected.slice(1).map((candle, index) => {
    const previousClose = selected[index]!.close;
    return Math.max(candle.high - candle.low, Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose));
  });
  const baseline = ranges.slice(-25, -5);
  const current = ranges.slice(-5);
  if (baseline.length !== 20 || current.length !== 5) return null;
  const baselineAverage = baseline.reduce((sum, range) => sum + range, 0) / baseline.length;
  const currentAverage = current.reduce((sum, range) => sum + range, 0) / current.length;
  return baselineAverage > 0 && Number.isFinite(currentAverage)
    ? Number((currentAverage / baselineAverage).toFixed(4)) : null;
}

export function deriveFiveBrainsRiskChecks(input: {
  now: number;
  candles: NormalizedM1Candle[];
  technicalHistoryValid: boolean;
  paperRisk?: FiveBrainsPaperRiskContext;
  spreadCheck?: FiveBrainsRiskCheck;
}): FiveBrainsRiskChecks {
  const checkedAt = new Date(input.now).toISOString();
  const paper = input.paperRisk;
  const paperObservedAt = paper ? Date.parse(paper.observedAt) : NaN;
  const paperCurrent = Number.isFinite(paperObservedAt) && paperObservedAt <= input.now + 1_000
    && input.now - paperObservedAt <= 60_000;
  const paperCycleAt = paper?.lastCycleAt ? Date.parse(paper.lastCycleAt) : NaN;
  const paperCycleCurrent = Number.isFinite(paperCycleAt) && paperCycleAt <= input.now + 1_000
    && input.now - paperCycleAt <= 60_000;

  const drawdownPct = paperCurrent && paperCycleCurrent && paper
    && typeof paper.maxDrawdownPct === "number" && Number.isFinite(paper.maxDrawdownPct)
    && paper.maxDrawdownPct >= 0 && paper.maxDrawdownPct <= 100
    ? availableRiskCheck(paper.maxDrawdownPct, "FIVE_BRAINS_PAPER_BOOK", checkedAt, paper.lastCycleAt!)
    : unavailableRiskCheck(checkedAt, paper
      ? "PAPER_DRAWDOWN_NOT_FRESH" : "NO_VERIFIED_PAPER_DRAWDOWN");

  let consecutiveLosses = unavailableRiskCheck(checkedAt, paper
    ? "NO_VERIFIED_PAPER_CLOSED_TRADES" : "NO_VERIFIED_PAPER_LOSS_HISTORY");
  if (paperCurrent && paper?.historyValid && paper.closedTrades.length > 0) {
    const trades = [...paper.closedTrades].sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
    const validHistory = trades.every(trade => Number.isFinite(Date.parse(trade.closedAt))
      && Date.parse(trade.closedAt) <= input.now && Number.isFinite(trade.netProfit));
    if (validHistory) {
      let losses = 0;
      for (const trade of trades) {
        if (trade.netProfit >= 0) break;
        losses += 1;
      }
      consecutiveLosses = availableRiskCheck(losses, "FIVE_BRAINS_PAPER_CLOSED_TRADES", checkedAt, paper!.observedAt);
    }
  }

  const shock = input.technicalHistoryValid ? deriveVolatilityShock(input.candles) : null;
  const latestCandleAt = input.candles.at(-1)?.timestamp;
  const shockTime = latestCandleAt ? Date.parse(latestCandleAt) : NaN;
  const volatilityShockMultiple = shock !== null && Number.isFinite(shockTime)
    && shockTime <= input.now && input.now - shockTime <= 15 * 60_000
    ? availableRiskCheck(shock, "AXI_MT5_NATIVE_M1", checkedAt, latestCandleAt!)
    : unavailableRiskCheck(checkedAt, "INSUFFICIENT_OR_STALE_NATIVE_M1");

  return {
    drawdownPct,
    consecutiveLosses,
    volatilityShockMultiple,
    spreadMultiple: input.spreadCheck
      ?? unavailableRiskCheck(checkedAt, "NO_VERIFIED_HISTORICAL_SPREAD_BASELINE"),
    slippageMultiple: unavailableRiskCheck(checkedAt, "PAPER_HAS_NO_BROKER_FILL_SLIPPAGE"),
    portfolioCorrelation: {
      status: "NOT_APPLICABLE",
      value: null,
      source: null,
      checkedAt,
      observedAt: null,
      reason: "FIVE_BRAINS_PAPER_HAS_AT_MOST_ONE_OPEN_POSITION",
    },
  };
}

export async function collectFiveBrainsFeeds(
  request: { accountId: string; symbol: string; comparisonSymbol: string; horizon: MasterDecisionInput["horizon"];
    newsPolicy?: FiveBrainsNewsPolicy; paperRisk?: FiveBrainsPaperRiskContext; captureSpreadHistory?: boolean },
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
  const { from, to } = completedM1Window(now);
  const startOfUtcDay = new Date(now);
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const [brokerData, macro, fundamentals, news] = await Promise.all([
    Promise.allSettled([broker.getM1Candles({ accountId, symbol, from, to, limit: 1500 }),
      broker.getM1Candles({ accountId, symbol: comparisonSymbol, from, to, limit: 1500 }),
      broker.getQuotes([symbol]), broker.getAccountSnapshot(),
      // An independent PAPER book uses its own exposure and closed-trade ledger.
      // Native DEMO positions/history and another heartbeat are not its risk book.
      // The normalized account identity itself requires a fresh, connected MT5 terminal.
      request.paperRisk ? Promise.resolve(null) : broker.getPositions(),
      request.paperRisk ? Promise.resolve(null) : broker.getHistory(startOfUtcDay.toISOString(), checkedAt),
      request.paperRisk ? Promise.resolve(null) : broker.getStatus()]),
    remote("macroCalendar", symbol, now), remote("fundamentals", symbol, now),
    newsReader("en", request.newsPolicy === "PAPER_LATEST_AVAILABLE" ? "LATEST_AVAILABLE" : "RECENT").catch(() => null),
  ]);
  const [candlesResult, comparisonResult, quotesResult, accountResult, positionsResult, historyResult, statusResult] = brokerData;
  const candles = candlesResult.status === "fulfilled" ? candlesResult.value : [];
  const comparison = comparisonResult.status === "fulfilled" ? comparisonResult.value : [];
  const validHistory = validCandles(candles, symbol, Date.parse(from), Date.parse(to));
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
  const corr = validHistory && validCandles(comparison, comparisonSymbol, Date.parse(from), Date.parse(to))
    ? correlation(candles, comparison) : null;
  evidence.statistical = corr === null ? unavailable("MT5_NATIVE_M1", checkedAt, "Insufficient validated continuous aligned comparison history") :
    currentEvidence("MT5_NATIVE_M1", checkedAt, corr.observedAt, 15 * 60_000, now);
  if (corr !== null && evidence.statistical.health === "OK") {
    input.statistical = { correlation: corr.value, directionalBias: "NEUTRAL" };
  }

  const macroProvider = selectFiveBrainsProvider("macroCalendar");
  const macroCheckedAt = new Date(macro.at).toISOString();
  const macroEvidence = macro.value ? currentEvidence(macroProvider.providerId, macroCheckedAt, macro.value.observedAt, 24 * 60 * 60_000, now, macro.value.sourceUrl)
    : { source: macroProvider.providerId, checkedAt: macroCheckedAt, observedAt: null, health: macro.health ?? "UNAVAILABLE", detail: macro.error };
  const events = macro.value?.events;
  const validEvents = Array.isArray(events) && events.length > 0 && events.every((event) => event && typeof event === "object"
    && typeof event.at === "string" && Number.isFinite(Date.parse(event.at))
    && (event.impact === undefined || ["HIGH", "MEDIUM", "LOW"].includes(event.impact))
    && (event.title === undefined || typeof event.title === "string"));
  evidence.macroCalendar = validEvents ? macroEvidence : { ...macroEvidence, health: macro.value ? "INVALID" : macroEvidence.health };
  if (macroProvider.mode === "public" && macro.value?.coverage) {
    const coverage = macroCoverageAt(macro.value.coverage as MacroCoverage[], now);
    evidence.macroCalendar = { ...evidence.macroCalendar, coverage,
      detail: describeMacroCoverage(coverage),
      health: macro.value.health === "UNAVAILABLE" ? "UNAVAILABLE"
        : !coverage.every((item) => item.health === "OK") ? "DEGRADED"
        : validEvents && officialScheduleCheckedAt(coverage) ? "OK" : evidence.macroCalendar.health };
  }
  if (evidence.macroCalendar.health === "OK" && Array.isArray(events)) {
    const macroEvents = events as MacroEvent[];
    const upcoming = macroEvents.filter((event) => event.impact === "HIGH" && Date.parse(event.at) >= now)
      .map((event) => (Date.parse(event.at) - now) / 60_000).sort((a, b) => a - b)[0];
    if (upcoming !== undefined) input.safety = { minutesToHighImpactEvent: upcoming };
  }
  const newsPolicy = request.newsPolicy ?? "INDEPENDENT_CONFIRMATION";
  const articles = verifiedCurrentNews(news?.items ?? [], symbol, now, newsPolicy);
  const independentlyQualified = new Set(verifiedCurrentNews(news?.items ?? [], symbol, now).map(item => item.id));
  const singleSourceAcceptedCount = articles.filter(item => !independentlyQualified.has(item.id)).length;
  evidence.news = articles.length ? {
    ...currentEvidence("PUBLISHER_RSS", checkedAt, articles[0]!.publishedAt,
      newsPolicy === "PAPER_LATEST_AVAILABLE" ? Infinity : 6 * 60 * 60_000, now, articles[0]!.canonicalUrl),
    newsPolicy, singleSourceAcceptedCount,
    detail: newsPolicy === "PAPER_LATEST_AVAILABLE"
      ? `PAPER: ultima informazione pertinente disponibile, senza limite fisso di 6 ore. Pubblicata ${articles[0]!.publishedAt}; età ${(Math.max(0, now - Date.parse(articles[0]!.publishedAt)) / 3600000).toFixed(1)} ore. ${now - Date.parse(articles[0]!.publishedAt) > 6 * 3600000 ? "Contesto meno recente, non una notizia fresca." : "Pubblicazione nelle ultime 6 ore."} Fonte identificata; conferma indipendente non obbligatoria. Nessuna freschezza dei prezzi o validità dei segnali viene estesa.`
      : newsPolicy === "PAPER_SINGLE_SOURCE"
      ? `Soglia sperimentale PAPER: basta 1 fonte identificata, notizia pertinente e pubblicata nelle ultime 6 ore. ${articles.length} notizie accettate; ${singleSourceAcceptedCount} senza conferma indipendente. Anteprime distinte dai risultati pubblicati; nessun impatto di mercato presunto.`
      : `${articles.length} current reports selected using publisher corroboration or licensed original-agency provenance; recent flash/preview reports take priority. Leading report: ${newsEdition(articles[0]!)}. Previews are expectations, not released economic results; no actual market impact is inferred.`,
  }
    : { ...unavailable("PUBLISHER_RSS", checkedAt, newsPolicy === "PAPER_LATEST_AVAILABLE"
      ? "PAPER: nessuna informazione pertinente utilizzabile nei feed disponibili, anche oltre le 6 ore. Ricerca ripetuta automaticamente; informazioni contraddette o superate restano escluse."
      : newsPolicy === "PAPER_SINGLE_SOURCE"
      ? "Soglia PAPER: serve almeno 1 notizia pertinente da fonte identificata nelle ultime 6 ore. Nessuna disponibile; notizie contraddittorie o scadute restano escluse."
      : "No current symbol-specific publisher reports corroborated by an independent fresh source; standalone, contradictory and expired news do not influence the signal."),
    newsPolicy, singleSourceAcceptedCount: 0 };
  if (articles.length && evidence.macroCalendar.health === "OK") {
    const weighted = articles.reduce((sum, item) => sum + (item.sentiment === "supportive" ? 1 : item.sentiment === "adverse" ? -1 : 0), 0);
    input.macroNews = { score: Math.max(0, Math.min(100, 50 + weighted * 8)), confidence: Math.min(75, 40 + articles.length * 5) };
  }
  if (newsReader === getNewsSnapshot && news) discardNewsContent(news);
  const fundamentalProvider = fundamentalProviderFor(symbol);
  const metrics = fundamentals.value?.metrics;
  const numericMetrics = ["epsTtm", "epsForward", "expectedEpsGrowthPct", "revenueGrowthPct", "operatingMarginPct", "roePct", "debtToEquity", "sectorPeMedian"];
  const indexLikeInstrument = isIndexLikeInstrument(symbol);
  const indexContext = (metrics as FundamentalInput | undefined)?.indexContext;
  const compatibleIndexMetrics = fundamentalProvider.providerId === "factset-public-sp500-report"
    && supportsPublicIndexFundamentals(symbol) && indexContext?.underlying === "S&P 500"
    && indexContext.basis === "PUBLIC_INDEX_AGGREGATE_FORECAST"
    && Number.isInteger(indexContext.forecastYear)
    && (indexContext.reportedForwardPe == null || validPrice(indexContext.reportedForwardPe))
    && (["ANNUAL", "QUARTERLY"].includes(indexContext.revenueForecastPeriod ?? ""))
    && ["expectedEpsGrowthPct", "revenueGrowthPct"].some(key =>
      typeof (metrics as Record<string, unknown>)?.[key] === "number"
      && Number.isFinite((metrics as Record<string, number>)[key]))
    && ["epsTtm", "epsForward", "operatingMarginPct", "roePct", "debtToEquity"].every(key =>
      (metrics as Record<string, unknown>)[key] == null);
  const validMetrics = (!indexLikeInstrument || compatibleIndexMetrics) && metrics && typeof metrics === "object" && !Array.isArray(metrics) &&
    numericMetrics.some((key) => typeof (metrics as Record<string, unknown>)[key] === "number"
      && Number.isFinite((metrics as Record<string, number>)[key])) &&
    numericMetrics.every((key) => (metrics as Record<string, unknown>)[key] == null || typeof (metrics as Record<string, unknown>)[key] === "number"
      && Number.isFinite((metrics as Record<string, number>)[key]));
  evidence.fundamentals = indexLikeInstrument && fundamentalProvider.providerId !== "factset-public-sp500-report"
    ? { source: fundamentalProvider.providerId, checkedAt, observedAt: fundamentals.value?.observedAt ?? null,
      health: "UNAVAILABLE", detail: "Company EPS, revenue and margin fields do not describe an ETF or index/CFD; no constituent aggregate is inferred.",
      ...(fundamentals.value?.sourceUrl ? { sourceUrl: fundamentals.value.sourceUrl } : {}) }
    : fundamentals.value
      ? { ...currentEvidence(fundamentalProvider.providerId, checkedAt, fundamentals.value.observedAt,
        fundamentalProvider.providerId === "sec-edgar-companyfacts" ? SEC_FUNDAMENTALS_FRESHNESS_MS
          : fundamentalProvider.providerId === "factset-public-sp500-report" ? 8 * 24 * 60 * 60_000 : 7 * 24 * 60 * 60_000,
        now, fundamentals.value.sourceUrl),
        ...(typeof fundamentals.value.detail === "string" ? { detail: fundamentals.value.detail } : {}),
        ...(!validMetrics ? { health: "INVALID" as const } : {}) }
      : { source: fundamentalProvider.providerId, checkedAt, observedAt: null, health: fundamentals.health ?? "UNAVAILABLE",
        detail: fundamentals.error ?? "No compatible verified fundamentals provider is configured." };
  if (evidence.fundamentals.health === "OK" && market) input.fundamentals = { ...(metrics as FundamentalInput), price: (market.bid + market.ask) / 2 };
  const account = accountResult.status === "fulfilled" ? accountResult.value : null;
  const positions = positionsResult.status === "fulfilled" ? positionsResult.value : null;
  const history = historyResult.status === "fulfilled" ? historyResult.value : null;
  const status = statusResult.status === "fulfilled" ? statusResult.value : null;
  const accountFreshness = account?.observedAt
    ? currentEvidence("AXI_MT5_ACCOUNT", checkedAt, account.observedAt, 60_000, now).health === "OK"
    : false;
  const accountValid = account && account.externalAccountId === accountId && accountFreshness
    && account.accountEnvironment === "DEMO" && account.terminalType === "MT5"
    && account.accountIdentityVerified === true && validPrice(account.balance) &&
    validPrice(account.equity) && typeof account.margin === "number" && Number.isFinite(account.margin) &&
    account.margin >= 0 && (request.paperRisk ? true : positions && history && status?.connected === true);
  const accountQuoteVerified = !!account && account.externalAccountId === accountId && accountFreshness
    && account.accountEnvironment === "DEMO" && account.terminalType === "MT5"
    && account.accountIdentityVerified === true && (request.paperRisk ? true : status?.connected === true);
  evidence.account = accountValid ? { source: "AXI_MT5_ACCOUNT", checkedAt, observedAt: account!.observedAt!, health: "OK" }
    : unavailable("AXI_MT5_ACCOUNT", checkedAt, [
      accountResult.status === "rejected" ? "MT5_ACCOUNT_READ_UNAVAILABLE" : null,
      account && account.externalAccountId !== accountId ? "MT5_ACCOUNT_SCOPE_MISMATCH" : null,
      account && !accountFreshness ? "MT5_ACCOUNT_STALE" : null,
      account && account.accountIdentityVerified !== true ? "MT5_IDENTITY_UNVERIFIED" : null,
      account && account.accountEnvironment !== "DEMO" ? "MT5_DEMO_REQUIRED" : null,
      !request.paperRisk && !positions ? "MT5_POSITIONS_UNAVAILABLE" : null,
      !request.paperRisk && !history ? "MT5_HISTORY_UNAVAILABLE" : null,
      !request.paperRisk && status?.connected !== true ? "MT5_HEALTH_UNAVAILABLE" : null,
    ].filter(Boolean).join(" · ") || "MT5_ACCOUNT_CONTRACT_INVALID");
  const closedPnl = history?.filter((entry) => entry.status === "closed" && entry.closedAt &&
    Date.parse(entry.closedAt) >= startOfUtcDay.getTime() && Date.parse(entry.closedAt) <= now
    && typeof entry.profit === "number" && Number.isFinite(entry.profit)
    && (!entry.currency || entry.currency === account?.currency))
    .reduce((sum, entry) => sum + (entry.profit ?? 0), 0) ?? 0;
  let spreadCheck: FiveBrainsRiskCheck | undefined;
  if (request.captureSpreadHistory) {
    try {
      const observations = accountQuoteVerified && quote
        ? await recordAndReadFiveBrainsSpreadHistory({ now, accountId, symbol, quote })
        : [];
      spreadCheck = deriveFiveBrainsSpreadRiskCheck({
        now, accountId, symbol, accountVerified: accountQuoteVerified, currentQuote: quote ?? null, observations,
      });
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : "unknown error" },
        "Five Brains spread history unavailable; risk control remains unavailable");
      spreadCheck = { status: "UNAVAILABLE", value: null, source: FIVE_BRAINS_SPREAD_SOURCE,
        checkedAt, observedAt: null, reason: "SPREAD_HISTORY_STORE_UNAVAILABLE" };
    }
  }
  const riskChecks = deriveFiveBrainsRiskChecks({
    now, candles, technicalHistoryValid: validHistory, paperRisk: request.paperRisk, spreadCheck,
  });
  const paperLoss = request.paperRisk ? paperDailyLoss(request.paperRisk, now) : null;
  const unavailableRiskControls = Object.values(riskChecks)
    .filter(check => check.status === "UNAVAILABLE").length + (request.paperRisk && paperLoss === null ? 1 : 0);
  input.safety = { ...input.safety, brokerConnected: !!accountValid,
    dataHealth: evidence.technical.health === "OK" ? "OK" : "STALE",
    ...(paperLoss !== null ? { dailyLossPct: paperLoss } : {}),
    ...(accountValid && !request.paperRisk ? {
      dailyLossPct: Math.max(0, -(closedPnl + Math.min(0, account.equity - account.balance)) / account.balance * 100) } : {}),
    ...(accountValid && !request.paperRisk ? {
      riskScore: Math.min(100, Math.max(0, account.margin! / account.equity * 100)) } : {}) };
  input.safety = {
    ...input.safety,
    ...(riskChecks.drawdownPct.status === "AVAILABLE" ? { drawdownPct: riskChecks.drawdownPct.value } : {}),
    ...(riskChecks.consecutiveLosses.status === "AVAILABLE"
      ? { consecutiveLosses: riskChecks.consecutiveLosses.value } : {}),
    ...(riskChecks.volatilityShockMultiple.status === "AVAILABLE"
      ? { volatilityShockMultiple: riskChecks.volatilityShockMultiple.value } : {}),
    ...(riskChecks.spreadMultiple.status === "AVAILABLE"
      ? { spreadMultiple: riskChecks.spreadMultiple.value } : {}),
    unavailableRiskControls,
  };
  return { input, market, evidence,
    riskChecks,
    ready: !!market && (["technical", "macroCalendar", "news", "fundamentals", "statistical", "account"] as FeedName[])
      .every((name) => evidence[name].health === "OK") };
}