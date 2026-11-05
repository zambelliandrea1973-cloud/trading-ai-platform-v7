import { randomUUID } from "node:crypto";
import { pool, type PoolClient } from "@workspace/db";
import {
  DEMO_CYCLE_STRATEGIES,
  type DemoCycleRequest,
  type DemoCycleStrategy,
  type StrategyDemoCycleService,
  validateDemoCycleRequest,
} from "./strategyDemoCycle";
import { hasStrategyEntitlement } from "./strategyEntitlements";
import { logger } from "./logger";

export interface DemoCycleScheduleInput extends DemoCycleRequest {
  enabled: boolean;
  accountId: string;
  intervalSeconds: number;
}

interface ScheduledCycleRow extends Record<string, unknown> {
  user_id: string;
  enabled: boolean;
  account_id: string;
  symbol: string;
  window_from: Date | string;
  window_to: Date | string;
  session_date: string;
  previous_session_date: string;
  previous_session_kind: "REGULAR" | "HALF_DAY" | null;
  previous_session_from: Date | string;
  previous_session_to: Date | string;
  session_kind: "REGULAR" | "HALF_DAY";
  interval_seconds: number;
}

export async function saveDemoCycleSchedule(
  userId: string,
  schedule: DemoCycleScheduleInput,
): Promise<void> {
  validateDemoCycleScheduleInput(userId, schedule);
  const binding = await pool.query<{ account_id: string }>(
    "SELECT account_id FROM strategy_demo_account_bindings WHERE user_id = $1",
    [userId],
  );
  if (schedule.enabled && binding.rows[0]?.account_id !== schedule.accountId) {
    throw new Error("Schedule accountId must match the user's explicitly bound DEMO account.");
  }
  await pool.query(
    `INSERT INTO strategy_demo_schedules
      (user_id, enabled, account_id, symbol, window_from, window_to, session_date,
        previous_session_date, previous_session_kind, previous_session_from, previous_session_to, session_kind,
       interval_seconds, next_run_at, last_state, last_reason, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now(), NULL, NULL, now())
     ON CONFLICT (user_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       account_id = EXCLUDED.account_id,
       symbol = EXCLUDED.symbol,
       window_from = EXCLUDED.window_from,
       window_to = EXCLUDED.window_to,
       session_date = EXCLUDED.session_date,
       previous_session_date = EXCLUDED.previous_session_date,
        previous_session_kind = EXCLUDED.previous_session_kind,
       previous_session_from = EXCLUDED.previous_session_from,
       previous_session_to = EXCLUDED.previous_session_to,
       session_kind = EXCLUDED.session_kind,
       interval_seconds = EXCLUDED.interval_seconds,
       next_run_at = now(),
       last_state = NULL,
       last_reason = NULL,
       updated_at = now()`,
    [
      userId,
      schedule.enabled,
      schedule.accountId,
      schedule.symbol,
      schedule.from,
      schedule.to,
      schedule.sessionDate,
      schedule.previousSessionDate,
      schedule.previousSessionKind,
      schedule.previousSessionFrom,
      schedule.previousSessionTo,
      schedule.sessionKind,
      schedule.intervalSeconds,
    ],
  );
}

export function validateDemoCycleScheduleInput(
  userId: string,
  schedule: DemoCycleScheduleInput,
): void {
  if (!userId.trim()) throw new Error("Authenticated userId is required.");
  if (typeof schedule.enabled !== "boolean") throw new Error("Schedule enabled must be an explicit boolean.");
  if (typeof schedule.accountId !== "string" || !schedule.accountId.trim()) {
    throw new Error("An explicit DEMO accountId is required.");
  }
  if (!Number.isSafeInteger(schedule.intervalSeconds)
    || schedule.intervalSeconds < 60
    || schedule.intervalSeconds > 86_400) {
    throw new Error("Schedule intervalSeconds must be between 60 and 86400.");
  }
  validateDemoCycleRequest(schedule);
}

export function scheduledEntitlementGrants(
  grants: readonly unknown[],
): Record<DemoCycleStrategy, boolean> {
  return {
    BERTO_GOLDEN_SETUP: grants[0] === true,
    FIVE_BRAINS_STRATEGY: grants[1] === true,
  };
}

export function scheduledWindowKey(schedule: DemoCycleScheduleInput): string {
  return scheduledWindowKeyParts({
    accountId: schedule.accountId,
    symbol: schedule.symbol,
    from: schedule.from,
    to: schedule.to,
    sessionDate: schedule.sessionDate,
    sessionKind: schedule.sessionKind,
    previousSessionDate: schedule.previousSessionDate,
    previousSessionKind: schedule.previousSessionKind,
    previousSessionFrom: schedule.previousSessionFrom,
    previousSessionTo: schedule.previousSessionTo,
  });
}

export function demoCycleRetrySeconds(result: {
  strategies: ReadonlyArray<{ strategyId: string; state: string }>;
  inputQuality: { issues: ReadonlyArray<{ input: string }> };
}): number | undefined {
  const bertoWaiting = result.strategies.some((strategy) =>
    strategy.strategyId === "BERTO_GOLDEN_SETUP" && strategy.state === "WAIT_DATA",
  );
  if (!bertoWaiting) return undefined;
  const inputs = new Set(result.inputQuality.issues.map((issue) => issue.input));
  if (inputs.has("nativeM1") || inputs.has("previousSessionM1")) return 10 * 60;
  if (inputs.has("qqqPreviousDaily")) return 15 * 60;
  return undefined;
}

function scheduledWindowKeyParts(schedule: {
  accountId: string;
  symbol: string;
  from: string;
  to: string;
  sessionDate: string;
  sessionKind: "REGULAR" | "HALF_DAY";
  previousSessionDate: string;
  previousSessionKind: "REGULAR" | "HALF_DAY" | null;
  previousSessionFrom: string;
  previousSessionTo: string;
}): string {
  return JSON.stringify([
    schedule.accountId,
    schedule.symbol,
    new Date(schedule.from).toISOString(),
    new Date(schedule.to).toISOString(),
    schedule.sessionDate,
    schedule.sessionKind,
    schedule.previousSessionDate,
    schedule.previousSessionKind,
    new Date(schedule.previousSessionFrom).toISOString(),
    new Date(schedule.previousSessionTo).toISOString(),
  ]);
}

function scheduledWindowKeyFromRow(schedule: ScheduledCycleRow): string {
  return scheduledWindowKeyParts({
    accountId: schedule.account_id,
    symbol: schedule.symbol,
    from: iso(schedule.window_from),
    to: iso(schedule.window_to),
    sessionDate: schedule.session_date,
    sessionKind: schedule.session_kind,
    previousSessionDate: schedule.previous_session_date,
    previousSessionKind: schedule.previous_session_kind,
    previousSessionFrom: iso(schedule.previous_session_from),
    previousSessionTo: iso(schedule.previous_session_to),
  });
}

export class StrategyDemoScheduler {
  private readonly ownerId = randomUUID();
  private running = false;
  private stoppedByLeaseLoss = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly service: StrategyDemoCycleService,
    private readonly entitlementCheck: typeof hasStrategyEntitlement = hasStrategyEntitlement,
  ) {}

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((error) =>
        logger.warn({ error }, "Strategy DEMO scheduler tick failed"),
      );
    }, intervalMs);
    this.timer.unref?.();
    void this.runOnce().catch((error) =>
      logger.warn({ error }, "Strategy DEMO scheduler startup tick failed"),
    );
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<void> {
    if (this.running || this.stoppedByLeaseLoss) return;
    this.running = true;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let leaseLost = false;
    try {
      if (!(await this.acquireLease())) return;
      heartbeat = setInterval(() => {
        void this.renewLease().then((renewed) => {
          if (!renewed) {
            leaseLost = true;
            this.stoppedByLeaseLoss = true;
          }
        }).catch((error) => {
          leaseLost = true;
          this.stoppedByLeaseLoss = true;
          logger.warn({ error }, "Strategy DEMO scheduler lease renewal failed");
        });
      }, 60_000);
      heartbeat.unref?.();
      const schedules = await this.claimDueSchedules();
      for (const schedule of schedules) {
        if (leaseLost || this.stoppedByLeaseLoss) break;
        if (!(await this.renewLease())) {
          leaseLost = true;
          this.stoppedByLeaseLoss = true;
          break;
        }
        await this.runSchedule(schedule, async (client) => {
          if (leaseLost) throw new Error("Strategy DEMO scheduler lease was lost; cycle commit fenced.");
          await this.assertLease(client, true);
        }, () => leaseLost);
        if (leaseLost || this.stoppedByLeaseLoss) break;
      }
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      await this.releaseLease().catch(() => undefined);
      this.running = false;
    }
  }

  private async acquireLease(): Promise<boolean> {
    const result = await pool.query(
      `INSERT INTO strategy_demo_worker_leases (lease_name, owner_id, expires_at, updated_at)
       VALUES ('strategy-demo-cycle', $1, now() + interval '5 minutes', now())
       ON CONFLICT (lease_name) DO UPDATE SET
         owner_id = EXCLUDED.owner_id,
         expires_at = EXCLUDED.expires_at,
         updated_at = now()
        WHERE strategy_demo_worker_leases.expires_at <= now()
       RETURNING owner_id`,
      [this.ownerId],
    );
    return result.rows[0]?.["owner_id"] === this.ownerId;
  }

  private async renewLease(): Promise<boolean> {
    const result = await pool.query(
      `UPDATE strategy_demo_worker_leases
       SET expires_at = now() + interval '5 minutes', updated_at = now()
       WHERE lease_name = 'strategy-demo-cycle' AND owner_id = $1 AND expires_at > now()
       RETURNING owner_id`,
      [this.ownerId],
    );
    return result.rows[0]?.["owner_id"] === this.ownerId;
  }

  private async releaseLease(): Promise<void> {
    await pool.query(
      `UPDATE strategy_demo_worker_leases
       SET expires_at = now(), updated_at = now()
       WHERE lease_name = 'strategy-demo-cycle' AND owner_id = $1`,
      [this.ownerId],
    );
  }

  private async claimDueSchedules(): Promise<ScheduledCycleRow[]> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const due = await client.query<ScheduledCycleRow>(
        `SELECT * FROM strategy_demo_schedules
         WHERE enabled = true AND next_run_at <= now()
         ORDER BY next_run_at, user_id
         LIMIT 20
         FOR UPDATE SKIP LOCKED`,
      );
      const claimed: ScheduledCycleRow[] = [];
      for (const row of due.rows) {
        const reservation = await client.query(
          `INSERT INTO strategy_demo_schedule_windows (user_id, window_key, attempted_at, outcome_state)
           VALUES ($1, $2, now(), 'RUNNING')
           ON CONFLICT (user_id, window_key) DO UPDATE
             SET attempted_at = now(), outcome_state = 'RUNNING'
             WHERE strategy_demo_schedule_windows.attempted_at <= now() - interval '10 minutes'
           RETURNING user_id`,
          [row.user_id, scheduledWindowKeyFromRow(row)],
        );
        if (!reservation.rows.length) {
          await client.query(
            `UPDATE strategy_demo_schedules
             SET enabled = false, last_state = 'WAIT_DATA',
                 last_reason = 'This explicit session/window was already attempted; save a new verified window.',
                 updated_at = now()
             WHERE user_id = $1`,
            [row.user_id],
          );
          continue;
        }
        await client.query(
          `UPDATE strategy_demo_schedules
           SET enabled = false,
               next_run_at = now() + make_interval(secs => interval_seconds),
               last_attempt_at = now(),
               last_state = NULL,
               last_reason = NULL,
               updated_at = now()
           WHERE user_id = $1`,
          [row.user_id],
        );
        claimed.push(row);
      }
      await client.query("COMMIT");
      return claimed;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async assertLease(client?: PoolClient, lock = false): Promise<void> {
    const sql = `SELECT owner_id FROM strategy_demo_worker_leases
                 WHERE lease_name = 'strategy-demo-cycle' AND owner_id = $1
                   AND expires_at > now()${lock ? " FOR UPDATE" : ""}`;
    const result = client
      ? await client.query<{ owner_id: string }>(sql, [this.ownerId])
      : await pool.query<{ owner_id: string }>(sql, [this.ownerId]);
    if (result.rows[0]?.owner_id !== this.ownerId) {
      this.stoppedByLeaseLoss = true;
      throw new Error("Strategy DEMO scheduler lease is expired or owned by another worker.");
    }
  }

  private async runSchedule(
    schedule: ScheduledCycleRow,
    commitGuard: (client: PoolClient) => Promise<void>,
    leaseWasLost: () => boolean,
  ): Promise<void> {
    try {
      await this.assertLease();
      if (schedule.previous_session_kind !== "REGULAR" && schedule.previous_session_kind !== "HALF_DAY") {
        throw new Error("Previously saved schedule lacks explicit previousSessionKind; save a newly verified schedule.");
      }
      const binding = await pool.query<{ account_id: string }>(
        "SELECT account_id FROM strategy_demo_account_bindings WHERE user_id = $1",
        [schedule.user_id],
      );
      if (binding.rows[0]?.account_id !== schedule.account_id) {
        throw new Error("Scheduled account no longer matches the user's explicit DEMO account binding.");
      }
      const entitlements = await Promise.all(DEMO_CYCLE_STRATEGIES.map((strategy) =>
        this.entitlementCheck(schedule.user_id, strategy),
      ));
      const grants = scheduledEntitlementGrants(entitlements);
      await this.assertLease();
      const result = await this.service.run(schedule.user_id, {
        symbol: schedule.symbol,
        from: iso(schedule.window_from),
        to: iso(schedule.window_to),
        sessionDate: schedule.session_date,
        previousSessionDate: schedule.previous_session_date,
        previousSessionKind: schedule.previous_session_kind,
        previousSessionFrom: iso(schedule.previous_session_from),
        previousSessionTo: iso(schedule.previous_session_to),
        sessionKind: schedule.session_kind,
      }, grants, { commitGuard });
      const waitReasons = result.strategies
        .filter((strategy) => strategy.state !== "EVALUATED")
        .map((strategy) => `${strategy.strategyId}: ${strategy.reason}`);
      const disabled = result.strategies.every((strategy) => strategy.state === "DISABLED");
      const retrySeconds = demoCycleRetrySeconds(result);
      if (leaseWasLost()) return;
      await this.assertLease();
      await this.updateScheduleResult(
        schedule.user_id,
        scheduledWindowKeyFromRow(schedule),
        disabled ? "DISABLED" : result.state,
        waitReasons.join(" | ") || null,
        retrySeconds,
      );
    } catch (error) {
      if (leaseWasLost()) return;
      try {
        await this.assertLease();
      } catch {
        return;
      }
      await this.updateScheduleResult(
        schedule.user_id,
        scheduledWindowKeyFromRow(schedule),
        "WAIT_DATA",
        error instanceof Error ? error.message : "Scheduled DEMO evaluation failed closed.",
        undefined,
        "ERROR",
      );
    }
  }

  private async updateScheduleResult(
    userId: string,
    windowKey: string,
    state: "WAIT_DATA" | "EVALUATED" | "DISABLED",
    reason: string | null,
    retrySeconds?: number,
    outcomeState: "WAIT_DATA" | "EVALUATED" | "DISABLED" | "ERROR" = state,
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE strategy_demo_schedules
         SET enabled = $4::integer IS NOT NULL,
             next_run_at = CASE WHEN $4::integer IS NULL THEN next_run_at
               ELSE now() + make_interval(secs => $4::integer) END,
             last_state = $2, last_reason = $3, updated_at = now()
         WHERE user_id = $1`,
        [userId, state, reason, retrySeconds ?? null],
      );
      const outcome = await client.query(
        `UPDATE strategy_demo_schedule_windows
         SET outcome_state = $3
         WHERE user_id = $1 AND window_key = $2`,
        [userId, windowKey, outcomeState],
      );
      if (outcome.rowCount !== 1) {
        throw new Error("Scheduled window outcome could not be recorded.");
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid persisted UTC schedule timestamp.");
  return date.toISOString();
}