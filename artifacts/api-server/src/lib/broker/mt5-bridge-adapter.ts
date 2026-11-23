import {
  BrokerProtocolError,
  BrokerUnavailableError,
  type AccountSnapshot,
  type BrokerAdapter,
  type BrokerAuditEvent,
  type BrokerDataEndpoint,
  type BrokerDataReadStatus,
  type BrokerOrderRequest,
  type BrokerStatus,
  type DemoBrokerOrderRequest,
  type DemoOrderAuthorizer,
  type M1CandleRequest,
  type NativeCandleRequest,
  type NormalizedNativeCandle,
  type NormalizedM1Candle,
  type NormalizedAccountScopedQuote,
  type NormalizedHistoryEntry,
  type NormalizedPosition,
  type NormalizedQuote,
  type VerifiedBrokerSymbol,
} from "./contract";
import {
  assertFreshDemoOrderAuthorization,
  assertFreshDemoOrderContext,
  normalizeAccountScopedQuote,
  normalizeTerminalAccount,
  requireRecord as requireSharedRecord,
  requireString as requireSharedString,
} from "./metatrader-shared";
import {
  bridgeAuditStore,
  type BridgeAuditStore,
  type BrokerDataStatusSnapshot,
} from "./audit-store";
import {
  Mt5OutboundService,
  OutboundRequestError,
} from "./outbound-store";
import { mt5OutboundStore } from "./outbound-postgres-store";
import { axiServerTimestampToUtc, axiServerWallTimestamp } from "./axi-time";
import { classifyMt5HealthFailure, Mt5ClockSkewError, Mt5HealthError } from "./mt5-health-diagnostic";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_HEARTBEAT_TTL_MS = 30_000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5_000;
const MAX_AUDIT_EVENTS = 25;

type FetchLike = typeof fetch;
type Environment = Record<string, string | undefined>;

export interface Mt5BridgeAdapterOptions {
  env?: Environment;
  fetchImpl?: FetchLike;
  now?: () => Date;
  auditStore?: BridgeAuditStore;
  /** Defaults closed. Must re-read and approve current server-side strategy settings. */
  demoOrderAuthorizer?: DemoOrderAuthorizer;
  outboundTransport?: Pick<Mt5OutboundService, "request">;
  /** Internal server-owned binding. Every financial response must prove it. */
  expectedAccountId?: string;
}

interface BridgeConfig {
  url: URL;
  apiKey: string;
  allowedHosts: string[];
  timeoutMs: number;
  heartbeatTtlMs: number;
}

export interface BridgeHeartbeatPayload {
  bridgeVersion?: unknown;
  bridgeRelease?: unknown;
  bridgeBuildId?: unknown;
  bridgeProtocol?: unknown;
  bridgeCapabilities?: unknown;
  status?: unknown;
  heartbeatAt?: unknown;
}

/**
 * Server-side boundary for the Windows/VPS MT5 bridge.
 *
 * The bridge is configured only through server environment variables.
 * Credentials never reach the browser or the database. Responses are
 * normalized here before they reach the rest of the application.
 */
export class Mt5BridgeAdapter implements BrokerAdapter {
  readonly provider = "axi" as const;
  readonly venue = "mt5" as const;
  readonly mode = "paper" as const;

  private readonly config: BridgeConfig | undefined;
  private readonly configurationError: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => Date;
  private readonly auditStore: BridgeAuditStore;
  private readonly demoOrderAuthorizer?: DemoOrderAuthorizer;
  private readonly expectedAccountId?: string;
  private readonly outboundConfig:
    | { deviceId: string; timeoutMs: number; heartbeatTtlMs: number }
    | undefined;
  private readonly outboundTransport: Pick<Mt5OutboundService, "request">;
  private lastHeartbeatAt: string | undefined;
  private lastHealthCheckAt: string | undefined;
  private bridgeVersion: string | undefined;
  private bridgeTimestampBasis: "UTC" | "AXI_SERVER_EPOCH" | undefined;
  private lastError: string | undefined;
  private health: BrokerStatus["health"] = "unknown";
  private dataStatus: BrokerStatus["dataStatus"] = {
    quotes: { status: "unknown" },
    account: { status: "unknown" },
    positions: { status: "unknown" },
    history: { status: "unknown" },
  };
  private auditTrail: BrokerAuditEvent[] = [];
  private lastRecordedHeartbeatAt = 0;

  constructor(options: Mt5BridgeAdapterOptions = {}) {
    const env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => new Date());
    this.auditStore = options.auditStore ?? bridgeAuditStore;
    this.demoOrderAuthorizer = options.demoOrderAuthorizer;
    this.expectedAccountId = options.expectedAccountId;

    const transport = env["MT5_BRIDGE_TRANSPORT"];
    if (transport === "outbound") {
      const deviceId = env["MT5_OUTBOUND_DEVICE_ID"]?.trim();
      if (!deviceId) {
        this.configurationError =
          "Outbound MT5 transport requires MT5_OUTBOUND_DEVICE_ID.";
        this.config = undefined;
        this.outboundConfig = undefined;
        this.outboundTransport =
          options.outboundTransport ?? new Mt5OutboundService(mt5OutboundStore);
        return;
      }
      this.config = undefined;
      this.configurationError = undefined;
      this.outboundConfig = {
        deviceId,
        timeoutMs: Math.min(
          // Outbound reads also wait for the PC's polling turn. This transport
          // budget is separate from the executable-quote age gate.
          parsePositiveInteger(env["MT5_BRIDGE_TIMEOUT_MS"], 10_000),
          10_000,
        ),
        heartbeatTtlMs: parsePositiveInteger(
          env["MT5_BRIDGE_HEARTBEAT_TTL_MS"],
          DEFAULT_HEARTBEAT_TTL_MS,
        ),
      };
      this.outboundTransport =
        options.outboundTransport ?? new Mt5OutboundService(mt5OutboundStore);
      return;
    }
    this.outboundConfig = undefined;
    this.outboundTransport =
      options.outboundTransport ?? new Mt5OutboundService(mt5OutboundStore);

    const bridgeUrl = env["MT5_BRIDGE_URL"];
    const apiKey = env["MT5_BRIDGE_API_KEY"];
    const allowedHosts = parseList(env["MT5_BRIDGE_ALLOWED_HOSTS"]);
    const timeoutMs = parsePositiveInteger(
      env["MT5_BRIDGE_TIMEOUT_MS"],
      DEFAULT_TIMEOUT_MS,
    );
    const heartbeatTtlMs = parsePositiveInteger(
      env["MT5_BRIDGE_HEARTBEAT_TTL_MS"],
      DEFAULT_HEARTBEAT_TTL_MS,
    );

    if (!bridgeUrl && !apiKey && allowedHosts.length === 0) {
      this.configurationError = undefined;
      this.config = undefined;
      return;
    }

    if (!bridgeUrl || !apiKey || allowedHosts.length === 0) {
      this.configurationError =
        "MT5 bridge requires MT5_BRIDGE_URL, MT5_BRIDGE_API_KEY, and MT5_BRIDGE_ALLOWED_HOSTS.";
      return;
    }

    try {
      const url = new URL(bridgeUrl);
      if (url.protocol !== "https:") {
        throw new Error("URL must use HTTPS.");
      }
      if (url.username || url.password) {
        throw new Error("URL credentials are not allowed.");
      }
      if (!hostMatchesAllowlist(url.hostname, allowedHosts)) {
        throw new Error(
          `Bridge host "${url.hostname}" is not in MT5_BRIDGE_ALLOWED_HOSTS.`,
        );
      }
      this.config = {
        url: ensureTrailingSlash(url),
        apiKey,
        allowedHosts,
        timeoutMs,
        heartbeatTtlMs,
      };
    } catch (error) {
      this.configurationError =
        error instanceof Error ? error.message : "Invalid MT5 bridge URL.";
    }
  }

  async getStatus(): Promise<BrokerStatus> {
    return (await this.getStatusWithFailure()).status;
  }

  private async getStatusWithFailure(): Promise<{ status: BrokerStatus; failure?: unknown }> {
    const [persistedAuditTrail, persistedDataStatus] = await Promise.all([
      this.auditStore.list(),
      this.auditStore.loadDataStatus(),
    ]);
    this.auditTrail = persistedAuditTrail;
    this.dataStatus = persistedDataStatus;
    if (this.configurationError) {
      return { status: this.status("blocked", this.configurationError) };
    }
    if (!this.config && !this.outboundConfig) {
      return { status: this.status(
          "disconnected",
          "Axi/MT5 bridge is not configured. Paper mode remains active.",
        ) };
    }

    try {
      const payload = await this.request<unknown>("health");
      // The bridge generates its heartbeat while answering. Validate against
      // receipt time, not request start: queue/network delay is not clock skew.
      const checkedAt = this.now();
      const health = normalizeBridgeHealth(
        payload,
        checkedAt,
      );
      this.lastHealthCheckAt = checkedAt.toISOString();
      this.lastHeartbeatAt = health.heartbeatAt;
      this.bridgeVersion = health.bridgeVersion;
      this.bridgeTimestampBasis = health.timestampBasis;
      this.lastError = undefined;
      this.health = health.status;
      await this.recordAudit(
        "heartbeat.received",
        "bridge",
        "Bridge health check",
      );
      if (!this.isHeartbeatFresh()) {
        this.health = "degraded";
        const failure = new Mt5HealthError("HEARTBEAT_STALE");
        this.lastError = failure.message;
        await this.recordAudit("heartbeat.stale", "system", this.lastError);
        return { status: this.status(
            "disconnected",
            "Axi/MT5 bridge heartbeat is stale. Paper mode remains active.",
          ), failure };
      }
      return { status: this.status(
          "connected",
          this.health === "degraded"
            ? "Axi/MT5 bridge connected with degraded health. Paper mode remains active."
            : "Axi/MT5 bridge connected. Paper mode remains active; LIVE execution is disabled.",
        ) };
    } catch (error) {
      const failure = classifyMt5HealthFailure(error);
      const message = failure.message;
      this.lastHealthCheckAt = this.now().toISOString();
      this.lastError = message;
      this.health = "degraded";
      await this.recordAudit("health.check_failed", "system", message);
      return {
        status: this.status(
          error instanceof BrokerProtocolError ? "blocked" : "disconnected",
          `Axi/MT5 bridge health check failed. Paper mode remains active. ${message}`,
        ),
        failure,
      };
    }
  }

  async getQuotes(symbols: string[]): Promise<NormalizedQuote[]> {
    const query =
      symbols.length > 0 ? `?symbols=${encodeURIComponent(symbols.join(","))}` : "";
    return this.trackDataRead("quotes", async () => {
      const payload = await this.request<unknown>(`quotes${query}`);
      return readArray(payload, "quotes").map(normalizeQuote);
    });
  }

  async getAccountSnapshot(): Promise<AccountSnapshot> {
    return this.trackDataRead("account", async () => {
      const payload = await this.request<unknown>("account");
      this.assertScopedFinancialPayload(payload);
      return normalizeAccount(readObject(payload, "account"), this.now());
    });
  }

  async getVerifiedQuote(
    accountId: string,
    symbol: string,
  ): Promise<NormalizedAccountScopedQuote> {
    const account = await this.getAccountSnapshot();
    if (
      account.externalAccountId !== accountId ||
      account.accountIdentityVerified !== true ||
      account.terminalType !== "MT5"
    ) {
      throw new BrokerProtocolError("Account-scoped quote requires the freshly verified MT5 account.");
    }
    const mapping = await this.resolveBrokerSymbol(accountId, symbol, "M1");
    const params = new URLSearchParams({
      accountId,
      normalizedSymbol: symbol,
      brokerSymbol: mapping.brokerSymbol,
    });
    const quote = await this.request<unknown>(`quote?${params.toString()}`);
    return normalizeAccountScopedQuote(
      quote,
      account,
      accountId,
      symbol,
      mapping.brokerSymbol,
      this.venue,
      this.now(),
    );
  }

  async getPositions(): Promise<NormalizedPosition[]> {
    return this.trackDataRead("positions", async () => {
      const payload = await this.request<unknown>("positions");
      this.assertScopedFinancialPayload(payload);
      return readArray(payload, "positions").map(normalizePosition);
    });
  }

  async getHistory(
    from?: string,
    to?: string,
  ): Promise<NormalizedHistoryEntry[]> {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return this.trackDataRead("history", async () => {
      const payload = await this.request<unknown>(`history${suffix}`);
      this.assertScopedFinancialPayload(payload);
      return readArray(payload, "history").map(normalizeHistoryEntry);
    });
  }

  private assertScopedFinancialPayload(payload: unknown): void {
    if (!this.expectedAccountId) return;
    // An earlier account probe is insufficient: identity must accompany the
    // actual financial response, otherwise a terminal account switch can leak data.
    const account = normalizeAccount(readObject(payload, "account"), this.now());
    if (account.externalAccountId !== this.expectedAccountId ||
      account.accountIdentityVerified !== true || account.accountEnvironment !== "DEMO" ||
      account.terminalType !== "MT5") {
      throw new BrokerProtocolError("Financial response does not prove the selected MT5 DEMO account.");
    }
  }

  async getM1Candles(
    request: M1CandleRequest,
  ): Promise<NormalizedM1Candle[]> {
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
      throw new BrokerProtocolError(
        "Bridge M1 rates response contains more candles than the requested limit.",
      );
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

  async resolveBrokerSymbol(
    accountIdValue: string,
    symbolValue: string,
    timeframeValue: string,
  ): Promise<VerifiedBrokerSymbol> {
    const accountId = requireString(accountIdValue, "accountId");
    const symbol = requireString(symbolValue, "symbol");
    const timeframe = requireTimeframe(timeframeValue);
    await this.assertConnectedAccount(accountId);

    const params = new URLSearchParams({ accountId });
    const payload = await this.request<unknown>(`symbols?${params.toString()}`);
    const envelope = requireRecord(payload, "symbols response");
    if (requireString(envelope.accountId, "symbols.accountId") !== accountId) {
      throw new BrokerProtocolError(
        "Bridge symbols response belongs to a different MT5 account.",
      );
    }
    const rows = readArray(envelope, "symbols");
    const matches = rows
      .map((value) => normalizeVerifiedSymbol(value, accountId))
      .filter((entry) => entry.symbol === symbol);
    if (matches.length === 0) {
      throw new BrokerProtocolError(
        `Bridge has no verified broker symbol mapping for "${symbol}" on account "${accountId}".`,
      );
    }
    if (matches.length !== 1) {
      throw new BrokerProtocolError(
        `Bridge symbol mapping for "${symbol}" is ambiguous on account "${accountId}".`,
      );
    }
    const match = matches[0];
    if (!match.timeframes.includes(timeframe)) {
      throw new BrokerProtocolError(
        `Bridge symbol "${symbol}" does not report timeframe "${timeframe}" as available.`,
      );
    }
    return match;
  }

  async getNativeCandles(
    request: NativeCandleRequest,
  ): Promise<NormalizedNativeCandle[]> {
    const accountId = requireString(request.accountId, "accountId");
    const symbol = requireString(request.symbol, "symbol");
    const timeframe = requireTimeframe(request.timeframe);
    const hasCount = request.count !== undefined;
    const hasFrom = request.from !== undefined;
    const hasTo = request.to !== undefined;
    if ((hasCount && (hasFrom || hasTo)) || (!hasCount && (!hasFrom || !hasTo))) {
      throw new BrokerProtocolError("Specify either count or both from and to, but not both selectors.");
    }
    if (request.count !== undefined && (!Number.isInteger(request.count) || request.count < 1)) {
      throw new BrokerProtocolError("count must be a positive integer.");
    }
    if (request.from !== undefined && request.to !== undefined) {
      const from = requireUtcDate(request.from, "from"), to = requireUtcDate(request.to, "to");
      if (Date.parse(from) > Date.parse(to) || from === to && timeframe !== "M1") {
        throw new BrokerProtocolError("from must be earlier than to.");
      }
    }
    const verifiedSymbol = await this.resolveBrokerSymbol(accountId, symbol, timeframe);
    return this.getNativeCandlesWithVerifiedSymbol(request, verifiedSymbol);
  }

  /** Reuse a mapping verified once for a bounded archive scan; responses remain account and contract bound. */
  async getNativeCandlesWithVerifiedSymbol(
    request: NativeCandleRequest,
    verifiedSymbol: VerifiedBrokerSymbol,
  ): Promise<NormalizedNativeCandle[]> {
    const accountId = requireString(request.accountId, "accountId");
    const symbol = requireString(request.symbol, "symbol");
    const timeframe = requireTimeframe(request.timeframe);
    if (verifiedSymbol.accountId !== accountId || verifiedSymbol.symbol !== symbol ||
      !verifiedSymbol.timeframes.includes(timeframe) || !verifiedSymbol.brokerSymbol.trim()) {
      throw new BrokerProtocolError("Native rates require a previously verified exact account contract mapping.");
    }
    let from: string | undefined;
    let to: string | undefined;
    const count = request.count;
    const hasCount = count !== undefined;
    const hasFrom = request.from !== undefined;
    const hasTo = request.to !== undefined;
    if (
      (hasCount && (hasFrom || hasTo)) ||
      (!hasCount && (!hasFrom || !hasTo))
    ) {
      throw new BrokerProtocolError(
        "Specify either count or both from and to, but not both selectors.",
      );
    }
    if (count !== undefined) {
      if (!Number.isInteger(count) || count < 1) {
        throw new BrokerProtocolError("count must be a positive integer.");
      }
    } else {
      from = requireUtcDate(request.from, "from");
      to = requireUtcDate(request.to, "to");
      if (Date.parse(from) > Date.parse(to)) {
        throw new BrokerProtocolError("from must be earlier than to.");
      }
    }

    // Only the known, paired Axi Windows protocol uses server-wall epochs.
    // Existing inbound bridges retain their explicit UTC contract.
    if (this.outboundConfig && !this.bridgeVersion) {
      const health = await this.getStatusWithFailure();
      if (!health.status.connected) {
        throw classifyMt5HealthFailure(health.failure);
      }
    }
    // The release label is not a timestamp contract. In particular, 1.1.0
    // retains the Python 1.0.0 server-wall epochs and range-reader behavior.
    // Prefer the explicit basis; retain the two known historical wire versions.
    const legacyAxiTime = !!this.outboundConfig &&
      (this.bridgeTimestampBasis === "AXI_SERVER_EPOCH" ||
        (this.bridgeTimestampBasis === undefined &&
          ["1.0.0", "1.1.0"].includes(this.bridgeVersion ?? "")));
    // A single closed M1 candle is an inclusive one-bar range. Only the
    // verified Axi count reader supports this; keep other wire contracts intact.
    if (from && to && from === to && (!legacyAxiTime || timeframe !== "M1")) {
      throw new BrokerProtocolError("from must be earlier than to.");
    }
    let transportCount = count;
    const legacyM1CountRange = legacyAxiTime && timeframe === "M1" && !!from && !!to;
    if (legacyM1CountRange && from && to) {
      // The legacy Python range reader compares raw server time with UTC.
      // Read a bounded closed-bar window instead, then validate UTC coverage here.
      const elapsed = this.now().getTime() - Date.parse(from);
      if (elapsed < 0 || Date.parse(to) > this.now().getTime()) {
        throw new BrokerProtocolError("Legacy Axi range reads require a completed M1 UTC range.");
      }
      transportCount = Math.ceil(elapsed / 60_000) + 2;
      if (transportCount > 10_000) {
        throw new BrokerProtocolError("Legacy Axi UTC range exceeds the bounded native history window.");
      }
    }
    const params = new URLSearchParams({
      accountId,
      symbol: verifiedSymbol.brokerSymbol,
      normalizedSymbol: symbol,
      timeframe,
    });
    if (from && to && legacyAxiTime && timeframe !== "M1") {
      // Rates requests from the paired Windows bridge compare raw Axi server
      // wall epochs. Encode each UTC endpoint with that date's IANA offset.
      params.set("from", axiServerWallTimestamp(from));
      params.set("to", axiServerWallTimestamp(to));
    } else if (from && to && !legacyAxiTime) {
      params.set("from", from);
      params.set("to", to);
    } else if (transportCount !== undefined) {
      params.set("count", String(transportCount));
    }
    const payload = await this.request<unknown>(`rates?${params.toString()}`);
    const candles = normalizeNativeRates(
      payload,
      {
        accountId,
        symbol,
        brokerSymbol: verifiedSymbol.brokerSymbol,
        timeframe,
        from: legacyM1CountRange ? undefined : from,
        to: legacyM1CountRange ? undefined : to,
        count: transportCount,
      },
      {
        retrievedAt: this.now().toISOString(),
        bridgeVersion: this.bridgeVersion,
        axiServerTime: legacyAxiTime,
      },
    );
    if (legacyAxiTime && from && to) {
      const first = Date.parse(candles[0]!.timestamp);
      const last = Date.parse(candles[candles.length - 1]!.timestamp);
      const timeframeMs: Record<string, number> = { M1: 60_000, H1: 3_600_000, H4: 14_400_000 };
      const duration = timeframeMs[timeframe];
      if (!duration || first > Date.parse(from) || last + duration <= Date.parse(to)) {
        throw new BrokerProtocolError("Native Axi history does not prove both UTC range boundaries.");
      }
      const inRange = candles.filter(c => Date.parse(c.timestamp) >= Date.parse(from!)
        && Date.parse(c.timestamp) <= Date.parse(to!));
      if (!inRange.length) throw new BrokerProtocolError("No native candles inside the UTC range.");
      return inRange;
    }
    return candles;
  }

  async submitOrder(_request: BrokerOrderRequest): Promise<never> {
    throw new BrokerUnavailableError(
      "Order execution is disabled. PAPER validation must complete before any separately reviewed LIVE capability can be enabled.",
    );
  }

  /**
   * Dedicated DEMO-only transport. The legacy submitOrder remains permanently
   * read-only; this method is closed unless a server-owned settings authorizer
   * is injected and the remote terminal proves a fresh DEMO account/context.
   */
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
    terminalType: "MT5";
    brokerConfirmed: true;
    serverStopLossConfirmed: true;
  }> {
    if (this.outboundConfig) {
      throw new BrokerUnavailableError(
        "Outbound MT5 transport is read-only; broker order execution is disabled.",
      );
    }
    if (!this.demoOrderAuthorizer) {
      throw new BrokerUnavailableError(
        "DEMO execution is not enabled: server-side guide/settings authorization is not configured.",
      );
    }
    if (request.requestedMode !== "DEMO") {
      throw new BrokerProtocolError("LIVE and unspecified order modes are always refused.");
    }
    requireString(request.userId, "order.userId");
    requireString(request.tradingAccountId, "order.tradingAccountId");
    requireString(request.brokerConnectionId, "order.brokerConnectionId");
    requireString(request.expectedAccountId, "order.expectedAccountId");
    requireString(request.clientProposalId, "order.clientProposalId");
    requireString(request.symbol, "order.symbol");
    const account = await this.getAccountSnapshot();
    const contextParams = new URLSearchParams({
      accountId: request.expectedAccountId,
      normalizedSymbol: request.symbol,
    });
    const context = await this.request<unknown>(
      `demo/order-context?${contextParams.toString()}`,
    );
    const verified = assertFreshDemoOrderContext(
      context,
      request,
      account,
      this.venue,
      this.now(),
    );
    const authorization = await this.demoOrderAuthorizer(
      request,
      account,
      verified,
    );
    if (
      !authorization ||
      authorization.authorized !== true ||
      !authorization.authorizationId.trim() ||
      !authorization.settingsHash.trim()
    ) {
      throw new BrokerProtocolError("Server-side DEMO order authorization was not granted.");
    }
    assertFreshDemoOrderAuthorization(
      verified,
      request,
      authorization,
      this.now(),
    );
    const response = await this.postDemoOrder({
      accountId: verified.accountId,
      terminalType: "MT5",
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
    });
    const envelope = requireSharedRecord(response, "demo order acknowledgement");
    if (
      envelope.accountEnvironment !== "DEMO" ||
      envelope.terminalType !== "MT5" ||
      requireSharedString(envelope.accountId, "ack.accountId") !== verified.accountId ||
      requireSharedString(envelope.authorizationId, "ack.authorizationId") !==
        authorization.authorizationId ||
      requireSharedString(envelope.settingsHash, "ack.settingsHash") !==
        authorization.settingsHash ||
      requireSharedString(envelope.status, "ack.status") !== "filled" ||
      requireSharedString(envelope.clientProposalId, "ack.clientProposalId") !==
        request.clientProposalId ||
      requireSharedString(envelope.normalizedSymbol, "ack.normalizedSymbol") !==
        request.symbol ||
      requireSharedString(envelope.brokerSymbol, "ack.brokerSymbol") !==
        verified.brokerSymbol ||
      requireSharedString(envelope.side, "ack.side") !== request.side
    ) {
      throw new BrokerProtocolError(
        "DEMO order acknowledgement does not prove the authorized account and fill.",
      );
    }
    const externalId = requireIdentifier(
      envelope.externalId ?? envelope.ticket ?? envelope.dealId,
      "ack.externalId",
    );
    const positionId = requireIdentifier(envelope.positionId, "ack.positionId");
    const fillPrice = requireFiniteNumber(envelope.fillPrice, "ack.fillPrice");
    const filledAt = requireIsoDate(envelope.filledAt, "ack.filledAt");
    const filledVolume = requireFiniteNumber(envelope.volume, "ack.volume");
    if (
      filledVolume !== request.volume ||
      fillPrice <= 0 ||
      Math.abs(fillPrice - request.expectedPrice) >
        authorization.maxPriceDeviation ||
      (request.side === "buy" && fillPrice <= request.stopLoss!) ||
      (request.side === "sell" && fillPrice >= request.stopLoss!)
    ) {
      await this.recordAudit(
        "demo.order.fill_mismatch",
        "system",
        `MT5 fill acknowledgement did not conform to authorized entry ${externalId}.`,
      );
      throw new BrokerProtocolError(
        "MT5 fill acknowledgement price/size does not conform to the authorized DEMO order.",
      );
    }
    const stopLossAck = requireRecord(envelope.serverStopLoss, "ack.serverStopLoss");
    const acknowledgedStopLoss = requireFiniteNumber(
      stopLossAck.price,
      "ack.serverStopLoss.price",
    );
    if (
      stopLossAck.confirmed !== true ||
      request.stopLoss === undefined ||
      acknowledgedStopLoss !== request.stopLoss
    ) {
      await this.recordAudit(
        "demo.order.stop_loss_unconfirmed",
        "system",
        `Broker did not confirm the requested server-side stop for order ${externalId}.`,
      );
      throw new BrokerProtocolError(
        "Broker did not confirm the exact protective server-side stop-loss.",
      );
    }
    await this.recordAudit(
      "demo.order.filled",
      "bridge",
      `Broker-confirmed DEMO fill ${externalId}; server stop-loss acknowledged.`,
    );
    return {
      externalId,
      positionId,
      accountId: verified.accountId,
      symbol: request.symbol,
      side: request.side,
      volume: filledVolume,
      fillPrice,
      filledAt,
      stopLoss: acknowledgedStopLoss,
      terminalType: "MT5",
      brokerConfirmed: true,
      serverStopLossConfirmed: true,
    };
  }

  async receiveHeartbeat(payload: BridgeHeartbeatPayload): Promise<void> {
    if (!this.config) {
      throw new BrokerUnavailableError("MT5 bridge is not configured.");
    }
    const heartbeatAt = requireIsoDate(payload.heartbeatAt, "heartbeatAt");
    assertHeartbeatNotInFuture(heartbeatAt, this.now());
    this.lastHeartbeatAt = heartbeatAt;
    this.lastHealthCheckAt = this.now().toISOString();
    this.bridgeVersion =
      readOptionalString(payload.bridgeRelease ?? payload.bridgeVersion) ?? this.bridgeVersion;
    this.health = normalizeHealthStatus(payload.status, "heartbeat.status");
    this.lastError = undefined;
    await this.recordAudit(
      "heartbeat.received",
      "bridge",
      "Authenticated bridge heartbeat",
    );
  }

  isConfigured(): boolean {
    return Boolean((this.config || this.outboundConfig) && !this.configurationError);
  }

  isHeartbeatFresh(): boolean {
    if (this.outboundConfig) {
      if (!this.lastHealthCheckAt) return false;
      const age = this.now().getTime() - Date.parse(this.lastHealthCheckAt);
      return age >= -MAX_FUTURE_CLOCK_SKEW_MS && age <= this.outboundConfig.heartbeatTtlMs;
    }
    if (!this.lastHeartbeatAt || !this.config) return false;
    const age = this.now().getTime() - Date.parse(this.lastHeartbeatAt);
    return age >= -MAX_FUTURE_CLOCK_SKEW_MS && age <= this.config.heartbeatTtlMs;
  }

  getApiKey(): string | undefined {
    return this.config?.apiKey;
  }

  async recordSecurityEvent(event: string, detail: string): Promise<void> {
    await this.recordAudit(event, "system", detail);
  }

  async recordDataReadSuccess(endpoint: BrokerDataEndpoint): Promise<void> {
    const snapshot = {
      ...this.dataStatus,
      [endpoint]: {
        status: "available",
        lastCheckedAt: this.now().toISOString(),
      },
    } as BrokerDataStatusSnapshot;
    this.dataStatus = snapshot;
    await this.auditStore.saveDataStatus(endpoint, snapshot[endpoint]);
  }

  private async trackDataRead<T>(endpoint: BrokerDataEndpoint, read: () => Promise<T>): Promise<T> {
    try {
      const result = await read();
      await this.recordDataReadSuccess(endpoint);
      return result;
    } catch (error) {
      await this.recordDataReadFailure(endpoint, error instanceof BrokerProtocolError ? "malformed"
        : error instanceof BrokerUnavailableError ? "unavailable" : "error");
      throw error;
    }
  }

  async recordDataReadFailure(
    endpoint: BrokerDataEndpoint,
    status: Exclude<BrokerDataReadStatus, "available" | "unknown">,
  ): Promise<void> {
    const snapshot = {
      ...this.dataStatus,
      [endpoint]: {
        status,
        lastCheckedAt: this.now().toISOString(),
      },
    } as BrokerDataStatusSnapshot;
    this.dataStatus = snapshot;
    await this.auditStore.saveDataStatus(endpoint, snapshot[endpoint]);
  }

  private async request<T>(path: string): Promise<T> {
    if (this.configurationError) {
      throw new BrokerUnavailableError(this.configurationError);
    }
    if (!this.config) {
      if (!this.outboundConfig) {
        throw new BrokerUnavailableError("MT5 bridge is not configured.");
      }
      try {
        return (await this.outboundTransport.request(
          this.outboundConfig.deviceId,
          path,
          this.outboundConfig.timeoutMs,
        )) as T;
      } catch (error) {
        if (error instanceof OutboundRequestError && error.statusCode === 400) {
          throw new BrokerProtocolError(error.message);
        }
        throw new BrokerUnavailableError(
          error instanceof OutboundRequestError
            ? error.message
            : "Outbound MT5 bridge request failed.",
          error,
        );
      }
    }

    const endpoint = new URL(path, this.config.url);
    if (!hostMatchesAllowlist(endpoint.hostname, this.config.allowedHosts)) {
      throw new BrokerUnavailableError("MT5 bridge request blocked by network allowlist.");
    }

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "GET",
        headers: {
          accept: "application/json",
          "x-mt5-bridge-key": this.config.apiKey,
        },
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new BrokerUnavailableError(
        `Bridge request failed: ${safeErrorMessage(error)}`,
        error,
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new BrokerProtocolError("Bridge authentication was rejected.");
    }
    if (
      response.status === 404 &&
      (path.startsWith("rates?") ||
        path.startsWith("rates/m1?") ||
        path.startsWith("symbols?"))
    ) {
      throw new BrokerUnavailableError(
        `Bridge read endpoint is not available (HTTP 404): ${path.split("?")[0]}.`,
      );
    }
    if (!response.ok) {
      throw new BrokerUnavailableError(`Bridge returned HTTP ${response.status}.`);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new BrokerProtocolError("Bridge returned invalid JSON.");
    }
    return body as T;
  }

  private async postDemoOrder(body: Record<string, unknown>): Promise<unknown> {
    if (this.outboundConfig) {
      throw new BrokerUnavailableError(
        "Outbound MT5 transport is read-only; order requests are not dispatched.",
      );
    }
    if (this.configurationError) throw new BrokerUnavailableError(this.configurationError);
    if (!this.config) throw new BrokerUnavailableError("MT5 bridge is not configured.");
    const endpoint = new URL("demo/orders", this.config.url);
    if (!hostMatchesAllowlist(endpoint.hostname, this.config.allowedHosts)) {
      throw new BrokerUnavailableError("MT5 demo order request blocked by network allowlist.");
    }
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-mt5-bridge-key": this.config.apiKey,
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new BrokerUnavailableError(
        `MT5 DEMO order transport failed: ${safeErrorMessage(error)}`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new BrokerProtocolError("MT5 DEMO order transport authentication was rejected.");
    }
    if (!response.ok) {
      throw new BrokerUnavailableError(
        `MT5 DEMO order transport returned HTTP ${response.status}.`,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new BrokerProtocolError("MT5 DEMO order transport returned invalid JSON.");
    }
  }

  private async assertConnectedAccount(accountId: string): Promise<void> {
    const account = await this.getAccountSnapshot();
    if (!account.externalAccountId) {
      throw new BrokerProtocolError(
        "Bridge account.externalAccountId is required for account-bound symbol and rates reads.",
      );
    }
    if (account.externalAccountId !== accountId) {
      throw new BrokerProtocolError(
        "Requested M1 rates account does not match the connected MT5 account.",
      );
    }
  }

  private status(
    status: BrokerStatus["status"],
    message: string,
  ): BrokerStatus {
    return {
      provider: this.provider,
      venue: this.venue,
      mode: this.mode,
      status,
      connected: status === "connected" && this.isHeartbeatFresh(),
      executionEnabled: false,
      bridgeRequired: true,
      capabilities: ["quotes", "account", "positions", "history"],
      message,
      health: this.health,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastHealthCheckAt: this.lastHealthCheckAt,
      bridgeVersion: this.bridgeVersion,
      lastError: this.lastError,
      auditTrail: [...this.auditTrail],
      database: this.auditStore.getState(),
      dataStatus: { ...this.dataStatus },
    };
  }

  private async recordAudit(
    event: string,
    actor: BrokerAuditEvent["actor"],
    detail?: string,
  ): Promise<void> {
    const now = this.now();
    if (
      event === "heartbeat.received" &&
      now.getTime() - this.lastRecordedHeartbeatAt < 1_000
    ) {
      return;
    }
    this.lastRecordedHeartbeatAt = now.getTime();
    const auditEvent: BrokerAuditEvent = {
      event,
      actor,
      detail,
      at: now.toISOString(),
    };
    this.auditTrail = [
      ...this.auditTrail,
      auditEvent,
    ].slice(-MAX_AUDIT_EVENTS);
    await this.auditStore.append(auditEvent);
  }
}

function parseList(value: string | undefined): string[] {
  return (
    value
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean) ?? []
  );
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function ensureTrailingSlash(url: URL): URL {
  const normalized = new URL(url);
  if (!normalized.pathname.endsWith("/")) normalized.pathname += "/";
  return normalized;
}

function hostMatchesAllowlist(hostname: string, allowlist: string[]): boolean {
  const normalized = hostname.toLowerCase();
  return allowlist.some((entry) => {
    const candidate = entry.toLowerCase().replace(/^\*\./, "");
    return normalized === candidate || normalized.endsWith(`.${candidate}`);
  });
}

function readArray(payload: unknown, key: string): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload[key])) return payload[key];
  throw new BrokerProtocolError(`Bridge response must contain an array named "${key}".`);
}

function readObject(payload: unknown, key: string): Record<string, unknown> {
  if (isRecord(payload) && isRecord(payload[key])) return payload[key];
  if (isRecord(payload)) return payload;
  throw new BrokerProtocolError(`Bridge response must contain an object named "${key}".`);
}

function normalizeQuote(value: unknown): NormalizedQuote {
  const row = requireRecord(value, "quote");
  return {
    symbol: requireString(row.symbol, "quote.symbol"),
    bid: requireFiniteNumber(row.bid, "quote.bid"),
    ask: requireFiniteNumber(row.ask, "quote.ask"),
    timestamp: requireIsoDate(row.timestamp, "quote.timestamp"),
    spreadPoints: optionalFiniteNumber(row.spreadPoints),
  };
}

function normalizeAccount(row: Record<string, unknown>, now: Date): AccountSnapshot {
  return normalizeTerminalAccount(row, "mt5", now);
}

function normalizePosition(value: unknown): NormalizedPosition {
  const row = requireRecord(value, "position");
  return {
    externalId: requireIdentifier(
      row.externalId ?? row.ticket ?? row.id,
      "position.externalId",
    ),
    symbol: requireString(row.symbol, "position.symbol"),
    side: normalizeSide(row.side ?? row.type, "position.side"),
    volume: requireFiniteNumber(row.volume, "position.volume"),
    openPrice: requireFiniteNumber(row.openPrice, "position.openPrice"),
    stopLoss: optionalFiniteNumber(row.stopLoss),
    takeProfit: optionalFiniteNumber(row.takeProfit),
    openedAt: requireIsoDate(row.openedAt ?? row.openTime, "position.openedAt"),
    ...(row.identifier !== undefined ? { identifier: requireIdentifier(row.identifier, "position.identifier") } : {}),
    ...(typeof row.comment === "string" ? { comment: row.comment } : {}),
    ...(row.magic !== undefined ? { magic: requireFiniteNumber(row.magic, "position.magic") } : {}),
    ...(row.profit !== undefined ? { profit: requireFiniteNumber(row.profit, "position.profit") } : {}),
  };
}

function normalizeHistoryEntry(value: unknown): NormalizedHistoryEntry {
  const row = requireRecord(value, "history entry");
  return {
    externalId: requireIdentifier(
      row.externalId ?? row.ticket ?? row.id,
      "history.externalId",
    ),
    symbol: requireString(row.symbol, "history.symbol"),
    side: normalizeSide(row.side ?? row.type, "history.side"),
    volume: requireFiniteNumber(row.volume, "history.volume"),
    openPrice: requireFiniteNumber(row.openPrice, "history.openPrice"),
    closePrice: optionalFiniteNumber(row.closePrice),
    profit: optionalFiniteNumber(row.profit),
    currency: optionalString(row.currency),
    openedAt: requireIsoDate(
      row.openedAt ?? row.openTime,
      "history.openedAt",
    ),
    closedAt: optionalIsoDate(row.closedAt ?? row.closeTime),
    status: normalizeHistoryStatus(row.status),
  };
}

function normalizeVerifiedSymbol(
  value: unknown,
  accountId: string,
): VerifiedBrokerSymbol {
  const row = requireRecord(value, "broker symbol");
  if (row.accountId !== undefined &&
      requireString(row.accountId, "symbols.entry.accountId") !== accountId) {
    throw new BrokerProtocolError(
      "Bridge symbol entry belongs to a different MT5 account.",
    );
  }
  if (!Array.isArray(row.timeframes)) {
    throw new BrokerProtocolError(
      "symbols entry must contain an array of supported timeframes.",
    );
  }
  const timeframes = row.timeframes.map((timeframe) =>
    requireTimeframe(timeframe),
  );
  return {
    accountId,
    symbol: requireString(row.symbol, "symbols.entry.symbol"),
    brokerSymbol: requireString(row.brokerSymbol, "symbols.entry.brokerSymbol"),
    timeframes: [...new Set(timeframes)],
  };
}

function normalizeNativeRates(
  payload: unknown,
  request: {
    accountId: string;
    symbol: string;
    brokerSymbol: string;
    timeframe: string;
    from?: string;
    to?: string;
    count?: number;
  },
  read: { retrievedAt: string; bridgeVersion?: string; axiServerTime?: boolean },
): NormalizedNativeCandle[] {
  const envelope = requireRecord(payload, "native rates response");
  if (requireString(envelope.accountId, "rates.accountId") !== request.accountId) {
    throw new BrokerProtocolError(
      "Bridge native rates response belongs to a different MT5 account.",
    );
  }
  if (requireString(envelope.normalizedSymbol, "rates.normalizedSymbol") !== request.symbol) {
    throw new BrokerProtocolError(
      "Bridge native rates response symbol does not match the requested symbol.",
    );
  }
  if (requireString(envelope.brokerSymbol, "rates.brokerSymbol") !== request.brokerSymbol) {
    throw new BrokerProtocolError(
      "Bridge native rates broker symbol does not match the verified account mapping.",
    );
  }
  if (requireString(envelope.timeframe, "rates.timeframe") !== request.timeframe) {
    throw new BrokerProtocolError(
      "Bridge native rates timeframe does not match the requested timeframe.",
    );
  }
  const bridgeProvenance = requireRecord(envelope.provenance, "rates.provenance");
  const timestampBasis = bridgeProvenance.timestampBasis;
  if (timestampBasis !== undefined && timestampBasis !== "UTC" && timestampBasis !== "axi-server") {
    throw new BrokerProtocolError("Native rates timestamp basis is not supported.");
  }
  if (
    bridgeProvenance.source !== "mt5-terminal" ||
    bridgeProvenance.dataType !== "native-rates"
  ) {
    throw new BrokerProtocolError(
      'rates.provenance must identify "mt5-terminal" native rates.',
    );
  }
  const provenance = {
    source: "mt5-terminal" as const,
    dataType: "native-rates" as const,
    retrievedAt: read.retrievedAt,
    bridgeVersion: read.bridgeVersion,
  };
  if (!Array.isArray(envelope.candles) || envelope.candles.length === 0) {
    throw new BrokerProtocolError(
      "Bridge native rates response must contain at least one candle.",
    );
  }
  if (request.count !== undefined && envelope.candles.length > request.count) {
    throw new BrokerProtocolError(
      "Bridge native rates response contains more candles than the requested count.",
    );
  }

  const fromTime = request.from ? Date.parse(request.from) : undefined;
  const toTime = request.to ? Date.parse(request.to) : undefined;
  let previousTime = -1;
  return envelope.candles.map((value) => {
    const row = requireRecord(value, "native candle");
    if (
      row.brokerSymbol !== undefined &&
      requireString(row.brokerSymbol, "rates.candle.brokerSymbol") !== request.brokerSymbol
    ) {
      throw new BrokerProtocolError(
        "Bridge native candle broker symbol does not match the verified mapping.",
      );
    }
    const wireTimestamp = requireUtcDate(row.timestamp, "rates.candle.timestamp");
    let timestamp = wireTimestamp;
    if (timestampBasis === "axi-server" || (read.axiServerTime && timestampBasis !== "UTC")) {
      try { timestamp = axiServerTimestampToUtc(wireTimestamp); }
      catch { throw new BrokerProtocolError("Native Axi candle has an ambiguous or invalid broker time."); }
    }
    const time = Date.parse(timestamp);
    if (time > Date.parse(read.retrievedAt) + MAX_FUTURE_CLOCK_SKEW_MS
      || (request.timeframe === "M1" && time + 60_000 > Date.parse(read.retrievedAt) + MAX_FUTURE_CLOCK_SKEW_MS)) {
      throw new BrokerProtocolError("Native candle is future-dated or not yet closed in UTC.");
    }
    if (request.timeframe === "M1" && time % 60_000 !== 0) {
      throw new BrokerProtocolError(
        "M1 candle timestamp must be aligned to a UTC minute.",
      );
    }
    if (
      (fromTime !== undefined && time < fromTime) ||
      (toTime !== undefined && time > toTime)
    ) {
      throw new BrokerProtocolError(
        "Bridge native rates response contains a candle outside the requested range.",
      );
    }
    if (time <= previousTime) {
      throw new BrokerProtocolError(
        "Bridge native rates candles must be strictly ordered by timestamp.",
      );
    }
    previousTime = time;

    const open = requireFiniteNumber(row.open, "rates.candle.open");
    const high = requireFiniteNumber(row.high, "rates.candle.high");
    const low = requireFiniteNumber(row.low, "rates.candle.low");
    const close = requireFiniteNumber(row.close, "rates.candle.close");
    const volume = requireFiniteNumber(
      row.volume ?? row.tickVolume,
      "rates.candle.volume",
    );
    if (
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      volume < 0 ||
      high < low ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      throw new BrokerProtocolError(
        "Native candle OHLC values are inconsistent or non-positive, or volume is negative.",
      );
    }
    return {
      accountId: request.accountId,
      symbol: request.symbol,
      brokerSymbol: request.brokerSymbol,
      timeframe: request.timeframe,
      timestamp,
      open,
      high,
      low,
      close,
      volume,
      provenance,
    };
  });
}

function requireTimeframe(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^(M|H|D|W|MN)\d+$/.test(value) ||
    Number(value.replace(/^\D+/, "")) < 1
  ) {
    throw new BrokerProtocolError(
      'timeframe must be a supported MT5 interval such as "M1".',
    );
  }
  return value;
}

function normalizeSide(value: unknown, field: string): "buy" | "sell" {
  const normalized = String(value ?? "").toLowerCase();
  if (normalized === "buy" || normalized === "0" || normalized === "long") {
    return "buy";
  }
  if (normalized === "sell" || normalized === "1" || normalized === "short") {
    return "sell";
  }
  throw new BrokerProtocolError(`${field} must be buy or sell.`);
}

function normalizeHistoryStatus(
  value: unknown,
): NormalizedHistoryEntry["status"] {
  const normalized = String(value ?? "closed").toLowerCase();
  if (
    normalized === "open" ||
    normalized === "closed" ||
    normalized === "cancelled"
  ) {
    return normalized;
  }
  throw new BrokerProtocolError("history.status is invalid.");
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new BrokerProtocolError(`${label} must be an object.`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  const result = optionalString(value);
  if (!result) throw new BrokerProtocolError(`${field} must be a non-empty string.`);
  return result;
}

function requireIdentifier(value: unknown, field: string): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return requireString(value, field);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function requireFiniteNumber(value: unknown, field: string): number {
  const result = optionalFiniteNumber(value);
  if (result === undefined) {
    throw new BrokerProtocolError(`${field} must be a finite number.`);
  }
  return result;
}

function optionalFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}

function requireIsoDate(value: unknown, field: string): string {
  const result = optionalIsoDate(value);
  if (!result) throw new BrokerProtocolError(`${field} must be a valid ISO date.`);
  return result;
}

function requireUtcDate(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
  ) {
    throw new BrokerProtocolError(`${field} must be a UTC ISO date ending in Z.`);
  }
  const date = new Date(value);
  const expectedIso = value.replace(/Z$/, "").replace(
    /\.(\d{1,3})$/,
    (_match, fraction: string) => `.${fraction.padEnd(3, "0")}`,
  );
  if (
    Number.isNaN(date.getTime()) ||
    `${expectedIso}${expectedIso.includes(".") ? "" : ".000"}Z` !==
      date.toISOString()
  ) {
    throw new BrokerProtocolError(`${field} must be a valid UTC ISO date.`);
  }
  return date.toISOString();
}

function optionalIsoDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function readOptionalString(value: unknown): string | undefined {
  return optionalString(value);
}

function normalizeBridgeHealth(
  value: unknown,
  now: Date,
): { status: BrokerStatus["health"]; heartbeatAt: string; bridgeVersion?: string;
  timestampBasis?: "UTC" | "AXI_SERVER_EPOCH" } {
  const health = requireRecord(value, "health");
  const heartbeatAt = requireIsoDate(
    health.heartbeatAt ?? health.timestamp,
    "health.heartbeatAt",
  );
  assertHeartbeatNotInFuture(heartbeatAt, now);
  const timestampBasis = health.bridgeTimestampBasis;
  if (timestampBasis !== undefined && timestampBasis !== "UTC" && timestampBasis !== "AXI_SERVER_EPOCH") {
    throw new BrokerProtocolError("Bridge timestamp basis is unsupported.");
  }
  return {
    status: normalizeHealthStatus(health.status, "health.status"),
    heartbeatAt,
    // Release is authoritative when supplied; the version-only legacy
    // protocol remains accepted. Public installation diagnostics are exposed
    // separately through owner-scoped device status, not global broker status.
    bridgeVersion: readOptionalString(health.bridgeRelease ?? health.bridgeVersion ?? health.version),
    ...(timestampBasis ? { timestampBasis } : {}),
  };
}

function normalizeHealthStatus(
  value: unknown,
  field: string,
): Extract<BrokerStatus["health"], "healthy" | "degraded"> {
  if (value === "healthy" || value === "degraded") return value;
  throw new BrokerProtocolError(`${field} must be healthy or degraded.`);
}

function assertHeartbeatNotInFuture(heartbeatAt: string, now: Date): void {
  if (Date.parse(heartbeatAt) - now.getTime() > MAX_FUTURE_CLOCK_SKEW_MS) {
    throw new Mt5ClockSkewError();
  }
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Unknown bridge error.";
}

export const mt5BridgeAdapter = new Mt5BridgeAdapter();