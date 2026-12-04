import {
  BrokerProtocolError,
  BrokerUnavailableError,
  type AccountSnapshot,
  type BrokerAdapter,
  type BrokerAuditEvent,
  type BrokerOrderRequest,
  type BrokerStatus,
  type DemoBrokerOrderRequest,
  type DemoOrderAuthorizer,
  type M1CandleRequest,
  type NativeCandleRequest,
  type NormalizedAccountScopedQuote,
  type NormalizedHistoryEntry,
  type NormalizedM1Candle,
  type NormalizedNativeCandle,
  type NormalizedPosition,
  type NormalizedQuote,
  type VerifiedBrokerSymbol,
} from "./contract";
import {
  assertFreshDemoOrderAuthorization,
  assertFreshDemoOrderContext,
  normalizeAccountScopedQuote,
  normalizeTerminalAccount,
  requireFiniteNumber,
  requireIsoDate,
  requirePositiveNumber,
  requireRecord,
  requireString,
  requireUtcDate,
} from "./metatrader-shared";
import { bridgeAuditStore, type BridgeAuditStore } from "./audit-store";
import { OutboundRequestError, type Mt5OutboundService } from "./outbound-store";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_ACCOUNT_TTL_MS = 30_000;
const DEFAULT_HEARTBEAT_TTL_MS = 30_000;
type FetchLike = typeof fetch;
type Environment = Record<string, string | undefined>;

export interface Mt4BridgeAdapterOptions {
  env?: Environment;
  fetchImpl?: FetchLike;
  now?: () => Date;
  auditStore?: BridgeAuditStore;
  demoOrderAuthorizer?: DemoOrderAuthorizer;
  /** Read-only polling transport for an owner's paired MT4 PC; replaces the inbound URL. */
  outbound?: { deviceId: string; transport: Pick<Mt5OutboundService, "request">; timeoutMs?: number };
}

interface Mt4BridgeConfig {
  url: URL;
  apiKey: string;
  allowedHosts: string[];
  timeoutMs: number;
  accountTtlMs: number;
  heartbeatTtlMs: number;
}

/**
 * Independent MT4 transport. It has its own endpoint, credentials, terminal
 * proof and provenance checks; it never delegates to or aliases the MT5
 * adapter. Its outbound paired-PC transport is read-only; existing server-
 * authorized DEMO execution remains a separate, explicitly gated path.
 */
export class Mt4BridgeAdapter implements BrokerAdapter {
  readonly provider = "axi" as const;
  readonly venue = "mt4" as const;
  readonly mode = "paper" as const;

  private readonly config?: Mt4BridgeConfig;
  private readonly configurationError?: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;
  private readonly auditStore: BridgeAuditStore;
  private readonly demoOrderAuthorizer?: DemoOrderAuthorizer;
  private readonly outbound?: Mt4BridgeAdapterOptions["outbound"];
  private heartbeatAt?: string;
  private bridgeVersion?: string;
  private health: BrokerStatus["health"] = "unknown";
  private lastError?: string;

  constructor(options: Mt4BridgeAdapterOptions = {}) {
    const env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => new Date());
    this.auditStore = options.auditStore ?? bridgeAuditStore;
    this.demoOrderAuthorizer = options.demoOrderAuthorizer;
    if (options.outbound) {
      // Paired outbound MT4 devices can only serve read requests.
      this.outbound = options.outbound;
      this.demoOrderAuthorizer = undefined;
      return;
    }
    const rawUrl = env["MT4_BRIDGE_URL"];
    const apiKey = env["MT4_BRIDGE_API_KEY"];
    const allowedHosts = list(env["MT4_BRIDGE_ALLOWED_HOSTS"]);
    if (!rawUrl && !apiKey && allowedHosts.length === 0) return;
    if (!rawUrl || !apiKey || allowedHosts.length === 0) {
      this.configurationError =
        "MT4 bridge requires MT4_BRIDGE_URL, MT4_BRIDGE_API_KEY, and MT4_BRIDGE_ALLOWED_HOSTS.";
      return;
    }
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== "https:") throw new Error("URL must use HTTPS.");
      if (url.username || url.password) throw new Error("URL credentials are not allowed.");
      if (!hostAllowed(url.hostname, allowedHosts)) {
        throw new Error(`MT4 bridge host "${url.hostname}" is not allowlisted.`);
      }
      if (!url.pathname.endsWith("/")) url.pathname += "/";
      this.config = {
        url,
        apiKey,
        allowedHosts,
        timeoutMs: positiveInteger(env["MT4_BRIDGE_TIMEOUT_MS"], DEFAULT_TIMEOUT_MS),
        accountTtlMs: positiveInteger(env["MT4_BRIDGE_ACCOUNT_TTL_MS"], DEFAULT_ACCOUNT_TTL_MS),
        heartbeatTtlMs: positiveInteger(env["MT4_BRIDGE_HEARTBEAT_TTL_MS"], DEFAULT_HEARTBEAT_TTL_MS),
      };
    } catch (error) {
      this.configurationError =
        error instanceof Error ? error.message : "Invalid MT4 bridge URL.";
    }
  }

  async getStatus(): Promise<BrokerStatus> {
    if (this.configurationError) return this.status("blocked", this.configurationError);
    if (!this.config && !this.outbound) return this.status("disconnected", "Axi/MT4 bridge is not configured.");
    try {
      const payload = requireRecord(await this.get("health"), "health");
      const beat = requireIsoDate(payload.heartbeatAt ?? payload.timestamp, "health.heartbeatAt");
      if (Date.parse(beat) - this.now().getTime() > 5_000) {
        throw new BrokerProtocolError("MT4 bridge heartbeat is too far in the future.");
      }
      this.heartbeatAt = beat;
      this.bridgeVersion =
        typeof payload.bridgeVersion === "string" ? payload.bridgeVersion : undefined;
      if (payload.status !== "healthy" && payload.status !== "degraded") {
        throw new BrokerProtocolError("health.status must be healthy or degraded.");
      }
      this.health = payload.status;
      this.lastError = undefined;
      const age = this.now().getTime() - Date.parse(beat);
      if (age < -5_000 || age > this.heartbeatTtlMs) {
        this.health = "degraded";
        return this.status("disconnected", "Axi/MT4 bridge heartbeat is stale; PAPER only.");
      }
      return this.status(
        "connected",
        "Axi/MT4 read bridge connected. Broker order execution is disabled by default.",
      );
    } catch (error) {
      this.lastError = safeMessage(error);
      this.health = "degraded";
      return this.status(
        error instanceof BrokerProtocolError ? "blocked" : "disconnected",
        `Axi/MT4 bridge health check failed. ${this.lastError}`,
      );
    }
  }

  async getQuotes(symbols: string[]): Promise<NormalizedQuote[]> {
    const query = symbols.length
      ? `?symbols=${encodeURIComponent(symbols.join(","))}`
      : "";
    const payload = await this.get(`quotes${query}`);
    return readArray(payload, "quotes").map((value) => {
      const row = requireRecord(value, "quote");
      return {
        symbol: requireString(row.symbol, "quote.symbol"),
        bid: requireFiniteNumber(row.bid, "quote.bid"),
        ask: requireFiniteNumber(row.ask, "quote.ask"),
        timestamp: requireIsoDate(row.timestamp, "quote.timestamp"),
      };
    });
  }

  async getVerifiedQuote(
    accountId: string,
    symbol: string,
    purpose?: "READ_VERIFICATION",
  ): Promise<NormalizedAccountScopedQuote> {
    const account = await this.getAccountSnapshot();
    if (
      account.externalAccountId !== accountId ||
      account.accountIdentityVerified !== true ||
      account.terminalType !== "MT4"
    ) {
      throw new BrokerProtocolError("Account-scoped quote requires the freshly verified MT4 account.");
    }
    const mapping = await this.resolveBrokerSymbol(accountId, symbol, "M1");
    const query = new URLSearchParams({
      accountId,
      normalizedSymbol: symbol,
      brokerSymbol: mapping.brokerSymbol,
    });
    const quote = await this.get(`quote?${query}`);
    return normalizeAccountScopedQuote(
      quote,
      account,
      accountId,
      symbol,
      mapping.brokerSymbol,
      this.venue,
      this.now(),
      // Source diagnostics use their explicit ten-second read policy.
      // All strategy/order callers retain the stricter default unchanged.
      purpose === "READ_VERIFICATION" ? 10_000 : undefined,
    );
  }

  /** Read-only account-bound specifications for internal PAPER sizing. Never submits an order. */
  async getPaperMarketContext(accountId: string, symbol: string) {
    const account = await this.getAccountSnapshot();
    const now = this.now();
    if (account.externalAccountId !== accountId || account.accountIdentityVerified !== true ||
      account.accountEnvironment !== "DEMO" || account.terminalType !== "MT4" || !account.observedAt ||
      Math.abs(now.getTime() - Date.parse(account.observedAt)) > (this.config?.accountTtlMs ?? DEFAULT_ACCOUNT_TTL_MS)) {
      throw new BrokerProtocolError("A fresh verified Axi MT4 DEMO account is required for PAPER data.");
    }
    const mapping = await this.resolveBrokerSymbol(accountId, symbol, "M1");
    const query = new URLSearchParams({ accountId, normalizedSymbol: symbol });
    const envelope = requireRecord(await this.get(`demo/order-context?${query}`), "MT4 PAPER market context");
    if (requireString(envelope.accountId, "context.accountId") !== accountId ||
      envelope.identityVerified !== true || envelope.accountEnvironment !== "DEMO" ||
      requireString(envelope.terminalType, "context.terminalType") !== "MT4" ||
      requireString(envelope.normalizedSymbol, "context.normalizedSymbol") !== symbol ||
      requireString(envelope.brokerSymbol, "context.brokerSymbol") !== mapping.brokerSymbol) {
      throw new BrokerProtocolError("MT4 PAPER market context does not match the verified DEMO account and symbol.");
    }
    const observedAt = requireIsoDate(envelope.observedAt, "context.observedAt");
    if (Math.abs(now.getTime() - Date.parse(observedAt)) > (this.config?.accountTtlMs ?? DEFAULT_ACCOUNT_TTL_MS)) {
      throw new BrokerProtocolError("MT4 PAPER market context is stale.");
    }
    const quote = requireRecord(envelope.quote, "context.quote");
    const provenance = requireRecord(quote.provenance, "context.quote.provenance");
    if (requireString(quote.accountId, "context.quote.accountId") !== accountId ||
      requireString(quote.brokerSymbol, "context.quote.brokerSymbol") !== mapping.brokerSymbol ||
      provenance.source !== "mt4-terminal" || provenance.dataType !== "executable-quote") {
      throw new BrokerProtocolError("MT4 PAPER quote lacks matching terminal provenance.");
    }
    const quoteAt = requireIsoDate(quote.timestamp, "context.quote.timestamp");
    if (Math.abs(now.getTime() - Date.parse(quoteAt)) > 2_000) {
      throw new BrokerProtocolError("MT4 PAPER executable quote is stale.");
    }
    const bid = requirePositiveNumber(quote.bid, "context.quote.bid");
    const ask = requirePositiveNumber(quote.ask, "context.quote.ask");
    if (ask < bid) throw new BrokerProtocolError("MT4 PAPER quote ask is below bid.");
    const contract = requireRecord(envelope.contract, "context.contract");
    const currency = requireString(contract.currency, "context.contract.currency");
    const pointValue = requirePositiveNumber(contract.pointValuePerUnit, "context.contract.pointValuePerUnit");
    const marginRequiredPerLot = requirePositiveNumber(contract.marginRequiredPerLot, "context.contract.marginRequiredPerLot");
    const minimumLot = requirePositiveNumber(contract.minimumLot, "context.contract.minimumLot");
    const lotStep = requirePositiveNumber(contract.lotStep, "context.contract.lotStep");
    const maximumLot = requirePositiveNumber(contract.maximumLot, "context.contract.maximumLot");
    if (currency !== account.currency || maximumLot < minimumLot) {
      throw new BrokerProtocolError("MT4 PAPER contract currency or lot limits are inconsistent.");
    }
    return { account, accountId, symbol, brokerSymbol: mapping.brokerSymbol, observedAt,
      bid, ask, quoteAt, pointValue, currency, marginRequiredPerLot, minimumLot, lotStep, maximumLot };
  }

  async getAccountSnapshot(): Promise<AccountSnapshot> {
    const envelope = requireRecord(await this.get("account"), "account response");
    return normalizeTerminalAccount(
      requireRecord(envelope.account ?? envelope, "account"),
      "mt4",
      this.now(),
      this.config?.accountTtlMs,
    );
  }

  async getPositions(): Promise<NormalizedPosition[]> {
    return readArray(await this.get("positions"), "positions").map((value) => {
      const row = requireRecord(value, "position");
      return {
        externalId: identifier(row.externalId ?? row.ticket ?? row.id, "position.externalId"),
        symbol: requireString(row.symbol, "position.symbol"),
        side: normalizeSide(row.side ?? row.type),
        volume: requireFiniteNumber(row.volume, "position.volume"),
        openPrice: requireFiniteNumber(row.openPrice, "position.openPrice"),
        stopLoss: optionalNumber(row.stopLoss),
        takeProfit: optionalNumber(row.takeProfit),
        openedAt: requireIsoDate(row.openedAt ?? row.openTime, "position.openedAt"),
        magic: optionalNumber(row.magic),
        comment: typeof row.comment === "string" ? row.comment : undefined,
        profit: optionalNumber(row.profit),
      };
    });
  }

  async getHistory(from?: string, to?: string): Promise<NormalizedHistoryEntry[]> {
    return (await this.getHistoryWithCoverage(from, to)).entries;
  }

  async getHistoryWithCoverage(from?: string, to?: string): Promise<{
    entries: NormalizedHistoryEntry[];
    complete: boolean;
    total: number | null;
  }> {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const suffix = params.size ? `?${params}` : "";
    const payload = requireRecord(await this.get(`history${suffix}`), "history response");
    const entries = readArray(payload, "history").map((value) => {
      const row = requireRecord(value, "history entry");
      const status = String(row.status ?? "closed").toLowerCase();
      if (!["open", "closed", "cancelled"].includes(status)) {
        throw new BrokerProtocolError("history.status is invalid.");
      }
      return {
        externalId: identifier(row.externalId ?? row.ticket ?? row.id, "history.externalId"),
        symbol: requireString(row.symbol, "history.symbol"),
        side: normalizeSide(row.side ?? row.type),
        volume: requireFiniteNumber(row.volume, "history.volume"),
        openPrice: requireFiniteNumber(row.openPrice, "history.openPrice"),
        closePrice: optionalNumber(row.closePrice),
        profit: optionalNumber(row.profit),
        currency: typeof row.currency === "string" ? row.currency : undefined,
        openedAt: requireIsoDate(row.openedAt ?? row.openTime, "history.openedAt"),
        closedAt: optionalDate(row.closedAt ?? row.closeTime),
        status: status as NormalizedHistoryEntry["status"],
        magic: optionalNumber(row.magic),
        comment: typeof row.comment === "string" ? row.comment : undefined,
        commission: optionalNumber(row.commission),
        swap: optionalNumber(row.swap),
      };
    });
    const total = payload.total;
    const validTotal = Number.isSafeInteger(total) && (total as number) >= 0 ? total as number : null;
    return {
      entries,
      total: validTotal,
      complete: payload.complete === true && validTotal !== null && validTotal === entries.length,
    };
  }

  async resolveBrokerSymbol(
    accountIdValue: string,
    symbolValue: string,
    timeframeValue: string,
  ): Promise<VerifiedBrokerSymbol> {
    const accountId = requireString(accountIdValue, "accountId");
    const symbol = requireString(symbolValue, "symbol");
    const timeframe = requireTimeframe(timeframeValue);
    const account = await this.getAccountSnapshot();
    if (
      account.externalAccountId !== accountId ||
      account.accountIdentityVerified !== true ||
      account.terminalType !== "MT4"
    ) {
      throw new BrokerProtocolError("Requested rates account is not the freshly verified connected MT4 account.");
    }
    const params = new URLSearchParams({ accountId });
    const envelope = requireRecord(await this.get(`symbols?${params}`), "symbols response");
    if (requireString(envelope.accountId, "symbols.accountId") !== accountId) {
      throw new BrokerProtocolError("Bridge symbols response belongs to a different MT4 account.");
    }
    const rows = readArray(envelope, "symbols")
      .map((entry) => requireRecord(entry, "symbol mapping"))
      .filter((row) => requireString(row.symbol, "symbols.entry.symbol") === symbol);
    if (rows.length !== 1) {
      throw new BrokerProtocolError(
        rows.length === 0
          ? `Bridge has no verified broker symbol mapping for "${symbol}" on MT4 account "${accountId}".`
          : `Bridge symbol mapping for "${symbol}" is ambiguous on MT4 account "${accountId}".`,
      );
    }
    const row = rows[0];
    const timeframes = Array.isArray(row.timeframes)
      ? row.timeframes.map((value) => requireString(value, "symbols.entry.timeframe"))
      : [];
    if (!timeframes.includes(timeframe)) {
      throw new BrokerProtocolError(`MT4 symbol "${symbol}" does not report timeframe "${timeframe}" as available.`);
    }
    if (row.accountId !== undefined && row.accountId !== accountId) {
      throw new BrokerProtocolError("MT4 symbol mapping belongs to a different account.");
    }
    return {
      accountId,
      symbol,
      brokerSymbol: requireString(row.brokerSymbol, "symbols.entry.brokerSymbol"),
      timeframes,
    };
  }

  async getNativeCandles(request: NativeCandleRequest): Promise<NormalizedNativeCandle[]> {
    const accountId = requireString(request.accountId, "accountId");
    const symbol = requireString(request.symbol, "symbol");
    const timeframe = requireString(request.timeframe, "timeframe");
    const hasCount = request.count !== undefined;
    const hasRange = request.from !== undefined && request.to !== undefined;
    if (hasCount === hasRange || (request.from !== undefined) !== (request.to !== undefined)) {
      throw new BrokerProtocolError("Specify count or both from and to, but not both selectors.");
    }
    if (hasCount && (!Number.isInteger(request.count) || request.count! < 1)) {
      throw new BrokerProtocolError("count must be a positive integer.");
    }
    const mapping = await this.resolveBrokerSymbol(accountId, symbol, timeframe);
    const params = new URLSearchParams({
      accountId,
      symbol: mapping.brokerSymbol,
      normalizedSymbol: symbol,
      timeframe,
    });
    if (hasCount) params.set("count", String(request.count));
    else {
      const from = requireUtcDate(request.from, "from");
      const to = requireUtcDate(request.to, "to");
      params.set("from", from);
      params.set("to", to);
      if (Date.parse(from) >= Date.parse(to)) {
        throw new BrokerProtocolError("from must be earlier than to.");
      }
    }
    const envelope = requireRecord(await this.get(`rates?${params}`), "native MT4 rates response");
    if (
      requireString(envelope.accountId, "rates.accountId") !== accountId ||
      requireString(envelope.normalizedSymbol, "rates.normalizedSymbol") !== symbol ||
      requireString(envelope.brokerSymbol, "rates.brokerSymbol") !== mapping.brokerSymbol ||
      requireString(envelope.timeframe, "rates.timeframe") !== timeframe
    ) {
      throw new BrokerProtocolError("MT4 native rates response does not match its exact account-scoped request.");
    }
    const source = requireRecord(envelope.provenance, "rates.provenance");
    if (source.source !== "mt4-terminal" || source.dataType !== "native-rates") {
      throw new BrokerProtocolError('MT4 rates provenance must identify "mt4-terminal" native rates.');
    }
    const values = readArray(envelope, "candles");
    if (!values.length) throw new BrokerProtocolError("MT4 native rates response must not be empty.");
    if (hasCount && values.length > request.count!) {
      throw new BrokerProtocolError("MT4 native rates response exceeds the requested count.");
    }
    const fromTime = hasRange ? Date.parse(params.get("from")!) : undefined;
    const toTime = hasRange ? Date.parse(params.get("to")!) : undefined;
    let previous = -1;
    return values.map((value) => {
      const row = requireRecord(value, "MT4 native candle");
      if (row.brokerSymbol !== undefined && row.brokerSymbol !== mapping.brokerSymbol) {
        throw new BrokerProtocolError("MT4 candle broker symbol does not match the verified mapping.");
      }
      const timestamp = requireUtcDate(row.timestamp, "rates.candle.timestamp");
      const time = Date.parse(timestamp);
      if (time <= previous || (timeframe === "M1" && time % 60_000 !== 0)) {
        throw new BrokerProtocolError("MT4 candle timestamps must be aligned and strictly chronological.");
      }
      if ((fromTime !== undefined && time < fromTime) || (toTime !== undefined && time > toTime)) {
        throw new BrokerProtocolError("MT4 native rates response contains a candle outside the requested range.");
      }
      previous = time;
      const open = requirePositiveNumber(row.open, "rates.candle.open");
      const high = requirePositiveNumber(row.high, "rates.candle.high");
      const low = requirePositiveNumber(row.low, "rates.candle.low");
      const close = requirePositiveNumber(row.close, "rates.candle.close");
      const volume = requireFiniteNumber(row.volume ?? row.tickVolume, "rates.candle.volume");
      if (volume < 0 || high < Math.max(open, close) || low > Math.min(open, close) || high < low) {
        throw new BrokerProtocolError("MT4 native candle OHLC/volume values are inconsistent.");
      }
      return {
        accountId,
        symbol,
        brokerSymbol: mapping.brokerSymbol,
        timeframe,
        timestamp,
        open,
        high,
        low,
        close,
        volume,
        provenance: {
          source: "mt4-terminal" as const,
          dataType: "native-rates" as const,
          retrievedAt: this.now().toISOString(),
          bridgeVersion: this.bridgeVersion,
        },
      };
    });
  }

  async getM1Candles(request: M1CandleRequest): Promise<NormalizedM1Candle[]> {
    if (!Number.isInteger(request.limit) || request.limit < 1) {
      throw new BrokerProtocolError("limit must be a positive integer.");
    }
    const candles = await this.getNativeCandles({
      accountId: request.accountId,
      symbol: request.symbol,
      timeframe: "M1",
      from: request.from,
      to: request.to,
    });
    if (candles.length > request.limit) {
      throw new BrokerProtocolError("MT4 M1 rates response exceeds the requested limit.");
    }
    return candles.map(({ symbol, brokerSymbol, timestamp, open, high, low, close }) => ({
      symbol,
      brokerSymbol,
      timestamp,
      open,
      high,
      low,
      close,
    }));
  }

  async submitOrder(_request: BrokerOrderRequest): Promise<never> {
    throw new BrokerUnavailableError(
      "Generic broker order submission is disabled. Only the separately gated DEMO transport is available.",
    );
  }

  async submitDemoOrder(request: DemoBrokerOrderRequest): Promise<{
    externalId: string;
    positionId: string;
    accountId: string;
    symbol: string;
    side: "buy" | "sell";
    volume: number;
    fillPrice: number;
    filledAt: string;
    stopLoss: number;
    terminalType: "MT4";
    brokerConfirmed: true;
    serverStopLossConfirmed: true;
  }> {
    if (this.outbound) throw new BrokerUnavailableError("MT4 outbound bridge is read-only.");
    if (!this.demoOrderAuthorizer) {
      throw new BrokerUnavailableError("MT4 DEMO execution is closed: no server-side settings authorizer is configured.");
    }
    if (request.requestedMode !== "DEMO" || request.expectedTerminalType !== "MT4") {
      throw new BrokerProtocolError("MT4 adapter refuses LIVE, unspecified, or other-terminal orders.");
    }
    for (const [name, value] of Object.entries({
      userId: request.userId,
      tradingAccountId: request.tradingAccountId,
      brokerConnectionId: request.brokerConnectionId,
      expectedAccountId: request.expectedAccountId,
      clientProposalId: request.clientProposalId,
      symbol: request.symbol,
    })) requireString(value, `order.${name}`);
    const account = await this.getAccountSnapshot();
    const query = new URLSearchParams({
      accountId: request.expectedAccountId,
      normalizedSymbol: request.symbol,
    });
    const context = await this.get(`demo/order-context?${query}`);
    const verified = assertFreshDemoOrderContext(
      context,
      request,
      account,
      this.venue,
      this.now(),
      this.config?.accountTtlMs,
    );
    const authorization = await this.demoOrderAuthorizer(request, account, verified);
    if (!authorization || authorization.authorized !== true) {
      throw new BrokerProtocolError("Server-side DEMO order authorization was not granted.");
    }
    assertFreshDemoOrderAuthorization(verified, request, authorization, this.now());
    const body = {
      accountId: verified.accountId,
      terminalType: "MT4" as const,
      normalizedSymbol: request.symbol,
      brokerSymbol: verified.brokerSymbol,
      side: request.side,
      volume: request.volume,
      expectedPrice: request.expectedPrice,
      quoteAt: verified.quoteAt,
      authorizationId: authorization.authorizationId,
      settingsHash: authorization.settingsHash,
      authorizedAt: authorization.authorizedAt,
      expiresAt: authorization.expiresAt,
      maxPriceDeviation: authorization.maxPriceDeviation,
      stopLoss: request.stopLoss,
      takeProfit: request.takeProfit,
      clientProposalId: request.clientProposalId,
    };
    const acknowledgement = requireRecord(await this.postDemoOrder(body), "demo order acknowledgement");
    if (
      acknowledgement.accountEnvironment !== "DEMO" ||
      acknowledgement.terminalType !== "MT4" ||
      requireString(acknowledgement.accountId, "ack.accountId") !== verified.accountId ||
      requireString(acknowledgement.authorizationId, "ack.authorizationId") !== authorization.authorizationId ||
      requireString(acknowledgement.settingsHash, "ack.settingsHash") !== authorization.settingsHash ||
      requireString(acknowledgement.status, "ack.status") !== "filled" ||
      requireString(acknowledgement.clientProposalId, "ack.clientProposalId") !== request.clientProposalId ||
      requireString(acknowledgement.normalizedSymbol, "ack.normalizedSymbol") !== request.symbol ||
      requireString(acknowledgement.brokerSymbol, "ack.brokerSymbol") !== verified.brokerSymbol ||
      requireString(acknowledgement.side, "ack.side") !== request.side
    ) {
      throw new BrokerProtocolError("MT4 DEMO acknowledgement does not prove the authorized DEMO fill.");
    }
    const externalId = requireString(
      acknowledgement.externalId ?? acknowledgement.ticket ?? acknowledgement.dealId,
      "ack.externalId",
    );
    const positionId = requireString(acknowledgement.positionId, "ack.positionId");
    const stopAck = requireRecord(acknowledgement.serverStopLoss, "ack.serverStopLoss");
    const stopLoss = requireFiniteNumber(stopAck.price, "ack.serverStopLoss.price");
    if (stopAck.confirmed !== true || request.stopLoss === undefined || stopLoss !== request.stopLoss) {
      await this.auditStore.append({
        event: "demo.order.stop_loss_unconfirmed",
        actor: "system",
        at: this.now().toISOString(),
        detail: `MT4 broker did not acknowledge server-side stop for ${externalId}.`,
      });
      throw new BrokerProtocolError("MT4 broker did not confirm the exact server-side stop-loss.");
    }
    const fillPrice = requirePositiveNumber(acknowledgement.fillPrice, "ack.fillPrice");
    const volume = requireFiniteNumber(acknowledgement.volume, "ack.volume");
    if (
      volume !== request.volume ||
      Math.abs(fillPrice - request.expectedPrice) > authorization.maxPriceDeviation ||
      (request.side === "buy" && fillPrice <= request.stopLoss!) ||
      (request.side === "sell" && fillPrice >= request.stopLoss!)
    ) {
      await this.auditStore.append({
        event: "demo.order.fill_mismatch",
        actor: "system",
        at: this.now().toISOString(),
        detail: `MT4 fill acknowledgement did not conform to authorized entry ${externalId}.`,
      });
      throw new BrokerProtocolError(
        "MT4 fill acknowledgement price/size does not conform to the authorized DEMO order.",
      );
    }
    const filled = {
      externalId,
      positionId,
      accountId: verified.accountId,
      symbol: request.symbol,
      side: request.side,
      volume,
      fillPrice,
      filledAt: requireIsoDate(acknowledgement.filledAt, "ack.filledAt"),
      stopLoss,
      terminalType: "MT4" as const,
      brokerConfirmed: true as const,
      serverStopLossConfirmed: true as const,
    };
    const event: BrokerAuditEvent = {
      event: "demo.order.filled",
      actor: "bridge",
      at: this.now().toISOString(),
      detail: `Broker-confirmed MT4 DEMO fill ${externalId}; server stop-loss acknowledged.`,
    };
    await this.auditStore.append(event);
    return filled;
  }

  private get heartbeatTtlMs(): number {
    return this.config?.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  }

  private async get(path: string): Promise<unknown> {
    if (this.configurationError) throw new BrokerUnavailableError(this.configurationError);
    if (this.outbound) {
      try {
        return await this.outbound.transport.request(
          this.outbound.deviceId, path, this.outbound.timeoutMs ?? 10_000,
        );
      } catch (error) {
        if (error instanceof OutboundRequestError && error.statusCode === 400) {
          throw new BrokerProtocolError(error.message);
        }
        throw new BrokerUnavailableError(error instanceof OutboundRequestError
          ? error.message : "Outbound MT4 bridge request failed.", error);
      }
    }
    if (!this.config) throw new BrokerUnavailableError("MT4 bridge is not configured.");
    return this.fetchJson(new URL(path, this.config.url), "GET");
  }

  private async postDemoOrder(body: Record<string, unknown>): Promise<unknown> {
    if (this.outbound) throw new BrokerUnavailableError("MT4 outbound bridge is read-only.");
    if (this.configurationError) throw new BrokerUnavailableError(this.configurationError);
    if (!this.config) throw new BrokerUnavailableError("MT4 bridge is not configured.");
    return this.fetchJson(new URL("demo/orders", this.config.url), "POST", body);
  }

  private async fetchJson(url: URL, method: "GET" | "POST", body?: unknown): Promise<unknown> {
    if (!this.config || !hostAllowed(url.hostname, this.config.allowedHosts)) {
      throw new BrokerUnavailableError("MT4 bridge request blocked by network allowlist.");
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          accept: "application/json",
          "x-mt4-bridge-key": this.config.apiKey,
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new BrokerUnavailableError(`MT4 bridge request failed: ${safeMessage(error)}`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new BrokerProtocolError("MT4 bridge authentication was rejected.");
    }
    if (!response.ok) throw new BrokerUnavailableError(`MT4 bridge returned HTTP ${response.status}.`);
    try {
      return await response.json();
    } catch {
      throw new BrokerProtocolError("MT4 bridge returned invalid JSON.");
    }
  }

  private status(status: BrokerStatus["status"], message: string): BrokerStatus {
    return {
      provider: this.provider,
      venue: this.venue,
      mode: this.mode,
      status,
      connected:
        status === "connected" &&
        Boolean(this.heartbeatAt && (this.config || this.outbound) &&
          this.now().getTime() - Date.parse(this.heartbeatAt) <= this.heartbeatTtlMs),
      executionEnabled: false,
      bridgeRequired: true,
      capabilities: ["quotes", "account", "positions", "history"],
      message,
      health: this.health,
      lastHeartbeatAt: this.heartbeatAt,
      lastHealthCheckAt: this.now().toISOString(),
      bridgeVersion: this.bridgeVersion,
      lastError: this.lastError,
      auditTrail: [],
      database: this.auditStore.getState(),
      dataStatus: {
        quotes: { status: "unknown" },
        account: { status: "unknown" },
        positions: { status: "unknown" },
        history: { status: "unknown" },
      },
    };
  }
}

function readArray(payload: unknown, key: string): unknown[] {
  const envelope = requireRecord(payload, `${key} response`);
  if (!Array.isArray(envelope[key])) {
    throw new BrokerProtocolError(`Bridge response must contain an array named "${key}".`);
  }
  return envelope[key] as unknown[];
}

function requireTimeframe(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^(M|H|D|W|MN)\d+$/.test(value) ||
    Number(value.replace(/^\D+/, "")) < 1
  ) {
    throw new BrokerProtocolError('timeframe must be a supported interval such as "M1".');
  }
  return value;
}

function normalizeSide(value: unknown): "buy" | "sell" {
  const side = String(value ?? "").toLowerCase();
  if (side === "buy" || side === "long" || side === "0") return "buy";
  if (side === "sell" || side === "short" || side === "1") return "sell";
  throw new BrokerProtocolError("position/history side must be buy or sell.");
}

function identifier(value: unknown, field: string): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return requireString(value, field);
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function optionalDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function list(value: string | undefined): string[] {
  return value?.split(",").map((entry) => entry.trim()).filter(Boolean) ?? [];
}

function hostAllowed(hostname: string, allowlist: string[]): boolean {
  const normalized = hostname.toLowerCase();
  return allowlist.some((entry) => {
    const candidate = entry.toLowerCase().replace(/^\*\./, "");
    return normalized === candidate || normalized.endsWith(`.${candidate}`);
  });
}

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown MT4 bridge error.";
}

export const mt4BridgeAdapter = new Mt4BridgeAdapter();