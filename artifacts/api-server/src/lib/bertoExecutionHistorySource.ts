import { BERTO_RULES } from "./bertoGoldenSetup";
import {
  MAX_BERTO_EXECUTION_GAP_MS,
  type BertoExecutionHistory,
  type BertoExecutionHistoryConfiguration,
  type BertoExecutionHistoryFetcher,
  type BertoExecutionHistoryRequest,
  type BertoExecutableTick,
} from "./bertoExecutionEvidenceTypes";

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_TICKS = 50_000;
const MAX_TIMEOUT_MS = 5_000;
const NEW_YORK_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const NEW_YORK_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Configured, allow-listed, licensed JSON history source. No vendor URL is
 * inferred; without affirmative operator configuration, requests stay blocked.
 */
export function createBertoExecutionHistorySource(
  configuration: BertoExecutionHistoryConfiguration | undefined,
  fetcher: BertoExecutionHistoryFetcher = fetchBoundedJson,
) {
  return {
    async getHistory(request: BertoExecutionHistoryRequest): Promise<
      { state: "READY"; history: BertoExecutionHistory; initialCapital: number }
      | { state: "WAIT_DATA"; reason: string }
    > {
      const configurationIssue = validateConfiguration(configuration);
      if (configurationIssue) return { state: "WAIT_DATA", reason: configurationIssue };
      const requestIssue = validateRequest(request);
      if (requestIssue) return { state: "WAIT_DATA", reason: requestIssue };

      let payload: unknown;
      try {
        payload = await fetcher(
          configuration!.endpoint,
          configuration!.timeoutMs,
          request,
          configuration!.maxBodyBytes,
        );
      } catch {
        return { state: "WAIT_DATA", reason: "Configured licensed execution-history source is unreachable." };
      }
      const history = parseHistory(payload, request, configuration!);
      if (!history) {
        return {
          state: "WAIT_DATA",
          reason: "Execution history lacks complete verified USD costs, scope, contract metadata, or continuous quotes.",
        };
      }
      return { state: "READY", history, initialCapital: configuration!.initialCapital };
    },
  };
}

export function createConfiguredBertoExecutionHistorySource() {
  const endpoint = process.env["DEMO_BERTO_EXECUTION_HISTORY_ENDPOINT"];
  const source = process.env["DEMO_BERTO_EXECUTION_HISTORY_SOURCE"];
  const verificationEvidence = process.env["DEMO_BERTO_EXECUTION_HISTORY_VERIFICATION_EVIDENCE"];
  const hostText = process.env["DEMO_BERTO_EXECUTION_HISTORY_ALLOWED_HOSTS"];
  const licensed = process.env["DEMO_BERTO_EXECUTION_HISTORY_LICENSED"] === "true";
  const verified = process.env["DEMO_BERTO_EXECUTION_HISTORY_VERIFIED"] === "true";
  const maxGapMs = positiveInteger(process.env["DEMO_BERTO_EXECUTION_HISTORY_MAX_GAP_MS"]);
  const initialCapital = parseInitialCapital(process.env["STRATEGY_LAB_INITIAL_CAPITAL"]);
  const config: BertoExecutionHistoryConfiguration | undefined = endpoint
    && source
    && verificationEvidence
    && hostText
    && licensed
    && verified
    && maxGapMs !== undefined
    && initialCapital !== undefined
    ? {
        endpoint,
        source,
        allowedHosts: hostText.split(",").map((host) => host.trim()).filter(Boolean),
        licensed: true,
        verified: true,
        verificationEvidence,
        maxGapMs,
        timeoutMs: MAX_TIMEOUT_MS,
        maxBodyBytes: MAX_RESPONSE_BYTES,
        initialCapital,
      }
    : undefined;
  return createBertoExecutionHistorySource(config);
}

function validateConfiguration(
  config: BertoExecutionHistoryConfiguration | undefined,
): string | undefined {
  if (!config) return "Verified licensed Berto execution history is not configured.";
  let endpoint: URL;
  try {
    endpoint = new URL(config.endpoint);
  } catch {
    return "Berto execution history endpoint must be an explicit URL.";
  }
  const hosts = config.allowedHosts.map((host) => host.toLowerCase());
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password
    || hosts.length === 0 || !hosts.includes(endpoint.hostname.toLowerCase())) {
    return "Berto history requires an allow-listed HTTPS endpoint without embedded credentials.";
  }
  if (config.licensed !== true || config.verified !== true
    || !nonEmpty(config.source) || !nonEmpty(config.verificationEvidence)) {
    return "Berto history must have explicit licensed/verified operator approval and evidence.";
  }
  if (!Number.isInteger(config.maxGapMs) || config.maxGapMs < 1
    || config.maxGapMs > MAX_BERTO_EXECUTION_GAP_MS
    || !Number.isInteger(config.timeoutMs) || config.timeoutMs < 1
    || config.timeoutMs > MAX_TIMEOUT_MS
    || !Number.isInteger(config.maxBodyBytes) || config.maxBodyBytes < 1
    || config.maxBodyBytes > MAX_RESPONSE_BYTES
    || !positive(config.initialCapital) || config.initialCapital > 1_000_000_000) {
    return "Berto history body, timeout, quote-gap and initial-capital limits are invalid.";
  }
  return undefined;
}

function validateRequest(request: BertoExecutionHistoryRequest): string | undefined {
  if (!nonEmpty(request.accountId) || request.symbol !== BERTO_RULES.executionSymbol
    || !isDateOnly(request.sessionDate)
    || !["REGULAR", "HALF_DAY"].includes(request.sessionKind)
    || !isUtcIso(request.from) || !isUtcIso(request.to) || !isUtcIso(request.now)
    || Date.parse(request.from) >= Date.parse(request.to)
    || Date.parse(request.to) > Date.parse(request.now)
    || !sameSessionDate(request.sessionDate, request.from)
    || !sameSessionDate(request.sessionDate, request.to)) {
    return "Berto execution-history request has an invalid account, US500 symbol, date, or UTC window.";
  }
  return undefined;
}

function parseHistory(
  value: unknown,
  request: BertoExecutionHistoryRequest,
  config: BertoExecutionHistoryConfiguration,
): BertoExecutionHistory | undefined {
  if (!isRecord(value) || !isRecord(value.contract)
    || !isRecord(value.provenance) || !Array.isArray(value.ticks)
    || value.ticks.length > MAX_TICKS) return undefined;
  const contract = value.contract;
  const provenance = value.provenance;
  const { pointValuePerUnit, minimumLot, lotStep, maximumLot } = contract;
  if (value.accountId !== request.accountId || value.symbol !== request.symbol
    || value.sessionDate !== request.sessionDate || value.from !== request.from || value.to !== request.to
    || value.currency !== "USD"
    || !positive(pointValuePerUnit) || !positive(minimumLot) || !positive(lotStep)
    || !positive(maximumLot) || minimumLot > maximumLot
    || Math.abs((minimumLot as number) / (lotStep as number)
      - Math.round((minimumLot as number) / (lotStep as number))) > 1e-8
    || contract.currency !== "USD" || contract.verified !== true
    || provenance.source !== config.source
    || provenance.verified !== true || provenance.licensed !== true
    || provenance.coverageComplete !== true
    || !nonEmpty(provenance.provider) || !nonEmpty(provenance.sourceId)
    || !provenance.sourceId.startsWith(`${request.accountId}:${request.symbol}:`)
    || !nonEmpty(provenance.evidence)
    || !isUtcIso(provenance.publishedAt) || Date.parse(provenance.publishedAt) > Date.parse(request.now)
    || !isUtcIso(provenance.coverageFrom) || !isUtcIso(provenance.coverageTo)
    || provenance.coverageFrom !== request.from || provenance.coverageTo !== request.to) {
    return undefined;
  }
  const ticks: BertoExecutableTick[] = [];
  for (const row of value.ticks) {
    if (!isRecord(row)
      || !isUtcIso(row.timestamp)
      || !positive(row.bid) || !positive(row.ask) || (row.ask as number) < (row.bid as number)
      || !nonNegative(row.spread) || !nonNegative(row.slippage) || !nonNegative(row.feesUsdPerLot)
      || Math.abs((row.ask as number) - (row.bid as number) - (row.spread as number))
        > Math.max(1e-8, (row.spread as number) * 1e-6)) return undefined;
    ticks.push({
      timestamp: row.timestamp,
      bid: row.bid as number,
      ask: row.ask as number,
      spread: row.spread as number,
      slippage: row.slippage as number,
      feesUsdPerLot: row.feesUsdPerLot as number,
    });
  }
  const history: BertoExecutionHistory = {
    accountId: request.accountId,
    symbol: request.symbol,
    sessionDate: request.sessionDate,
    from: request.from,
    to: request.to,
    currency: "USD",
    pointValuePerUnit: pointValuePerUnit as number,
    minimumLot: minimumLot as number,
    lotStep: lotStep as number,
    maximumLot: maximumLot as number,
    ticks,
    provenance: {
      source: provenance.source,
      provider: provenance.provider,
      sourceId: provenance.sourceId,
      verified: true,
      licensed: true,
      coverageComplete: true,
      evidence: `${config.verificationEvidence} ${provenance.evidence}`,
    },
    maxGapMs: config.maxGapMs,
  };
  return hasContinuousTicks(history.ticks, request, config.maxGapMs) ? history : undefined;
}

function hasContinuousTicks(
  ticks: BertoExecutableTick[],
  request: BertoExecutionHistoryRequest,
  maxGapMs: number,
): boolean {
  if (ticks.length === 0) return false;
  let previous = Date.parse(request.from);
  const seen = new Set<number>();
  for (const [index, tick] of ticks.entries()) {
    const timestamp = Date.parse(tick.timestamp);
    if (!Number.isFinite(timestamp) || timestamp < Date.parse(request.from)
      || timestamp > Date.parse(request.to) || timestamp > Date.parse(request.now)
      || (index === 0
        ? timestamp - previous > maxGapMs
        : timestamp <= previous || timestamp - previous > maxGapMs)
      || seen.has(timestamp)
      || !sameSessionDate(request.sessionDate, tick.timestamp)
      || !withinBertoSession(tick.timestamp, request.sessionKind)) return false;
    previous = timestamp;
    seen.add(timestamp);
  }
  return Date.parse(request.to) - previous <= maxGapMs;
}

async function fetchBoundedJson(
  endpoint: string,
  timeoutMs: number,
  request: BertoExecutionHistoryRequest,
  maxBodyBytes: number,
): Promise<unknown> {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries({
    accountId: request.accountId,
    symbol: request.symbol,
    sessionDate: request.sessionDate,
    sessionKind: request.sessionKind,
    from: request.from,
    to: request.to,
  })) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error("Configured Berto history returned a non-success status.");
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
    throw new Error("Configured Berto history exceeds the maximum response size.");
  }
  if (!response.body) throw new Error("Configured Berto history response has no body.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBodyBytes) {
      await reader.cancel();
      throw new Error("Configured Berto history exceeds the maximum response size.");
    }
    chunks.push(value);
  }
  const result = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(result)) as unknown;
}

function withinBertoSession(timestamp: string, kind: "REGULAR" | "HALF_DAY"): boolean {
  const minute = nyMinute(timestamp);
  return minute >= 570 && minute <= (kind === "HALF_DAY" ? 775 : 955);
}

function sameSessionDate(sessionDate: string, timestamp: string): boolean {
  if (!isUtcIso(timestamp)) return false;
  const dateParts = NEW_YORK_DATE_FORMATTER.formatToParts(new Date(timestamp));
  const year = dateParts.find((part) => part.type === "year")?.value;
  const month = dateParts.find((part) => part.type === "month")?.value;
  const day = dateParts.find((part) => part.type === "day")?.value;
  return `${year}-${month}-${day}` === sessionDate;
}

function nyMinute(timestamp: string): number {
  const parts = NEW_YORK_TIME_FORMATTER.formatToParts(new Date(timestamp));
  return Number(parts.find((part) => part.type === "hour")?.value) * 60
    + Number(parts.find((part) => part.type === "minute")?.value);
}

function parseInitialCapital(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return 5_000;
  const parsed = Number(value);
  return positive(parsed) && parsed <= 1_000_000_000 ? parsed : undefined;
}

function positiveInteger(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isUtcIso(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function nonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}