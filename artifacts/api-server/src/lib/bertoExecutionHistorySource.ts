import { BERTO_RULES } from "./bertoGoldenSetup";
import {
  MAX_BERTO_EXECUTION_GAP_MS,
  type BertoCurrencyConversion,
  type BertoExecutionHistory,
  type BertoExecutionHistoryConfiguration,
  type BertoExecutionHistoryFetcher,
  type BertoExecutionHistoryRequest,
  type BertoExecutableTick,
} from "./bertoExecutionEvidenceTypes";
import { resolveBertoSettings } from "./bertoGoldenSetup";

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
      {
        state: "READY";
        history: BertoExecutionHistory;
        accountContext: NonNullable<BertoExecutionHistoryRequest["accountContext"]>;
        settings: ReturnType<typeof resolveBertoSettings>;
        /** Configured USD experiment baseline, independent from accountContext.balance. */
        initialCapital: number;
      }
      | { state: "WAIT_DATA"; reason: string }
    > {
      const configurationIssue = validateConfiguration(configuration);
      if (configurationIssue) return { state: "WAIT_DATA", reason: configurationIssue };
      const requestIssue = validateRequest(request);
      if (requestIssue) return { state: "WAIT_DATA", reason: requestIssue };
      const settingsResult = resolveRequestedSettings(request.settings);
      if ("reason" in settingsResult) return { state: "WAIT_DATA", reason: settingsResult.reason };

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
          reason: "Execution history lacks complete verified account-currency costs, scope, contract metadata, FX evidence, or continuous quotes.",
        };
      }
      return {
        state: "READY",
        history,
        accountContext: request.accountContext!,
        settings: settingsResult.settings,
        initialCapital: request.initialCapital ?? configuredExperimentInitialCapital(),
      };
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
  const config: BertoExecutionHistoryConfiguration | undefined = endpoint
    && source
    && verificationEvidence
    && hostText
    && licensed
    && verified
    && maxGapMs !== undefined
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
    ) {
    return "Berto history body, timeout, and quote-gap limits are invalid.";
  }
  return undefined;
}

function resolveRequestedSettings(settings?: BertoExecutionHistoryRequest["settings"]):
  | { settings: ReturnType<typeof resolveBertoSettings> }
  | { reason: string } {
  try {
    return { settings: resolveBertoSettings(settings) };
  } catch (error) {
    return {
      reason: error instanceof Error ? error.message : "Berto settings are invalid.",
    };
  }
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
  if (request.initialCapital !== undefined && !positive(request.initialCapital)) {
    return "Configured Berto experiment baseline must be a positive finite USD amount.";
  }
  const context = request.accountContext;
  if (!context
    || context.verified !== true
    || context.accountId !== request.accountId
    || !isCurrency(context.currency)
    || !positive(context.balance)
    || !nonNegative(context.freeMargin)
    || !isUtcIso(context.timestamp)
    || Date.parse(context.timestamp) > Date.parse(request.now)
    || Date.parse(request.now) - Date.parse(context.timestamp) > 5 * 60_000) {
    return "A current, verified account balance, currency, free-margin snapshot, and timestamp are required for Berto sizing.";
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
  const accountContext = request.accountContext!;
  const pointValueCurrency = contract.pointValueCurrency ?? contract.currency;
  const pointValueConversion = parseConversion(
    contract.pointValueConversion,
    pointValueCurrency,
    accountContext.currency,
    request.now,
  );
  const marginCurrency = contract.marginCurrency;
  const marginConversion = parseConversion(
    contract.marginConversion,
    marginCurrency,
    accountContext.currency,
    request.now,
  );
  const {
    pointValuePerUnit,
    minimumLot,
    lotStep,
    maximumLot,
    marginRequiredPerLot,
  } = contract;
  if (value.accountId !== request.accountId || value.symbol !== request.symbol
    || value.sessionDate !== request.sessionDate || value.from !== request.from || value.to !== request.to
    || value.currency !== accountContext.currency
    || !positive(pointValuePerUnit) || !positive(minimumLot) || !positive(lotStep)
    || !positive(maximumLot) || !positive(marginRequiredPerLot) || minimumLot > maximumLot
    || Math.abs((minimumLot as number) / (lotStep as number)
      - Math.round((minimumLot as number) / (lotStep as number))) > 1e-8
    || !isCurrency(pointValueCurrency) || contract.verified !== true
    || contract.marginVerified !== true || !isCurrency(marginCurrency)
    || (pointValueCurrency !== accountContext.currency && !pointValueConversion)
    || (marginCurrency !== accountContext.currency && !marginConversion)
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
    if (!isRecord(row)) return undefined;
    const feesCurrency = row.feesCurrency ?? (row.feesPerLot === undefined ? "USD" : undefined);
    const feesPerLotRaw = row.feesPerLot ?? row.feesUsdPerLot;
    const feesCurrencyConversion = parseConversion(
      row.feesCurrencyConversion,
      feesCurrency,
      accountContext.currency,
      request.now,
    );
    const rawFeeCurrency = feesCurrency ?? "USD";
    const rawFee = feesPerLotRaw;
    if (rawFee === undefined
      || !nonNegative(rawFee)
      || !isCurrency(rawFeeCurrency)
      || (rawFeeCurrency !== accountContext.currency && !feesCurrencyConversion)) return undefined;
    if (!isRecord(row)
      || !isUtcIso(row.timestamp)
      || !positive(row.bid) || !positive(row.ask) || (row.ask as number) < (row.bid as number)
      || !nonNegative(row.spread) || !nonNegative(row.slippage)
      || Math.abs((row.ask as number) - (row.bid as number) - (row.spread as number))
        > Math.max(1e-8, (row.spread as number) * 1e-6)) return undefined;
    const fee = rawFee * (rawFeeCurrency === accountContext.currency ? 1 : feesCurrencyConversion!.rate);
    ticks.push({
      timestamp: row.timestamp,
      bid: row.bid as number,
      ask: row.ask as number,
      spread: row.spread as number,
      slippage: row.slippage as number,
      feesPerLot: fee,
      feesCurrency: accountContext.currency,
      feesCurrencyConversion,
    });
  }
  const history: BertoExecutionHistory = {
    accountId: request.accountId,
    symbol: request.symbol,
    sessionDate: request.sessionDate,
    from: request.from,
    to: request.to,
    currency: accountContext.currency,
    pointValueCurrency,
    pointValuePerUnit: pointValuePerUnit as number,
    pointValueConversion,
    marginRequiredPerLot: marginRequiredPerLot as number,
    marginCurrency: marginCurrency as string,
    marginVerified: true,
    marginConversion,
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

function parseConversion(
  value: unknown,
  fromCurrency: unknown,
  toCurrency: string,
  now: string,
): BertoCurrencyConversion | undefined {
  if (fromCurrency === toCurrency) return undefined;
  if (!isCurrency(fromCurrency) || !isRecord(value)
    || value.fromCurrency !== fromCurrency
    || value.toCurrency !== toCurrency
    || value.verified !== true
    || !positive(value.rate)
    || !isUtcIso(value.observedAt)
    || Date.parse(value.observedAt) > Date.parse(now)
    || !nonEmpty(value.evidence)) return undefined;
  return {
    fromCurrency,
    toCurrency,
    rate: value.rate,
    verified: true,
    observedAt: value.observedAt,
    evidence: value.evidence,
  };
}

function isCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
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

function positiveInteger(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function configuredExperimentInitialCapital(): number {
  const configured = Number(process.env["STRATEGY_LAB_INITIAL_CAPITAL"]);
  return Number.isFinite(configured) && configured > 0 ? configured : 5_000;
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