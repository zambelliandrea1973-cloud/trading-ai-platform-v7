import {
  BrokerProtocolError,
  type AccountSnapshot,
  type BrokerVenue,
  type DemoBrokerOrderRequest,
  type DemoOrderAuthorization,
  type NormalizedAccountScopedQuote,
  type VerifiedDemoOrderContext,
} from "./contract";

export const DEFAULT_ACCOUNT_FRESHNESS_MS = 30_000;
export const DEFAULT_QUOTE_FRESHNESS_MS = 2_000;

export function normalizeTerminalAccount(
  row: Record<string, unknown>,
  venue: BrokerVenue,
  now: Date,
  freshnessMs = DEFAULT_ACCOUNT_FRESHNESS_MS,
): AccountSnapshot {
  const externalAccountId = optionalString(
    row.externalAccountId ?? row.accountId ?? row.login,
  );
  const observedAt = optionalIsoDate(row.observedAt ?? row.timestamp);
  const terminal = normalizeTerminalType(row.terminalType ?? row.platform);
  const environment = normalizeAccountEnvironment(
    row.accountEnvironment ?? row.accountMode ?? row.accountType ?? row.tradeMode,
  );
  const isFresh =
    observedAt !== undefined &&
    now.getTime() - Date.parse(observedAt) >= -5_000 &&
    now.getTime() - Date.parse(observedAt) <= freshnessMs;
  const accountIdentityVerified =
    row.identityVerified === true &&
    row.connected === true &&
    externalAccountId !== undefined &&
    terminal === (venue === "mt4" ? "MT4" : "MT5") &&
    environment !== "UNKNOWN" &&
    isFresh;

  return {
    externalAccountId,
    balance: requireFiniteNumber(row.balance, "account.balance"),
    equity: requireFiniteNumber(row.equity, "account.equity"),
    margin: optionalFiniteNumber(row.margin),
    freeMargin: optionalFiniteNumber(row.freeMargin),
    currency: requireString(row.currency, "account.currency"),
    accountEnvironment: accountIdentityVerified ? environment : "UNKNOWN",
    terminalType: terminal,
    accountIdentityVerified,
    observedAt,
    pointValuePerUnit: optionalFiniteNumber(row.pointValuePerUnit),
    pointValueCurrency: optionalString(row.pointValueCurrency),
  };
}

export function normalizeAccountScopedQuote(
  value: unknown,
  account: AccountSnapshot,
  accountId: string,
  symbol: string,
  brokerSymbol: string,
  venue: BrokerVenue,
  now: Date,
  quoteFreshnessMs = DEFAULT_QUOTE_FRESHNESS_MS,
): NormalizedAccountScopedQuote {
  if (
    account.accountIdentityVerified !== true ||
    account.externalAccountId !== accountId ||
    account.terminalType !== (venue === "mt4" ? "MT4" : "MT5")
  ) {
    throw new BrokerProtocolError("A fresh verified terminal account is required for account-scoped quotes.");
  }
  const envelope = requireRecord(value, "account-scoped quote response");
  const expectedTerminal = venue === "mt4" ? "MT4" : "MT5";
  if (
    requireString(envelope.accountId, "quoteResponse.accountId") !== accountId ||
    requireString(envelope.normalizedSymbol, "quoteResponse.normalizedSymbol") !== symbol ||
    requireString(envelope.brokerSymbol, "quoteResponse.brokerSymbol") !== brokerSymbol ||
    requireString(envelope.terminalType, "quoteResponse.terminalType") !== expectedTerminal
  ) {
    throw new BrokerProtocolError("Account-scoped quote identity or symbol does not match the verified request.");
  }
  const quote = requireRecord(envelope.quote, "quoteResponse.quote");
  if (
    requireString(quote.accountId, "quote.accountId") !== accountId ||
    requireString(quote.brokerSymbol, "quote.brokerSymbol") !== brokerSymbol
  ) {
    throw new BrokerProtocolError("Executable quote belongs to a different account or broker symbol.");
  }
  const provenance = requireRecord(quote.provenance, "quote.provenance");
  if (
    provenance.source !== `${venue}-terminal` ||
    provenance.dataType !== "executable-quote"
  ) {
    throw new BrokerProtocolError("Quote lacks verified account-scoped terminal provenance.");
  }
  const timestamp = requireIsoDate(quote.timestamp, "quote.timestamp");
  if (!isFresh(timestamp, now, quoteFreshnessMs)) {
    throw new BrokerProtocolError("Account-scoped executable quote is stale.");
  }
  const bid = requirePositiveNumber(quote.bid, "quote.bid");
  const ask = requirePositiveNumber(quote.ask, "quote.ask");
  if (ask < bid) throw new BrokerProtocolError("Executable quote ask is below bid.");
  return {
    accountId,
    symbol,
    brokerSymbol,
    terminalType: expectedTerminal,
    accountEnvironment: account.accountEnvironment ?? "UNKNOWN",
    bid,
    ask,
    timestamp,
    spreadPoints: optionalFiniteNumber(quote.spreadPoints),
    provenance: {
      source: `${venue}-terminal`,
      dataType: "executable-quote",
      retrievedAt: now.toISOString(),
    },
  };
}

export function assertFreshDemoOrderContext(
  value: unknown,
  request: DemoBrokerOrderRequest,
  account: AccountSnapshot,
  venue: BrokerVenue,
  now: Date,
  accountFreshnessMs = DEFAULT_ACCOUNT_FRESHNESS_MS,
  quoteFreshnessMs = DEFAULT_QUOTE_FRESHNESS_MS,
): VerifiedDemoOrderContext {
  const envelope = requireRecord(value, "demo order context");
  const expectedTerminal = venue === "mt4" ? "MT4" : "MT5";
  if (request.requestedMode !== "DEMO") {
    throw new BrokerProtocolError("Only explicitly requested DEMO orders are supported.");
  }
  if (request.expectedTerminalType !== expectedTerminal) {
    throw new BrokerProtocolError("Requested terminal type does not match this broker adapter.");
  }
  if (
    account.accountEnvironment !== "DEMO" ||
    account.terminalType !== expectedTerminal ||
    account.accountIdentityVerified !== true ||
    !account.externalAccountId ||
    account.externalAccountId !== request.expectedAccountId ||
    !account.observedAt ||
    !isFresh(account.observedAt, now, accountFreshnessMs)
  ) {
    throw new BrokerProtocolError(
      "A fresh broker-verified DEMO account identity is required; REAL or UNKNOWN accounts are refused.",
    );
  }
  if (
    requireString(envelope.accountId, "demoOrderContext.accountId") !==
      account.externalAccountId ||
    envelope.identityVerified !== true ||
    envelope.accountEnvironment !== "DEMO" ||
    requireString(envelope.terminalType, "demoOrderContext.terminalType") !== expectedTerminal
  ) {
    throw new BrokerProtocolError("Demo order context does not verify the active DEMO account.");
  }
  const observedAt = requireIsoDate(envelope.observedAt, "demoOrderContext.observedAt");
  if (!isFresh(observedAt, now, accountFreshnessMs)) {
    throw new BrokerProtocolError("Demo order context is stale.");
  }
  if (requireString(envelope.normalizedSymbol, "demoOrderContext.normalizedSymbol") !== request.symbol) {
    throw new BrokerProtocolError("Demo order context symbol does not match the order.");
  }
  const brokerSymbol = requireString(envelope.brokerSymbol, "demoOrderContext.brokerSymbol");
  const quote = requireRecord(envelope.quote, "demoOrderContext.quote");
  const quoteAccountId = requireString(quote.accountId, "demoOrderContext.quote.accountId");
  if (quoteAccountId !== request.expectedAccountId) {
    throw new BrokerProtocolError("Executable quote belongs to a different account.");
  }
  if (requireString(quote.brokerSymbol, "demoOrderContext.quote.brokerSymbol") !== brokerSymbol) {
    throw new BrokerProtocolError("Executable quote symbol does not match the verified contract.");
  }
  const quoteProvenance = requireRecord(quote.provenance, "demoOrderContext.quote.provenance");
  if (
    quoteProvenance.source !== `${venue}-terminal` ||
    quoteProvenance.dataType !== "executable-quote"
  ) {
    throw new BrokerProtocolError("Order quote lacks account-scoped terminal provenance.");
  }
  const quoteAt = requireIsoDate(quote.timestamp, "demoOrderContext.quote.timestamp");
  if (!isFresh(quoteAt, now, quoteFreshnessMs)) {
    throw new BrokerProtocolError("Executable quote is stale.");
  }
  const bid = requirePositiveNumber(quote.bid, "demoOrderContext.quote.bid");
  const ask = requirePositiveNumber(quote.ask, "demoOrderContext.quote.ask");
  if (ask < bid) throw new BrokerProtocolError("Executable quote ask is below bid.");

  const contract = requireRecord(envelope.contract, "demoOrderContext.contract");
  const pointValuePerUnit = requirePositiveNumber(
    contract.pointValuePerUnit,
    "demoOrderContext.contract.pointValuePerUnit",
  );
  const currency = requireString(contract.currency, "demoOrderContext.contract.currency");
  const marginRequiredPerLot = requirePositiveNumber(
    contract.marginRequiredPerLot,
    "demoOrderContext.contract.marginRequiredPerLot",
  );
  const minimumLot = requirePositiveNumber(
    contract.minimumLot,
    "demoOrderContext.contract.minimumLot",
  );
  const lotStep = requirePositiveNumber(
    contract.lotStep,
    "demoOrderContext.contract.lotStep",
  );
  const maximumLot = requirePositiveNumber(
    contract.maximumLot,
    "demoOrderContext.contract.maximumLot",
  );
  if (maximumLot < minimumLot) {
    throw new BrokerProtocolError("Verified contract lot bounds are inconsistent.");
  }
  if (!Number.isFinite(request.volume) || request.volume <= 0) {
    throw new BrokerProtocolError("Order volume must be positive and finite.");
  }
  const lotStepCount = (request.volume - minimumLot) / lotStep;
  if (
    request.volume < minimumLot ||
    request.volume > maximumLot ||
    Math.abs(lotStepCount - Math.round(lotStepCount)) > 1e-8
  ) {
    throw new BrokerProtocolError("Order volume does not conform to verified broker lot settings.");
  }
  if (currency !== account.currency) {
    throw new BrokerProtocolError("Verified contract currency does not match the account currency.");
  }
  if (
    account.freeMargin === undefined ||
    account.margin === undefined ||
    !Number.isFinite(account.margin) ||
    account.margin < 0 ||
    account.freeMargin < 0 ||
    account.freeMargin < marginRequiredPerLot * request.volume
  ) {
    throw new BrokerProtocolError("Insufficient verified free margin for the DEMO order.");
  }
  if (!Number.isFinite(request.expectedPrice) || request.expectedPrice <= 0) {
    throw new BrokerProtocolError("Expected order price must be positive and finite.");
  }
  const executablePrice = request.side === "buy" ? ask : bid;
  if (
    request.stopLoss === undefined ||
    !Number.isFinite(request.stopLoss) ||
    request.stopLoss <= 0 ||
    (request.side === "buy" && request.stopLoss >= executablePrice) ||
    (request.side === "sell" && request.stopLoss <= executablePrice)
  ) {
    throw new BrokerProtocolError("A valid protective stop-loss is mandatory for DEMO orders.");
  }
  return {
    accountId: request.expectedAccountId,
    brokerSymbol,
    bid,
    ask,
    quoteAt,
    pointValuePerUnit,
    currency,
    marginRequiredPerLot,
    minimumLot,
    lotStep,
    maximumLot,
  };
}

export function assertFreshDemoOrderAuthorization(
  context: VerifiedDemoOrderContext,
  request: DemoBrokerOrderRequest,
  authorization: DemoOrderAuthorization,
  now: Date,
): void {
  const authorizedAt = requireIsoDate(
    authorization.authorizedAt,
    "demoAuthorization.authorizedAt",
  );
  const expiresAt = requireIsoDate(authorization.expiresAt, "demoAuthorization.expiresAt");
  const authorizedAge = now.getTime() - Date.parse(authorizedAt);
  const lifetime = Date.parse(expiresAt) - Date.parse(authorizedAt);
  if (
    !authorization.authorizationId.trim() ||
    !authorization.settingsHash.trim() ||
    authorizedAge < -5_000 ||
    authorizedAge > DEFAULT_ACCOUNT_FRESHNESS_MS ||
    Date.parse(expiresAt) <= now.getTime() ||
    lifetime <= 0 ||
    lifetime > DEFAULT_ACCOUNT_FRESHNESS_MS
  ) {
    throw new BrokerProtocolError("Server-side DEMO settings authorization is missing, stale, or expired.");
  }
  if (
    !Number.isFinite(authorization.maxPriceDeviation) ||
    authorization.maxPriceDeviation < 0 ||
    Math.abs(
      (request.side === "buy" ? context.ask : context.bid) -
        request.expectedPrice,
    ) > authorization.maxPriceDeviation
  ) {
    throw new BrokerProtocolError("Current executable quote exceeds the authorized entry deviation.");
  }
}

export function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new BrokerProtocolError(`${field} must be an object.`);
  return value;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BrokerProtocolError(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

export function requireFiniteNumber(value: unknown, field: string): number {
  const parsed = optionalFiniteNumber(value);
  if (parsed === undefined) throw new BrokerProtocolError(`${field} must be finite.`);
  return parsed;
}

export function requirePositiveNumber(value: unknown, field: string): number {
  const parsed = requireFiniteNumber(value, field);
  if (parsed <= 0) throw new BrokerProtocolError(`${field} must be positive.`);
  return parsed;
}

export function requireIsoDate(value: unknown, field: string): string {
  if (typeof value !== "string") throw new BrokerProtocolError(`${field} must be an ISO date.`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BrokerProtocolError(`${field} must be an ISO date.`);
  return parsed.toISOString();
}

export function requireUtcDate(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
  ) {
    throw new BrokerProtocolError(`${field} must be a UTC ISO date ending in Z.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BrokerProtocolError(`${field} must be a valid UTC ISO date.`);
  }
  return parsed.toISOString();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optionalIsoDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function normalizeTerminalType(value: unknown): AccountSnapshot["terminalType"] {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  return normalized === "MT4" || normalized === "MT5" ? normalized : "UNKNOWN";
}

function normalizeAccountEnvironment(value: unknown): AccountSnapshot["accountEnvironment"] {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (normalized === "DEMO") return "DEMO";
  if (normalized === "REAL" || normalized === "LIVE") return "REAL";
  return "UNKNOWN";
}

function isFresh(timestamp: string, now: Date, freshnessMs: number): boolean {
  const age = now.getTime() - Date.parse(timestamp);
  return age >= -5_000 && age <= freshnessMs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}