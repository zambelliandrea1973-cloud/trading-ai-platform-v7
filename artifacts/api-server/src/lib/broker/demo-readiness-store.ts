import { and, eq, like } from "drizzle-orm";
import {
  auditEventsTable,
  brokerConnectionsTable,
  db,
  strategyDemoAccountBindingsTable,
} from "@workspace/db";
import type {
  AccountSnapshot,
  BrokerAdapter,
  BrokerTerminalType,
  BrokerVenue,
} from "./contract";
import {
  BrokerProtocolError,
  BrokerUnavailableError,
} from "./contract";
import { mt4BridgeAdapter } from "./mt4-bridge-adapter";
import { mt5BridgeAdapter } from "./mt5-bridge-adapter";
import {
  getReadiness,
  type DemoQualificationEvidence,
  type DemoReadiness,
  type DemoReadinessInput,
} from "./demo-readiness-policy";

export interface DemoQualificationScope {
  userId: string;
  tradingAccountId: string;
  brokerConnectionId: string;
  externalAccountId: string;
  strategyId: string;
}

export interface BrokerConfirmedDemoFill {
  externalId: string;
  positionId: string;
  accountId: string;
  terminalType: Exclude<BrokerTerminalType, "UNKNOWN">;
  symbol: string;
  side: "buy" | "sell";
  volume: number;
  fillPrice: number;
  filledAt: string;
  brokerConfirmed: true;
  serverStopLossConfirmed: true;
}

export interface BrokerClosedPositionConfirmation {
  closeId: string;
  openingOrderId: string;
  positionId: string;
  accountId: string;
  terminalType: Exclude<BrokerTerminalType, "UNKNOWN">;
  status: "closed";
  closedAt: string;
  source: "broker-history";
}

export interface DemoQualificationRepository {
  list(scope: DemoQualificationScope): Promise<DemoQualificationEvidence[]>;
  append(
    scope: DemoQualificationScope,
    evidence: DemoQualificationEvidence,
  ): Promise<void>;
}

export interface DemoTrialSummary {
  readiness: DemoReadiness;
  evidenceStoreStatus: "healthy" | "degraded" | "unknown";
  brokerConfirmedFillCount: number;
  closedPositionConfirmationCount: number;
  pendingCloseConfirmationCount: number;
  evidence: Array<{
    kind: DemoQualificationEvidence["kind"];
    evidenceId: string;
    orderId: string;
    positionId: string;
    occurredAt: string;
    source: DemoQualificationEvidence["source"];
  }>;
}

export interface BoundBertoTrialProgress {
  minimumCalendarMonths: 2;
  startedAt: string | null;
  earliestReviewAt: string | null;
  verifiedClosedTrades: number;
  durationSatisfied: boolean;
  separateLiveAuthorizationRequired: true;
  reason?: "no_verified_scope";
}

export interface BoundBertoTrialScope {
  tradingAccountId: string;
  brokerConnectionId: string;
  externalAccountId: string;
  venue: BrokerVenue;
}

export interface BoundBertoTrialDependencies {
  loadBoundScope(userId: string): Promise<BoundBertoTrialScope | undefined>;
  adapters: Record<BrokerVenue, Pick<BrokerAdapter, "getStatus" | "getAccountSnapshot">>;
  readinessStore: DemoReadinessStore;
}

export class DemoQualificationStorageError extends Error {
  constructor() {
    super("Durable DEMO qualification evidence storage is unavailable.");
    this.name = "DemoQualificationStorageError";
  }
}

const QUALIFICATION_EVENT_PATTERN = "demo.qualification.%";
const EVIDENCE_TTL_MS = 30_000;

const postgresRepository: DemoQualificationRepository = {
  async list(scope) {
    const rows = await db
      .select({
        eventType: auditEventsTable.eventType,
        value: auditEventsTable.nextValue,
      })
      .from(auditEventsTable)
      .where(and(
        eq(auditEventsTable.mode, "paper"),
        eq(auditEventsTable.clerkUserId, scope.userId),
        like(auditEventsTable.eventType, QUALIFICATION_EVENT_PATTERN),
      ));
    return rows
      .map((row) => {
        const evidence = parseEvidence(row.value);
        if (!evidence) {
          throw new Error("Stored DEMO qualification evidence is malformed.");
        }
        return evidence;
      })
      .filter((evidence) =>
        evidence.userId === scope.userId &&
        evidence.tradingAccountId === scope.tradingAccountId &&
        evidence.brokerConnectionId === scope.brokerConnectionId &&
        evidence.externalAccountId === scope.externalAccountId &&
        evidence.strategyId === scope.strategyId,
      );
  },

  async append(scope, evidence) {
    await db.insert(auditEventsTable).values({
      clerkUserId: scope.userId,
      eventType:
        evidence.kind === "fill"
          ? "demo.qualification.fill"
          : "demo.qualification.closed_position",
      actor: "bridge",
      mode: "paper",
      previousValue: null,
      nextValue: evidence,
      createdAt: new Date(),
    });
  },
};

/**
 * Durable evidence uses the existing PostgreSQL audit_events table, scoped by
 * Clerk user, trading account, bridge connection and broker login. It adds no
 * DB schema and fails closed if evidence persistence is unavailable.
 */
export class DemoReadinessStore {
  private readonly repository: DemoQualificationRepository;
  private persistence: "healthy" | "degraded" | "unknown" = "unknown";

  constructor(repository: DemoQualificationRepository = postgresRepository) {
    this.repository = repository;
  }

  async recordBrokerConfirmedFill(
    scope: DemoQualificationScope,
    account: AccountSnapshot,
    fill: BrokerConfirmedDemoFill,
    now = new Date(),
  ): Promise<void> {
    assertFreshDemoAccount(scope, account, fill.accountId, fill.terminalType, now);
    if (
      fill.brokerConfirmed !== true ||
      fill.serverStopLossConfirmed !== true ||
      !fill.externalId.trim() ||
      !fill.positionId.trim() ||
      !fill.symbol.trim() ||
      !Number.isFinite(fill.volume) ||
      fill.volume <= 0 ||
      !Number.isFinite(fill.fillPrice) ||
      fill.fillPrice <= 0
    ) {
      throw new Error("Qualification evidence requires a broker-confirmed DEMO fill with stable IDs and an acknowledged server stop.");
    }
    const filledAt = validEvidenceDate(fill.filledAt, now);
    const current = await this.read(scope);
    if (current.some((entry) => entry.kind === "fill" && entry.orderId === fill.externalId)) {
      return;
    }
    const evidence: DemoQualificationEvidence = {
      kind: "fill",
      evidenceId: `fill:${scope.externalAccountId}:${fill.externalId}`,
      ...scope,
      externalAccountId: scope.externalAccountId,
      terminalType: fill.terminalType,
      orderId: fill.externalId,
      positionId: fill.positionId,
      occurredAt: filledAt,
      brokerConfirmed: true,
      source: "terminal-order-acknowledgement",
    };
    await this.write(scope, evidence);
  }

  async recordClosedPositionConfirmation(
    scope: DemoQualificationScope,
    account: AccountSnapshot,
    confirmation: BrokerClosedPositionConfirmation,
    now = new Date(),
  ): Promise<void> {
    assertFreshDemoAccount(
      scope,
      account,
      confirmation.accountId,
      confirmation.terminalType,
      now,
    );
    if (
      confirmation.status !== "closed" ||
      confirmation.source !== "broker-history" ||
      !confirmation.closeId.trim() ||
      !confirmation.openingOrderId.trim() ||
      !confirmation.positionId.trim()
    ) {
      throw new Error("Qualification requires an explicit broker-history closed-position confirmation with stable IDs.");
    }
    const closedAt = validEvidenceDate(confirmation.closedAt, now);
    const current = await this.read(scope);
    const openingFill = current.find(
      (entry) =>
        entry.kind === "fill" &&
        entry.orderId === confirmation.openingOrderId &&
        entry.positionId === confirmation.positionId &&
        entry.externalAccountId === confirmation.accountId,
    );
    if (!openingFill) {
      throw new Error("Closed-position confirmation does not match a stored broker-confirmed DEMO fill.");
    }
    if (Date.parse(closedAt) < Date.parse(openingFill.occurredAt)) {
      throw new Error("Closed-position confirmation predates its broker-confirmed opening fill.");
    }
    if (
      current.some(
        (entry) =>
          entry.kind === "closed_position" &&
          entry.evidenceId === `close:${scope.externalAccountId}:${confirmation.closeId}`,
      )
    ) {
      return;
    }
    const evidence: DemoQualificationEvidence = {
      kind: "closed_position",
      evidenceId: `close:${scope.externalAccountId}:${confirmation.closeId}`,
      ...scope,
      externalAccountId: scope.externalAccountId,
      terminalType: confirmation.terminalType,
      orderId: confirmation.openingOrderId,
      positionId: confirmation.positionId,
      occurredAt: closedAt,
      brokerConfirmed: true,
      source: "terminal-closed-history",
    };
    await this.write(scope, evidence);
  }

  async getEvidence(scope: DemoQualificationScope): Promise<DemoQualificationEvidence[]> {
    return this.read(scope);
  }

  async getReadiness(
    input: Omit<DemoReadinessInput, "evidence" | "evidenceStoreStatus">,
  ): Promise<DemoReadiness> {
    try {
      const evidence = await this.read(input.scope);
      return getReadiness({
        ...input,
        evidence,
        evidenceStoreStatus: this.persistence,
      });
    } catch {
      return getReadiness({
        ...input,
        evidence: [],
        evidenceStoreStatus: "degraded",
      });
    }
  }

  async getTrialSummary(
    input: Omit<DemoReadinessInput, "evidence" | "evidenceStoreStatus">,
  ): Promise<DemoTrialSummary> {
    try {
      const evidence = await this.read(input.scope);
      const readiness = getReadiness({
        ...input,
        evidence,
        evidenceStoreStatus: this.persistence,
      });
      const fills = distinctBy(
        evidence.filter((entry) => entry.kind === "fill"),
        (entry) => `${entry.orderId}:${entry.positionId}`,
      );
      const closed = distinctBy(
        evidence.filter((entry) => entry.kind === "closed_position"),
        (entry) => entry.evidenceId,
      );
      const closedPairs = new Set(
        closed.map((entry) => `${entry.orderId}:${entry.positionId}`),
      );
      const closedFillCount = fills.filter((entry) =>
        closedPairs.has(`${entry.orderId}:${entry.positionId}`),
      ).length;
      return {
        readiness,
        evidenceStoreStatus: this.persistence,
        brokerConfirmedFillCount: fills.length,
        closedPositionConfirmationCount: closed.length,
        pendingCloseConfirmationCount: Math.max(0, fills.length - closedFillCount),
        evidence: evidence
          .slice()
          .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt))
          .map(({ kind, evidenceId, orderId, positionId, occurredAt, source }) => ({
            kind,
            evidenceId,
            orderId,
            positionId,
            occurredAt,
            source,
          })),
      };
    } catch {
      const readiness = getReadiness({
        ...input,
        evidence: [],
        evidenceStoreStatus: "degraded",
      });
      return {
        readiness,
        evidenceStoreStatus: "degraded",
        brokerConfirmedFillCount: 0,
        closedPositionConfirmationCount: 0,
        pendingCloseConfirmationCount: 0,
        evidence: [],
      };
    }
  }

  getPersistenceStatus(): "healthy" | "degraded" | "unknown" {
    return this.persistence;
  }

  private async read(scope: DemoQualificationScope): Promise<DemoQualificationEvidence[]> {
    try {
      const rows = await this.repository.list(scope);
      this.persistence = "healthy";
      return rows.filter((evidence) => matchesScope(scope, evidence));
    } catch (error) {
      this.persistence = "degraded";
      throw error;
    }
  }

  private async write(
    scope: DemoQualificationScope,
    evidence: DemoQualificationEvidence,
  ): Promise<void> {
    try {
      await this.repository.append(scope, evidence);
      this.persistence = "healthy";
    } catch (error) {
      this.persistence = "degraded";
      throw error;
    }
  }
}

export const demoReadinessStore = new DemoReadinessStore();

const defaultBoundBertoTrialDependencies: BoundBertoTrialDependencies = {
  async loadBoundScope(userId) {
    const [bindings, connections] = await Promise.all([
      db
        .select({ accountId: strategyDemoAccountBindingsTable.accountId })
        .from(strategyDemoAccountBindingsTable)
        .where(eq(strategyDemoAccountBindingsTable.userId, userId))
        .limit(1),
      db
        .select({
          id: brokerConnectionsTable.id,
          provider: brokerConnectionsTable.provider,
          venue: brokerConnectionsTable.venue,
          mode: brokerConnectionsTable.mode,
          externalAccountId: brokerConnectionsTable.externalAccountId,
        })
        .from(brokerConnectionsTable)
        .where(and(
          eq(brokerConnectionsTable.clerkUserId, userId),
          eq(brokerConnectionsTable.provider, "axi"),
          eq(brokerConnectionsTable.mode, "paper"),
        )),
    ]);
    const boundAccountId = bindings[0]?.accountId?.trim();
    if (!boundAccountId || connections.length !== 1) return undefined;
    const connection = connections[0];
    if (
      !connection.externalAccountId?.trim() ||
      (connection.venue !== "mt4" && connection.venue !== "mt5")
    ) {
      return undefined;
    }
    return {
      tradingAccountId: boundAccountId,
      brokerConnectionId: String(connection.id),
      externalAccountId: connection.externalAccountId.trim(),
      venue: connection.venue,
    };
  },
  adapters: {
    mt4: mt4BridgeAdapter,
    mt5: mt5BridgeAdapter,
  },
  readinessStore: demoReadinessStore,
};

/**
 * Produces a BERTO trial progress only from the user's own current database
 * binding, one unambiguous owned Axi paper connection, and fresh matching
 * terminal proof. It never writes to a broker. Review status remains unknown
 * until an operator-reviewed source is wired by a separate integration.
 */
export async function getBoundBertoTrialProgress(
  userIdValue: string,
  dependencies: BoundBertoTrialDependencies =
    defaultBoundBertoTrialDependencies,
  now = new Date(),
): Promise<BoundBertoTrialProgress> {
  const userId = userIdValue.trim();
  if (!userId) throw new Error("Authenticated user ID is required for trial progress.");
  const scope = await dependencies.loadBoundScope(userId);
  if (!scope) return noVerifiedScope();

  const adapter = dependencies.adapters[scope.venue];
  try {
    const status = await adapter.getStatus();
    if (!status.connected) return noVerifiedScope();
    const account = await adapter.getAccountSnapshot();
    if (
      account.accountEnvironment !== "DEMO" ||
      account.accountIdentityVerified !== true ||
      account.terminalType !== (scope.venue === "mt4" ? "MT4" : "MT5") ||
      account.externalAccountId !== scope.externalAccountId
    ) {
      return noVerifiedScope();
    }
    const summary = await dependencies.readinessStore.getTrialSummary({
      scope: {
        userId,
        ...scope,
        strategyId: "BERTO",
      },
      account,
      bridgeConnected: true,
      guideCongruence: "unknown",
      axiConnectionValidation: "unknown",
      now,
    });
    if (summary.evidenceStoreStatus !== "healthy") {
      throw new DemoQualificationStorageError();
    }
    const startedAt = summary.readiness.qualificationStartedAt ?? null;
    const earliestReviewAt = summary.readiness.qualificationEligibleAt ?? null;
    return {
      minimumCalendarMonths: 2,
      startedAt,
      earliestReviewAt,
      verifiedClosedTrades: summary.readiness.confirmedClosedPositionCount,
      durationSatisfied:
        earliestReviewAt !== null &&
        Date.parse(earliestReviewAt) <= now.getTime(),
      separateLiveAuthorizationRequired: true,
    };
  } catch (error) {
    if (error instanceof DemoQualificationStorageError) throw error;
    if (error instanceof BrokerUnavailableError || error instanceof BrokerProtocolError) {
      return noVerifiedScope();
    }
    throw error;
  }
}

function noVerifiedScope(): BoundBertoTrialProgress {
  return {
    minimumCalendarMonths: 2,
    startedAt: null,
    earliestReviewAt: null,
    verifiedClosedTrades: 0,
    durationSatisfied: false,
    separateLiveAuthorizationRequired: true,
    reason: "no_verified_scope",
  };
}

function distinctBy<T>(values: T[], keyOf: (value: T) => string): T[] {
  const result = new Map<string, T>();
  for (const value of values) {
    const key = keyOf(value);
    if (!result.has(key)) result.set(key, value);
  }
  return [...result.values()];
}

function matchesScope(
  scope: DemoQualificationScope,
  evidence: DemoQualificationEvidence,
): boolean {
  return (
    evidence.userId === scope.userId &&
    evidence.tradingAccountId === scope.tradingAccountId &&
    evidence.brokerConnectionId === scope.brokerConnectionId &&
    evidence.externalAccountId === scope.externalAccountId &&
    evidence.strategyId === scope.strategyId
  );
}

function assertFreshDemoAccount(
  scope: DemoQualificationScope,
  account: AccountSnapshot,
  evidenceAccountId: string,
  terminalType: Exclude<BrokerTerminalType, "UNKNOWN">,
  now: Date,
): void {
  const expectedTerminal = terminalType;
  if (
    account.accountEnvironment !== "DEMO" ||
    account.accountIdentityVerified !== true ||
    account.terminalType !== expectedTerminal ||
    account.externalAccountId !== scope.externalAccountId ||
    evidenceAccountId !== scope.externalAccountId ||
    !account.observedAt ||
    !isFresh(account.observedAt, now)
  ) {
    throw new Error("Only a fresh broker-verified DEMO account can create qualification evidence.");
  }
}

function validEvidenceDate(value: string, now: Date): string {
  const parsed = new Date(value);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getTime() > now.getTime() + 5_000
  ) {
    throw new Error("Broker qualification evidence timestamp is invalid or future-dated.");
  }
  return parsed.toISOString();
}

function isFresh(value: string, now: Date): boolean {
  const age = now.getTime() - Date.parse(value);
  return age >= -5_000 && age <= EVIDENCE_TTL_MS;
}

function parseEvidence(value: unknown): DemoQualificationEvidence | undefined {
  if (!isRecord(value)) return undefined;
  if (
    (value.kind !== "fill" && value.kind !== "closed_position") ||
    value.brokerConfirmed !== true ||
    (value.terminalType !== "MT4" && value.terminalType !== "MT5") ||
    typeof value.evidenceId !== "string" ||
    typeof value.userId !== "string" ||
    typeof value.tradingAccountId !== "string" ||
    typeof value.brokerConnectionId !== "string" ||
    typeof value.externalAccountId !== "string" ||
    typeof value.strategyId !== "string" ||
    typeof value.orderId !== "string" ||
    typeof value.positionId !== "string" ||
    typeof value.occurredAt !== "string" ||
    (value.source !== "terminal-order-acknowledgement" &&
      value.source !== "terminal-closed-history") ||
    (value.kind === "fill" &&
      value.source !== "terminal-order-acknowledgement") ||
    (value.kind === "closed_position" &&
      value.source !== "terminal-closed-history")
  ) {
    return undefined;
  }
  return value as unknown as DemoQualificationEvidence;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
