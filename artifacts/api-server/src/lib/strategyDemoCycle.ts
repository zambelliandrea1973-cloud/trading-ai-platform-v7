import { pool, type PoolClient } from "@workspace/db";
import {
  createConfiguredGuideQqqSource,
  createQqqPreviousDailySource,
  type QqqPreviousDailyResult,
} from "./qqqPreviousDailySource";
import {
  evaluateDemoInputQuality,
  type DemoInputQualityResult,
  type DemoQualityInput,
} from "./demoInputQuality";
import type {
  AccountSnapshot,
  NormalizedM1Candle,
  NormalizedNativeCandle,
  NormalizedQuote,
} from "./broker/contract";
import { mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";
import { getOwnerExecutionAdapter } from "./broker/execution-device";
import { evaluateVerifiedBertoDemo, evaluateFiveBrainsDemo } from "./strategyDemo";
import { loadBertoLearningContext } from "./berto-learning";
import { createFiveBrainsCycleProvider } from "./fiveBrainsCycleProvider";
import { runFiveBrainsPaperCycle } from "./fiveBrains-paper-service";
import { INDEX_REPORT_MAX_AGE_MS } from "./fiveBrainsIndexFundamentals";
import {
  BERTO_RULES,
  fillBertoPending,
  type BertoLevelState,
  type BertoOrders,
  type BertoSettings,
} from "./bertoGoldenSetup";
import { replayBertoExecutionHistory } from "./bertoExecutionEvidenceReplay";
import { createConfiguredBertoExecutionHistorySource } from "./bertoExecutionHistorySource";
import { getBertoSettings } from "./bertoSettingsStore";
import {
  nyseCalendarReadInfo,
  resolveNyseSessions,
  sessionLastM1At,
} from "./nyseCalendar";
import {
  calculateVerifiedVirtualRoundTrip,
  type VirtualRoundTrip,
} from "./demoVirtualExecution";

export const DEMO_CYCLE_STRATEGIES = [
  "BERTO_GOLDEN_SETUP",
  "FIVE_BRAINS_STRATEGY",
] as const;

export type DemoCycleStrategy = (typeof DEMO_CYCLE_STRATEGIES)[number];
export type DemoCycleStrategyState = "DISABLED" | "WAIT_DATA" | "EVALUATED";
type BertoExecutionHistoryProvider = Pick<
  ReturnType<typeof createConfiguredBertoExecutionHistorySource>,
  "getHistory"
>;
type QqqPreviousDailyProvider = Pick<
  ReturnType<typeof createQqqPreviousDailySource>,
  "getPreviousDaily"
> & Partial<Pick<ReturnType<typeof createQqqPreviousDailySource>, "getSettings">>;

export function redactDemoCycleStatusForEntitlements(
  status: Record<string, unknown>,
  entitlements: Record<DemoCycleStrategy, boolean>,
): Record<string, unknown> {
  const allowed = new Set(DEMO_CYCLE_STRATEGIES.filter((strategy) => entitlements[strategy] === true));
  const safeFlags = {
    executionEnabled: false,
    decisionInfluence: false,
    liveEnabled: false,
  };
  if (allowed.size === 0) {
    return {
      ...safeFlags,
      accountBinding: null,
      latestCycle: null,
      strategyStates: [],
      virtualPortfolios: [],
      schedule: null,
      redacted: true,
    };
  }
  const latestCycle = isRecord(status["latestCycle"]) ? status["latestCycle"] : null;
  const allowedResults = latestCycle && Array.isArray(latestCycle["strategies"])
    ? latestCycle["strategies"].filter((strategy) =>
        isRecord(strategy) && allowed.has(strategy["strategyId"] as DemoCycleStrategy))
    : [];
  const allStrategiesAllowed = allowed.size === DEMO_CYCLE_STRATEGIES.length;
  const filteredLatestCycle = latestCycle
    ? {
        ...latestCycle,
        state: allowedResults.some((strategy) =>
          isRecord(strategy) && strategy["state"] === "EVALUATED")
          ? "EVALUATED"
          : "WAIT_DATA",
        strategies: allowedResults,
        inputQuality: allStrategiesAllowed && isRecord(latestCycle["inputQuality"])
          ? {
              state: latestCycle["inputQuality"]["state"],
              ready: latestCycle["inputQuality"]["ready"],
            }
          : undefined,
        ordersCreated: allStrategiesAllowed ? latestCycle["ordersCreated"] : undefined,
        virtualTradesCreated: allStrategiesAllowed ? latestCycle["virtualTradesCreated"] : undefined,
        provenance: undefined,
      }
    : null;
  return {
    ...status,
    ...safeFlags,
    latestCycle: filteredLatestCycle,
    strategyStates: Array.isArray(status["strategyStates"])
      ? status["strategyStates"].filter((strategy) =>
          isRecord(strategy) && allowed.has(strategy["strategy_id"] as DemoCycleStrategy))
      : [],
    virtualPortfolios: Array.isArray(status["virtualPortfolios"])
      ? status["virtualPortfolios"].filter((portfolio) =>
          isRecord(portfolio) && allowed.has(portfolio["strategy_id"] as DemoCycleStrategy))
      : [],
  };
}

export interface DemoCycleStrategyResult {
  strategyId: DemoCycleStrategy;
  state: DemoCycleStrategyState;
  reason: string;
  result?: object;
}

export interface DemoCycleRecord {
  cycleAt: string;
  cycleId: number;
  idempotent: boolean;
  state: "WAIT_DATA" | "EVALUATED";
  accountId: string;
  symbol: string;
  marketSnapshot: Record<string, unknown> | null;
  inputQuality: DemoInputQualityResult;
  strategies: DemoCycleStrategyResult[];
  provenance: Record<string, unknown>;
  executionEnabled: false;
  decisionInfluence: false;
  liveEnabled: false;
  ordersCreated: number;
  virtualTradesCreated: number;
}

export interface DemoCycleRequest {
  symbol: string;
  from: string;
  to: string;
  sessionDate: string;
  previousSessionDate: string;
  previousSessionKind: "REGULAR" | "HALF_DAY";
  previousSessionFrom: string;
  previousSessionTo: string;
  sessionKind: "REGULAR" | "HALF_DAY";
}

export interface DemoCycleAdapter {
  getStatus(): Promise<{ connected: boolean }>;
  getAccountSnapshot(): Promise<AccountSnapshot>;
  getQuotes(symbols: string[]): Promise<NormalizedQuote[]>;
  getNativeCandles(request: {
    accountId: string;
    symbol: string;
    timeframe: string;
    from: string;
    to: string;
  }): Promise<NormalizedNativeCandle[]>;
}

export type DemoCycleComputation = Omit<DemoCycleRecord, "cycleId" | "idempotent"> & {
  virtualTrades: Array<{ strategyId: DemoCycleStrategy; trade: VirtualRoundTrip }>;
};

export interface DemoCycleRepository {
  bindAccount(userId: string, accountId: string): Promise<void>;
  getBinding(userId: string): Promise<string | undefined>;
  runOnce(
    userId: string,
    accountId: string,
    request: DemoCycleRequest,
    cycleAt: string,
    processor: (cycleAt: string) => Promise<DemoCycleComputation>,
    commitGuard?: (client: PoolClient) => Promise<void>,
  ): Promise<DemoCycleRecord>;
  getStatus(userId: string): Promise<Record<string, unknown>>;
}

export class PostgresDemoCycleRepository implements DemoCycleRepository {
  async bindAccount(userId: string, accountId: string): Promise<void> {
    await pool.query(
      `INSERT INTO strategy_demo_account_bindings (user_id, account_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET account_id = EXCLUDED.account_id, bound_at = now()`,
      [userId, accountId],
    );
  }

  async getBinding(userId: string): Promise<string | undefined> {
    const result = await pool.query<{ account_id: string }>(
      "SELECT account_id FROM strategy_demo_account_bindings WHERE user_id = $1",
      [userId],
    );
    return result.rows[0]?.account_id;
  }

  async runOnce(
    userId: string,
    accountId: string,
    request: DemoCycleRequest,
    cycleAt: string,
    processor: (cycleAt: string) => Promise<DemoCycleComputation>,
    commitGuard?: (client: PoolClient) => Promise<void>,
  ): Promise<DemoCycleRecord> {
    const idempotencyKey = JSON.stringify([
      userId,
      accountId,
      request.symbol,
      request.from,
      request.to,
      request.sessionDate,
      request.previousSessionDate,
      request.previousSessionKind,
      request.previousSessionFrom,
      request.previousSessionTo,
      request.sessionKind,
      cycleAt.slice(0, 16),
    ]);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [idempotencyKey],
      );
      const binding = await client.query<{ account_id: string }>(
        "SELECT account_id FROM strategy_demo_account_bindings WHERE user_id = $1 FOR SHARE",
        [userId],
      );
      if (binding.rows[0]?.account_id !== accountId) {
        throw new Error("DEMO account binding changed before the cycle acquired its database lock.");
      }
      const existing = await client.query<Record<string, unknown>>(
        "SELECT * FROM strategy_demo_cycle_runs WHERE idempotency_key = $1",
        [idempotencyKey],
      );
      if (existing.rows[0]) {
        await commitGuard?.(client);
        const result = cycleRecordFromRow(existing.rows[0], true);
        await client.query("COMMIT");
        return result;
      }

      const computation = await processor(cycleAt);
      await commitGuard?.(client);
      const newVirtualTrades: Array<{ strategyId: DemoCycleStrategy; trade: VirtualRoundTrip }> = [];
      for (const candidate of computation.virtualTrades) {
        const signalLockKey = JSON.stringify([
          "strategy-demo-signal",
          userId,
          candidate.strategyId,
          candidate.trade.signalKey,
        ]);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [signalLockKey],
        );
        const existingTrade = await client.query(
          `SELECT 1 FROM strategy_demo_virtual_trades
           WHERE user_id = $1 AND strategy_id = $2 AND signal_key = $3`,
          [userId, candidate.strategyId, candidate.trade.signalKey],
        );
        if (!existingTrade.rows.length) newVirtualTrades.push(candidate);
      }
      const provenance = {
        ...computation.provenance,
        execution: {
          ...(isRecord(computation.provenance["execution"]) ? computation.provenance["execution"] : {}),
          ordersCreated: newVirtualTrades.length * 2,
          virtualTradesCreated: newVirtualTrades.length,
        },
      };
      const persisted = {
        ...computation,
        provenance,
        ordersCreated: newVirtualTrades.length * 2,
        virtualTradesCreated: newVirtualTrades.length,
        virtualTrades: newVirtualTrades,
      };
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO strategy_demo_cycle_runs
          (user_id, account_id, symbol, idempotency_key, cycle_at, state,
           market_snapshot, input_quality, strategy_states, provenance,
           execution_enabled, decision_influence, orders_created, virtual_trades_created)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, false, false, $11, $12)
         RETURNING id`,
        [
          userId,
          accountId,
          request.symbol,
          idempotencyKey,
          cycleAt,
          persisted.state,
          json(persisted.marketSnapshot),
          json(persisted.inputQuality),
          json(persisted.strategies),
          json(persisted.provenance),
          persisted.ordersCreated,
          persisted.virtualTradesCreated,
        ],
      );
      const cycleId = Number(inserted.rows[0]!.id);
      for (const strategy of computation.strategies) {
        await client.query(
          `INSERT INTO strategy_demo_strategy_states
            (user_id, strategy_id, account_id, symbol, state, reason, latest_run_id, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (user_id, strategy_id) DO UPDATE SET
             account_id = EXCLUDED.account_id, symbol = EXCLUDED.symbol,
             state = EXCLUDED.state, reason = EXCLUDED.reason,
             latest_run_id = EXCLUDED.latest_run_id, updated_at = now()`,
          [
            userId,
            strategy.strategyId,
            accountId,
            request.symbol,
            strategy.state,
            strategy.reason,
            cycleId,
          ],
        );
        await client.query(
          `INSERT INTO strategy_demo_virtual_portfolios
            (user_id, strategy_id, account_id, symbol, state)
           VALUES ($1, $2, $3, $4, 'WAIT_DATA')
           ON CONFLICT (user_id, strategy_id, account_id, symbol) DO NOTHING`,
          [userId, strategy.strategyId, accountId, request.symbol],
        );
      }
      for (const strategy of persisted.strategies) {
        const trades = persisted.virtualTrades.filter((trade) =>
          trade.strategyId === strategy.strategyId,
        );
        for (const trade of trades) {
          if (trade.trade.symbol !== request.symbol) {
            throw new Error("Virtual trade symbol does not match the cycle symbol.");
          }
          await persistVirtualTrade(client, {
            userId,
            accountId,
            cycleRunId: cycleId,
            strategyId: strategy.strategyId,
            trade: trade.trade,
          });
        }
      }
      await commitGuard?.(client);
      await client.query("COMMIT");
      return {
        cycleAt: computation.cycleAt,
        cycleId,
        idempotent: false,
        state: computation.state,
        accountId: computation.accountId,
        symbol: computation.symbol,
        marketSnapshot: computation.marketSnapshot,
        inputQuality: computation.inputQuality,
        strategies: computation.strategies,
        provenance: persisted.provenance,
        executionEnabled: false,
        decisionInfluence: false,
        liveEnabled: false,
        ordersCreated: persisted.ordersCreated,
        virtualTradesCreated: persisted.virtualTradesCreated,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getStatus(userId: string): Promise<Record<string, unknown>> {
    const [binding, latest, states, portfolios, schedule] = await Promise.all([
      pool.query<{ account_id: string; bound_at: Date }>(
        "SELECT account_id, bound_at FROM strategy_demo_account_bindings WHERE user_id = $1",
        [userId],
      ),
      pool.query<Record<string, unknown>>(
        "SELECT * FROM strategy_demo_cycle_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
        [userId],
      ),
      pool.query<Record<string, unknown>>(
        "SELECT strategy_id, account_id, symbol, state, reason, updated_at FROM strategy_demo_strategy_states WHERE user_id = $1 ORDER BY strategy_id",
        [userId],
      ),
      pool.query<Record<string, unknown>>(
        `SELECT strategy_id, account_id, symbol, state, cash, realized_pnl, unrealized_pnl, updated_at
         FROM strategy_demo_virtual_portfolios WHERE user_id = $1 ORDER BY strategy_id, symbol`,
        [userId],
      ),
      pool.query<Record<string, unknown>>(
        `SELECT enabled, account_id, symbol, window_from, window_to, session_date,
                 previous_session_date, previous_session_kind, previous_session_from, previous_session_to,
                session_kind, interval_seconds, next_run_at, last_attempt_at,
                last_state, last_reason, updated_at
         FROM strategy_demo_schedules WHERE user_id = $1`,
        [userId],
      ),
    ]);
    return {
      accountBinding: binding.rows[0]
        ? { accountId: binding.rows[0].account_id, boundAt: binding.rows[0].bound_at.toISOString() }
        : null,
      latestCycle: latest.rows[0] ? cycleRecordFromRow(latest.rows[0], false) : null,
      strategyStates: states.rows,
      virtualPortfolios: portfolios.rows,
      schedule: schedule.rows[0] ?? null,
      executionEnabled: false,
      decisionInfluence: false,
      liveEnabled: false,
    };
  }
}

async function persistVirtualTrade(
  client: PoolClient,
  input: {
    userId: string;
    accountId: string;
    cycleRunId: number;
    strategyId: DemoCycleStrategy;
    trade: VirtualRoundTrip;
  },
): Promise<void> {
  const trade = input.trade;
  if (trade.accountId !== input.accountId) {
    throw new Error("Virtual trade account scope does not match the explicit DEMO account.");
  }
  const check = calculateVerifiedVirtualRoundTrip({
    accountId: input.accountId,
    signalKey: trade.signalKey,
    symbol: trade.symbol,
    side: trade.side,
    quantity: trade.quantity,
    openedAt: trade.openedAt,
    closedAt: trade.closedAt,
    measurement: trade.measurement,
    openEvidence: trade.openEvidence,
    closeEvidence: trade.closeEvidence,
  });
  if (check.state !== "READY"
    || check.trade.openPrice !== trade.openPrice
    || check.trade.closePrice !== trade.closePrice
    || check.trade.netPnl !== trade.netPnl
    || JSON.stringify(check.trade.measurement) !== JSON.stringify(trade.measurement)
    || !Number.isFinite(trade.netPnl)) {
    throw new Error("Virtual trade failed persistence validation.");
  }
  const closeSide = trade.side === "BUY" ? "SELL" : "BUY";
  await client.query(
    `INSERT INTO strategy_demo_virtual_orders
      (user_id, strategy_id, account_id, symbol, signal_key, cycle_run_id,
       side, quantity, executable_price, spread, slippage, fees, price_evidence)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
    [
      input.userId,
      input.strategyId,
      input.accountId,
      trade.symbol,
      `${trade.signalKey}:OPEN`,
      input.cycleRunId,
      trade.side,
      trade.quantity,
      trade.openPrice,
      trade.openEvidence.spread,
      trade.openEvidence.slippage,
      trade.openEvidence.fees,
      json(trade.openEvidence),
    ],
  );
  await client.query(
    `INSERT INTO strategy_demo_virtual_orders
      (user_id, strategy_id, account_id, symbol, signal_key, cycle_run_id,
       side, quantity, executable_price, spread, slippage, fees, price_evidence)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
    [
      input.userId,
      input.strategyId,
      input.accountId,
      trade.symbol,
      `${trade.signalKey}:CLOSE`,
      input.cycleRunId,
      closeSide,
      trade.quantity,
      trade.closePrice,
      trade.closeEvidence.spread,
      trade.closeEvidence.slippage,
      trade.closeEvidence.fees,
      json({ ...trade.closeEvidence, measurement: trade.measurement }),
    ],
  );
  await client.query(
    `INSERT INTO strategy_demo_virtual_positions
      (user_id, strategy_id, account_id, symbol, signal_key, side, quantity,
       opened_at, open_price, open_evidence, closed_at, close_price, close_evidence, net_pnl)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13::jsonb, $14)`,
    [
      input.userId,
      input.strategyId,
      input.accountId,
      trade.symbol,
      trade.signalKey,
      trade.side,
      trade.quantity,
      trade.openedAt,
      trade.openPrice,
      json(trade.openEvidence),
      trade.closedAt,
      trade.closePrice,
      json({ ...trade.closeEvidence, measurement: trade.measurement }),
      trade.netPnl,
    ],
  );
  await client.query(
    `INSERT INTO strategy_demo_virtual_trades
      (user_id, strategy_id, account_id, symbol, signal_key, cycle_run_id, side, quantity,
       opened_at, closed_at, open_price, close_price, spread, slippage, fees, net_pnl,
       open_evidence, close_evidence)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18::jsonb)`,
    [
      input.userId,
      input.strategyId,
      input.accountId,
      trade.symbol,
      trade.signalKey,
      input.cycleRunId,
      trade.side,
      trade.quantity,
      trade.openedAt,
      trade.closedAt,
      trade.openPrice,
      trade.closePrice,
      trade.spread,
      trade.slippage,
      trade.fees,
      trade.netPnl,
      json(trade.openEvidence),
      json({ ...trade.closeEvidence, measurement: trade.measurement }),
    ],
  );
  await client.query(
    `UPDATE strategy_demo_virtual_portfolios
     SET state = 'READY', realized_pnl = COALESCE(realized_pnl, 0) + $5, updated_at = now()
     WHERE user_id = $1 AND strategy_id = $2 AND account_id = $3 AND symbol = $4`,
    [input.userId, input.strategyId, input.accountId, trade.symbol, trade.netPnl],
  );
}

export interface DemoCycleServiceDependencies {
  adapter: DemoCycleAdapter;
  adapterForUser?: (userId: string) => Promise<DemoCycleAdapter>;
  repository?: DemoCycleRepository;
  now?: () => Date;
  qqqSource?: QqqPreviousDailyProvider;
  fiveBrainsInputProvider?: FiveBrainsInputProvider;
  fiveBrainsPaperCycle?: typeof runFiveBrainsPaperCycle;
  bertoExecutionHistoryProvider?: BertoExecutionHistoryProvider;
  bertoSettingsProvider?: (userId: string) => Promise<Partial<BertoSettings> | undefined>;
  accountBindingAdminUserIds?: string[];
}

export interface FiveBrainsInputProvider {
  (context: {
    accountId: string;
    symbol: string;
    cycleAt: string;
    candles: NormalizedNativeCandle[];
    quote?: NormalizedQuote;
    account?: AccountSnapshot;
    comparisonSymbol?: string;
  }): Promise<{
    input: unknown;
    qualityInputs: Record<string, DemoQualityInput | undefined>;
    evidence?: unknown;
    ready?: boolean;
  } | undefined>;
}

export interface StrategyDemoWindowMetrics {
  periodDays: 30;
  measuredAt: Date;
  attempted: number;
  evaluated: number;
  waitingForData: number;
  evaluationFailed: number;
  unresolved: number;
  disabled: number;
  unclassified: number;
}

type StrategyDemoWindowMetricCounts = Record<
  "attempted" | "evaluated" | "waitingForData" | "evaluationFailed" | "unresolved" | "disabled" | "unclassified",
  string | number
>;

export function buildStrategyDemoWindowMetrics(
  counts: StrategyDemoWindowMetricCounts,
  measuredAt = new Date(),
): StrategyDemoWindowMetrics {
  const readCount = (key: keyof StrategyDemoWindowMetricCounts): number => {
    const value = Number(counts[key]);
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid scheduled-window count for ${key}.`);
    }
    return value;
  };
  const attempted = readCount("attempted");
  const evaluated = readCount("evaluated");
  const waitingForData = readCount("waitingForData");
  const evaluationFailed = readCount("evaluationFailed");
  const unresolved = readCount("unresolved");
  const disabled = readCount("disabled");
  const unclassified = readCount("unclassified");
  if (attempted !== evaluated + waitingForData + evaluationFailed + unresolved + disabled + unclassified) {
    throw new Error("Scheduled-window counts do not reconcile.");
  }
  return {
    periodDays: 30,
    measuredAt,
    attempted,
    evaluated,
    waitingForData,
    evaluationFailed,
    unresolved,
    disabled,
    unclassified,
  };
}

export class StrategyDemoCycleService {
  private readonly repository: DemoCycleRepository;
  private readonly now: () => Date;
  private readonly qqqSource: QqqPreviousDailyProvider;
  private readonly bertoExecutionHistoryProvider: BertoExecutionHistoryProvider;
  private readonly bertoSettingsProvider: NonNullable<DemoCycleServiceDependencies["bertoSettingsProvider"]>;
  private readonly accountBindingAdminUserIds: Set<string>;

  constructor(private readonly dependencies: DemoCycleServiceDependencies) {
    this.repository = dependencies.repository ?? new PostgresDemoCycleRepository();
    this.now = dependencies.now ?? (() => new Date());
    this.qqqSource = dependencies.qqqSource ?? createConfiguredQqqSource();
    this.bertoExecutionHistoryProvider = dependencies.bertoExecutionHistoryProvider
      ?? createConfiguredBertoExecutionHistorySource();
    this.bertoSettingsProvider = dependencies.bertoSettingsProvider ?? getBertoSettings;
    this.accountBindingAdminUserIds = new Set(
      dependencies.accountBindingAdminUserIds ?? parseBindingAdminAllowlist(),
    );
  }

  async getScheduledWindowMetrics(userId: string): Promise<StrategyDemoWindowMetrics> {
    const result = await pool.query<StrategyDemoWindowMetricCounts>(
      `SELECT
         COUNT(*)::text AS attempted,
         COUNT(*) FILTER (WHERE outcome_state = 'EVALUATED')::text AS evaluated,
         COUNT(*) FILTER (WHERE outcome_state = 'WAIT_DATA')::text AS "waitingForData",
         COUNT(*) FILTER (WHERE outcome_state = 'ERROR')::text AS "evaluationFailed",
         COUNT(*) FILTER (WHERE outcome_state = 'RUNNING')::text AS unresolved,
         COUNT(*) FILTER (WHERE outcome_state = 'DISABLED')::text AS disabled,
         COUNT(*) FILTER (
           WHERE outcome_state IS NULL
              OR outcome_state NOT IN ('RUNNING', 'WAIT_DATA', 'EVALUATED', 'DISABLED', 'ERROR')
         )::text AS unclassified
       FROM strategy_demo_schedule_windows
       WHERE user_id = $1 AND attempted_at >= now() - interval '30 days'`,
      [userId],
    );
    const counts = result.rows[0];
    if (!counts) throw new Error("Scheduled-window metrics query returned no aggregate row.");
    return buildStrategyDemoWindowMetrics(counts);
  }

  async bindAccount(userId: string, accountId: string): Promise<void> {
    if (!this.accountBindingAdminUserIds.has(userId)) {
      throw new Error("DEMO account binding requires an allowlisted administrator self-binding.");
    }
    if (!nonEmpty(accountId)) throw new Error("A non-empty explicit accountId is required.");
    const adapter = await this.adapterForUser(userId);
    const status = await adapter.getStatus();
    if (!status.connected) throw new Error("Connected MT5 bridge is required to verify account binding.");
    const snapshot = await adapter.getAccountSnapshot();
    if (snapshot.externalAccountId !== accountId) {
      throw new Error("Selected accountId does not match the connected bridge account snapshot.");
    }
    await this.repository.bindAccount(userId, accountId);
  }

  getStatus(userId: string): Promise<Record<string, unknown>> {
    return this.repository.getStatus(userId);
  }

  private adapterForUser(userId: string): Promise<DemoCycleAdapter> {
    return this.dependencies.adapterForUser
      ? this.dependencies.adapterForUser(userId) : Promise.resolve(this.dependencies.adapter);
  }

  async run(
    userId: string,
    request: DemoCycleRequest,
    entitlements: Record<DemoCycleStrategy, boolean>,
    options?: { commitGuard?: (client: PoolClient) => Promise<void> },
  ): Promise<DemoCycleRecord> {
    let calendarWaitReason: string | undefined;
    try {
      validateDemoCycleRequest(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (!message.startsWith("WAIT_DATA:")) throw error;
      calendarWaitReason = message.slice("WAIT_DATA:".length).trim();
    }
    const accountId = await this.repository.getBinding(userId);
    if (!accountId) throw new Error("Explicit DEMO account binding is required before a cycle can run.");
    const cycleAt = this.now().toISOString();
    return this.repository.runOnce(
      userId,
      accountId,
      request,
      cycleAt,
      (timestamp) => calendarWaitReason
        ? Promise.resolve(this.calendarWaitComputation(accountId, request, entitlements, timestamp, calendarWaitReason!))
        : this.collectAndEvaluate(userId, accountId, request, entitlements, timestamp),
      options?.commitGuard,
    );
  }

  private calendarWaitComputation(
    accountId: string,
    request: DemoCycleRequest,
    entitlements: Record<DemoCycleStrategy, boolean>,
    cycleAt: string,
    reason: string,
  ): DemoCycleComputation {
    return {
      cycleAt,
      state: "WAIT_DATA",
      accountId,
      symbol: request.symbol,
      marketSnapshot: null,
      inputQuality: {
        state: "WAIT_DATA",
        ready: false,
        issues: [{ input: "nyseCalendar", code: "MISSING", message: reason }],
        missingOptional: [],
        latestUpdatesBySource: {},
      },
      strategies: DEMO_CYCLE_STRATEGIES.map((strategyId) => entitlements[strategyId]
        ? { strategyId, state: "WAIT_DATA", reason: `NYSE calendar is unavailable: ${reason}` }
        : { strategyId, state: "DISABLED", reason: "DEMO entitlement is not enabled for this strategy." }),
      provenance: {
        cycleAt,
        nyseCalendar: nyseCalendarReadInfo(request.sessionDate),
        execution: {
          enabled: false,
          liveEnabled: false,
          decisionInfluence: false,
          blocker: reason,
          ordersCreated: 0,
          virtualTradesCreated: 0,
        },
      },
      executionEnabled: false,
      decisionInfluence: false,
      liveEnabled: false,
      ordersCreated: 0,
      virtualTradesCreated: 0,
      virtualTrades: [],
    };
  }

  private async collectAndEvaluate(
    userId: string,
    accountId: string,
    request: DemoCycleRequest,
    entitlements: Record<DemoCycleStrategy, boolean>,
    cycleAt: string,
  ): Promise<DemoCycleComputation> {
    const strategies: DemoCycleStrategyResult[] = [];
    const virtualTrades: Array<{ strategyId: DemoCycleStrategy; trade: VirtualRoundTrip }> = [];
    const provenance: Record<string, unknown> = {
      cycleAt,
      inputSources: ["MT5_ACCOUNT_SNAPSHOT", "MT5_BID_ASK_QUOTE", "MT5_NATIVE_M1"],
      qqqDailyFeed: "WAIT_DATA",
      qqqSettings: this.qqqSource.getSettings?.() ?? { provider: "UNAVAILABLE", ready: false },
      nyseCalendar: nyseCalendarReadInfo(request.sessionDate),
      statisticalFeed: "WAIT_DATA",
      macroNewsFeed: "WAIT_DATA",
      fundamentalFeed: "WAIT_DATA",
    };
    if (!DEMO_CYCLE_STRATEGIES.some((strategyId) => entitlements[strategyId] === true)) {
      const disabledStrategies = DEMO_CYCLE_STRATEGIES.map((strategyId) => ({
        strategyId,
        state: "DISABLED" as const,
        reason: "DEMO entitlement is not enabled for this strategy.",
      }));
      return {
        cycleAt,
        state: "WAIT_DATA",
        accountId,
        symbol: request.symbol,
        marketSnapshot: null,
        inputQuality: {
          state: "WAIT_DATA",
          ready: false,
          issues: [],
          missingOptional: [],
          latestUpdatesBySource: {},
        },
        strategies: disabledStrategies,
        provenance: {
          ...provenance,
          execution: {
            enabled: false,
            liveEnabled: false,
            decisionInfluence: false,
            blocker: "All strategy DEMO entitlements are disabled.",
            ordersCreated: 0,
            virtualTradesCreated: 0,
          },
        },
        executionEnabled: false,
        decisionInfluence: false,
        liveEnabled: false,
        ordersCreated: 0,
        virtualTradesCreated: 0,
        virtualTrades: [],
      };
    }
    let snapshot: AccountSnapshot | undefined;
    let quote: NormalizedQuote | undefined;
    let candles: NormalizedNativeCandle[] | undefined;
    let previousCandles: NormalizedNativeCandle[] | undefined;
    let qqq: QqqPreviousDailyResult | undefined;
    let accountObservedAt: string | undefined;
    let previousSession: ReturnType<typeof derivePreviousSession>["value"];
    let previousSessionIssue: string | undefined;
    const failures: string[] = [];
    let bertoSettings: Partial<BertoSettings> | undefined;
    if (entitlements["BERTO_GOLDEN_SETUP"]) {
      try {
        bertoSettings = await this.bertoSettingsProvider(userId);
      } catch (error) {
        failures.push(error instanceof Error
          ? `Berto settings are unavailable: ${error.message}`
          : "Berto settings are unavailable.");
      }
    }
    provenance["bertoSettings"] = bertoSettings
      ? { state: "READY", settings: bertoSettings }
      : { state: "WAIT_DATA", reason: "Persisted Berto settings are unavailable; no settings were inferred." };
    try {
      const adapter = await this.adapterForUser(userId);
      if (!(await adapter.getStatus()).connected) {
        throw new Error("Connected MT5 bridge is unavailable.");
      }
      [snapshot, quote, candles, previousCandles] = await Promise.all([
        adapter.getAccountSnapshot(),
        this.readQuote(request.symbol, adapter),
        adapter.getNativeCandles({
          accountId,
          symbol: request.symbol,
          timeframe: "M1",
          from: request.from,
          to: request.to,
        }),
        adapter.getNativeCandles({
          accountId,
          symbol: request.symbol,
          timeframe: "M1",
          from: request.previousSessionFrom,
          to: request.previousSessionTo,
        }),
      ]);
      accountObservedAt = this.now().toISOString();
      qqq = await this.qqqSource.getPreviousDaily({
        sessionDate: request.sessionDate,
        previousSessionDate: request.previousSessionDate,
        sessionKind: request.sessionKind,
        previousSessionKind: request.previousSessionKind,
        dataSource: bertoSettings?.dataSource,
        now: this.now().toISOString(),
      });
      if (snapshot.externalAccountId !== accountId) {
        throw new Error("Bridge account snapshot does not match this user's explicit account binding.");
      }
      if (!quote || quote.symbol !== request.symbol
        || !positive(quote.bid) || !positive(quote.ask) || quote.ask < quote.bid) {
        throw new Error("A valid normalized bid/ask quote for the selected symbol is unavailable.");
      }
      if (!nativeCandlesMatch(candles, accountId, request.symbol)
        || !nativeCandlesMatch(previousCandles, accountId, request.symbol)) {
        throw new Error("Native M1 response is empty or does not match the bound account and symbol.");
      }
      const previous = derivePreviousSession(
        previousCandles,
        request.previousSessionFrom,
        request.previousSessionTo,
        request.previousSessionDate,
        request.previousSessionKind,
      );
      previousSession = previous.value;
      previousSessionIssue = previous.reason;
    } catch (error) {
      failures.push(error instanceof Error ? error.message : "Verified market snapshot unavailable.");
    }

    const inputs: Record<string, DemoQualityInput | undefined> = {};
    if (snapshot?.externalAccountId === accountId && accountObservedAt) {
      inputs.account = {
        value: snapshot,
        source: "MT5_ACCOUNT_SNAPSHOT",
        observedAt: accountObservedAt,
        provenance: {
          source: "mt5-terminal",
          provider: "authenticated-mt5-bridge",
          sourceId: accountId,
          verified: true,
          evidence: "Bridge account endpoint returned the explicitly bound externalAccountId.",
        },
      };
    }
    if (quote?.symbol === request.symbol) {
      inputs.quote = {
        value: quote,
        source: "MT5_BID_ASK_QUOTE",
        symbol: quote.symbol,
        observedAt: quote.timestamp,
        provenance: {
          source: "mt5-terminal",
          provider: "authenticated-mt5-bridge",
          sourceId: `${accountId}:${quote.symbol}`,
          verified: true,
          evidence: "Bridge quote endpoint returned a normalized bid/ask for the bound account symbol.",
        },
      };
    }
    if (candles?.length) inputs.nativeM1 = qualityInputForCandles(candles, accountId, request.symbol);
    if (previousCandles?.length && previousSession) {
      inputs.previousSessionM1 = qualityInputForCandles(
        previousCandles,
        accountId,
        request.symbol,
        request.previousSessionDate,
      );
    }
    if (qqq?.state === "READY") {
      inputs.qqqPreviousDaily = qqq.qualityInput;
      provenance["qqqDailyFeed"] = {
        state: "READY",
        source: qqq.data.provenance,
        sessionDate: qqq.data.sessionDate,
        cached: qqq.cached,
      };
    } else {
      provenance["qqqDailyFeed"] = {
        state: "WAIT_DATA",
        reason: qqq?.reason ?? "QQQ daily feed unavailable.",
      };
    }

    const bertoRequirements = {
      account: { required: true, maxAgeMs: 60_000 },
      quote: { required: true, expectedSymbol: request.symbol, maxAgeMs: 30_000 },
      nativeM1: {
        required: true,
        expectedSymbol: request.symbol,
        expectedTimeframe: "M1",
        expectedIntervalMs: 60_000,
        maxAgeMs: 90_000,
      },
      previousSessionM1: {
        required: true,
        expectedSymbol: request.symbol,
        expectedTimeframe: "M1",
        expectedIntervalMs: 60_000,
      },
      qqqPreviousDaily: { required: true, expectedSymbol: "QQQ" },
    };
    let bertoQuality = evaluateDemoInputQuality({
      now: this.now().toISOString(),
      inputs,
      requirements: bertoRequirements,
    });
    if (failures.length || previousSessionIssue) {
      const reasons = [
        ...failures.map((message) => ({ input: "marketSnapshot", code: "MISSING" as const, message })),
        ...(previousSessionIssue
          ? [{ input: "previousSessionM1", source: "MT5_NATIVE_M1", code: "MISSING" as const, message: previousSessionIssue }]
          : []),
      ];
      bertoQuality = {
        ...bertoQuality,
        state: "WAIT_DATA",
        ready: false,
        issues: [...bertoQuality.issues, ...reasons],
      };
    }

    let marketSnapshot: Record<string, unknown> | null = null;
    if (snapshot?.externalAccountId === accountId && quote && candles?.length) {
      marketSnapshot = {
        cycleAt,
        accountId,
        symbol: request.symbol,
        balance: snapshot.balance,
        equity: snapshot.equity,
        currency: snapshot.currency,
        bid: quote.bid,
        ask: quote.ask,
        quoteAt: quote.timestamp,
        candlesRetrievedAt: candles[0]!.provenance.retrievedAt,
        lastCandleAt: candles[candles.length - 1]!.timestamp,
        candleCount: candles.length,
      };
    }

    let fiveBrainsBundle: Awaited<ReturnType<FiveBrainsInputProvider>> | undefined;
    if (entitlements["FIVE_BRAINS_STRATEGY"] && this.dependencies.fiveBrainsInputProvider && candles) {
      try {
        fiveBrainsBundle = await this.dependencies.fiveBrainsInputProvider({
          accountId,
          symbol: request.symbol,
          cycleAt,
          candles,
          quote,
          account: snapshot,
        });
      } catch (error) {
        failures.push(error instanceof Error ? error.message : "Verified Five Brains feeds are unavailable.");
      }
    }
    if (fiveBrainsBundle?.evidence) {
      provenance["fiveBrainsFeeds"] = {
        ready: fiveBrainsBundle.ready === true,
        evidence: fiveBrainsBundle.evidence,
        executionEnabled: false,
        comparisonMode: "VERIFIED_SIGNALS_ONLY",
      };
    }
    const fiveBrainInputs = { ...inputs, ...(fiveBrainsBundle?.qualityInputs ?? {}) };
    const fiveBrainQuality = evaluateDemoInputQuality({
      now: this.now().toISOString(),
      inputs: fiveBrainInputs,
      requirements: {
        account: { required: true, maxAgeMs: 60_000 },
        quote: { required: true, expectedSymbol: request.symbol, maxAgeMs: 30_000 },
        nativeM1: {
          required: true,
          expectedSymbol: request.symbol,
          expectedTimeframe: "M1",
          expectedIntervalMs: 60_000,
          maxAgeMs: 90_000,
        },
        technical: { required: true, expectedSymbol: request.symbol, maxAgeMs: 90_000 },
        macroNews: { required: true, maxAgeMs: fiveBrainsBundle?.qualityInputs.macroNews?.provenance.provider === "verified-five-brains-feeds"
          ? 24 * 60 * 60_000 : 300_000 },
        fundamentals: { required: true, maxAgeMs: fiveBrainsBundle?.qualityInputs.fundamentals?.provenance.provider === "factset-public-sp500-report"
          ? INDEX_REPORT_MAX_AGE_MS : 21_600_000 },
        statistical: { required: true, expectedSymbol: request.symbol, maxAgeMs: 300_000 },
        safety: { required: true, maxAgeMs: 60_000 },
      },
    });
    const fiveIssues = [
      ...(!fiveBrainsBundle ? [{
        input: "fiveBrainsFeeds",
        code: "MISSING" as const,
        message: "No configured verified Five Brains feed provider is available.",
      }] : []),
      ...(fiveBrainsBundle && !verifiedProviderValuesMatch(fiveBrainsBundle) ? [{
        input: "fiveBrainsFeeds",
        code: "UNVERIFIED_PROVENANCE" as const,
        message: "Five Brains evaluator values do not exactly match the provider's verified feed values.",
      }] : []),
      ...failures.map((message) => ({
        input: "fiveBrainsFeeds",
        code: "MISSING" as const,
        message,
      })),
    ];
    const finalFiveQuality = fiveIssues.length
      ? { ...fiveBrainQuality, state: "WAIT_DATA" as const, ready: false, issues: [...fiveBrainQuality.issues, ...fiveIssues] }
      : fiveBrainQuality;
    const quality = mergeQuality(bertoQuality, finalFiveQuality);

    for (const strategyId of DEMO_CYCLE_STRATEGIES) {
      if (!entitlements[strategyId]) {
        strategies.push({ strategyId, state: "DISABLED", reason: "DEMO entitlement is not enabled for this strategy." });
        continue;
      }
      if (strategyId === "BERTO_GOLDEN_SETUP") {
        if (!bertoSettings || !bertoQuality.ready || !candles?.length || !previousSession || qqq?.state !== "READY") {
          strategies.push({
            strategyId,
            state: "WAIT_DATA",
            reason: "Berto waits for persisted settings, verified account, quote, complete native session/prior-session M1 and verified previous QQQ daily data.",
          });
          continue;
        }
        const evaluation = evaluateVerifiedBertoDemo({
          accountId,
          symbol: request.symbol,
          from: request.from,
          to: request.to,
          sessionDate: request.sessionDate,
          sessionKind: request.sessionKind,
          qqq: qqq.data.candle,
          qqqProvenance: qqq.data.provenance,
          qqqDailyEvidence: {
            symbol: qqq.data.symbol,
            sessionDate: qqq.data.sessionDate,
            sourceTimestamp: "sourceTimestamp" in qqq.data ? qqq.data.sourceTimestamp : qqq.data.publicationTime,
            retrievedAt: "retrievedAt" in qqq.data ? qqq.data.retrievedAt : qqq.data.publicationTime,
            publicationTime: qqq.data.publicationTime,
            cached: qqq.cached,
          },
          settings: bertoSettings,
          previousSession,
          previousSessionProvenance: {
            source: "MT5_NATIVE_M1",
            provider: "authenticated-mt5-bridge",
            sourceId: `${accountId}:${request.symbol}:M1:${request.previousSessionDate}`,
            verified: true,
            evidence: "Derived only from complete continuous native M1 coverage of the explicitly dated prior session.",
          },
        }, toM1Candles(candles));
        const conformityBlockers = readBertoConformityBlockers(evaluation.result);
        if (conformityBlockers.length > 0) {
          strategies.push({
            strategyId,
            state: "WAIT_DATA",
            reason: `Berto is waiting for guide/source precedence approval: ${conformityBlockers.join(" ")}`,
            ...(evaluation.result ? { result: evaluation.result } : {}),
          });
          continue;
        }
        const breakouts = readBertoBreakouts(evaluation.result);
        let state: DemoCycleStrategyState = evaluation.state === "EVALUATED" ? "EVALUATED" : "WAIT_DATA";
        let reason = evaluation.reason;
        let strategyResult = evaluation.result;
        if (breakouts.length) {
          const levelExecutions: Array<Record<string, unknown>> = [];
          const completedTrades: VirtualRoundTrip[] = [];
          for (const breakout of breakouts) {
            const levelKey = createBertoVirtualTradeSignalKey({
              accountId,
              sessionDate: request.sessionDate,
              sessionKind: request.sessionKind,
              symbol: request.symbol,
              side: breakout.side,
              level: breakout.pending.price,
              firstTouchedAt: breakout.pending.firstTouchedAt!,
            });
            if (!hasConfirmedBreakoutCandle(candles, breakout)) {
              levelExecutions.push({
                level: breakout.pending.price,
                signalKey: createBertoVirtualTradeSignalKey({
                  accountId,
                  sessionDate: request.sessionDate,
                  sessionKind: request.sessionKind,
                  symbol: request.symbol,
                  side: breakout.side,
                  level: breakout.pending.price,
                  firstTouchedAt: breakout.pending.firstTouchedAt!,
                }),
                state: "WAIT_DATA",
                reason: "This level is pending; a later verified M1 candle has not crossed its breakout stop.",
              });
              continue;
            }
            const execution = await this.getVirtualTrade({
              userId,
              strategyId,
              accountId,
              symbol: request.symbol,
              side: breakout.side,
              cycleAt,
              request,
              bertoBreakout: breakout,
              nativeM1Candles: candles,
              settings: breakout.settings,
              accountSnapshot: snapshot,
              accountObservedAt,
            });
            if (execution.state === "READY") {
              virtualTrades.push({ strategyId, trade: execution.trade });
              completedTrades.push(execution.trade);
              levelExecutions.push({
                level: breakout.pending.price,
                signalKey: execution.trade.signalKey,
                state: "EVALUATED",
                reason: "Verified virtual open/close round trip recorded for this level.",
                verifiedVirtualExecution: virtualTradeSummary(
                  execution.trade,
                  readSizingAccountContext(snapshot, accountId, accountObservedAt),
                  bertoSettings,
                ),
              });
            } else {
              levelExecutions.push({
                level: breakout.pending.price,
                signalKey: levelKey,
                state: "WAIT_DATA",
                reason: execution.reason,
              });
            }
          }
          state = completedTrades.length > 0 ? "EVALUATED" : "WAIT_DATA";
          reason = completedTrades.length > 0
            ? `Verified Berto executions were evaluated for ${completedTrades.length} of ${breakouts.length} pending level(s); each other level retains its own status.`
            : "Berto has pending levels; each level is awaiting its own verified breakout and execution evidence.";
          if (isRecord(evaluation.result)) {
            strategyResult = {
              ...evaluation.result,
              levelExecutions,
              verifiedVirtualExecutions: completedTrades.map((trade) => virtualTradeSummary(trade)),
            };
          }
        }
        strategies.push({
          strategyId,
          state,
          reason,
          ...(strategyResult ? { result: strategyResult } : {}),
        });
        continue;
      }

      if (!fiveBrainsBundle || !finalFiveQuality.ready || !marketSnapshot
        || !verifiedProviderValuesMatch(fiveBrainsBundle)) {
        let paper: unknown;
        try {
          const paperCycle = this.dependencies.fiveBrainsPaperCycle;
          if (paperCycle) paper = await paperCycle({
              userId, accountId, symbol: request.symbol, cycleAt,
              accountCurrency: snapshot?.currency,
              signal: { ready: false },
            });
        } catch (error) {
          paper = { phase: "WAIT_DATA", reason: error instanceof Error ? error.message : "Feed PAPER non disponibile." };
        }
        strategies.push({
          strategyId,
          state: "WAIT_DATA",
          reason: "Five Brains waits for verified technical, macro/news, fundamental, statistical and safety feed outputs; no scores are invented.",
          ...(paper ? { result: { paper } } : {}),
        });
        continue;
      }
      let bertoLearning;
      try {
        bertoLearning = await loadBertoLearningContext(userId, request.symbol, cycleAt);
      } catch {
        let paper: unknown;
        try {
          const paperCycle = this.dependencies.fiveBrainsPaperCycle;
          if (paperCycle) paper = await paperCycle({
              userId, accountId, symbol: request.symbol, cycleAt,
              accountCurrency: snapshot?.currency,
              signal: { ready: false },
            });
        } catch (error) {
          paper = { phase: "WAIT_DATA", reason: error instanceof Error ? error.message : "Feed PAPER non disponibile." };
        }
        strategies.push({
          strategyId,
          state: "WAIT_DATA",
          reason: "Closed BERTO learning history could not be verified; Five Brains waits without adapting or inventing history.",
          ...(paper ? { result: { paper } } : {}),
        });
        continue;
      }
      const evaluation = evaluateFiveBrainsDemo({
        ...(fiveBrainsBundle.input as Record<string, unknown>),
        market: {
          symbol: request.symbol,
          observedAt: quote!.timestamp,
          price: (quote!.bid + quote!.ask) / 2,
          provenance: "VERIFIED_BROKER_QUOTE",
        },
      }, bertoLearning);
      const evaluationResult = isRecord(evaluation.result) ? evaluation.result : undefined;
      const proposal = evaluationResult && isRecord(evaluationResult["proposal"])
        ? evaluationResult["proposal"] : undefined;
      const side = proposal?.["decision"] === "BUY" || proposal?.["decision"] === "SELL"
        ? proposal["decision"]
        : undefined;
      let paper: unknown;
      try {
        const paperCycle = this.dependencies.fiveBrainsPaperCycle;
        if (paperCycle) paper = await paperCycle({
            userId, accountId, symbol: request.symbol, cycleAt,
            accountCurrency: snapshot?.currency,
            signal: {
              ready: evaluation.state === "EVALUATED",
              ...(proposal?.["decision"] === "BUY" || proposal?.["decision"] === "SELL" ||
                proposal?.["decision"] === "WAIT" || proposal?.["decision"] === "NO_TRADE"
                ? { decision: proposal["decision"] } : {}),
              hardVeto: proposal?.["hardVeto"] === true,
              sizeMultiplier: typeof proposal?.["sizeMultiplier"] === "number" ? proposal["sizeMultiplier"] : 0,
            },
          });
      } catch (error) {
        paper = { phase: "WAIT_DATA", reason: error instanceof Error ? error.message : "Feed PAPER non disponibile." };
      }
      let state: DemoCycleStrategyState = evaluation.state === "EVALUATED" ? "EVALUATED" : "WAIT_DATA";
      let reason = evaluation.reason;
      let strategyResult: object | undefined = isRecord(evaluation.result)
        ? { ...evaluation.result, ...(paper ? { paper } : {}) }
        : paper ? { paper } : undefined;
      if (side) {
        const paperState = isRecord(paper) && typeof paper.phase === "string" ? paper.phase : "WAIT_DATA";
        reason = `Proposta Five Brains valutata con apprendimento da chiusure BERTO; portafoglio PAPER: ${paperState}. Nessun ordine inviato al broker.`;
      }
      strategies.push({
        strategyId,
        state,
        reason,
        ...(strategyResult ? { result: strategyResult } : {}),
      });
    }

    provenance["macroNewsFeed"] = finalFiveQuality.issues.some((issue) => issue.input === "macroNews")
      ? "WAIT_DATA"
      : "READY";
    provenance["fundamentalFeed"] = finalFiveQuality.issues.some((issue) => issue.input === "fundamentals")
      ? "WAIT_DATA"
      : "READY";
    provenance["statisticalFeed"] = finalFiveQuality.issues.some((issue) => issue.input === "statistical")
      ? "WAIT_DATA"
      : "READY";
    provenance["previousSession"] = previousSession
      ? { date: request.previousSessionDate, value: previousSession, source: "MT5_NATIVE_M1" }
      : { date: request.previousSessionDate, state: "WAIT_DATA", reason: previousSessionIssue };
    const verifiedSizingContext = readSizingAccountContext(snapshot, accountId, accountObservedAt);
    provenance["accountContext"] = verifiedSizingContext
      ? {
          state: "READY",
          ...verifiedSizingContext,
          source: "MT5_ACCOUNT_SNAPSHOT",
          evidence: "Current bridge snapshot identity and account mode were verified with balance, currency, free margin and observation time.",
        }
      : {
          state: "WAIT_DATA",
          reason: "Current verified DEMO account context is incomplete or stale; no static capital was used.",
        };
    provenance["execution"] = {
      enabled: false,
      liveEnabled: false,
      decisionInfluence: false,
      accountContext: verifiedSizingContext
        ? {
            accountId: verifiedSizingContext.accountId,
            currency: verifiedSizingContext.currency,
            balance: verifiedSizingContext.balance,
            freeMargin: verifiedSizingContext.freeMargin,
            observedAt: verifiedSizingContext.timestamp,
            verified: true,
          }
        : { state: "WAIT_DATA" },
      blocker: virtualTrades.length > 0
        ? null
        : "No verified licensed historical Berto executable bid/ask and USD contract closed round trip was recorded.",
      ordersCreated: virtualTrades.length * 2,
      virtualTradesCreated: virtualTrades.length,
    };
    return {
      cycleAt,
      state: strategies.some((strategy) => strategy.state === "EVALUATED") ? "EVALUATED" : "WAIT_DATA",
      accountId,
      symbol: request.symbol,
      marketSnapshot,
      inputQuality: quality,
      strategies,
      provenance,
      executionEnabled: false,
      decisionInfluence: false,
      liveEnabled: false,
      ordersCreated: virtualTrades.length * 2,
      virtualTradesCreated: virtualTrades.length,
      virtualTrades,
    };
  }

  private async readQuote(symbol: string, adapter: DemoCycleAdapter): Promise<NormalizedQuote | undefined> {
    const quotes = await adapter.getQuotes([symbol]);
    const matching = quotes.filter((quote) => quote.symbol === symbol);
    return matching.length === 1 ? matching[0] : undefined;
  }

  private async getVirtualTrade(input: {
    userId: string;
    strategyId: DemoCycleStrategy;
    accountId: string;
    symbol: string;
    side: "BUY" | "SELL";
    cycleAt: string;
    request: DemoCycleRequest;
    bertoBreakout?: BertoBreakoutCandidate;
    nativeM1Candles: NormalizedNativeCandle[];
    settings?: Partial<BertoSettings>;
    accountSnapshot?: AccountSnapshot;
    accountObservedAt?: string;
  }): Promise<
    { state: "READY"; trade: VirtualRoundTrip }
    | { state: "WAIT_DATA"; reason: string }
  > {
    if (input.strategyId !== "BERTO_GOLDEN_SETUP" || !input.bertoBreakout) {
      return {
        state: "WAIT_DATA",
        reason: "Verified historical execution replay is available only for a valid Berto US500 breakout.",
      };
    }
    if (input.symbol !== "US500") {
      return { state: "WAIT_DATA", reason: "Berto executable-history replay is restricted to US500." };
    }
    const accountContext = readSizingAccountContext(
      input.accountSnapshot,
      input.accountId,
      input.accountObservedAt,
    );
    if (!accountContext) {
      return {
        state: "WAIT_DATA",
        reason: "Berto sizing requires a freshly verified current account balance, USD currency, free margin and timestamp; initial-capital fallback is prohibited.",
      };
    }
    const signalKey = createBertoVirtualTradeSignalKey({
      accountId: input.accountId,
      sessionDate: input.request.sessionDate,
      sessionKind: input.request.sessionKind,
      symbol: input.symbol,
      side: input.side,
      level: input.bertoBreakout.pending.price,
      firstTouchedAt: input.bertoBreakout.pending.firstTouchedAt!,
    });
    const breakout = input.bertoBreakout;
    const breakoutSide = breakout.pending.order?.direction === "LONG" ? "BUY" : "SELL";
    if (breakoutSide !== input.side) {
      return { state: "WAIT_DATA", reason: "Berto side does not match its verified breakout order direction." };
    }
    let sourceResult: Awaited<ReturnType<BertoExecutionHistoryProvider["getHistory"]>>;
    try {
      sourceResult = await this.bertoExecutionHistoryProvider.getHistory({
        accountId: input.accountId,
        symbol: input.symbol,
        sessionDate: input.request.sessionDate,
        sessionKind: input.request.sessionKind,
        from: breakout.pending.firstTouchedAt!,
        to: input.request.to,
        now: this.now().toISOString(),
        accountContext,
        settings: input.settings,
      });
    } catch {
      return { state: "WAIT_DATA", reason: "Configured Berto historical execution source failed closed." };
    }
    if (sourceResult.state !== "READY") {
      return { state: "WAIT_DATA", reason: sourceResult.reason };
    }
    const replayValidationAt = this.now().toISOString();
    const replay = replayBertoExecutionHistory({
      history: sourceResult.history,
      nativeM1Candles: input.nativeM1Candles,
      accountId: input.accountId,
      symbol: input.symbol,
      sessionDate: input.request.sessionDate,
      sessionKind: input.request.sessionKind,
      from: breakout.pending.firstTouchedAt!,
      to: input.request.to,
      cycleAt: input.cycleAt,
      now: replayValidationAt,
      signalKey,
      pending: breakout.pending,
      accountContext,
      settings: input.settings,
      initialCapital: sourceResult.initialCapital,
    });
    if (replay.state !== "READY") return replay;
    const evidence = replay.trade;
    const calculation = calculateVerifiedVirtualRoundTrip({
      accountId: input.accountId,
      signalKey,
      symbol: input.symbol,
      side: input.side,
      quantity: evidence.quantity,
      openedAt: evidence.openedAt,
      closedAt: evidence.closedAt,
      measurement: evidence.measurement,
      openEvidence: evidence.openEvidence,
      closeEvidence: evidence.closeEvidence,
    });
    if (calculation.state !== "READY") return calculation;
    if (!isNySessionWithinBertoWindow(
      evidence.openedAt,
      input.request.sessionDate,
      input.request.sessionKind,
    )) {
      return { state: "WAIT_DATA", reason: "Berto executable breakout fill is outside its authorized NY session." };
    }
    return { state: "READY", trade: calculation.trade };
  }
}

function nativeCandlesMatch(
  candles: NormalizedNativeCandle[] | undefined,
  accountId: string,
  symbol: string,
): candles is NormalizedNativeCandle[] {
  return Boolean(candles?.length) && candles!.every((candle) =>
    candle.accountId === accountId
      && candle.symbol === symbol
      && candle.timeframe === "M1",
  );
}

function qualityInputForCandles(
  candles: NormalizedNativeCandle[],
  accountId: string,
  symbol: string,
  sessionDate?: string,
): DemoQualityInput {
  const first = candles[0]!;
  const last = candles[candles.length - 1]!;
  return {
    value: candles,
    source: "MT5_NATIVE_M1",
    symbol,
    observedAt: last.timestamp,
    provenance: {
      source: "mt5-terminal",
      provider: "authenticated-mt5-bridge",
      sourceId: `${accountId}:${first.brokerSymbol}:M1${sessionDate ? `:${sessionDate}` : ""}`,
      verified: true,
      evidence: sessionDate
        ? `Native M1 rates were complete and continuous for explicitly supplied session ${sessionDate}.`
        : "Native rates were returned using a verified account symbol mapping and matched account, symbol and M1.",
      timeframe: "M1",
      ...(sessionDate ? { sessionDate } : {}),
    },
    observations: candles.map((candle) => ({
      timestamp: candle.timestamp,
      symbol: candle.symbol,
    })),
  };
}

export function derivePreviousSession(
  candles: Pick<NormalizedNativeCandle, "timestamp" | "open" | "high" | "low" | "close">[] | undefined,
  from: string,
  to: string,
  sessionDate: string,
  sessionKind: "REGULAR" | "HALF_DAY",
): { value?: { high: number; low: number; close: number; complete: true }; reason?: string } {
  if (!candles?.length) return { reason: "Explicit prior-session native M1 window returned no candles." };
  const expectedFrom = Date.parse(from);
  const expectedTo = Date.parse(to);
  if (!Number.isFinite(expectedFrom) || !Number.isFinite(expectedTo) || expectedTo <= expectedFrom) {
    return { reason: "Explicit previous-session UTC window is invalid." };
  }
  let expectedTime = Date.parse(candles[0]!.timestamp);
  if (expectedTime !== expectedFrom
    || !isNySessionOpen(candles[0]!.timestamp, sessionDate)) {
    return { reason: "Previous-session M1 window must explicitly begin at the dated New York 09:30 candle." };
  }
  let high = -Infinity;
  let low = Infinity;
  for (const candle of candles) {
    const at = Date.parse(candle.timestamp);
    if (!Number.isFinite(at) || at !== expectedTime || at % 60_000 !== 0
      || nyDate(candle.timestamp) !== sessionDate
      || ![candle.open, candle.high, candle.low, candle.close].every(positive)
      || candle.high < Math.max(candle.open, candle.close)
      || candle.low > Math.min(candle.open, candle.close)) {
      return { reason: "Previous-session native M1 is invalid, duplicated, gapped, or outside the explicit session date." };
    }
    expectedTime = at + 60_000;
    high = Math.max(high, candle.high);
    low = Math.min(low, candle.low);
  }
  const last = candles[candles.length - 1]!;
  const lastTime = Date.parse(last.timestamp);
  const expectedLastMinute = sessionKind === "HALF_DAY" ? "12:59" : "15:59";
  if (expectedTo !== lastTime || !isNySessionCloseCandle(last.timestamp, sessionDate, expectedLastMinute)) {
    return {
      reason: `Previous-session M1 must cover every minute from New York 09:30 through the explicit ${sessionKind.toLowerCase()} close candle (${expectedLastMinute} ET).`,
    };
  }
  return {
    value: {
      high,
      low,
      close: last.close,
      complete: true,
    },
  };
}

function toM1Candles(candles: NormalizedNativeCandle[]): NormalizedM1Candle[] {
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

function isNySessionOpen(timestamp: string, date: string): boolean {
  if (nyDate(timestamp) !== date) return false;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  return parts.find((part) => part.type === "hour")?.value === "09"
    && parts.find((part) => part.type === "minute")?.value === "30";
}

function isNySessionCloseCandle(timestamp: string, date: string, closeMinute: string): boolean {
  if (nyDate(timestamp) !== date) return false;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  return `${parts.find((part) => part.type === "hour")?.value}:${parts.find((part) => part.type === "minute")?.value}`
    === closeMinute;
}

function nyDate(timestamp: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function mergeQuality(
  left: DemoInputQualityResult,
  right: DemoInputQualityResult,
): DemoInputQualityResult {
  const issues = [...left.issues, ...right.issues];
  return {
    state: issues.length ? "WAIT_DATA" : "READY",
    ready: issues.length === 0,
    issues,
    missingOptional: [...new Set([...left.missingOptional, ...right.missingOptional])],
    latestUpdatesBySource: { ...left.latestUpdatesBySource, ...right.latestUpdatesBySource },
  };
}

function verifiedProviderValuesMatch(
  bundle: Awaited<ReturnType<FiveBrainsInputProvider>>,
): boolean {
  if (!bundle || !isRecord(bundle.input)) return false;
  for (const name of ["technical", "macroNews", "fundamentals", "statistical", "safety"]) {
    const verified = bundle.qualityInputs[name];
    if (!verified || JSON.stringify(bundle.input[name]) !== JSON.stringify(verified.value)) return false;
  }
  return true;
}

interface BertoBreakoutCandidate {
  side: "BUY" | "SELL";
  pending: BertoLevelState;
  settings?: Partial<BertoSettings>;
}

export function readBertoBreakout(
  result: object | undefined,
): BertoBreakoutCandidate | undefined {
  return readBertoBreakouts(result)[0];
}

export function readBertoConformityBlockers(result: object | undefined): string[] {
  if (!result || !isRecord(result)) return [];
  const plan = result["plan"];
  if (!isRecord(plan) || !Array.isArray(plan["conformityBlockers"])) return [];
  return plan["conformityBlockers"]
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export function readBertoBreakouts(
  result: object | undefined,
): BertoBreakoutCandidate[] {
  if (!result || !isRecord(result)) return [];
  const touches = result["touches"];
  const plan = result["plan"];
  if (!Array.isArray(touches) || !isRecord(plan)
    || plan["active"] === false
    || readBertoConformityBlockers(result).length > 0) return [];
  const direction = plan["direction"];
  if (direction !== "LONG" && direction !== "SHORT") return [];
  const settings = isRecord(plan["settings"])
    ? plan["settings"] as Partial<BertoSettings>
    : undefined;
  const candidates: BertoBreakoutCandidate[] = [];
  const seenPrices = new Set<number>();
  for (const touch of touches) {
    if (!isRecord(touch) || touch["state"] !== "PENDING_BREAKOUT"
      || !positive(touch["price"] as number)
      || typeof touch["firstTouchedAt"] !== "string"
      || !Number.isFinite(Date.parse(touch["firstTouchedAt"]))
      || !isRecord(touch["order"])) continue;
    const order = touch["order"];
    if (seenPrices.has(touch["price"] as number)
      || order["direction"] !== direction || order["kind"] !== "STOP"
      || !positive(order["entryStop"] as number)
      || !positive(order["stopLoss"] as number)
      || !nonNegative(order["trailingDistancePoints"] as number)
      || typeof order["riskPercent"] !== "number"
      || !Number.isFinite(order["riskPercent"])
      || order["riskPercent"] < 0
      || order["riskPercent"] > BERTO_RULES.riskPerTradePct
      || !positive(order["fixedLots"] as number)
      || !positive(order["maximumLots"] as number)
      || !positive(order["stopPoints"] as number)
      || !(order["takeProfit"] === null || positive(order["takeProfit"] as number))) continue;
    const sign = direction === "LONG" ? 1 : -1;
    const expectedEntry = (touch["price"] as number) + sign * BERTO_RULES.breakoutPoints;
    const stopPoints = order["stopPoints"] as number;
    if (Math.abs((order["entryStop"] as number) - expectedEntry) > 1e-8
      || (order["trailingDistancePoints"] === 0
        ? Math.abs((order["takeProfit"] as number) - ((touch["price"] as number) + sign * 30)) > 1e-8
        : order["takeProfit"] !== null)
      || Math.abs((order["stopLoss"] as number) - ((order["entryStop"] as number) - sign * stopPoints)) > 1e-8) continue;
    seenPrices.add(touch["price"] as number);
    const validatedOrder: BertoOrders = {
      direction,
      kind: "STOP",
      entryStop: order["entryStop"] as number,
      stopLoss: order["stopLoss"] as number,
      takeProfit: order["takeProfit"] as number | null,
      trailingDistancePoints: order["trailingDistancePoints"] as number,
      riskPercent: order["riskPercent"] as number,
      fixedLots: order["fixedLots"] as number,
      maximumLots: order["maximumLots"] as number,
      stopPoints,
    };
    candidates.push({
      side: direction === "LONG" ? "BUY" : "SELL",
      pending: {
        price: touch["price"] as number,
        state: "PENDING_BREAKOUT",
        firstTouchedAt: touch["firstTouchedAt"],
        order: validatedOrder,
      },
      settings,
    });
  }
  return candidates;
}

export function hasConfirmedBreakoutCandle(
  candles: NormalizedNativeCandle[],
  breakout: BertoBreakoutCandidate,
): boolean {
  const order = breakout.pending.order!;
  const firstTouchAt = Date.parse(breakout.pending.firstTouchedAt!);
  if (!Number.isFinite(firstTouchAt)) return false;
  const firstTouchMinute = Math.floor(firstTouchAt / 60_000) * 60_000;
  return candles.some((candle) => {
    const candleAt = Date.parse(candle.timestamp);
    if (!Number.isFinite(candleAt) || candleAt < firstTouchMinute) return false;
    return order.direction === "LONG"
      ? candle.high >= order.entryStop
      : candle.low <= order.entryStop;
  });
}

export function createBertoVirtualTradeSignalKey(input: {
  accountId: string;
  sessionDate: string;
  sessionKind: "REGULAR" | "HALF_DAY";
  symbol: string;
  side: "BUY" | "SELL";
  level: number;
  firstTouchedAt: string;
}): string {
  return JSON.stringify([
    input.accountId,
    "five-vs-berto-v1",
    BERTO_RULES.id,
    BERTO_RULES.version,
    input.sessionDate,
    input.sessionKind,
    input.symbol,
    input.side,
    input.level,
    input.firstTouchedAt,
  ]);
}

export function confirmBertoExecutableFill(
  pending: BertoBreakoutCandidate["pending"],
  candle: NormalizedNativeCandle,
  quoteObservedAt: string,
  executablePrice: number,
  spreadPoints: number,
  sessionKind: "REGULAR" | "HALF_DAY",
): boolean {
  const candleAt = Date.parse(candle.timestamp);
  const touchAt = Date.parse(pending.firstTouchedAt ?? "");
  const quoteAt = Date.parse(quoteObservedAt);
  const touchCandleStart = Math.floor(touchAt / 60_000) * 60_000;
  if (!Number.isFinite(candleAt) || !Number.isFinite(touchAt) || !Number.isFinite(quoteAt)
    || candleAt <= touchCandleStart || quoteAt < touchAt + 60_000
    || quoteAt < candleAt || quoteAt >= candleAt + 60_000) {
    return false;
  }
  const order = pending.order;
  if (!order) return false;
  const executableCrossed = order.direction === "LONG"
    ? executablePrice >= order.entryStop
    : executablePrice <= order.entryStop;
  if (!executableCrossed) return false;
  return fillBertoPending(
    pending,
    {
      low: candle.low,
      high: candle.high,
      at: quoteObservedAt,
      executionPrice: executablePrice,
      spreadPoints,
    },
    sessionKind,
  ).state === "POSITION_OPEN";
}

function isNySessionWithinBertoWindow(
  timestamp: string,
  date: string,
  kind: "REGULAR" | "HALF_DAY",
): boolean {
  if (nyDate(timestamp) !== date) return false;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  const minute = Number(parts.find((part) => part.type === "hour")?.value) * 60
    + Number(parts.find((part) => part.type === "minute")?.value);
  return Number.isFinite(minute) && minute >= 570 && minute < (kind === "HALF_DAY" ? 775 : 955);
}

function virtualTradeSummary(
  trade: VirtualRoundTrip,
  accountContext?: ReturnType<typeof readSizingAccountContext>,
  settings?: Partial<BertoSettings>,
): Record<string, unknown> {
  return {
    state: "RECORDED",
    signalKey: trade.signalKey,
    side: trade.side,
    quantity: trade.quantity,
    openedAt: trade.openedAt,
    closedAt: trade.closedAt,
    openPrice: trade.openPrice,
    closePrice: trade.closePrice,
    spread: trade.spread,
    slippage: trade.slippage,
    fees: trade.fees,
    netPnl: trade.netPnl,
    measurement: trade.measurement,
    sizingContext: {
      accountId: accountContext?.accountId,
      currency: trade.measurement.currency,
      balanceAtSizing: trade.measurement.accountBalanceAtSizing,
      freeMarginAtSizing: accountContext?.freeMargin,
      observedAt: accountContext?.timestamp,
      verified: accountContext?.verified === true,
      riskAmount: trade.measurement.riskAmount,
      settings,
    },
    priceEvidence: "PERSISTED_VERIFIED_OPEN_AND_CLOSE",
    brokerOrderSubmitted: false,
  };
}

function createConfiguredQqqSource() {
  return createConfiguredGuideQqqSource(async (explicitEndpoint) => {
    const response = await fetch(explicitEndpoint, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Selected provider returned HTTP ${response.status}.`);
    if (["stooq.com", "www.alphavantage.co"].includes(new URL(explicitEndpoint).hostname)) {
      return response.text();
    }
    return response.json() as Promise<unknown>;
  });
}

export function validateDemoCycleRequest(request: DemoCycleRequest): void {
  if (!nonEmpty(request.symbol)) throw new Error("An explicit normalized symbol is required.");
  for (const [field, value] of [
    ["from", request.from],
    ["to", request.to],
    ["previousSessionFrom", request.previousSessionFrom],
    ["previousSessionTo", request.previousSessionTo],
  ] as const) {
    if (!isUtcIso(value)) throw new Error(`A valid explicit UTC ${field} timestamp is required.`);
  }
  if (Date.parse(request.from) >= Date.parse(request.to)
    || Date.parse(request.previousSessionFrom) >= Date.parse(request.previousSessionTo)) {
    throw new Error("Explicit native M1 from/to bounds must be ordered.");
  }
  if (!isDateOnly(request.sessionDate) || !isDateOnly(request.previousSessionDate)
    || request.previousSessionDate >= request.sessionDate) {
    throw new Error("Explicit sessionDate and earlier previousSessionDate are required.");
  }
  if (request.sessionKind !== "REGULAR" && request.sessionKind !== "HALF_DAY") {
    throw new Error("Explicit sessionKind must be REGULAR or HALF_DAY.");
  }
  if (request.previousSessionKind !== "REGULAR" && request.previousSessionKind !== "HALF_DAY") {
    throw new Error("Explicit previousSessionKind must be REGULAR or HALF_DAY.");
  }
  const sessions = resolveNyseSessions(request.sessionDate);
  if (sessions.state !== "READY") {
    throw new Error(`WAIT_DATA: ${sessions.reason}`);
  }
  if (sessions.current.kind !== request.sessionKind) {
    throw new Error(`sessionKind does not match NYSE calendar (${sessions.current.kind}).`);
  }
  if (sessions.previous.date !== request.previousSessionDate
    || sessions.previous.kind !== request.previousSessionKind) {
    throw new Error(
      `Previous-session fields do not match NYSE calendar; expected ${sessions.previous.date} ${sessions.previous.kind}.`,
    );
  }
  const expectedFrom = sessions.previous.openAt;
  const expectedTo = sessionLastM1At(sessions.previous);
  if (request.previousSessionFrom !== expectedFrom || request.previousSessionTo !== expectedTo) {
    throw new Error("previousSessionFrom/previousSessionTo must match the calendar's complete NYSE M1 session, including New York DST.");
  }
}

function cycleRecordFromRow(row: Record<string, unknown>, idempotent: boolean): DemoCycleRecord {
  return {
    cycleAt: new Date(String(row["cycle_at"])).toISOString(),
    cycleId: Number(row["id"]),
    idempotent,
    state: row["state"] === "EVALUATED" ? "EVALUATED" : "WAIT_DATA",
    accountId: String(row["account_id"]),
    symbol: String(row["symbol"]),
    marketSnapshot: readJson(row["market_snapshot"]) as Record<string, unknown> | null,
    inputQuality: readJson(row["input_quality"]) as DemoInputQualityResult,
    strategies: readJson(row["strategy_states"]) as DemoCycleStrategyResult[],
    provenance: readJson(row["provenance"]) as Record<string, unknown>,
    executionEnabled: false,
    decisionInfluence: false,
    liveEnabled: false,
    ordersCreated: Number(row["orders_created"] ?? 0),
    virtualTradesCreated: Number(row["virtual_trades_created"] ?? 0),
  };
}

function readJson(value: unknown): unknown {
  if (typeof value === "string") return JSON.parse(value) as unknown;
  return value ?? null;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseBindingAdminAllowlist(): string[] {
  return (process.env["STRATEGY_DEMO_ACCOUNT_BINDING_ADMIN_IDS"] ?? "")
    .split(",")
    .map((userId) => userId.trim())
    .filter(Boolean);
}

function isUtcIso(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function readSizingAccountContext(
  snapshot: AccountSnapshot | undefined,
  accountId: string,
  checkedAt?: string,
): { accountId: string; currency: string; balance: number; freeMargin: number; timestamp: string; verified: true } | undefined {
  if (!snapshot
    || snapshot.externalAccountId !== accountId
    || snapshot.accountIdentityVerified !== true
    || snapshot.currency !== "USD"
    || !positive(snapshot.balance)
    || typeof snapshot.freeMargin !== "number"
    || !Number.isFinite(snapshot.freeMargin)
    || snapshot.freeMargin < 0
    || typeof snapshot.observedAt !== "string"
    || !isUtcIso(snapshot.observedAt)) return undefined;
  const observedAt = Date.parse(snapshot.observedAt);
  const checkedAtMs = checkedAt ? Date.parse(checkedAt) : NaN;
  if (!Number.isFinite(checkedAtMs) || observedAt > checkedAtMs
    || checkedAtMs - observedAt > 60_000) return undefined;
  return {
    accountId,
    currency: snapshot.currency,
    balance: snapshot.balance,
    freeMargin: snapshot.freeMargin,
    timestamp: snapshot.observedAt,
    verified: true,
  };
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function nonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const strategyDemoCycleService = new StrategyDemoCycleService({
  adapter: mt5BridgeAdapter,
  adapterForUser: getOwnerExecutionAdapter,
  fiveBrainsInputProvider: createFiveBrainsCycleProvider(mt5BridgeAdapter),
  fiveBrainsPaperCycle: runFiveBrainsPaperCycle,
});