import type { DemoQualityInput, InputProvenance } from "./demoInputQuality";
import {
  NYSE_CALENDAR_SUPPORTED_YEARS,
  resolveNyseSessions,
  type NyseSession,
} from "./nyseCalendar";

export type QqqGuideProvider = "YAHOO_FINANCE" | "STOOQ" | "ALPHA_VANTAGE";

/** Retained for callers using the former explicit, licensed adapter contract. */
export interface InvestingQqqFeedConfiguration {
  endpoint: string;
  source: "INVESTING_COM";
  licensed: true;
  verified: true;
  verificationEvidence: string;
  cacheTtlMs: number;
}

export interface GuideQqqFeedConfiguration {
  provider: QqqGuideProvider;
  apiKey?: string;
  cacheTtlMs: number;
}

export interface QqqDailyCandle {
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface InvestingQqqDailyValue {
  symbol: "QQQ";
  sessionDate: string;
  publicationTime: string;
  candle: QqqDailyCandle;
  provenance: InputProvenance;
}

export interface VerifiedQqqDailyValue extends InvestingQqqDailyValue {
  provider: QqqGuideProvider;
  sourceTimestamp: string;
  retrievedAt: string;
  provenance: InputProvenance & { source: QqqGuideProvider };
}

export type QqqDailyValue = InvestingQqqDailyValue | VerifiedQqqDailyValue;

export type QqqPreviousDailyResult =
  | {
      state: "READY";
      data: QqqDailyValue;
      qualityInput: DemoQualityInput<QqqDailyValue>;
      cached: boolean;
      cacheExpiresAt: string;
      nextRetryAt?: undefined;
    }
  | {
      state: "WAIT_DATA";
      reason: string;
      nextRetryAt?: string;
    };

export type QqqJsonFetcher = (explicitEndpoint: string) => Promise<unknown>;

export interface QqqPreviousDailyRequest {
  /** New York session date for which Berto needs the prior QQQ daily candle. */
  sessionDate: string;
  /** Optional for backwards compatibility; when supplied it must match the calendar. */
  previousSessionDate: string;
  sessionKind?: "REGULAR" | "HALF_DAY";
  previousSessionKind?: "REGULAR" | "HALF_DAY";
  dataSource?: "YAHOO" | "STOOQ" | "ALPHA_VANTAGE";
  now?: string | Date;
}

export const QQQ_DAILY_RETRY_MS = 15 * 60_000;

const SOURCE_BY_PROVIDER: Record<QqqGuideProvider, {
  source: QqqGuideProvider;
  providerName: string;
  sourceId: string;
  evidence: string;
}> = {
  YAHOO_FINANCE: {
    source: "YAHOO_FINANCE",
    providerName: "Yahoo Finance",
    sourceId: "query1.finance.yahoo.com:v8/finance/chart/QQQ",
    evidence: "Direct Yahoo Finance chart response for exact QQQ session date; provider session timestamp and OHLC were validated.",
  },
  STOOQ: {
    source: "STOOQ",
    providerName: "Stooq",
    sourceId: "stooq.com:q/d/l:qqq.us",
    evidence: "Direct Stooq daily CSV response for exact QQQ session date; response date and OHLC were validated.",
  },
  ALPHA_VANTAGE: {
    source: "ALPHA_VANTAGE",
    providerName: "Alpha Vantage",
    sourceId: "alphavantage.co:TIME_SERIES_DAILY:QQQ",
    evidence: "Direct Alpha Vantage daily response for exact QQQ session date; response date and OHLC were validated.",
  },
};

/**
 * Creates a QQQ daily adapter for an explicit provider. Free-feed providers are
 * contacted directly; endpoint selection is fixed to the provider's documented
 * host, and their actual returned session/date/OHLC are validated before use.
 */
export function createQqqPreviousDailySource(
  configuration: InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration | undefined,
  fetchJson: QqqJsonFetcher,
) {
  let cached: {
    key: string;
    fetchedAtMs: number;
    result: Extract<QqqPreviousDailyResult, { state: "READY" }>;
  } | undefined;
  let lastWait: { key: string; retryAt: number; reason: string } | undefined;

  return {
    async getPreviousDaily(request: QqqPreviousDailyRequest): Promise<QqqPreviousDailyResult> {
      const activeConfiguration = resolveProviderConfiguration(configuration, request.dataSource);
      const configProblem = validateConfiguration(activeConfiguration);
      if (configProblem) return { state: "WAIT_DATA", reason: configProblem };
      const dates = resolveRequestDates(request);
      if ("reason" in dates) return { state: "WAIT_DATA", reason: dates.reason };

      const nowMs = request.now instanceof Date
        ? request.now.getTime()
        : Date.parse(request.now ?? new Date().toISOString());
      if (!Number.isFinite(nowMs)) {
        return { state: "WAIT_DATA", reason: "A valid adapter clock timestamp is required." };
      }
      const providerKey = "provider" in activeConfiguration!
        ? activeConfiguration!.provider
        : activeConfiguration!.source;
      const key = `${dates.current.date}|${dates.previous.date}|${providerKey}`;
      if (cached?.key === key && nowMs >= cached.fetchedAtMs
        && nowMs - cached.fetchedAtMs < activeConfiguration!.cacheTtlMs) {
        return { ...cached.result, cached: true };
      }
      if (lastWait?.key === key && nowMs < lastWait.retryAt) {
        return {
          state: "WAIT_DATA",
          reason: lastWait.reason,
          nextRetryAt: new Date(lastWait.retryAt).toISOString(),
        };
      }
      const priorClose = Date.parse(dates.previous.closeAt!);
      if (nowMs < priorClose) {
        const reason = `QQQ ${dates.previous.date} daily candle is not eligible until the prior NYSE session closes.`;
        return {
          state: "WAIT_DATA",
          reason,
          nextRetryAt: new Date(priorClose).toISOString(),
        };
      }

      let payload: unknown;
      try {
        payload = await fetchJson(buildProviderEndpoint(activeConfiguration!, dates.previous.date, dates.current.date));
      } catch (error) {
        const reason = error instanceof Error
          ? `Configured QQQ provider request failed: ${error.message}`
          : "Configured QQQ provider request failed.";
        return rememberWait(key, nowMs, reason);
      }

      const parsed = "provider" in activeConfiguration!
        ? parseGuideProviderPayload(payload, activeConfiguration!.provider, dates.previous)
        : parseInvestingDailyPayload(payload, nowMs);
      if (!parsed) {
        return rememberWait(
          key,
          nowMs,
          `Configured ${providerLabel(activeConfiguration!)} response did not contain a valid QQQ daily candle for ${dates.previous.date} with verifiable source date and OHLC.`,
        );
      }
      if (parsed.sessionDate !== dates.previous.date) {
        return rememberWait(key, nowMs, "QQQ provider session date does not match the previous NYSE trading session.");
      }
      const retrievedAt = new Date(nowMs).toISOString();
      const data: QqqDailyValue = "provider" in parsed
        ? { ...parsed, publicationTime: retrievedAt, retrievedAt }
        : parsed;
      const qualityInput: DemoQualityInput<QqqDailyValue> = {
        value: data,
        source: data.provenance.source,
        symbol: "QQQ",
        observedAt: data.publicationTime,
        provenance: data.provenance,
      };
      const result: Extract<QqqPreviousDailyResult, { state: "READY" }> = {
        state: "READY",
        data,
        qualityInput,
        cached: false,
        cacheExpiresAt: new Date(nowMs + activeConfiguration!.cacheTtlMs).toISOString(),
      };
      cached = { key, fetchedAtMs: nowMs, result };
      lastWait = undefined;
      return result;
    },

    getSettings(): Record<string, unknown> {
      return qqqFeedReadInfo(configuration);
    },
  };

  function rememberWait(key: string, nowMs: number, reason: string): QqqPreviousDailyResult {
    const retryAt = nowMs + QQQ_DAILY_RETRY_MS;
    lastWait = { key, retryAt, reason };
    return { state: "WAIT_DATA", reason, nextRetryAt: new Date(retryAt).toISOString() };
  }
}

export function createConfiguredGuideQqqSource(
  fetchJson: QqqJsonFetcher,
) {
  const providerValue = process.env["DEMO_QQQ_PROVIDER"] ?? "YAHOO_FINANCE";
  const validProvider = ["YAHOO_FINANCE", "STOOQ", "ALPHA_VANTAGE"].includes(providerValue);
  const configuration: GuideQqqFeedConfiguration | undefined = validProvider
    ? {
        provider: providerValue as QqqGuideProvider,
        ...(process.env["ALPHA_VANTAGE_API_KEY"]
          ? { apiKey: process.env["ALPHA_VANTAGE_API_KEY"] }
          : {}),
        cacheTtlMs: positiveInteger(process.env["DEMO_QQQ_CACHE_TTL_MS"], 60_000),
      }
    : undefined;
  return createQqqPreviousDailySource(configuration, fetchJson);
}

export function qqqFeedReadInfo(
  configuration: InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration | undefined,
): Record<string, unknown> {
  const provider = !configuration
    ? undefined
    : "provider" in configuration ? configuration.provider : "INVESTING_COM";
  return {
    provider: provider ?? "UNCONFIGURED",
    symbol: "QQQ",
    timeframe: "1d",
    retryAfterCloseMs: QQQ_DAILY_RETRY_MS,
    directProviderRequest: true,
    apiKeyConfigured: configuration && "provider" in configuration
      && configuration.provider === "ALPHA_VANTAGE"
      ? Boolean(configuration.apiKey)
      : undefined,
    calendarSupportedYears: NYSE_CALENDAR_SUPPORTED_YEARS,
    ready: configuration !== undefined
      && (!("provider" in configuration)
        || configuration.provider !== "ALPHA_VANTAGE"
        || Boolean(configuration.apiKey)),
  };
}

function resolveRequestDates(request: QqqPreviousDailyRequest):
  | { current: NyseSession; previous: NyseSession }
  | { reason: string } {
  const resolved = resolveNyseSessions(request.sessionDate);
  if (resolved.state !== "READY") return { reason: resolved.reason };
  if (request.previousSessionDate !== resolved.previous.date) {
    return { reason: `Requested previousSessionDate must be ${resolved.previous.date}, the previous NYSE trading session.` };
  }
  if (request.sessionKind && request.sessionKind !== resolved.current.kind) {
    return { reason: `Requested sessionKind does not match NYSE calendar ${resolved.current.kind}.` };
  }
  if (request.previousSessionKind && request.previousSessionKind !== resolved.previous.kind) {
    return { reason: `Requested previousSessionKind does not match NYSE calendar ${resolved.previous.kind}.` };
  }
  return resolved;
}

function validateConfiguration(
  configuration: InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration | undefined,
): string | undefined {
  if (!configuration) {
    return "No supported QQQ source is configured; choose Yahoo Finance, Stooq, or Alpha Vantage.";
  }
  if ("provider" in configuration) {
    if (!["YAHOO_FINANCE", "STOOQ", "ALPHA_VANTAGE"].includes(configuration.provider)) {
      return "Configured QQQ source is not a provider named in the Berto guide.";
    }
    if (!Number.isSafeInteger(configuration.cacheTtlMs) || configuration.cacheTtlMs <= 0) {
      return "Configured QQQ source must specify a positive integer cache TTL in milliseconds.";
    }
    if (configuration.provider === "ALPHA_VANTAGE" && !nonEmpty(configuration.apiKey)) {
      return "Alpha Vantage was selected but ALPHA_VANTAGE_API_KEY is not configured.";
    }
    return undefined;
  }
  let endpoint: URL;
  try {
    endpoint = new URL(configuration.endpoint);
  } catch {
    return "Former explicit QQQ endpoint configuration is not a valid URL.";
  }
  if (endpoint.protocol !== "https:") return "Configured QQQ feed endpoint must use HTTPS.";
  if (configuration.source !== "INVESTING_COM"
    || configuration.licensed !== true
    || configuration.verified !== true
    || !nonEmpty(configuration.verificationEvidence)) {
    return "Legacy Investing.com QQQ feed must be explicitly marked licensed and verified with evidence.";
  }
  if (!Number.isSafeInteger(configuration.cacheTtlMs) || configuration.cacheTtlMs <= 0) {
    return "Configured QQQ feed must specify a positive integer cache TTL in milliseconds.";
  }
  return undefined;
}

function resolveProviderConfiguration(
  configuration: InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration | undefined,
  dataSource?: QqqPreviousDailyRequest["dataSource"],
): InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration | undefined {
  if (!dataSource || !configuration || !("provider" in configuration)) return configuration;
  const provider: QqqGuideProvider = dataSource === "YAHOO"
    ? "YAHOO_FINANCE"
    : dataSource === "STOOQ"
      ? "STOOQ"
      : "ALPHA_VANTAGE";
  return { ...configuration, provider };
}

function buildProviderEndpoint(
  configuration: InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration,
  previousDate: string,
  targetDate: string,
): string {
  if (!("provider" in configuration)) return configuration.endpoint;
  if (configuration.provider === "YAHOO_FINANCE") {
    const start = new Date(`${previousDate}T00:00:00.000Z`).getTime() / 1_000;
    const end = new Date(`${targetDate}T00:00:00.000Z`).getTime() / 1_000 + 86_400;
    const url = new URL("https://query1.finance.yahoo.com/v8/finance/chart/QQQ");
    url.searchParams.set("period1", String(Math.floor(start)));
    url.searchParams.set("period2", String(Math.floor(end)));
    url.searchParams.set("interval", "1d");
    url.searchParams.set("events", "history");
    return url.toString();
  }
  if (configuration.provider === "STOOQ") {
    const url = new URL("https://stooq.com/q/d/l/");
    url.searchParams.set("s", "qqq.us");
    url.searchParams.set("i", "d");
    url.searchParams.set("d1", previousDate.replaceAll("-", ""));
    url.searchParams.set("d2", previousDate.replaceAll("-", ""));
    return url.toString();
  }
  const url = new URL("https://www.alphavantage.co/query");
  url.searchParams.set("function", "TIME_SERIES_DAILY");
  url.searchParams.set("symbol", "QQQ");
  url.searchParams.set("datatype", "csv");
  url.searchParams.set("apikey", configuration.apiKey ?? "");
  return url.toString();
}

function parseGuideProviderPayload(
  payload: unknown,
  provider: QqqGuideProvider,
  expectedSession: NyseSession,
): VerifiedQqqDailyValue | undefined {
  let sessionDate: string | undefined;
  let sourceTimestamp: string | undefined;
  let candle: QqqDailyCandle | undefined;
  if (provider === "YAHOO_FINANCE") {
    const result = isRecord(payload) && isRecord(payload["chart"])
      && Array.isArray(payload["chart"]["result"])
      ? payload["chart"]["result"][0]
      : undefined;
    if (!isRecord(result) || !isRecord(result["meta"])
      || result["meta"]["symbol"] !== "QQQ"
      || !Array.isArray(result["timestamp"])
      || !isRecord(result["indicators"])
      || !Array.isArray(result["indicators"]["quote"])) return undefined;
    const quote = result["indicators"]["quote"][0];
    if (!isRecord(quote)) return undefined;
    const timestamps = result["timestamp"] as unknown[];
    const opens = quote["open"];
    const highs = quote["high"];
    const lows = quote["low"];
    const closes = quote["close"];
    if (!Array.isArray(opens) || !Array.isArray(highs) || !Array.isArray(lows) || !Array.isArray(closes)) return undefined;
    const match = timestamps.findIndex((timestamp) =>
      typeof timestamp === "number" && nyDate(new Date(timestamp * 1_000).toISOString()) === expectedSession.date,
    );
    if (match < 0) return undefined;
    const timestamp = timestamps[match];
    sessionDate = expectedSession.date;
    sourceTimestamp = new Date((timestamp as number) * 1_000).toISOString();
    candle = { open: opens[match] as number, high: highs[match] as number, low: lows[match] as number, close: closes[match] as number };
  } else if (provider === "STOOQ") {
    if (typeof payload !== "string") return undefined;
    const row = payload.trim().split(/\r?\n/).slice(1)
      .map((line) => line.split(","))
      .find((columns) => columns[0] === expectedSession.date);
    if (!row || row.length < 5) return undefined;
    sessionDate = row[0];
    sourceTimestamp = `${row[0]}T00:00:00.000Z`;
    candle = { open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]) };
  } else {
    if (typeof payload === "string") {
      const lines = payload.trim().split(/\r?\n/);
      const headers = lines[0]?.split(",").map((header) => header.trim().toLowerCase());
      if (!headers) return undefined;
      const indexes = ["timestamp", "open", "high", "low", "close"].map((name) => headers.indexOf(name));
      if (indexes.some((index) => index < 0)) return undefined;
      const row = lines.slice(1).map((line) => line.split(","))
        .find((columns) => columns[indexes[0]!] === expectedSession.date);
      if (!row) return undefined;
      sessionDate = row[indexes[0]!];
      sourceTimestamp = `${sessionDate}T00:00:00.000Z`;
      candle = {
        open: Number(row[indexes[1]!]),
        high: Number(row[indexes[2]!]),
        low: Number(row[indexes[3]!]),
        close: Number(row[indexes[4]!]),
      };
    } else {
      if (!isRecord(payload) || !isRecord(payload["Meta Data"])
        || payload["Meta Data"]["2. Symbol"] !== "QQQ"
        || !isRecord(payload["Time Series (Daily)"])) return undefined;
      const row = payload["Time Series (Daily)"][expectedSession.date];
      if (!isRecord(row)) return undefined;
      sessionDate = expectedSession.date;
      sourceTimestamp = `${expectedSession.date}T00:00:00.000Z`;
      candle = {
        open: Number(row["1. open"]),
        high: Number(row["2. high"]),
        low: Number(row["3. low"]),
        close: Number(row["4. close"]),
      };
    }
  }
  if (!isDateOnly(sessionDate) || !isIsoTimestamp(sourceTimestamp) || !validCandle(candle)) return undefined;
  const sourceInfo = SOURCE_BY_PROVIDER[provider];
  return {
    symbol: "QQQ",
    sessionDate,
    sourceTimestamp,
    retrievedAt: "",
    publicationTime: "",
    candle,
    provider,
    provenance: {
      source: provider,
      provider: sourceInfo.providerName,
      sourceId: sourceInfo.sourceId,
      verified: true,
      evidence: sourceInfo.evidence,
      publishedAt: sourceTimestamp,
      sessionDate,
      timeframe: "1d",
    },
  };
}

function parseInvestingDailyPayload(value: unknown, nowMs: number): InvestingQqqDailyValue | undefined {
  if (!isRecord(value) || !isRecord(value.candle) || !isRecord(value.provenance)) return undefined;
  const { open, high, low, close } = value.candle;
  const provenance = value.provenance;
  if (value.symbol !== "QQQ"
    || !isDateOnly(value.sessionDate)
    || !isIsoTimestamp(value.publicationTime)
    || Date.parse(value.publicationTime) > nowMs
    || !validCandle({ open, high, low, close })
    || provenance.source !== "INVESTING_COM"
    || provenance.verified !== true
    || !nonEmpty(provenance.provider)
    || !nonEmpty(provenance.sourceId)
    || !nonEmpty(provenance.evidence)
    || (provenance.publishedAt !== undefined && provenance.publishedAt !== value.publicationTime)
    || (provenance.sessionDate !== undefined && provenance.sessionDate !== value.sessionDate)) {
    return undefined;
  }
  return {
    symbol: "QQQ",
    sessionDate: value.sessionDate,
    publicationTime: value.publicationTime,
    candle: { open: open as number, high: high as number, low: low as number, close: close as number },
    provenance: {
      source: "INVESTING_COM",
      provider: provenance.provider,
      sourceId: provenance.sourceId,
      verified: true,
      evidence: provenance.evidence,
      publishedAt: value.publicationTime,
      sessionDate: value.sessionDate,
      timeframe: "1d",
    },
  };
}

function validCandle(value: unknown): value is QqqDailyCandle {
  if (!isRecord(value)) return false;
  const { open, high, low, close } = value;
  return [open, high, low, close].every(isPositive)
    && (high as number) >= Math.max(open as number, close as number)
    && (low as number) <= Math.min(open as number, close as number);
}

function providerLabel(configuration: InvestingQqqFeedConfiguration | GuideQqqFeedConfiguration): string {
  return "provider" in configuration ? SOURCE_BY_PROVIDER[configuration.provider].providerName : "Investing.com";
}

function nyDate(timestamp: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}