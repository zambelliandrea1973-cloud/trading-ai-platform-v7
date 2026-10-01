import assert from "node:assert/strict";
import test from "node:test";
import type { BrokerStatus } from "../src/lib/broker/contract";
import {
  DemoQualificationStorageError,
  DemoReadinessStore,
  getBoundBertoTrialProgress,
  type BrokerClosedPositionConfirmation,
  type BrokerConfirmedDemoFill,
  type DemoQualificationRepository,
  type DemoQualificationScope,
} from "../src/lib/broker/demo-readiness-store";
import type { DemoQualificationEvidence } from "../src/lib/broker/demo-readiness-policy";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const SCOPE: DemoQualificationScope = {
  userId: "clerk-user-owned",
  tradingAccountId: "bound-berto-account",
  brokerConnectionId: "42",
  externalAccountId: "axi-demo-17",
  strategyId: "BERTO",
};
const account = {
  externalAccountId: SCOPE.externalAccountId,
  balance: 10_000,
  equity: 10_000,
  margin: 100,
  freeMargin: 9_900,
  currency: "USD",
  accountEnvironment: "DEMO" as const,
  terminalType: "MT5" as const,
  accountIdentityVerified: true,
  observedAt: NOW.toISOString(),
};

function createStore(repository: DemoQualificationRepository) {
  return new DemoReadinessStore(repository);
}

function brokerAdapter() {
  const connectedStatus = { connected: true } as BrokerStatus;
  return {
    getStatus: async () => connectedStatus,
    getAccountSnapshot: async () => account,
  };
}

test("bound BERTO progress loads only scoped evidence and never implies review approval", async () => {
  const evidence: unknown[] = [];
  const repository: DemoQualificationRepository = {
    async list(scope) {
      return evidence.filter((value) => {
        const row = value as DemoQualificationScope;
        return row.userId === scope.userId &&
          row.tradingAccountId === scope.tradingAccountId &&
          row.brokerConnectionId === scope.brokerConnectionId &&
          row.externalAccountId === scope.externalAccountId &&
          row.strategyId === scope.strategyId;
      }) as DemoQualificationEvidence[];
    },
    async append(_scope, row) {
      evidence.push(row);
    },
  };
  const store = createStore(repository);
  for (const [externalId, positionId, filledAt] of [
    ["demo-order-1", "demo-position-1", "2026-08-01T13:00:00.000Z"],
    ["demo-order-2", "demo-position-2", "2026-08-15T13:00:00.000Z"],
  ]) {
    const fill: BrokerConfirmedDemoFill = {
      externalId,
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
    };
    await store.recordBrokerConfirmedFill(SCOPE, account, fill, NOW);
    const close: BrokerClosedPositionConfirmation = {
      closeId: `close-${externalId}`,
      openingOrderId: externalId,
      positionId,
      accountId: SCOPE.externalAccountId,
      terminalType: "MT5",
      status: "closed",
      closedAt: new Date(Date.parse(filledAt) + 86_400_000).toISOString(),
      source: "broker-history",
    };
    await store.recordClosedPositionConfirmation(SCOPE, account, close, NOW);
  }
  let loadedUserId: string | undefined;
  const adapter = brokerAdapter();
  const progress = await getBoundBertoTrialProgress(
    SCOPE.userId,
    {
      async loadBoundScope(userId) {
        loadedUserId = userId;
        return { ...SCOPE, venue: "mt5" };
      },
      adapters: { mt4: adapter, mt5: adapter },
      readinessStore: store,
    },
    NOW,
  );
  assert.equal(loadedUserId, SCOPE.userId);
  assert.equal(progress.minimumCalendarMonths, 2);
  assert.equal(progress.startedAt, "2026-08-01T13:00:00.000Z");
  assert.equal(progress.earliestReviewAt, "2026-10-01T13:00:00.000Z");
  assert.equal(progress.verifiedClosedTrades, 2);
  assert.equal(progress.durationSatisfied, true);
  assert.equal(progress.separateLiveAuthorizationRequired, true);
  assert.equal(progress.reason, undefined);
});

test("missing owned scope is explicit and never reads trial evidence", async () => {
  const store = createStore({
    async list() {
      throw new Error("must not inspect unscoped evidence");
    },
    async append() {},
  });
  const adapter = brokerAdapter();
  const progress = await getBoundBertoTrialProgress(
    SCOPE.userId,
    {
      async loadBoundScope() { return undefined; },
      adapters: { mt4: adapter, mt5: adapter },
      readinessStore: store,
    },
    NOW,
  );
  assert.equal(progress.reason, "no_verified_scope");
  assert.equal(progress.startedAt, null);
  assert.equal(progress.earliestReviewAt, null);
  assert.equal(progress.verifiedClosedTrades, 0);
  assert.equal(progress.durationSatisfied, false);
  assert.equal(progress.separateLiveAuthorizationRequired, true);
  assert.equal(store.getPersistenceStatus(), "unknown");
});

test("qualification evidence storage failures throw instead of returning fake zeroes", async () => {
  const store = createStore({
    async list() { throw new Error("database unavailable"); },
    async append() { throw new Error("database unavailable"); },
  });
  const adapter = brokerAdapter();
  await assert.rejects(
    getBoundBertoTrialProgress(
      SCOPE.userId,
      {
        async loadBoundScope() {
          return { ...SCOPE, venue: "mt5" };
        },
        adapters: { mt4: adapter, mt5: adapter },
        readinessStore: store,
      },
      NOW,
    ),
    DemoQualificationStorageError,
  );
});