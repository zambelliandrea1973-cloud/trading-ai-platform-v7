import type { DemoQualityInput, InputProvenance } from "./demoInputQuality";

export interface InvestingQqqFeedConfiguration {
  /** Exact licensed/verified JSON endpoint supplied by deployment configuration. */
  endpoint: string;
  source: "INVESTING_COM";
  licensed: true;
  verified: true;
  verificationEvidence: string;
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

export type QqqPreviousDailyResult =
  | {
      state: "READY";
      data: InvestingQqqDailyValue;
      qualityInput: DemoQualityInput<InvestingQqqDailyValue>;
      cached: boolean;
      cacheExpiresAt: string;
    }
  | {
      state: "WAIT_DATA";
      reason: string;
    };

export type QqqJsonFetcher = (explicitEndpoint: string) => Promise<unknown>;

export interface QqqPreviousDailyRequest {
  /** New York session date for which Berto needs the prior QQQ daily candle. */
  sessionDate: string;
  /** Explicit prior US trading session date, supplied by caller/calendar. */
  previousSessionDate: string;
  now?: string | Date;
}

/**
 * Creates an adapter bound to one explicit authorized endpoint. No endpoint,
 * provider URL, symbol alias, quote, or session date is inferred by this module.
 */
export function createQqqPreviousDailySource(
  configuration: InvestingQqqFeedConfiguration | undefined,
  fetchJson: QqqJsonFetcher,
) {
  let cached: {
    key: string;
    fetchedAtMs: number;
    result: Extract<QqqPreviousDailyResult, { state: "READY" }>;
  } | undefined;

  return {
    async getPreviousDaily(request: QqqPreviousDailyRequest): Promise<QqqPreviousDailyResult> {
      const configProblem = validateConfiguration(configuration);
      if (configProblem) return { state: "WAIT_DATA", reason: configProblem };
      if (!isDateOnly(request.sessionDate)
        || !isDateOnly(request.previousSessionDate)
        || request.previousSessionDate >= request.sessionDate) {
        return {
          state: "WAIT_DATA",
          reason: "Explicit valid New York sessionDate and earlier previousSessionDate are required.",
        };
      }

      const nowMs = request.now instanceof Date
        ? request.now.getTime()
        : Date.parse(request.now ?? new Date().toISOString());
      if (!Number.isFinite(nowMs)) {
        return { state: "WAIT_DATA", reason: "A valid adapter clock timestamp is required." };
      }
      const key = `${request.sessionDate}|${request.previousSessionDate}`;
      if (cached?.key === key && nowMs >= cached.fetchedAtMs
        && nowMs - cached.fetchedAtMs < configuration!.cacheTtlMs) {
        return { ...cached.result, cached: true };
      }

      let payload: unknown;
      try {
        payload = await fetchJson(configuration!.endpoint);
      } catch (error) {
        return {
          state: "WAIT_DATA",
          reason: error instanceof Error
            ? `Configured QQQ feed request failed: ${error.message}`
            : "Configured QQQ feed request failed.",
        };
      }

      const parsed = parseInvestingDailyPayload(payload);
      if (!parsed) {
        return {
          state: "WAIT_DATA",
          reason: "Configured QQQ feed response lacks valid Investing.com provenance, publication time, session date, or daily OHLC.",
        };
      }
      if (parsed.symbol !== "QQQ") {
        return { state: "WAIT_DATA", reason: "Configured daily feed symbol is not QQQ." };
      }
      if (parsed.sessionDate !== request.previousSessionDate) {
        return {
          state: "WAIT_DATA",
          reason: "Configured feed sessionDate does not match the explicitly requested previousSessionDate.",
        };
      }
      if (Date.parse(parsed.publicationTime) > nowMs) {
        return { state: "WAIT_DATA", reason: "Configured feed publicationTime is in the future." };
      }

      const data: InvestingQqqDailyValue = parsed;
      const result: Extract<QqqPreviousDailyResult, { state: "READY" }> = {
        state: "READY",
        data,
        qualityInput: {
          value: data,
          source: "INVESTING_COM",
          symbol: "QQQ",
          observedAt: data.publicationTime,
          provenance: data.provenance,
        },
        cached: false,
        cacheExpiresAt: new Date(nowMs + configuration!.cacheTtlMs).toISOString(),
      };
      cached = { key, fetchedAtMs: nowMs, result };
      return result;
    },
  };
}

function validateConfiguration(
  configuration: InvestingQqqFeedConfiguration | undefined,
): string | undefined {
  if (!configuration) {
    return "Investing.com QQQ JSON feed is not configured; no endpoint was guessed.";
  }
  let endpoint: URL;
  try {
    endpoint = new URL(configuration.endpoint);
  } catch {
    return "Configured Investing.com QQQ feed endpoint is not a valid explicit URL.";
  }
  if (endpoint.protocol !== "https:") {
    return "Configured Investing.com QQQ feed endpoint must use HTTPS.";
  }
  if (configuration.source !== "INVESTING_COM"
    || configuration.licensed !== true
    || configuration.verified !== true
    || !nonEmpty(configuration.verificationEvidence)) {
    return "Configured QQQ feed must be explicitly marked licensed and verified for Investing.com with evidence.";
  }
  if (!Number.isSafeInteger(configuration.cacheTtlMs) || configuration.cacheTtlMs <= 0) {
    return "Configured QQQ feed must specify a positive integer cache TTL in milliseconds.";
  }
  return undefined;
}

function parseInvestingDailyPayload(value: unknown): InvestingQqqDailyValue | undefined {
  if (!isRecord(value) || !isRecord(value.candle) || !isRecord(value.provenance)) return undefined;
  const { open, high, low, close } = value.candle;
  const provenance = value.provenance;
  if (value.symbol !== "QQQ"
    || !isDateOnly(value.sessionDate)
    || !isIsoTimestamp(value.publicationTime)
    || ![open, high, low, close].every(isPositive)
    || (high as number) < Math.max(open as number, close as number)
    || (low as number) > Math.min(open as number, close as number)
    || provenance.source !== "INVESTING_COM"
    || provenance.verified !== true
    || !nonEmpty(provenance.provider)
    || !nonEmpty(provenance.sourceId)
    || !nonEmpty(provenance.evidence)) {
    return undefined;
  }
  if (provenance.publishedAt !== undefined && provenance.publishedAt !== value.publicationTime) {
    return undefined;
  }
  if (provenance.sessionDate !== undefined && provenance.sessionDate !== value.sessionDate) {
    return undefined;
  }
  return {
    symbol: "QQQ",
    sessionDate: value.sessionDate,
    publicationTime: value.publicationTime,
    candle: {
      open: open as number,
      high: high as number,
      low: low as number,
      close: close as number,
    },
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