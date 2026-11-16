export type BrokerProvider = "axi";
export type BrokerVenue = "mt4" | "mt5";
export type TradingMode = "paper" | "live";
export type BrokerAccountEnvironment = "DEMO" | "REAL" | "UNKNOWN";
export type BrokerTerminalType = "MT4" | "MT5" | "UNKNOWN";

export type BrokerCapability = "quotes" | "account" | "positions" | "orders" | "history";
export type BrokerDataEndpoint = "quotes" | "account" | "positions" | "history";
export type BrokerDataReadStatus = "available" | "unavailable" | "malformed" | "error" | "unknown";
export type BrokerConnectionStatus = "paper" | "disconnected" | "connected" | "blocked";

export interface BrokerAccountScope {
  userId: string;
  tradingAccountId: string;
  brokerConnectionId: string;
}

export interface NormalizedQuote { symbol: string; bid: number; ask: number; timestamp: string; spreadPoints?: number; }
export interface M1CandleRequest {
  accountId: string;
  symbol: string;
  from: string;
  to: string;
  limit: number;
}

export interface NativeCandleRangeRequest {
  accountId: string;
  symbol: string;
  timeframe: string;
  from: string;
  to: string;
  count?: never;
}

export interface NativeCandleCountRequest {
  accountId: string;
  symbol: string;
  timeframe: string;
  count: number;
  from?: never;
  to?: never;
}

export type NativeCandleRequest =
  | NativeCandleRangeRequest
  | NativeCandleCountRequest;

export interface VerifiedBrokerSymbol {
  accountId: string;
  symbol: string;
  brokerSymbol: string;
  timeframes: string[];
}

export interface NativeCandleProvenance {
  source: "mt4-terminal" | "mt5-terminal";
  dataType: "native-rates";
  retrievedAt: string;
  bridgeVersion?: string;
}

export interface AccountQuoteProvenance {
  source: "mt4-terminal" | "mt5-terminal";
  dataType: "executable-quote";
  retrievedAt: string;
}

export interface NormalizedAccountScopedQuote extends NormalizedQuote {
  accountId: string;
  brokerSymbol: string;
  terminalType: "MT4" | "MT5";
  accountEnvironment: BrokerAccountEnvironment;
  provenance: AccountQuoteProvenance;
}

export interface NormalizedNativeCandle {
  accountId: string;
  symbol: string;
  brokerSymbol: string;
  timeframe: string;
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  provenance: NativeCandleProvenance;
}

export interface NormalizedM1Candle {
  symbol: string;
  brokerSymbol: string;
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
}
export interface NormalizedPosition {
  externalId: string; symbol: string; side: "buy" | "sell"; volume: number; openPrice: number;
  stopLoss?: number; takeProfit?: number; openedAt: string;
  /** Read-only native metadata used to attribute account positions to one strategy. */
  identifier?: string; comment?: string; magic?: number; profit?: number;
}
export interface AccountSnapshot {
  externalAccountId?: string;
  balance: number;
  equity: number;
  margin?: number;
  freeMargin?: number;
  currency: string;
  /** UNKNOWN unless the terminal freshly attests identity, terminal and account mode. */
  accountEnvironment?: BrokerAccountEnvironment;
  terminalType?: BrokerTerminalType;
  accountIdentityVerified?: boolean;
  observedAt?: string;
  pointValuePerUnit?: number;
  pointValueCurrency?: string;
}
export interface NormalizedHistoryEntry { externalId: string; symbol: string; side: "buy" | "sell"; volume: number; openPrice: number; closePrice?: number; profit?: number; currency?: string; openedAt: string; closedAt?: string; status: "open" | "closed" | "cancelled";
  /** Read-only attribution and costs; never inferred from the account balance. */
  magic?: number; comment?: string; commission?: number; swap?: number;
}

export interface BrokerOrderRequest extends BrokerAccountScope {
  symbol: string;
  side: "buy" | "sell";
  volume: number;
  stopLoss?: number;
  takeProfit?: number;
  clientProposalId: string;
}

export interface DemoBrokerOrderRequest extends BrokerOrderRequest {
  requestedMode: "DEMO";
  expectedAccountId: string;
  expectedTerminalType: "MT4" | "MT5";
  expectedPrice: number;
}

export interface VerifiedDemoOrderContext {
  accountId: string;
  brokerSymbol: string;
  bid: number;
  ask: number;
  quoteAt: string;
  pointValuePerUnit: number;
  currency: string;
  marginRequiredPerLot: number;
  minimumLot: number;
  lotStep: number;
  maximumLot: number;
}

export interface DemoOrderAuthorization {
  authorized: true;
  authorizationId: string;
  settingsHash: string;
  maxPriceDeviation: number;
  authorizedAt: string;
  expiresAt: string;
}

export type DemoOrderAuthorizer = (
  request: DemoBrokerOrderRequest,
  freshAccount: AccountSnapshot,
  verifiedContext: VerifiedDemoOrderContext,
) => Promise<DemoOrderAuthorization | undefined>;

export interface BrokerAdapter {
  readonly provider: BrokerProvider;
  readonly venue: BrokerVenue;
  readonly mode: TradingMode;
  getStatus(): Promise<BrokerStatus>;
  getQuotes(symbols: string[]): Promise<NormalizedQuote[]>;
  getAccountSnapshot(): Promise<AccountSnapshot>;
  getPositions(): Promise<NormalizedPosition[]>;
  getHistory(from?: string, to?: string): Promise<NormalizedHistoryEntry[]>;
  submitOrder(request: BrokerOrderRequest): Promise<never>;
}

export interface BrokerAuditEvent { event: string; at: string; actor: "system" | "bridge"; detail?: string; }
export interface BrokerDatabaseStatus { status: "healthy" | "degraded" | "unknown"; message: string; }
export interface BrokerDataStatus { status: BrokerDataReadStatus; lastCheckedAt?: string; }
export interface BrokerStatus {
  provider: BrokerProvider; venue: BrokerVenue; mode: TradingMode; status: BrokerConnectionStatus;
  connected: boolean; executionEnabled: boolean; bridgeRequired: boolean; capabilities: BrokerCapability[];
  message: string; health: "healthy" | "degraded" | "unknown"; lastHeartbeatAt?: string; lastHealthCheckAt?: string;
  bridgeVersion?: string; lastError?: string; auditTrail: BrokerAuditEvent[]; database: BrokerDatabaseStatus;
  dataStatus: Record<BrokerDataEndpoint, BrokerDataStatus>;
}

export class BrokerUnavailableError extends Error {
  readonly code = "BRIDGE_NOT_CONFIGURED";
  constructor(message: string, readonly cause?: unknown) { super(message); this.name = "BrokerUnavailableError"; }
}
export class BrokerProtocolError extends Error {
  readonly code = "BRIDGE_PROTOCOL_ERROR";
  constructor(message: string) { super(message); this.name = "BrokerProtocolError"; }
}
