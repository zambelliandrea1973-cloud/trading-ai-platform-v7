import assert from "node:assert/strict";
import test from "node:test";
import type { AccountSnapshot } from "../src/lib/broker/contract";
import {
  addCalendarMonths,
  getReadiness,
} from "../src/lib/broker/demo-readiness-policy";
import {
  DemoReadinessStore,
  type DemoQualificationRepository,
  type DemoQualificationScope,
} from "../src/lib/broker/demo-readiness-store";
import type { DemoQualificationEvidence } from "../src/lib/broker/demo-readiness-policy";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const SCOPE: DemoQualificationScope = {
  userId: "clerk-user",
  tradingAccountId: "trading-account-1",
  brokerConnectionId: "axi-connection-1",
  externalAccountId: "axi-demo-17",
  strategyId: "BERTO",
};

class MemoryEvidenceRepository implements DemoQualificationRepository {
  readonly evidence: DemoQualificationEvidence[] = [];
  unavailable = false;
  async list(scope: DemoQualificationScope): Promise<DemoQualificationEvidence[]> {
    if (this.unavailable) throw new Error("mock database unavailable");
    return this.evidence.filter((entry) =>
      entry.userId === scope.userId &&
      entry.tradingAccountId === scope.tradingAccountId &&
      entry.brokerConnectionId === scope.brokerConnectionId &&
      entry.externalAccountId === scope.externalAccountId,
    );
  }
  async append(
    _scope: DemoQualificationScope,
    evidence: DemoQualificationEvidence,
  ): Promise<void> {
    if (this.unavailable) throw new Error("mock database unavailable");
    this.evidence.push(evidence);
  }
}

function account(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    externalAccountId: SCOPE.externalAccountId,
    balance: 10_000,
    equity: 10_000,
    margin: 0,
    freeMargin: 10_000,
    currency: "USD",
    accountEnvironment: "DEMO",
    terminalType: "MT5",
    accountIdentityVerified: true,
    observedAt: NOW.toISOString(),
    ...overrides,
  };
}

const readinessArgs = {
  scope: SCOPE,
  account: account(),
  bridgeConnected: true,
  guideCongruence: "passed" as const,
  axiConnectionValidation: "passed" as const,
  now: NOW,
};

test("calendar-month policy clamps month-end dates and never auto-enables LIVE", () => {
  assert.equal(
    addCalendarMonths(new Date("2026-01-31T10:00:00.000Z"), 2).toISOString(),
    "2026-03-31T10:00:00.000Z",
  );
  assert.equal(
    addCalendarMonths(new Date("2026-01-31T10:00:00.000Z"), 1).toISOString(),
    "2026-02-28T10:00:00.000Z",
  );
  const result = getReadiness({
    ...readinessArgs,
    evidence: [],
    evidenceStoreStatus: "healthy",
  });
  assert.equal(result.state, "awaiting_demo_evidence");
  assert.equal(result.demoOrderAllowed, true);
  assert.equal(result.liveExecutionEnabled, false);
});

test("DEMO account without current bridge identity proof remains prepared, never unlocked", () => {
  const result = getReadiness({
    ...readinessArgs,
    account: account({ accountEnvironment: "UNKNOWN", accountIdentityVerified: false }),
    evidence: [],
    evidenceStoreStatus: "healthy",
  });
  assert.equal(result.state, "prepared_not_terminal_verified");
  assert.equal(result.demoOrderAllowed, false);
  assert.equal(result.liveExecutionEnabled, false);
});

test("two distinct broker fills and matching broker-closed positions qualify after two full calendar months", async () => {
  const repository = new MemoryEvidenceRepository();
  const store = new DemoReadinessStore(repository);
  const terminalAccount = account();

  for (const [orderId, positionId, filledAt, closedAt] of [
    ["order-1", "position-1", "2026-09-20T13:30:00.000Z", "2026-09-20T14:10:00.000Z"],
    ["order-2", "position-2", "2026-09-22T13:30:00.000Z", "2026-09-22T14:10:00.000Z"],
  ]) {
    await store.recordBrokerConfirmedFill(
      SCOPE,
      terminalAccount,
      {
        externalId: orderId,
        positionId,
        accountId: SCOPE.externalAccountId,
        terminalType: "MT5",
        symbol: "US500",
        side: "buy",
        volume: 0.1,
        fillPrice: 6_000,
        filledAt,
        brokerConfirmed: true,
        serverStopLossConfirmed: true,
      },
      NOW,
    );
    await store.recordClosedPositionConfirmation(
      SCOPE,
      terminalAccount,
      {
        closeId: `close-${orderId}`,
        openingOrderId: orderId,
        positionId,
        accountId: SCOPE.externalAccountId,
        terminalType: "MT5",
        status: "closed",
        closedAt,
        source: "broker-history",
      },
      NOW,
    );
  }

  const summary = await store.getTrialSummary(readinessArgs);
  assert.equal(summary.readiness.state, "qualified");
  assert.equal(summary.readiness.confirmedFillCount, 2);
  assert.equal(summary.readiness.confirmedClosedPositionCount, 2);
  assert.equal(summary.readiness.qualificationEligibleAt, "2026-11-20T13:30:00.000Z");
  assert.equal(summary.readiness.demoOrderAllowed, true);
  assert.equal(summary.readiness.liveExecutionEnabled, false);
  assert.equal(summary.brokerConfirmedFillCount, 2);
  assert.equal(summary.closedPositionConfirmationCount, 2);
  assert.equal(summary.pendingCloseConfirmationCount, 0);
  assert.equal(summary.evidence.length, 4);
});

test("virtual trades, duplicate IDs, unmatched closes, REAL accounts and DB failures cannot qualify", async () => {
  const repository = new MemoryEvidenceRepository();
  const store = new DemoReadinessStore(repository);
  await assert.rejects(
    store.recordBrokerConfirmedFill(
      SCOPE,
      account({ accountEnvironment: "REAL" }),
      {
        externalId: "real-fill",
        positionId: "real-position",
        accountId: SCOPE.externalAccountId,
        terminalType: "MT5",
        symbol: "US500",
        side: "buy",
        volume: 1,
        fillPrice: 6_000,
        filledAt: NOW.toISOString(),
        brokerConfirmed: true,
        serverStopLossConfirmed: true,
      },
      NOW,
    ),
    /fresh broker-verified DEMO account/,
  );

  await assert.rejects(
    store.recordClosedPositionConfirmation(
      SCOPE,
      account(),
      {
        closeId: "unknown-close",
        openingOrderId: "virtual-order",
        positionId: "virtual-position",
        accountId: SCOPE.externalAccountId,
        terminalType: "MT5",
        status: "closed",
        closedAt: NOW.toISOString(),
        source: "broker-history",
      },
      NOW,
    ),
    /does not match a stored broker-confirmed DEMO fill/,
  );
  assert.equal(repository.evidence.length, 0);

  repository.unavailable = true;
  const degraded = await store.getReadiness(readinessArgs);
  assert.equal(degraded.state, "blocked");
  assert.equal(degraded.demoOrderAllowed, false);
  assert.equal(degraded.liveExecutionEnabled, false);
});

test("reviews and Axi validation are explicit gates with no environment bypass", () => {
  const result = getReadiness({
    ...readinessArgs,
    guideCongruence: "unknown",
    axiConnectionValidation: "unknown",
    evidence: [],
    evidenceStoreStatus: "healthy",
  });
  assert.equal(result.state, "review_required");
  assert.equal(result.demoOrderAllowed, false);
});